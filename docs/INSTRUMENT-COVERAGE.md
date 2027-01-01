# Instrument coverage and dry audio verification

Compared with `2b88146`, the sampled instruments keep their original playable
ranges. The 11 instruments below had a gap in root spacing, recorded dynamics,
or both. The ranking measures the maximum distance to a root over **every**
playable note and the median number of velocity layers per root. Targets for
these instruments are four semitones or less and at least two layers.

| Instrument | Max semitones | Layers | Notes with a closer root | Added audio files |
| --- | ---: | ---: | ---: | ---: |
| Acoustic Guitar | 6 → 3 | 1 → 2 | 5 | 17 |
| Clean Guitar | 6 → 3 | 1 → 2 | 19 | 12 |
| Kalimba | 6 → 3 | 1 | 10 | 2 |
| Slap Bass | 4 | 1 → 2 | 0 | 7 |
| String Section | 3 | 1 → 2 | 0 | 15 |
| French Horn | 7 → 3 | 2 | 7 | 2 |
| Upright Bass | 6 → 3 | 4 | 5 | 8 |
| Marimba | 6 → 3 | 3 | 10 | 6 |
| Piano | 6 → 3 | 3 | 10 | 6 |
| Steel Pan | 6 → 4 | 5 | 5 | 10 |
| Vibraphone | 6 → 3 | 2 | 10 | 4 |

Piano adds six Iowa recordings. Clean Guitar, String Section and Slap Bass
add 34 files from their existing libraries, including one modeled low bass
extension. The loud E2 and C4 Slap Bass takes use playback corrections of
−57 and −18 cents. The soft takes keep their native tuning. Two quiet
Marimba takes were rebuilt to remove low-frequency rumble.

Another 33 files in that first pass were modeled roots. The offline
builder translates resolved spectral peaks together across channels while
retaining the original attack, unpitched sound and duration. A modeled
root reduces playback-speed changes without adding an independent performance.

