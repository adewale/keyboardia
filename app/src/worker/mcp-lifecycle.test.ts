import { describe, expect, it } from 'vitest';
import { parseMidi } from 'midi-file';
import { exportToMidi } from '../audio/midiExport';
import type { Session, SessionTrack } from '../shared/state';
import { createDefaultTrack } from '../shared/state-mutations';
import { createInitialSessionState } from '../shared/session-defaults';
import { sessionTracksToTracks } from '../types';
import { McpSessionEditError } from './mcp-edits';
import {
  describeUnsupportedMidiFeatures,
  exportSessionToMidi,
  sessionRef,
  sessionUrl,
  toBase64,
} from './mcp-lifecycle';

const SESSION_ID = '00000000-0000-4000-8000-000000000001';

function track(
  id: string,
  sampleId: string,
  activeSteps: number[],
  overrides: Partial<SessionTrack> = {}
): SessionTrack {
  const base = createDefaultTrack(id, sampleId, id);
  const steps = [...base.steps];
  for (const step of activeSteps) steps[step] = true;
  return { ...base, steps, ...overrides };
}

function session(tracks: SessionTrack[], overrides: Partial<Session> = {}): Session {
  return {
    id: SESSION_ID,
    name: 'MCP test',
    createdAt: 1,
    updatedAt: 1,
    lastAccessedAt: 1,
    remixedFrom: null,
    remixedFromName: null,
    remixCount: 0,
    immutable: false,
    state: createInitialSessionState({ tracks }),
    ...overrides,
  };
}

describe('sessionUrl', () => {
  it('builds the canonical session link', () => {
    expect(sessionUrl('https://keyboardia.dev', SESSION_ID))
      .toBe(`https://keyboardia.dev/s/${SESSION_ID}`);
  });

  it('does not double the separator when the origin has a trailing slash', () => {
    expect(sessionUrl('https://keyboardia.dev/', SESSION_ID))
      .toBe(`https://keyboardia.dev/s/${SESSION_ID}`);
  });
});

describe('sessionRef', () => {
  it('carries the handle, link, and lineage an agent needs to report back', () => {
    expect(sessionRef('https://keyboardia.dev', session([], { remixedFrom: 'source-id' }))).toEqual({
      session_id: SESSION_ID,
      url: `https://keyboardia.dev/s/${SESSION_ID}`,
      immutable: false,
      name: 'MCP test',
      remixed_from: 'source-id',
    });
  });
});

describe('toBase64', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = new Uint8Array(1024).map((_, index) => index % 256);

    expect(new Uint8Array(Buffer.from(toBase64(bytes), 'base64'))).toEqual(bytes);
  });

  it('handles an empty buffer', () => {
    expect(toBase64(new Uint8Array(0))).toBe('');
  });
});

describe('exportSessionToMidi', () => {
  it('produces the same bytes as the browser export for the same music', () => {
    const source = session([
      track('kick', 'kick', [0, 4, 8, 12]),
      track('sax', 'sampled:alto-sax', [1], { volume: 0.5, pan: 1, gate: 25, swing: 50 }),
      track('outside', 'sampled:harp', [0]),
    ]);
    source.state.loopRegion = { start: 1, end: 4 };

    const exported = exportSessionToMidi(source);
    const browser = exportToMidi(
      {
        tracks: sessionTracksToTracks(source.state.tracks),
        tempo: source.state.tempo,
        swing: source.state.swing,
        loopRegion: source.state.loopRegion,
      },
      { sessionName: source.name }
    );

    expect(Buffer.from(exported.data, 'base64')).toEqual(Buffer.from(browser._midiData));
    expect(exported.exported_track_ids).toEqual(['kick', 'sax']);
    expect(exported.omitted_tracks).toMatchObject([{ track_id: 'outside', reason: 'empty' }]);
    const sax = parseMidi(Buffer.from(exported.data, 'base64')).tracks[2];
    expect(sax.filter(e => 'channel' in e)).toMatchObject([
      { type: 'programChange', channel: 0, programNumber: 65 },
      { type: 'controller', value: 64 },
      { type: 'controller', value: 127 },
      { type: 'noteOn', channel: 0, deltaTime: 8 },
      { type: 'noteOff', channel: 0, deltaTime: 8 },
    ]);
    expect(exported.filename).toBe(browser.filename);
    expect(exported.byte_length).toBe(browser._midiData.byteLength);
  });

  it('omits a silent attack across a track boundary in both exports', () => {
    const flute = track('flute', 'sampled:flute', [0, 1, 3], { stepCount: 4 });
    flute.parameterLocks[3] = { volume: 0 };
    flute.parameterLocks[0] = { tie: true };
    const source = session([flute, track('kick', 'kick', [4])]);
    source.state.loopRegion = { start: 3, end: 4 };

    const exported = exportSessionToMidi(source);
    const browser = exportToMidi({ ...source.state, tracks: sessionTracksToTracks(source.state.tracks) });
    const bytes = Buffer.from(exported.data, 'base64');
    expect(bytes).toEqual(Buffer.from(browser._midiData));
    expect(parseMidi(bytes).tracks.flat().filter(e => e.type === 'noteOn'))
      .toMatchObject([{ channel: 9, noteNumber: 36, deltaTime: 32 }]);
    expect(exported.omitted_tracks).toMatchObject([{ track_id: 'flute', reason: 'empty' }]);
    expect(exported.exported_track_ids).toEqual(['kick']);
  });

  it('rejects a session with only a zero-volume attack and ties', () => {
    const flute = track('flute', 'sampled:flute', [0, 1]);
    flute.parameterLocks[0] = { volume: 0 };
    flute.parameterLocks[1] = { tie: true };
    expect(() => exportSessionToMidi(session([flute])))
      .toThrow(expect.objectContaining({ code: 'NOTHING_TO_EXPORT' }));
  });

  it('returns a Standard MIDI File header', () => {
    const exported = exportSessionToMidi(session([track('kick', 'kick', [0])]));

    expect(Buffer.from(exported.data, 'base64').subarray(0, 4).toString('ascii')).toBe('MThd');
  });

  it('refuses a session with nothing audible instead of returning an empty file', () => {
    expect(() => exportSessionToMidi(session([]))).toThrow(McpSessionEditError);
    expect(() => exportSessionToMidi(session([track('kick', 'kick', [])])))
      .toThrow(/no audible notes/);
  });

  it('reports the single-port limit when sixteen voices cannot share a channel', () => {
    const source = session(Array.from({ length: 16 }, (_, i) => track(String(i), 'sampled:flute', [0])));
    expect(() => exportSessionToMidi(source)).toThrow(expect.objectContaining({ code: 'MIDI_CHANNEL_LIMIT' }));
  });

  it('reports muted and empty tracks as omitted', () => {
    const exported = exportSessionToMidi(session([
      track('kick', 'kick', [0, 4]),
      track('snare', 'snare', [4], { muted: true }),
      track('hats', 'hihat', []),
    ]));

    expect(exported.exported_track_ids).toEqual(['kick']);
    expect(exported.omitted_tracks).toEqual([
      { track_id: 'snare', name: 'snare', reason: 'muted' },
      { track_id: 'hats', name: 'hats', reason: 'empty' },
    ]);
  });

  it('follows the scheduler rule that solo wins over mute', () => {
    const exported = exportSessionToMidi(session([
      track('kick', 'kick', [0], { soloed: true }),
      // Unmuted, but silenced by the other track's solo.
      track('snare', 'snare', [4]),
    ]));

    expect(exported.exported_track_ids).toEqual(['kick']);
    expect(exported.omitted_tracks).toEqual([
      { track_id: 'snare', name: 'snare', reason: 'not_soloed' },
    ]);
  });

  it('carries the session tempo and swing', () => {
    const source = session([track('kick', 'kick', [0])]);
    source.state.tempo = 124;
    source.state.swing = 30;

    const exported = exportSessionToMidi(source);

    expect(exported.tempo).toBe(124);
    expect(exported.swing).toBe(30);
  });
});

