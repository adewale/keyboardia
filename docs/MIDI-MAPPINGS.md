# MIDI export instrument mappings

Browser and MCP exports use the same [General MIDI assignments](../app/src/shared/midi-core.ts). Each audible part has its own editing lane. The sound depends on the receiving instrument or SoundFont.

## Drums on channel 10

| MIDI note | General MIDI drum | Keyboardia sample IDs |
|---|---|---|
| 36 | Bass Drum 1 | `kick`, `sampled:808-kick`, `sampled:acoustic-kick`, `tone:membrane-kick` |
| 37 | Side Stick | `rim` |
| 38 | Acoustic Snare | `snare`, `sampled:808-snare`, `sampled:acoustic-snare` |
| 39 | Hand Clap | `clap`, `sampled:808-clap` |
| 40 | Electric Snare | `sampled:brushes-snare` |
| 42 | Closed Hi-Hat | `hihat`, `sampled:808-hihat-closed`, `sampled:acoustic-hihat-closed`, `tone:metal-hihat` |
| 45 | Low Tom | `tom`, `tone:membrane-tom` |
| 46 | Open Hi-Hat | `openhat`, `sampled:808-hihat-open`, `sampled:acoustic-hihat-open` |
| 49 | Crash Cymbal 1 | `sampled:acoustic-crash`, `tone:metal-cymbal` |
| 51 | Ride Cymbal 1 | `sampled:acoustic-ride` |
| 54 | Tambourine | `tambourine` |
| 56 | Cowbell | `cowbell` |
| 63 | Open Hi Conga | `conga` |
| 69 | Cabasa | `cabasa` |
| 70 | Maracas | `shaker` |
| 75 | Claves | `clave` |
| 76 | Hi Wood Block | `woodblock` |

Microphone recordings and slices use placeholder key 60 on channel 10.
Replace the placeholder with the original recording in your DAW.

## Pitched instruments on channels 1–9 and 11–16

Program numbers here start at 1. A DAW that starts at 0 displays one less.

| GM program | General MIDI patch | Keyboardia sample IDs |
|---|---|---|
| 1 | Acoustic Grand Piano | `sampled:piano` |
| 5 | Electric Piano 1 | `synth:rhodes`, `synth:wurlitzer`, `tone:fm-epiano` |
| 6 | Electric Piano 2 | `synth:epiano` |
| 8 | Clavinet | `synth:clavinet` |
| 12 | Vibraphone | `sampled:vibraphone`, `synth:vibes` |
| 13 | Marimba | `sampled:marimba` |
| 15 | Tubular Bells | `synth:bell`, `tone:fm-bell`, `tone:am-bell` |
| 17 | Drawbar Organ | `sampled:hammond-organ`, `synth:organ` |
| 18 | Percussive Organ | `synth:organphase` |
| 25 | Acoustic Guitar (nylon) | `tone:pluck-string` |
| 26 | Acoustic Guitar (steel) | `sampled:acoustic-guitar`, `synth:jangle` |
| 27 | Electric Guitar (clean) | `sampled:clean-guitar` |
| 33 | Acoustic Bass | `sampled:finger-bass` |
| 37 | Slap Bass 1 | `sampled:slap-bass`, `synth:funkbass` |
| 38 | Slap Bass 2 | `synth:discobass` |
| 39 | Synth Bass 1 | `bass`, `synth:bass`, `synth:acid`, `advanced:acid-bass` |
| 40 | Synth Bass 2 | `subbass`, `synth:sub`, `synth:reese`, `synth:hoover`, `tone:fm-bass`, `advanced:sub-bass`, `advanced:wobble-bass`, `synth:wobble`, `synth:growl` |
| 45 | Tremolo Strings | `advanced:tremolo-strings`, `tone:am-tremolo` |
| 46 | Pizzicato Strings | `pluck`, `synth:pluck` |
| 47 | Orchestral Harp | `sampled:harp` |
| 49 | String Ensemble 1 | `sampled:string-section`, `synth:strings` |
| 56 | Orchestra Hit | `synth:stab` |
| 61 | French Horn | `sampled:french-horn` |
| 62 | Brass Section | `synth:brass` |
| 66 | Alto Sax | `sampled:alto-sax` |
| 72 | Clarinet | `sampled:clarinet` |
| 74 | Flute | `sampled:flute` |
| 81 | Lead 1 (square) | `lead`, `synth:lead`, `advanced:vibrato-lead` |
| 82 | Lead 2 (sawtooth) | `synth:supersaw`, `synth:hypersaw`, `advanced:supersaw`, `advanced:thick-lead` |
| 87 | Lead 7 (fifths) | `tone:duo-lead` |
| 89 | Pad 1 (new age) | `pad`, `chord`, `synth:pad`, `synth:dreampop` |
| 90 | Pad 2 (warm) | `synth:warmpad`, `advanced:warm-pad` |
| 92 | Pad 4 (choir) | `synth:evolving` |
| 93 | Pad 5 (bowed) | `synth:glass` |
| 96 | Pad 8 (sweep) | `synth:sweep` |
| 99 | FX 3 (crystal) | `synth:shimmer` |
| 104 | FX 8 (sci-fi) | `zap` |
| 109 | Kalimba | `sampled:kalimba` |
| 115 | Steel Drums | `sampled:steel-drums` |
| 123 | Seashore | `sampled:vinyl-crackle`, `noise` |

