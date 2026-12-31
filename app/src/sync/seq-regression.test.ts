// @vitest-environment jsdom
/**
 * The Worker persists a revision with every mutation. Delayed frames must
 * never roll back a live editor. A restored older checkpoint (e.g. across
 * deployment) may establish a lower revision on a fresh connection only.
 * See test/integration/seq-regression.test.ts for the real storage path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultiplayerConnection, type WebSocketFactory } from './multiplayer';
import type { GridAction } from '../types';

class ControlledWebSocket {
  readonly url: string;
  readyState: number = WebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly sent: string[] = [];

  constructor(url: string) {
    this.url = url;
  }

  open(): void {
    this.readyState = WebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(message: object): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  send(data: string): void {
    if (this.readyState !== WebSocket.OPEN) throw new Error('WebSocket is not open');
    this.sent.push(data);
  }

  close(code = 1000, reason = 'normal'): void {
    this.readyState = WebSocket.CLOSED;
    this.onclose?.(new CloseEvent('close', { code, reason }));
  }
}

const SESSION = '00000000-0000-0000-0000-0000000000aa';

function snapshot(serverSeq: number, tempo = 120) {
  return {
    type: 'snapshot',
    state: { tracks: [], tempo, swing: 0, version: 1 },
    players: [{ id: 'player-a', name: 'Player A', color: '#fff' }],
    playerId: 'player-a',
    immutable: false,
    snapshotTimestamp: Date.now(),
    serverSeq,
    playingPlayerIds: [],
  };
}

const tempoChanged = (seq: number, tempo: number) => ({ type: 'tempo_changed', tempo, seq });

describe('client under server sequence regression (hibernated-socket eviction)', () => {
  let sockets: ControlledWebSocket[];
  let connection: MultiplayerConnection;
  let dispatch: ReturnType<typeof vi.fn<(action: GridAction) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    window.history.replaceState({}, '', `/s/${SESSION}`);
    sessionStorage.clear();
    sockets = [];
    const factory: WebSocketFactory = (url) => {
      const socket = new ControlledWebSocket(url);
      sockets.push(socket);
      return socket as unknown as WebSocket;
    };
    connection = new MultiplayerConnection(factory);
    dispatch = vi.fn<(action: GridAction) => void>();
  });

  afterEach(() => {
    connection.disconnect();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Connect, receive the authoritative snapshot, and advance the epoch to `upTo`. */
  function establishEpoch(upTo: number): void {
    connection.connect(SESSION, dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot(0));
    expect(connection.getState().status).toBe('connected');
    for (let seq = 1; seq <= upTo; seq++) {
      sockets[0].receive(tempoChanged(seq, 100 + seq));
    }
    expect(connection.getMessageOrderingStats().lastServerSeq).toBe(upTo);
  }

  it('drops an old broadcast and resynchronizes once without overwriting a newer edit', () => {
    establishEpoch(30);
    dispatch.mockClear();
    sockets[0].receive(tempoChanged(1, 77));
    sockets[0].receive(tempoChanged(2, 78));
    expect(dispatch).not.toHaveBeenCalled();
    expect(connection.getMessageOrderingStats()).toMatchObject({ lastServerSeq: 30, outOfOrderCount: 2 });
    expect(sockets[0].sent.map(m => JSON.parse(m)).filter(m => m.type === 'request_snapshot'))
      .toEqual([expect.objectContaining({ ack: 30 })]);

    sockets[0].receive(snapshot(30, 130));
    sockets[0].receive(tempoChanged(31, 131));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ tempo: 131 }));
    expect(connection.getMessageOrderingStats().outOfOrderCount).toBe(0);
    expect(sockets).toHaveLength(1);
  });

  it('checks a lower unsolicited snapshot before replacing a live socket', () => {
    establishEpoch(30);
    dispatch.mockClear();
    sockets[0].receive(snapshot(29, 90));
    expect(dispatch).not.toHaveBeenCalled();
    expect(connection.getState().status).toBe('connected');
    expect(JSON.parse(sockets[0].sent.at(-1)!)).toMatchObject({ type: 'request_snapshot', ack: 30 });
    sockets[0].receive(snapshot(30, 130));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'LOAD_STATE', tempo: 130 }));
    expect(sockets).toHaveLength(1);
    expect(connection.getState().status).toBe('connected');
  });

  it('accepts a lower revision from the replacement socket and sends the corrected ack', () => {
    establishEpoch(30);
    dispatch.mockClear();
    sockets[0].receive(tempoChanged(1, 77));
    sockets[0].receive(snapshot(1, 77));
    expect(dispatch).not.toHaveBeenCalled();
    expect(connection.getState().status).toBe('connecting');
    vi.advanceTimersByTime(3_000);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    sockets[1].receive(snapshot(1, 77));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'LOAD_STATE', tempo: 77 }));
    sockets[1].receive(tempoChanged(2, 90));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ tempo: 90 }));
    expect(connection.getMessageOrderingStats()).toMatchObject({ lastServerSeq: 2, outOfOrderCount: 0 });
    connection.send({ type: 'set_tempo', tempo: 140 });
    expect(JSON.parse(sockets[1].sent.at(-1)!)).toMatchObject({ type: 'set_tempo', tempo: 140, ack: 2 });
  });

  it('recovers when the peer cannot answer and avoids repeated reconnects below the old high-water mark', () => {
    establishEpoch(30);
    for (let seq = 1; seq <= 11; seq++) sockets[0].receive(tempoChanged(seq, 60 + seq));
    expect(connection.getState().status).toBe('connecting');
    vi.advanceTimersByTime(3_000);
    expect(sockets).toHaveLength(2);
    sockets[1].open();
    sockets[1].receive(snapshot(11));
    for (let seq = 12; seq <= 22; seq++) sockets[1].receive(tempoChanged(seq, 60 + seq));
    expect(connection.getMessageOrderingStats()).toMatchObject({ lastServerSeq: 22, outOfOrderCount: 0 });
    expect(connection.getState().status).toBe('connected');
    expect(sockets).toHaveLength(2);
    for (let seq = 23; seq <= 31; seq++) sockets[1].receive(tempoChanged(seq, 60 + seq));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ tempo: 91 }));
    expect(connection.getMessageOrderingStats().lastServerSeq).toBe(31);
    expect(connection.getState().status).toBe('connected');
  });
});