The guitar now adds 15 quiet [CC0 steel-string recordings](../app/sample-pipeline/README.md#soft-steel-string-guitar)
and one modeled low extension. Velocities 1–7 select the quiet take,
8–39 blend both takes, and 40–127 retain the Martin selection. The filter
calibration still probes the original recording at 40. The soft bank has
a 2.1 second decay window with a 200 ms fade. Neither layer changes the
playable range. Of the 31 previously single-layer roots, 12 still have one
layer. The Kenyan kalimba recordings use the same vl3_rr2 dynamic,
including alternate takes. Three independent TinySOL recordings now
cover flute 96 and French horn 74 and 77. See
[upper wind sustains](../app/sample-pipeline/README.md#upper-wind-sustains).

## Dynamics and adjacent keys

Use `npm run analyze:velocity` to distinguish recorded dynamics from
round-robin takes. For example, the acoustic snare has four velocity
layers with four takes each. At steel pan roots 72–83, two bands share the
same recordings, leaving four distinct sets of takes at those roots.

The Martin guitar and Kenyan kalimba recordings have different balances
between the initial pluck and the decay. Comparing only velocities 89 and
90 missed jumps at softer strikes. The full sweep renders all 127 nonzero
MIDI velocities at every playable pitch at 44.1 and 48 kHz. To compare
the current banks with a previous checkout, run these commands in `app/`.

```sh
npm run audit:velocity-bank -- --full-velocity --bank-root /path/to/previous/app/public/instruments --output /tmp/single-before acoustic-guitar kalimba
npm run audit:velocity-bank -- --full-velocity --compare /tmp/single-before --output /tmp/single-after acoustic-guitar kalimba
```

Add the same `--browser chromium` or `--browser webkit` to both commands,
using separate output directories per engine. A single key can be isolated
with `--midi` and one bank ID. Filenames contain `-full-velocity`. Single takes and
paired layers with one take on each side qualify. A moving low-pass filter
changes waveform continuously, so each adjacent velocity outside a blend
must stay within 0.05 radians of its predecessor. Inside the blend, check
deviation from the shortest arc between the two endpoint recordings and
reject cancellation between neighboring velocities.

Full sweeps compare peak headroom and every adjacent-key pair in mono
and stereo. The dry voices precede track gain and limiting. Some hard
strikes already exceed 0 dBFS there. A matched comparison rejects new
full-scale crossings and still requires absolute headroom at 89 and 90.
Adding `--check` requires every dry strike below full scale, which exposes
those existing peaks. Use the master-output tests to assess the final mix.

### Count remaining boundaries

The eight calibrated banks had 56 source-root pairs with at least one
adjacent-note difference of 3 dB or more on `b760cfc`. The same source
can play both notes. A different playback rate changes the part of the
recording that falls inside each window. The table counts each pair once.
A flag counts an individual window, velocity, take, engine and sample rate.

| Bank | Flagged pairs | Flags across the extended sweep |
| --- | ---: | ---: |
| Clarinet | 10 → 10 | 652 → 492 |
| Upright Bass | 9 → 6 | 655 → 243 |
| Flute | 6 → 4 | 707 → 189 |
| French Horn | 7 → 6 | 2,908 → 1,397 |
| Kalimba | 2 → 0 | 1,524 → 0 |
| Marimba | 3 → 2 | 282 → 24 |
| Slap Bass | 5 → 4 | 398 → 270 |
| String Section | 14 → 11 | 1,415 → 949 |
| Total | 56 → 43 | 8,541 → 3,564 |

The original 90,420 comparisons produce 6,003 → 2,662 flags and 56 → 42
pairs. The new wind recordings change the split sweeps. To compare the same
velocities before and after, add 7,998 measurements at the top of both
ranges. This catches a soft French Horn jump from key 75 to 76 even though
the old velocities 89 and 90 now pass. The counter merges duplicates, checks
the detail rows against the sweep plans and binds the current data to the
measured manifests and recordings. It rejects new crossings.

Use the same tools on both sets of assets. In Bash from `app/`, set
`previous` to the directory containing the public banks from `b760cfc`.

```sh
set -eu
previous=/path/to/b760cfc/app/public/instruments
out=$(mktemp -d)
for state in before after; do
  root="$previous"
  if [ "$state" = after ]; then root=public/instruments; fi
  upper="$out/banks-$state"
  python3 - "$root" "$upper" <<'PY'
import json, pathlib, shutil, sys
for name, minimum in [('flute', 94), ('french-horn', 70)]:
    target = shutil.copytree(pathlib.Path(sys.argv[1], name), pathlib.Path(sys.argv[2], name))
    path = target / 'manifest.json'
    bank = json.loads(path.read_bytes())
    bank['playableRange']['min'] = minimum
    path.write_text(json.dumps(bank))
PY
  for engine in native chromium webkit; do
    run=(node --import tsx scripts/velocity-bank.ts)
    if [ "$engine" != native ]; then run+=(--browser "$engine"); fi
    opts=(--bank-root "$root" --output "$out/$state/$engine")
    "${run[@]}" "${opts[@]}" --check clarinet flute french-horn finger-bass marimba slap-bass string-section
    "${run[@]}" "${opts[@]}" --full-velocity kalimba
    "${run[@]}" --full-velocity --bank-root "$upper" --output "$out/upper-$state/$engine" flute french-horn
  done
done
node --import tsx scripts/pitch-boundaries.ts "$out/before" "$out/after" \
  "$out/upper-before" "$out/upper-after" > "$out/boundaries.json"
```

A change to a recorded layer can alter the onset or tail. Check sustained
wind notes separately with `node --import tsx scripts/check-wind-sustain.ts`.
These measurements assess level continuity and usable duration. They do
not measure listener preference.

### Reproduce the historical per-key comparison

A recording played at a different rate can change its attack and decay by
different amounts. For example the previous guitar MIDI 50 to 51 step was
about 3 dB louder in the attack and 3.3 dB quieter in the body. A gain
that acts identically on both windows cannot fix both jumps. The sampler
applies one gain after the filter and layer mix on calibrated keys, only
when the intended root is loaded. It holds the attack gain for 75 ms, then
ramps linearly to the body gain at 175 ms. Both are cuts of less than 3 dB.
Some instruments have one additional offset shared by both endpoints,
interpolated in dB between velocities 32 and 112.

Use the tools and delivered banks from `b760cfc` for this historical
comparison with `6a16fb6`. Run from `app/` in Bash.

```sh
set -eu
previous=/path/to/previous/app/public/instruments
out=$(mktemp -d)
banks=(clarinet flute french-horn slap-bass string-section piano marimba finger-bass)
for engine in native chromium webkit; do
  options=()
  if [ "$engine" != native ]; then options+=(--browser "$engine"); fi
  for state in before after; do
    bank=(--bank-root "$previous")
    if [ "$state" = after ]; then bank=(--compare "$out/before/$engine"); fi
    opts=("${options[@]}" "${bank[@]}" --output "$out/$state/$engine")
    npm run audit:velocity-bank -- "${opts[@]}" "${banks[@]}"
    npm run audit:velocity-bank -- "${opts[@]}" --full-velocity acoustic-guitar kalimba
  done
done
args=("$out/before" "$out/after" "${banks[@]}" acoustic-guitar kalimba)
node --import tsx scripts/check-layer-calibration.ts --keys "${args[@]}" > "$out/verified.json"
python3 scripts/test_key_balance_limits.py
python3 scripts/key-balance-limits.py "${args[@]}" > "$out/limits.csv"
```

The checker compares every 650 ms mono and stereo measurement, the first
125 ms in mono and the remaining 525 ms in mono. It rejects new 3 dB
crossings, loss of headroom and increases in the mean or worst step beyond
the 0.001 dB tolerance. Each reference strike records the first two
energy-weighted moments of the ramp position. Those moments predict the
measured gain in each window to within 0.001 dB whenever the source takes
are unchanged. Guitar velocities below 40 use different takes. The full
velocity, fade and adjacent-note checks still apply there.

The Python tool requires NumPy and SciPy. It groups remaining crossings by
source root pair and calculates a lower bound on the worst step attainable
with this envelope. A run of adjacent notes can have a cumulative drop that
exceeds the available end-to-end gain change. Different velocities or
windows can also require incompatible changes on the same two keys. The
tool uses a linear relaxation of the two gain curves to check that case.
An inconclusive bound is marked unproven. These bounds apply only to the
per-key envelope at `b760cfc`. The current player also applies separate
attack and body cuts by recorded velocity band. It blends the offsets
over the same fade as the samples and uses the existing gain node. The
two stages can combine. The whole-note calibration check requires less
than 3 dB of combined RMS loss per matched strike. Other samples or changes to the envelope shape can
produce different results.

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
