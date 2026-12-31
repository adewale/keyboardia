import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import traces from '../../../specs/formal/app-traces.json';
import type { GridState } from '../types';
import type { Session } from '../shared/state';
import {
  flushPendingSessionSave,
  loadSession,
  saveSession,
  saveSessionNow,
  sessionToGridState,
} from './session';

const sessionA = '11111111-1111-4111-8111-111111111111';
const sessionB = '22222222-2222-4222-8222-222222222222';

function state(tempo: number): GridState {
  return {
    tracks: [],
    tempo,
    swing: 7,
    effects: {
      bypass: false,
      reverb: { decay: 2.4, wet: 0.2 },
      delay: { time: '8n', feedback: 0.3, wet: 0.1 },
      chorus: { frequency: 1.5, depth: 0.5, wet: 0.25 },
      distortion: { amount: 0.4, wet: 0.05 },
    },
    scale: { root: 'D', scaleId: 'natural-minor', locked: true },
    loopRegion: { start: 4, end: 12 },
    isPlaying: false,
    currentStep: -1,
  };
}

async function selectSession(id: string): Promise<void> {
  const fixture: Session = {
    id,
    name: 'Persistence fixture',
    createdAt: 1,
    updatedAt: 1,
    lastAccessedAt: 1,
    remixedFrom: null,
    remixedFromName: null,
    remixCount: 0,
    immutable: false,
    state: { tracks: [], tempo: 120, swing: 0, version: 1 },
  };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(fixture));
  await loadSession(id);
  vi.mocked(fetch).mockClear();
}

describe('session persistence destinations and complete state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', { status: 200 })));
  });

  afterEach(async () => {
    await flushPendingSessionSave();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends the newest pending grid after an earlier flush failed', async () => {
    await selectSession(sessionA);
    let stored = 0;
    let reply!: (response: Response) => void;
    const inflight = () => {
      const body = vi.mocked(fetch).mock.lastCall?.[1]?.body;
      return body ? JSON.parse(String(body)).state.tempo - 100 : 0;
    };
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(resolve => {
      reply = response => {
        if (response.ok) stored = inflight();
        resolve(response);
      };
    }));
    const trace: unknown[] = [{ state: { stored, inflight: inflight() } }];
    function edit(tempo: number) {
      const next = state(tempo);
      saveSession(next);
      trace.push({ action: 'Edit', state: { latest: next.tempo - 100, inflight: inflight() } });
    }
    edit(101);
    const first = flushPendingSessionSave(sessionA);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    trace.push({ action: 'Flush', state: { inflight: inflight() } });
    edit(102);
    reply(new Response(null, { status: 409 }));
    trace.push({ action: 'Reply', params: [await first], state: { stored } });
    const second = flushPendingSessionSave(sessionA);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    trace.push({ action: 'Flush', state: { inflight: inflight() } });
    reply(Response.json({ serverSeq: 1 }));
    trace.push({ action: 'Reply', params: [await second], state: { stored } });
    expect(trace).toEqual(traces.SessionQueue);
  });

  it('captures the destination when a debounced save is scheduled', async () => {
    await selectSession(sessionA);
    saveSession(state(101));

    await selectSession(sessionB);
    await vi.advanceTimersByTimeAsync(5000);

    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`/api/sessions/${sessionA}`);
  });

  it('flushes the captured pending save before a session transition', async () => {
    await selectSession(sessionA);
    saveSession(state(102));
    await selectSession(sessionB);

    await flushPendingSessionSave();

    expect(fetch).toHaveBeenCalledOnce();
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(`/api/sessions/${sessionA}`);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains an edit scheduled while a flush is awaiting the network', async () => {
    const responses: Array<(response: Response) => void> = [];
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(resolve => responses.push(resolve)));
    await selectSession(sessionA);

    saveSession(state(100));
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledOnce();

    const flushing = flushPendingSessionSave();
    saveSession(state(200));
    responses[0](new Response('{}', { status: 200 }));
    await expect(flushing).resolves.toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const secondBody = JSON.parse(String((vi.mocked(fetch).mock.calls[1][1] as RequestInit).body));
    expect(secondBody.state.tempo).toBe(200);
    responses[1](new Response('{}', { status: 200 }));
    await flushPendingSessionSave();
  });

  it('serializes saves so an older request cannot overwrite newer state', async () => {
    const responses: Array<(response: Response) => void> = [];
    vi.mocked(fetch).mockImplementation(() => new Promise<Response>(resolve => responses.push(resolve)));
    await selectSession(sessionA);

    saveSession(state(101));
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledOnce();

    const newerSave = saveSessionNow(sessionA, state(102));
    expect(fetch).toHaveBeenCalledOnce();

    responses[0](new Response('{}', { status: 200 }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    responses[1](new Response('{}', { status: 200 }));
    await expect(newerSave).resolves.toBe(true);

    const savedTempos = vi.mocked(fetch).mock.calls.map(([, init]) =>
      JSON.parse(String((init as RequestInit).body)).state.tempo,
    );
    expect(savedTempos).toEqual([101, 102]);
  });

  it('persists effects and scale in the REST session state', async () => {
    await selectSession(sessionA);
    const completeState = state(103);
    saveSession(completeState);

    await flushPendingSessionSave();

    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.state).toMatchObject({
      tempo: 103,
      swing: 7,
      effects: completeState.effects,
      scale: completeState.scale,
      loopRegion: completeState.loopRegion,
      version: 1,
    });
  });

  it('serializes an explicit null loop region so REST can clear an old loop', async () => {
    await selectSession(sessionA);
    saveSession({ ...state(103), loopRegion: null });

    await flushPendingSessionSave();

    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    const body = JSON.parse(String(init.body));
    expect(body.state).toHaveProperty('loopRegion', null);
  });

  it('replays effects and scale from a loaded session', () => {
    const completeState = state(104);
    const session: Session = {
      id: sessionA,
      name: 'Complete',
      createdAt: 1,
      updatedAt: 1,
      lastAccessedAt: 1,
      remixedFrom: null,
      remixedFromName: null,
      remixCount: 0,
      immutable: false,
      state: {
        tracks: [],
        tempo: completeState.tempo,
        swing: completeState.swing,
        effects: completeState.effects,
        scale: completeState.scale,
        loopRegion: completeState.loopRegion,
        version: 1,
      },
    };

    expect(sessionToGridState(session)).toMatchObject({
      effects: completeState.effects,
      scale: completeState.scale,
      loopRegion: completeState.loopRegion,
    });
  });
});

