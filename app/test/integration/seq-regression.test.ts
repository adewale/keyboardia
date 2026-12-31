/** The room stores each sequence with its mutation. A stale checkpoint
 * from an older deployment still needs immediate negative-gap recovery.
 */
import { env, SELF, evictDurableObject } from 'cloudflare:test';
import { it, expect, afterEach } from 'vitest';

interface Env {
  SESSIONS: KVNamespace;
  LIVE_SESSIONS: DurableObjectNamespace;
}

const LIVE_SESSIONS = (env as unknown as Env).LIVE_SESSIONS;
const stubFor = (id: string) => LIVE_SESSIONS.get(LIVE_SESSIONS.idFromName(id));

const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const ws of sockets.splice(0)) {
    try { ws.close(1000, 'test done'); } catch { /* already closed */ }
  }
  // ws.close() starts async DO work (webSocketClose -> last-player KV flush)
  // that outlives synchronous teardown under singleWorker + shared storage.
  await new Promise((r) => setTimeout(r, 20));
});

async function createSession(): Promise<string> {
  const res = await SELF.fetch('http://localhost/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: { tracks: [], tempo: 120, swing: 0, version: 1 } }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

interface ServerMsg { type: string; seq?: number; tempo?: number; [k: string]: unknown }

function listen(ws: WebSocket) {
  const buf: ServerMsg[] = [];
  const waiters: {
    pred: (m: ServerMsg) => boolean;
    resolve: (m: ServerMsg) => void;
    timer: ReturnType<typeof setTimeout>;
  }[] = [];

  ws.addEventListener('message', (event: MessageEvent) => {
    const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data as ArrayBuffer);
    const msg = JSON.parse(raw) as ServerMsg;
    const idx = waiters.findIndex((w) => w.pred(msg));
    if (idx >= 0) {
      const [w] = waiters.splice(idx, 1);
      clearTimeout(w.timer);
      w.resolve(msg);
    } else {
      buf.push(msg);
    }
  });

  return {
    buf,
    waitFor(pred: (m: ServerMsg) => boolean, tag: string, timeoutMs = 5_000): Promise<ServerMsg> {
      const idx = buf.findIndex(pred);
      if (idx >= 0) return Promise.resolve(buf.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const entry = { pred, resolve, timer: setTimeout(() => {
          // Remove the waiter on timeout: a stale entry would keep consuming
          // matching frames forever (the handler routes each frame to the
          // first matching waiter and never buffers it), which could swallow
          // a frame a later absent() check is asserting about.
          const i = waiters.indexOf(entry);
          if (i >= 0) waiters.splice(i, 1);
          reject(new Error(`timeout waiting for ${tag}`));
        }, timeoutMs) };
        waiters.push(entry);
      });
    },
    /**
     * Bounded absence check: wait out the window, then inspect the buffer.
     * No waiter is registered — the handler buffers every unclaimed frame,
     * so buffer inspection alone is the strongest form of this check (it
     * cannot be defeated by another waiter consuming the frame).
     */
    async absent(pred: (m: ServerMsg) => boolean, windowMs: number): Promise<boolean> {
      await new Promise((r) => setTimeout(r, windowMs));
      return !buf.some(pred);
    },
  };
}

async function connect(stub: DurableObjectStub, sessionId: string, playerId: string) {
  const res = await stub.fetch(`http://do/api/sessions/${sessionId}?playerId=${playerId}`, {
    headers: { Upgrade: 'websocket' },
  });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  sockets.push(ws);
  return { ws, inbox: listen(ws) };
}

const setTempo = (tempo: number, seq: number, ack?: number) =>
  JSON.stringify({ type: 'set_tempo', tempo, seq, ...(ack !== undefined ? { ack } : {}) });

it('retains sequence order after ungraceful eviction on a hibernated socket', async () => {
  const id = await createSession();
  const stub = stubFor(id);
  const { ws, inbox } = await connect(stub, id, 'seq-reuse-probe');

  // Three mutations: broadcasts carry seq 1, 2, 3.
  for (let i = 1; i <= 3; i++) {
    ws.send(setTempo(100 + i, i));
    const msg = await inbox.waitFor((m) => m.type === 'tempo_changed' && m.tempo === 100 + i, `tempo ${100 + i}`);
    expect(msg.seq, 'pre-eviction epoch').toBe(i);
  }

  // Evict without graceful disconnect, before the old 100-event checkpoint.
  await evictDurableObject(stub);
  ws.send(setTempo(140, 4));
  const post = await inbox.waitFor((m) => m.type === 'tempo_changed' && m.tempo === 140, 'post-eviction tempo');
  expect(post.seq, 'the next mutation must follow the last accepted event').toBe(4);

  const get = await SELF.fetch(`http://localhost/api/sessions/${id}`);
  expect(((await get.json()) as { state: { tempo: number } }).state.tempo).toBe(140);
}, 30_000);

it('repairs an impossible future ack and preserves the positive-gap threshold', async () => {
  const id = await createSession();
  const stub = stubFor(id);
  const { ws, inbox } = await connect(stub, id, 'ack-gap-probe');

  // Consume the handshake snapshot the worker queues right after the
  // upgrade, so the absence assertion below measures only snapshots sent in
  // RESPONSE to the negative ack, not connection setup.
  await inbox.waitFor((m) => m.type === 'snapshot', 'handshake snapshot');

  // Advance serverSeq to 1.
  ws.send(setTempo(101, 1));
  await inbox.waitFor((m) => m.type === 'tempo_changed' && m.tempo === 101, 'first tempo');

  // A one-step negative gap is already impossible. A magnitude-only
  // threshold would incorrectly ignore it. A legitimate one-step lag is fine.
  ws.send(setTempo(102, 2, 2));
  await inbox.waitFor((m) => m.type === 'tempo_changed' && m.tempo === 102, 'negative-ack tempo');
  await inbox.waitFor((m) => m.type === 'snapshot', 'future ack');
  ws.send(setTempo(103, 3, 1));
  await inbox.waitFor((m) => m.type === 'tempo_changed' && m.tempo === 103, 'ordinary lag');
  expect(await inbox.absent((m) => m.type === 'snapshot', 400)).toBe(true);

  // Positive control for the absence oracle: push serverSeq past the
  // threshold (50), then ack 0 — gap > 50 must push a snapshot.
  for (let i = 4; i <= 53; i++) {
    ws.send(setTempo(60 + (i % 60), i));
    await inbox.waitFor((m) => m.type === 'tempo_changed' && m.seq === i, `seq ${i}`);
  }
  ws.send(setTempo(150, 54, 0));
  // The await IS the assertion: waitFor only resolves on a snapshot frame
  // and rejects on timeout, proving the positive-gap path pushes one.
  await inbox.waitFor((m) => m.type === 'snapshot', 'recovery snapshot pushed for positive ack gap', 5_000);
}, 60_000);
