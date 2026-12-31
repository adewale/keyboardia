# Instrument coverage and dry audio verification

Compared with `2b88146`, the sampled instruments keep their original playable
ranges. The 11 instruments below had a gap in root spacing, recorded dynamics,
or both. The ranking measures the maximum distance to a root over **every**
playable note and the median number of velocity layers per root. Targets for
these instruments are four semitones or less and at least two layers.

| Instrument | Max semitones | Layers | Notes with a closer root | Added audio files |
| --- | ---: | ---: | ---: | ---: |
| Acoustic Guitar | 6 → 3 | 1 | 5 | 1 |
| Clean Guitar | 6 → 3 | 1 → 2 | 19 | 12 |
| Kalimba | 6 → 3 | 1 | 10 | 2 |
| Slap Bass | 4 | 1 → 2 | 0 | 7 |
| String Section | 3 | 1 → 2 | 0 | 15 |
| French Horn | 7 → 3 | 2 | 7 | 2 |
| Finger Bass | 6 → 3 | 4 | 5 | 8 |
| Marimba | 6 → 3 | 3 | 10 | 6 |
| Piano | 6 → 3 | 3 | 10 | 6 |
| Steel Pan | 6 → 4 | 5 | 5 | 10 |
| Vibraphone | 6 → 3 | 2 | 10 | 4 |

Piano adds six Iowa recordings. Clean Guitar, String Section and Slap Bass
add 34 files from their existing libraries, including one modeled low bass
extension. The loud E2 and C4 Slap Bass takes use playback corrections of
−57 and −18 cents. The soft takes keep their native tuning. Two quiet
Marimba takes were rebuilt to remove low-frequency rumble.

The other 33 files are modeled roots. The offline builder translates resolved
spectral peaks together across channels while retaining the original attack,
unpitched sound and duration. A modeled root reduces playback-speed changes
but adds no independent performance. At the ends of the range, this avoids
slowing or speeding up the entire strike by six semitones. The remaining
single-layer Martin guitar and Kenyan kalimba use recalibrated velocity
filters. Their timbre changes with velocity, but their recorded layer count
stays at one. The Martin HD28 in Discord-SFZ-GM-Bank at `7a9c478` has
15 single-take recordings. The 15 VCSL Kenya files at `7f9e4b5` all use
the same vl3_rr2 dynamic. The other regional sets use different instruments.
No listening preference is inferred from these measurements.

## Reproduce the measurements

From `app/`, with locked dependencies, FFmpeg and Playwright browsers installed,
run the following against the same clean revision. Allow several GB for the
stereo float32 renders. The raw captures and analysis scripts stay out of
the published app.

```sh
npm run validate:instruments
python3 scripts/test_validate_acoustic_pitch.py
python3 scripts/validate-acoustic-pitch.py
node --import tsx scripts/verify-sampled-tuning.ts --verify
npm run audit:instrument-quality:evidence
npm run audit:instrument-quality:matrix:capture
npm run audit:instrument-quality:matrix:verify
npm run audit:instrument-quality -- --require-evidence --require-matrix
```

The [rubric](INSTRUMENT-AUDIO-QUALITY-RUBRIC.md) defines the 17 cases per
instrument and separates browser master-output measurements from dry renders.
For periodic sources the dry pitch check searches the full band. For chords
and layered synths it requires distinct components at the oscillator intervals.
For short bass notes it can infer a missing fundamental from three or more
strong partials including adjacent harmonic orders. For struck instruments
it checks resonances or a stable dominant mode. The requested MIDI note only
enters the spectral calculation after fitting. Off-key, wrong-octave, missing
voice and noise controls are in `test/matrix-pitch-evidence.test.ts`.

The staccato verifier checks the two authored Slap Bass corrections against
three spectral windows at each rate and a separate time-domain estimate.
Those settings live in the manifest. The general tuning search does not
derive them. WebKit can leave roughly 25 ms of priming on a pitched MP3.
The loader measures the decoded attack and leaves 5 ms of margin, under
the same bounded rule as AAC. Chromium often needs no trim.

The six procedural tonal voices now follow the scheduler's C4 reference at
zero transpose. This changes pitches in existing sessions using those voices.
Octave buffers are generated on demand and shared across notes. Plucked
String uses a separately gated periodic excitation per note. The track
compressor engages earlier to prevent overloaded simultaneous notes. Fixed
input playback is deterministic, with seeded decay variants for six drums.

## Rebuild the sample changes

`sample-pipeline/remediation-receipts/coverage.json` binds the pre-change and
current manifests and lists every added file. Source revisions, checksums and
the exact delivery files are in the modeled-root and recorded-dynamics
receipts, `sample-pipeline/piano-roots.json`, and
`sample-pipeline/marimba-strikes.json`. The paired controls are outside the
public asset tree. See the individual builder headers for input layouts.

```sh
python3 scripts/sample-modeled-roots.py /tmp/new-modeled-roots
node --import tsx scripts/sample-dynamics.ts
node --import tsx scripts/sample-keyboard-roots.ts
node --import tsx scripts/sample-marimba-strikes.ts
```