describe('versioned HTTP editing', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the revision committed by a conditional title change on the next edit', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ id: sessionA, serverSeq: 4, state: state(120) }))
      .mockResolvedValueOnce(Response.json({ serverSeq: 5 }))
      .mockResolvedValueOnce(Response.json({ serverSeq: 6 }));
    await loadSession(sessionA);
    const { updateSessionNameViaApi } = await import('./session');
    await updateSessionNameViaApi(sessionA, 'New');
    expect(await saveSessionNow(sessionA, state(133))).toBe(true);
    const bodies = vi
      .mocked(fetch)
      .mock.calls.slice(1)
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies.map((b) => b.baseSeq)).toEqual([4, 5]);
    expect(bodies[0].editId).toMatch(/^N[0-9a-f]{24}\.1$/);
  });

  it('holds an older capture at its own base even after an intervening snapshot', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(Response.json({ id: sessionB, serverSeq: 2, state: state(120) }))
      .mockResolvedValueOnce(Response.json({ serverSeq: 4 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ serverSeq: 5 }));
    await loadSession(sessionB);
    saveSession(state(127));
    const { observeRoomRevision } = await import('./session');
    observeRoomRevision(sessionB, 4, true);
    expect(await flushPendingSessionSave(sessionB)).toBe(false);
    expect(await saveSessionNow(sessionB, state(145))).toBe(true);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.slice(1)
        .map(([, init]) => JSON.parse(String(init?.body)).baseSeq),
    ).toEqual([2, 4]);
  });

  it('does not let an acknowledged rename mask a failed grid save during flush', async () => {
    const { updateSessionNameViaApi } = await import('./session');
    await selectSession(sessionA);
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({}));
    const grid = saveSessionNow(sessionA, state(141));
    const name = updateSessionNameViaApi(sessionA, 'New');
    const flush = flushPendingSessionSave(sessionA);
    await expect(grid).resolves.toBe(false);
    await expect(name).resolves.toBe(true);
    await expect(flush).resolves.toBe(false);
    await expect(flushPendingSessionSave(sessionA)).resolves.toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('ignores a delayed creation when the user already selected another session', async () => {
    const { createSession, getCurrentSessionId } = await import('./session');
    let finish!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise((r) => {
        finish = r;
      }),
    );
    const old = createSession();
    await selectSession(sessionB);
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: sessionA, state: state(90) }));
    finish(Response.json({ id: sessionA }));
    await expect(old).rejects.toThrow(/superseded/);
    expect(getCurrentSessionId()).toBe(sessionB);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not give an old GET ownership after the next load finishes', async () => {
    let finish!: (response: Response) => void;
    vi.mocked(fetch)
      .mockReturnValueOnce(
        new Promise((r) => {
          finish = r;
        }),
      )
      .mockResolvedValueOnce(Response.json({ id: sessionB, state: state(140) }));
    const old = loadSession(sessionA);
    await loadSession(sessionB);
    finish(Response.json({ id: sessionA, state: state(110) }));
    const { getCurrentSessionId } = await import('./session');
    await expect(old).resolves.toBeNull();
    expect(getCurrentSessionId()).toBe(sessionB);
  });
});
