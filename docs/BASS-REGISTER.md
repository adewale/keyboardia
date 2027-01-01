# Bass instruments and starting pitch

**Upright Bass** is the existing Karoryfer Meatbass pizzicato instrument.
The picker, MCP and the generated license table use the new name.
The serialized ID stays `sampled:finger-bass`. The name correction changes
no audio bytes or playback settings. Saved names such as “Finger” and custom
track labels survive loading. Retrying a pre-rename MCP add with its original
ID and no supplied name keeps the old track intact.

The instrument covers written MIDI 18–66. Its 120 mappings comprise 14
recorded roots and a modeled D♯4, each with four velocities and two
alternates. The historical import recipe retains its original name so its
hash still matches the promotion record. The expression receipt undoes the
display-name edit before replaying the earlier calibration checks.

## Starting register

The browser and MCP call the same factory for a new track. Picker previews
use that register. Replacing an instrument previews and keeps the existing
track transpose. Loading a session and receiving a collaborator’s track also
preserve the supplied transpose, including zero.

| New track | Transpose | Written pitch | Measured frequency |
|---|---:|---|---:|
| Upright Bass | −12 | C3 | 131.36 Hz |
| Slap | −12 | C3 | 65.55 Hz |
| Bass, the procedural voice | −12 | C3 | 130.81 Hz |
| Synth, Acid, Funk, Disco, Reese, Hoover, FM Bass, Wobble Bass and Acid 303 | −12 | C3 | 130.47–132.09 Hz |
| Sub, Deep Sub and Sub Bass | −24 | C2 | 65.41 Hz |
| Synth Kick | −24 | C2 | 65.47 Hz |
| Other instruments, including user recordings | 0 | Unchanged | Outside this probe |

[Slap](SAMPLE-PITCH-AUDIT.md#slap-bass) uses the short electric Growlybass
takes and sounds an octave below written pitch. The procedural Bass and Sub
generators both played 261.63 Hz at zero transpose on `b760cfc`. Their octave
banks now use C4 as the reference, so the older proposal to leave these two
at zero would have kept them high.

Run these checks from `app/` with Playwright Chromium installed.

```sh
npx vitest run --project unit src/shared/track-transpose.test.ts src/state/grid.test.ts \
  src/worker/mcp-edits.test.ts src/components/SamplePicker.change-variant.test.tsx \
  src/audio/instrument-license-doc-sync.test.ts test/expression-calibration.test.ts
node --import tsx scripts/verify-track-registers.ts
npm run samples:enrichment:verify
```

The Chromium probe renders one 600 ms note per voice at the default MIDI
velocity of 127 with no pitch lock, through the production dry PCM adapter
at 44.1 kHz. The extended gate gives the pitch detector enough cycles to
measure a low note. It requires confidence of at least 0.8 and absolute
error within 25 cents, including octave. The values above measure pitch,
without rating timbre or preference.

## Fingerstyle electric bass intake

A new electric bank needs a separate ID. Replacing Meatbass at the existing
ID would change saved sessions.

* [FreePats FingerBassYR](../app/sample-pipeline/baselines/finger-bass.json)
  is blocked. Its 12 chromatic recorded roots have one layer and one take
  each. Its playable MIDI range of 26–45 excludes the new C3 starting pitch.
  Chromium and WebKit decoded all 12 files, but there are 27 review flags
  covering 12 hot peaks, 12 late attacks, two clipping reports and one
  truncated tail. It lacks a signed-off blind comparison.
* [Killer Bass](../specs/research/SAMPLE-SOURCE-SEARCH-2026-07-10.md#2-bass)
  has nine roots and five velocities. The instrument-level CC0 declaration
  lacks a complete chain of authority for the 45 recordings.
* [Black and Blue Basses](https://github.com/sfzinstruments/karoryfer.black-and-blue-basses/blob/6e7d674cdb41be7a54dbccb15472401ad01099b9/Programs/01-darkblack_keysw.sfz)
  carries a repository [CC0 license](https://github.com/sfzinstruments/karoryfer.black-and-blue-basses/blob/6e7d674cdb41be7a54dbccb15472401ad01099b9/license).
  Its Darkblack regular pluck maps (`p`, `mp`, `mf`, `f`) declare MIDI
  35–76 and four sequence positions per written key. Matching the four
  maps to the [pinned WAV directory](https://github.com/sfzinstruments/karoryfer.black-and-blue-basses/tree/6e7d674cdb41be7a54dbccb15472401ad01099b9/Samples/darkblack/reg)
  gives 672 distinct Git blobs totaling 444,581,760 source bytes, counting
  the shared mono and poly definitions once. This is a source inventory.
  File metadata alone cannot prove fingerstyle technique, independent
  takes, tuning or ownership of each recording.

Before shipping a separate bank, verify the source and performance technique,
hash the selected masters, check sounding register and native velocity and
take coverage, then use the [sample pipeline](../app/sample-pipeline/README.md)
for onset, tail, pitch, level, browser decode and playback checks. Promotion
requires the exact candidate’s blind comparison and accepted decision.
No candidate audio or new instrument ID ships with the rename.