Upright Bass keeps the original `sampled:finger-bass` session ID.
Slap Bass uses its sounding pitch, one octave below the written note.
A pitched ID outside the catalogue and its legacy mappings falls back
to Acoustic Grand Piano. MCP flags such tracks as `instrument_program`.

## Pattern length and looping

The file contains one pass through an explicit loop, including both end
steps. Without a selected region it covers the least common multiple of
the active track lengths. Enable repeat in your DAW to keep playing.

| Your Pattern | Exported Length | At 120 BPM |
|--------------|-----------------|------------|
| 16 steps (default) | 1 bar (4 beats) | 2 seconds |
| 32 steps | 2 bars (8 beats) | 4 seconds |
| Mixed (e.g., 12 + 16) | LCM = 48 steps = 3 bars | 6 seconds |

### How to Loop in Your DAW

| DAW | How to Loop |
|-----|-------------|
| **GarageBand** | Drag the right edge of the region to extend, or Option-drag to duplicate |
| **Logic Pro** | Select region → Press **L** to loop, or drag the loop handle in the top-right |
| **Ableton Live** | Drag the clip's right edge to extend, or **Cmd+D** to duplicate |
| **FL Studio** | Drag the pattern in the Playlist, or right-click → Paint mode |

---

## What the file carries

| Setting | Exported behaviour |
|---|---|
| Tempo | Tempo meta event on track 0 |
| Swing | Global and per-track amounts blend on odd steps of each part |
| Pitch | Instrument root plus track transpose and step pitch lock, clamped to MIDI 0–127 |
| Ties and gate | One note per attack, with the gate applied to its final step |
| Velocity | Volume locks become note velocity. The unlocked default is 90. |
| Mix | CC 7 carries volume and CC 10 carries pan. Drums share a channel, so different levels scale velocity and conflicting pans centre. |
| Mute and solo | A soloed track plays even when muted. Empty tracks inside the chosen region are omitted. |

Keyboardia's recorded audio, envelope shapes, effects, filters, articulation
and modulation stay in the session. General MIDI patches approximate them.
Some DAWs ignore program changes entirely.

## Channel capacity

A single GM port supports 15 independent pitched channels. If all 16 tracks
are pitched, two may share a channel when their programs, levels and pans
match and their notes on the same key never overlap or touch. Editing a
shared control affects both tracks. If sharing would change playback,
mute one pitched part or export the session in groups.

---

## DAW Import Tips

### GarageBand / Logic Pro
1. File > Import > MIDI File
2. Each track appears as a Software Instrument track
3. Drums auto-map to the Drum Kit instrument
4. Replace synth sounds with your preferred plugins

### Ableton Live
1. Drag the .mid file into a MIDI track or arrangement
2. Each track becomes a separate MIDI clip
3. Assign instruments to each track

### FL Studio
1. File > Import > MIDI File
2. Choose "Start new project" or import into current
3. Assign instruments via Channel Rack

## Technical reference

- [Encoder and instrument tables](../app/src/shared/midi-core.ts)
- [Browser delivery](../app/src/audio/midiExport.ts)
- [Specification and verification commands](../specs/MIDI-EXPORT.md)
- [Serialized MIDI tests](../app/src/audio/midiExport.fidelity.test.ts)
- [FluidSynth comparison](../app/scripts/verify-midi-gm.ts)
