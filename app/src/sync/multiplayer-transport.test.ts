// @vitest-environment jsdom
/**
 * Fault-injection tests around the real multiplayer client.
 *
 * The transport is controllable, but queueing, sequencing, recovery, dispatch,
 * and reconnection all run through MultiplayerConnection itself. These replace
 * the former chaos tests, which only sent messages between two fake sockets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import traces from '../../../specs/formal/app-traces.json';
import { MultiplayerConnection, type WebSocketFactory } from './multiplayer';
import type { GridAction } from '../types';
import {
  STATE_HASH_V2_CAPABILITY,
  SYNC_CAPABILITIES,
  TRACK_ENVELOPE_CAPABILITY,
  TRACK_ENVELOPE_V2_CAPABILITY,
} from '../shared/message-types';

import { ControlledWebSocket, snapshot } from '../test/ControlledWebSocket';

describe('MultiplayerConnection with transport faults', () => {
  let sockets: ControlledWebSocket[];
  let connection: MultiplayerConnection;
  let dispatch: ReturnType<typeof vi.fn<(action: GridAction) => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    window.history.replaceState({}, '', '/s/00000000-0000-0000-0000-000000000001');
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

  it('keeps only the winning socket after overlapping dials and stale callbacks', () => {
    const open = () => connection.isConnected() ? Number(connection.getState().playerId) : 0;
    const trace: unknown[] = [{ state: { open: open() } }];
    connection.connect('first', dispatch);
    trace.push({ action: 'Dial', state: { serial: sockets.length, open: open() } });
    const oldOpen = sockets[0].onopen!;
    const oldClose = sockets[0].onclose!;
    connection.connect('second', dispatch);
    trace.push({ action: 'Dial', state: { serial: sockets.length, open: open() } });
    sockets[1].open();
    sockets[1].receive({ ...snapshot(), playerId: '2' });
    trace.push({ action: 'Ready', params: [2], state: { open: open() } });
    const sent = sockets[1].sent.length;
    oldOpen(new Event('open'));
    trace.push({ action: 'Ready', params: [1], state: { open: open() } });
    expect(sockets[1].sent).toHaveLength(sent);
    oldClose(new CloseEvent('close', { code: 1006 }));
    trace.push({ action: 'Close', params: [1], state: { open: open() } });
    expect(trace).toEqual(traces.Transport);
  });

  it('overlays the pending toggle once on each grant and preserves its identity across a cut', async () => {
    const status = () => connection.isConnected() ? 'open' :
      sockets.at(-1)?.readyState === WebSocket.CONNECTING ? 'opening' : 'offline';
    const trace: unknown[] = [{ state: { connection: status() } }];
    function grant(socket: ControlledWebSocket) {
      socket.open();
      const base = snapshot();
      socket.receive({ ...base, resolvedEditIds: [], state: {
        ...base.state, tracks: [{
          id: 't', name: 'Kick', sampleId: 'kick', volume: 1, muted: false,
          steps: Array(16).fill(false), parameterLocks: Array(16).fill(null),
        }],
      } });
      const action = dispatch.mock.lastCall?.[0];
      const visible = Number(action?.type === 'LOAD_STATE' && action.tracks[0].steps[0]);
      trace.push({ action: 'Snapshot', state: { visible, connection: status() } });
      const toggles = socket.sent.map(raw => JSON.parse(raw)).filter(msg => msg.type === 'toggle_step');
      expect(toggles).toHaveLength(1);
      trace.push({ action: 'Send', state: { edit: toggles[0].editId ? 'pending' : 'untracked' } });
      return toggles[0];
    }
    connection.connect('room', dispatch);
    trace.push({ action: 'Dial', state: { connection: status() } });
    connection.send({ type: 'toggle_step', trackId: 't', step: 0 });
    trace.push({ action: 'Toggle', state: { edit: connection.getQueueSize() === 1 ? 'queued' : 'none' } });
    const first = grant(sockets[0]);
    sockets[0].drop();
    trace.push({ action: 'Cut', state: { connection: status() } });
    await vi.advanceTimersByTimeAsync(1000);
    trace.push({ action: 'Dial', state: { connection: status() } });
    expect(grant(sockets[1])).toEqual(first);
    expect(trace).toEqual(traces.RoomHandoff);
  });

  it('orders local and remote session names by the server decision', () => {
    connection.connect('room', dispatch);
    const socket = sockets[0];
    socket.open();
    socket.receive(snapshot());
    connection.send({ type: 'set_session_name', name: 'mine' });
    socket.receive({ type: 'session_name_changed', name: 'peer', playerId: 'player-b', seq: 1 });
    socket.receive({ type: 'session_name_changed', name: 'mine', playerId: 'player-a', seq: 2 });
    expect(connection.getState().sessionName).toBe('mine');
  });

  it('restores my volume when another client was ordered first', () => {
    connection.connect('room', dispatch);
    const socket = sockets[0];
    socket.open();
    socket.receive(snapshot());
    connection.send({ type: 'set_track_volume', trackId: 't', volume: 0.7 });
    socket.receive({ type: 'track_volume_set', trackId: 't', volume: 0.2, playerId: 'player-b', seq: 1 });
    socket.receive({ type: 'track_volume_set', trackId: 't', volume: 0.7, playerId: 'player-a', seq: 2 });
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'SET_TRACK_VOLUME', trackId: 't', volume: 0.7, isRemote: true,
    });
  });

  it('excludes expired offline edits from both the snapshot and its replay', () => {
    connection.connect('room', dispatch);
    const socket = sockets[0];
    connection.send({ type: 'set_tempo', tempo: 144 });
    vi.setSystemTime(Date.now() + 30_001);
    socket.open();
    socket.receive({ ...snapshot(120), resolvedEditIds: [] });
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'LOAD_STATE', tempo: 120 }));
    expect(socket.sent.map(body => JSON.parse(body).type)).not.toContain('set_tempo');
    expect(connection.getQueueSize()).toBe(0);
  });

  it('queues an edit while connecting and replays it only after the authoritative snapshot', () => {
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    expect(new URL(sockets[0].url).searchParams.get('capabilities'))
      .toBe(SYNC_CAPABILITIES.join(','));
    connection.send({ type: 'set_tempo', tempo: 132 });

    expect(sockets).toHaveLength(1);
    expect(sockets[0].sent).toEqual([]);
    expect(connection.getQueueSize()).toBe(1);

    sockets[0].open();
    expect(sockets[0].sent.map((raw) => JSON.parse(raw))).not.toContainEqual(
      expect.objectContaining({ type: 'set_tempo' }),
    );

    sockets[0].receive(snapshot());

    expect(connection.getState().status).toBe('connected');
    expect(connection.supportsCapability(TRACK_ENVELOPE_CAPABILITY)).toBe(false);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'LOAD_STATE',
      tempo: 120,
      isRemote: true,
    }));
    expect(sockets[0].sent.map((raw) => JSON.parse(raw))).toContainEqual(
      expect.objectContaining({ type: 'set_tempo', tempo: 132, seq: 1 }),
    );
    expect(connection.getQueueSize()).toBe(0);
  });

  it('keeps the connection alive when a future server sends an unknown message', () => {
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot());

    expect(() => sockets[0].receive({ type: 'future_server_feature', value: 1 }))
      .not.toThrow();
    expect(connection.getState().status).toBe('connected');
  });

  it('applies v2 acknowledgements and reconciles a structured rejection', () => {
    const showToast = vi.fn();
    const rejected = vi.fn();
    window.addEventListener('show-toast', showToast);
    window.addEventListener('keyboardia-envelope-mutation-rejected', rejected);
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot());

    sockets[0].receive({
      type: 'track_envelope_v2_set',
      trackId: 'track-1',
      envelope: {
        model: 'ar',
        attack: { value: .02, unit: 'seconds' },
        release: { value: 2, unit: 'steps' },
      },
      operationId: 'operation-1',
      playerId: 'player-a',
      seq: 1,
      clientSeq: 1,
    });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'SET_TRACK_ENVELOPE_V2',
      trackId: 'track-1',
      operationId: 'operation-1',
      isRemote: true,
    }));

    sockets[0].receive({
      type: 'mutation_rejected',
      operationId: 'operation-2',
      code: 'INVALID_ENVELOPE',
      message: 'Invalid envelope',
      trackId: 'track-1',
      authoritativeTrack: {
        id: 'track-1',
        name: 'Kick',
        sampleId: 'kick',
        steps: Array(16).fill(false),
        parameterLocks: Array(16).fill(null),
        volume: 1,
        muted: false,
        transpose: 0,
      },
      clientSeq: 2,
    });
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'REPLACE_TRACK_AUTHORITATIVE',
      track: expect.objectContaining({ id: 'track-1', name: 'Kick' }),
      isRemote: true,
    }));
    expect(showToast).toHaveBeenCalledOnce();
    expect((showToast.mock.calls[0][0] as CustomEvent).detail).toEqual({
      message: 'Invalid envelope',
      type: 'error',
    });
    expect((rejected.mock.calls[0][0] as CustomEvent).detail).toEqual({ operationId: 'operation-2' });
    window.removeEventListener('show-toast', showToast);
    window.removeEventListener('keyboardia-envelope-mutation-rejected', rejected);
  });

  it('announces an authoritative lossy unit conversion', () => {
    const showToast = vi.fn();
    window.addEventListener('show-toast', showToast);
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot());

    sockets[0].receive({
      type: 'track_envelope_units_v2_converted',
      trackId: 'track-1',
      envelope: {
        model: 'ar',
        attack: { value: 4, unit: 'seconds' },
        release: { value: 8, unit: 'seconds' },
      },
      clampedStages: ['attack', 'release'],
      operationId: 'operation-clamped',
      playerId: 'player-a',
      seq: 1,
      clientSeq: 1,
    });

    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'SET_TRACK_ENVELOPE_V2',
      operationId: 'operation-clamped',
      isRemote: true,
    }));
    expect((showToast.mock.calls[0][0] as CustomEvent).detail).toEqual({
      message: 'Envelope conversion reached the limit for attack, release.',
      type: 'warning',
    });
    window.removeEventListener('show-toast', showToast);
  });

  it('projects hashes to the pre-envelope-v2 shape when connected to an older server', () => {
    const hashState = {
      tracks: [{
        id: 'track-1', name: 'Kick', sampleId: 'kick', steps: [true],
        parameterLocks: [{ attackDuration: { value: 2, unit: 'steps' as const } }],
        volume: 1, muted: false, transpose: 0,
        envelopeV2: {
          model: 'ar' as const,
          attack: { value: .02, unit: 'seconds' as const },
          release: { value: 2, unit: 'steps' as const },
        },
        samplePlaybackMode: 'loop' as const,
      }],
      tempo: 120,
      swing: 0,
    };
    connection.connect(
      '00000000-0000-0000-0000-000000000001',
      dispatch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => hashState,
    );
    sockets[0].open();
    sockets[0].receive(snapshot(120, [STATE_HASH_V2_CAPABILITY, TRACK_ENVELOPE_CAPABILITY]));
    vi.advanceTimersByTime(30_000);

    const hashMessage = sockets[0].sent
      .map(raw => JSON.parse(raw) as { type: string; hash?: string })
      .find(message => message.type === 'state_hash');
    expect(hashMessage?.hash).toBeDefined();

    // A v2-capable snapshot changes the projected shape and therefore the hash.
    sockets[0].receive(snapshot(120, [...SYNC_CAPABILITIES]));
    vi.advanceTimersByTime(30_000);
    const hashes = sockets[0].sent
      .map(raw => JSON.parse(raw) as { type: string; hash?: string })
      .filter(message => message.type === 'state_hash')
      .map(message => message.hash);
    expect(hashes.at(-1)).not.toBe(hashes[0]);
  });

  it('negotiates effects and loop-region coverage in the state hash', () => {
    const sharedState = {
      tracks: [],
      tempo: 120,
      swing: 0,
      effects: {
        bypass: false,
        reverb: { decay: 2, wet: 0.4 },
        delay: { time: '8n', feedback: 0.3, wet: 0 },
        chorus: { frequency: 1.5, depth: 0.5, wet: 0 },
        distortion: { amount: 0.4, wet: 0 },
      },
      scale: { root: 'D', scaleId: 'major', locked: true },
      loopRegion: { start: 2, end: 6 },
    };
    connection.connect(
      '00000000-0000-0000-0000-000000000001',
      dispatch,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => sharedState,
    );
    sockets[0].open();

    // The older server receives its legacy shape during a rolling deploy.
    sockets[0].receive(snapshot(120, [TRACK_ENVELOPE_V2_CAPABILITY]));
    vi.advanceTimersByTime(30_000);

    // Once both peers advertise state-hash-v2, shared session fields enter the hash.
    sockets[0].receive(snapshot(120, [...SYNC_CAPABILITIES]));
    vi.advanceTimersByTime(30_000);
    const hashes = sockets[0].sent
      .map(raw => JSON.parse(raw) as { type: string; hash?: string })
      .filter(message => message.type === 'state_hash')
      .map(message => message.hash);

    expect(hashes).toHaveLength(2);
    expect(hashes[1]).not.toBe(hashes[0]);
  });

  it('reconnects the real client after a dropped socket and applies the new snapshot', async () => {
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot(120));
    expect(connection.getState().status).toBe('connected');

    sockets[0].drop();
    expect(connection.getState()).toMatchObject({
      status: 'connecting',
      reconnectAttempts: 1,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(sockets).toHaveLength(2);

    sockets[1].open();
    sockets[1].receive(snapshot(144));

    expect(connection.getState().status).toBe('connected');
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'LOAD_STATE',
      tempo: 144,
      isRemote: true,
    }));
  });

  it('requests a production snapshot when delivered messages reveal a large gap', async () => {
    connection.connect('00000000-0000-0000-0000-000000000001', dispatch);
    sockets[0].open();
    sockets[0].receive(snapshot());

    sockets[0].receive({
      type: 'tempo_changed',
      tempo: 121,
      playerId: 'player-b',
      seq: 1,
    });
    sockets[0].receive({
      type: 'tempo_changed',
      tempo: 125,
      playerId: 'player-b',
      seq: 5,
    });

    expect(connection.getSyncMetrics()).toMatchObject({
      lastServerSeq: 5,
      totalMissedMessages: 3,
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(sockets[0].sent.map((raw) => JSON.parse(raw))).toContainEqual(
      expect.objectContaining({ type: 'request_snapshot', ack: 5 }),
    );
  });
  it('survives a single missing echo and retires only edits proven by the grant', () => {
    connection.connect('room', dispatch);
    const socket = sockets[0];
    socket.open();
    socket.receive({ ...snapshot(), resolvedEditIds: [] });
    connection.send({ type: 'set_tempo', tempo: 138 });
    const first = JSON.parse(socket.sent.at(-1)!);
    connection.send({ type: 'set_swing', swing: 30 });
    socket.receive({ type: 'tempo_changed', tempo: 145, playerId: 'peer', seq: 2, clientSeq: 1 });
    expect(socket.sent.map((m) => JSON.parse(m).type)).toContain('request_snapshot');
    socket.receive({ ...snapshot(145), serverSeq: 2, resolvedEditIds: [first.editId] });
    expect(dispatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'LOAD_STATE', tempo: 145, swing: 30 }),
    );
    expect(first.editId).toMatch(/^G[0-9a-f]{24}\.1$/);
  });

  it('ignores callbacks captured by the old socket after the editor switches rooms', () => {
    connection.connect('room', dispatch);
    sockets[0].open();
    const old = sockets[0].onmessage!;
    connection.disconnect();
    connection.connect('other', dispatch);
    sockets[1].open();
    sockets[1].receive(snapshot(135));
    old(new MessageEvent('message', { data: JSON.stringify(snapshot(90)) }));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ tempo: 135 }));
  });

  it('replays unconfirmed commands only on a new connection and reannounces playback once', async () => {
    connection.connect('room', dispatch);
    sockets[0].open();
    sockets[0].receive({ ...snapshot(), resolvedEditIds: [] });
    connection.send({ type: 'set_tempo', tempo: 128 });
    const first = JSON.parse(sockets[0].sent.at(-1)!);
    connection.send({ type: 'play' });
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(3000);
    sockets[1].open();
    sockets[1].receive({ ...snapshot(), resolvedEditIds: [] });
    sockets[1].receive({ ...snapshot(), resolvedEditIds: [] });
    const messages = sockets[1].sent.map((m) => JSON.parse(m));
    expect(messages.filter((m) => m.type === 'set_tempo')).toEqual([first]);
    expect(messages.filter((m) => m.type === 'play')).toHaveLength(1);
  });
});