describe('describeUnsupportedMidiFeatures', () => {
  function features(source: Session): Record<string, string[] | undefined> {
    return Object.fromEntries(
      describeUnsupportedMidiFeatures(source, source.state.tracks)
        .map(({ feature, track_ids }) => [feature, track_ids])
    );
  }

  it('reports the persisted new-session room that MIDI cannot carry', () => {
    expect(describeUnsupportedMidiFeatures(
      session([track('kick', 'kick', [0])]),
      [track('kick', 'kick', [0])]
    )).toContainEqual(expect.objectContaining({ feature: 'effects' }));
  });

  it('finds nothing to report for a legacy effects-absent compatible session', () => {
    const source = session([track('kick', 'kick', [0])]);
    delete source.state.effects;

    expect(describeUnsupportedMidiFeatures(source, source.state.tracks)).toEqual([]);
  });

  it('limits mix warnings to drum tracks with incompatible controls', () => {
    const reported = features(session([
      track('kick', 'kick', [0], { swing: 40, volume: 0.4 }),
      track('snare', 'snare', [0], { pan: 0.5 }),
      track('keys', 'sampled:piano', [0], { pan: 0.3, volume: 0.8 }),
    ]));
    expect(reported.per_track_swing).toBeUndefined();
    expect(reported.track_volume).toEqual(['kick', 'snare']);
    expect(reported.track_pan).toEqual(['kick', 'snare']);
  });

  it('reports all recording IDs written as a placeholder note', () => {
    expect(features(session(['mic:abc', 'recording-123', 'slice-123-1'].map(id => track(id, id, [0])))))
      .toMatchObject({ custom_recordings: ['mic:abc', 'recording-123', 'slice-123-1'] });
  });

  it('separates unknown programs from approximate patches and authored envelopes', () => {
    const reported = features(session([
      track('saw', 'advanced:supersaw', [0]),
      track('keys', 'tone:fm-epiano', [0], { parameterLocks: [{ attack: 0.1 }] }),
      track('unknown', 'future:unmapped', [0]),
      track('piano', 'sampled:piano', [0]),
    ]));
    expect(reported.instrument_program).toEqual(['unknown']);
    expect(reported.instrument_timbre).toEqual(['saw', 'keys', 'unknown', 'piano']);
    expect(reported.envelope).toEqual(['keys']);
  });

  it('does not treat a drum track as an unmapped instrument', () => {
    expect(features(session([track('kick', 'kick', [0])])).instrument_program).toBeUndefined();
  });

  it('reports effects and the one-pass limit for an explicit loop', () => {
    const source = session([track('kick', 'kick', [0])]);
    source.state.effects = { reverb: 0.3 } as never;
    source.state.loopRegion = { start: 0, end: 8 };

    const reported = describeUnsupportedMidiFeatures(source, source.state.tracks)
      .map(({ feature }) => feature);

    expect(reported).toContain('effects');
    expect(reported).toContain('loop_repetition');
    expect(reported).not.toContain('loop_region');
  });
});
