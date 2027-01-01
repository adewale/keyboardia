# Keyboardia Sample Pipeline v2

`npm run samples -- full` is the only supported full-library build path. It replaces the legacy destructive processor with a fail-closed state machine:

```text
untrusted JSON
  → ParsedRecipe
  → VerifiedSources
  → PlannedBuild
  → RenderedCandidate
  → Objective/Browser/Runtime Evidence
  → Blinded Listening Bundle
  → separately authorized Promotion
```

Production is never a build directory. Normal runs write to ignored `public/__sample-pipeline/<instrument>/candidate`; promotion reopens that exact candidate and rehashes every byte instead of rebuilding it.

## Requirements

- Node dependencies from `npm ci`
- `ffmpeg` and `ffprobe` on `PATH`
- Playwright Chromium and WebKit (`npx playwright install chromium webkit`)
- Immutable WAV, FLAC, AIFF, or AIFC masters outside `public/instruments`
- A curated Sample Lab source record whose file-level rights permit raw redistribution

## Commands

```bash
# Parse, hash-check, and print the render plan only
npm run samples -- full \
  --recipe sample-pipeline/recipes/<instrument>.json \
  --source-root /path/to/immutable-masters \
  --dry-run

# Render one delivery generation, audit it, and build blinded evidence
npm run samples -- full \
  --recipe sample-pipeline/recipes/<instrument>.json \
  --source-root /path/to/immutable-masters

# After a human completes the generated decision template, promote the SAME bytes
npm run samples -- full \
  --recipe sample-pipeline/recipes/<instrument>.json \
  --source-root /path/to/immutable-masters \
  --promote \
  --decision public/__sample-pipeline/<instrument>/listening-decision.accepted.json

# Deterministically resolve/includes/macros, hash masters, and emit explicit SFZ mappings
npm run samples:import-sfz -- \
  --sfz /path/to/map.sfz --source-root /path/to/immutable-source \
  --articulation sustain --container m4a --json /tmp/import.json

# Refresh compact exact-report baselines and the batched human-review dashboard
npm run samples:pipeline:baselines
npm run samples:pipeline:review

# Real committed-fixture contract: ffmpeg → objective decode → Chromium + WebKit
npm run samples:pipeline:contract
```

A second ordinary build refuses to overwrite an existing candidate. Delete an explicitly rejected candidate before rebuilding. A promotion invocation does **not** rebuild: it loads the existing `build-report.json`, verifies recipe/source/manifest/output hashes, repeats objective and browser gates, then evaluates the accepted decision.

## Version 1 recipe

All objects reject unknown fields. Every path is normalized, relative, traversal-free, and symlink-free at verification. Every selected master must have one SHA-256 digest and exactly one delivery output. The following is an abridged field reference, not a complete valid recipe; use `test/fixtures/sample-pipeline/recipe.json` as the executable example.

```json
{
  "version": 1,
  "instrument": {
    "id": "instrument-id",
    "name": "Instrument Name",
    "releaseTime": 0.5,
    "playableRange": { "min": 36, "max": 84 },
    "playbackNote": 60,
    "chokeGroup": "optional-group",
    "unpitched": false,
    "gainDb": 0,
    "velocityCrossfade": 8,
    "priorityNotes": [60],
    "credits": {
      "source": "Source/performer",
      "url": "https://primary-source.example/evidence",
      "license": "CC BY 4.0"
    }
  },
  "sourceRevision": "immutable-upstream-revision",
  "sources": [
    {
      "id": "c4-soft-rr0",
      "path": "Samples/C4-soft-rr0.flac",
      "sha256": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
    }
  ],
  "mapping": {
    "mode": "explicit",
    "samples": [
      {
        "sourceId": "c4-soft-rr0",
        "output": "C4-soft-rr0.m4a",
        "rootMidi": 60,
        "velocity": { "min": 0, "max": 63 },
        "articulation": "sustain",
        "roundRobin": { "group": "c4-soft", "index": 0, "count": 1 },
        "processing": {
          "trimStartSec": 0.01,
          "trimEndSec": 2.5,
          "fadeInSec": 0.003,
          "fadeOutSec": 0.02
        },
        "playback": {
          "gainDb": -1.5,
          "tuneCents": -4,
          "startOffsetSec": 0,
          "endOffsetSec": 2.45,
          "loopStartSec": 0.8,
          "loopEndSec": 2.2
        }
      }
    ]
  },
  "delivery": {
    "codec": "aac",
    "container": "m4a",
    "bitrateKbps": 160,
    "sampleRate": 44100,
    "channels": { "mode": "preserve" }
  },
  "leveling": { "mode": "preserve-source" },
  "evidence": {
    "sampleLabSourceId": "curated-source-id",
    "currentInstrumentDir": "public/instruments/instrument-id",
    "anchors": [
      {
        "id": "low-soft",
        "targetMidi": 48,
        "velocity": 32,
        "currentFile": "C3-soft.mp3",
        "currentRootMidi": 48,
        "candidateOutput": "C4-soft-rr0.m4a",
        "candidateRootMidi": 60
      }
    ]
  }
}
```

Recipes need at least three uniquely named anchors spanning at least twelve semitones. In production, include low/mid/high pitch, dynamics, and changed layers. `leveling.mode: "group-relative"` additionally requires `anchorSourceId`, measured anchor peak, pre-encode group ceiling, decoded `deliveryCeilingDb`, and the exact single group attenuation derived from the anchor. Per-layer render normalization is not representable.

Channel policy is either `{ "mode": "preserve" }` or an explicit mono policy such as `{ "mode": "mono", "method": "equal-power" }`. No implicit downmix exists.

## SFZ intake

Use `npm run samples:inspect-sfz -- <map.sfz> --json <report.json>` to resolve includes/macros and inventory key/velocity/sequence regions. `samples:import-sfz` is the operational trust boundary: it resolves entry-relative and nested includes, hashes every selected lossless master, rebases safe source paths, carries inherited SFZ volume, and emits explicit mappings. It never infers pitch or velocity from filenames.

Random `lorand`/`hirand` regions fail unless `--random-as-round-robin` explicitly converts complete contiguous `0..1` ranges into deterministic indices. SFZ maps whose first note-on layer begins at velocity 1 fail unless `--extend-velocity-zero` explicitly extends that layer to Keyboardia's `0..127` event domain. Missing masters, traversal, malformed opcodes, incomplete sequences, velocity gaps, and unresolved macros fail closed. Key-range and conversion warnings remain in each committed `*.dispositions.json` packet.

## Generated evidence

A candidate run writes beside the candidate:

- `reports/source-master-audit.json` — decoded immutable-master metrics
- `reports/objective-audit.json` — exact delivery-file metrics and hard/review findings
- `reports/browser-decode.json` — Chromium and WebKit PCM evidence
- `reports/runtime-contract.json` — exhaustive playable-range × velocity mapping events
- `reports/before-after.json` — absolute current/candidate values and deltas, never a synthetic score
- `sample-lab.html` — seeded, pitch-matched, active-RMS-matched blinded A/B
- `runtime-listening.html` — actual `SampledInstrument` dynamics, repetition, held release/loops, stereo/mono fold, and phrase checks
- `listening-decision.template.json` — exact build/output hashes, exact anchors, and one required disposition per review finding

Fair level matching changes listening gain only; it never changes shipping bytes. The randomization seed is the exact build-report hash and is exported with every review.

## Promotion invariants

Promotion is blocked by any of the following:

- source, recipe, manifest, report, or output hash mismatch
- lossy/renamed source bytes, source symlink, production-as-source, or codec/channel/rate mismatch
- missing/duplicate/orphan/decode/clipping/DC/loop/offset/velocity-energy hard defects
- a silent deterministic runtime mapping event
- a Chromium or WebKit failure
- root-shift or velocity-coverage regression
- a rejected/stale/wrong-hash decision
- missing, extra, or stale review-finding dispositions
- wrong/missing required anchors or pitch span

Promotion stages and rehashes all files, keeps the old production directory until the new directory and decision record are installed, and restores the old directory on any caught failure. A successful decision record is stored in `sample-pipeline/decisions/<instrument>.json`. CC BY recipes must carry creator/derivative attribution, the canonical license URL, and a delivery-change notice; those fields flow into the promoted manifest and generated `public/instruments/LICENSE.md`. Revision-bound creator-authority packets are retained under `sample-pipeline/rights/` and their exact SHA-256 values are checked against each disposition.

## Existing-instrument upgrade program

`sample-pipeline/instrument-upgrades.json` accounts for every original exact ID. Ten historical exact-hash candidates covered piano, steel drums, clean guitar, alto sax, and the six main acoustic-kit IDs. The human reviewer preferred the then-current production samples in every blinded low/mid/high comparison, so those exact candidates remain rejected and their decisions remain committed under `sample-pipeline/decisions/`.

A later, separate owner-directed enrichment is locked under `sample-pipeline/enrichment/`. It promotes every usable mapping in the pinned Virtuosity mid-mic kit, Meatbass basic-pizzicato, and jSteelDrum no-crossfade tranches for eight existing IDs. This authority is automatic and explicit, not a rewritten human preference decision: every receipt says `perceptualPreferenceClaimed: false`. `npm run samples:enrichment:verify` checks every production hash, immutable before baseline, locked mapping/master count, source revision, and the unchanged CC0/Unlicense profile. The exact coverage, audit, and bundle-size impact is recorded in `specs/research/COMPLETE-SAMPLE-ENRICHMENT-2026-08-12.md`.

Compact baselines enforce zero hard defects, Chromium/WebKit parity, zero silent runtime mappings, durable report hashes, and a per-instrument decoded-PCM budget no greater than 96 MiB. `sample-pipeline/instrument-upgrades.json` records the current outcome as `complete-owner-directed-automatic-enrichment-promoted` while retaining all historical rejections and the blocked Finger Bass YR candidate as provenance.

For future candidates, run `npm run samples:pipeline:review`, serve the app, and open `/__sample-pipeline/index.html`. The dashboard never writes production or preselects acceptance.

`rhodes-ep` is quarantined: the jRhodes3d terms do not authorize raw redistribution in Keyboardia. Its production bytes and new-track picker entry are removed. Legacy IDs fail explicitly and identify `synth:rhodes` as an opt-in replacement; CP80, Wurlitzer, Pianet, and FM sources are not silently relabeled as Rhodes.

## TDD and fixtures

The committed lossless fixture is `test/fixtures/sample-pipeline/`. Focused stage tests are `test/sample-pipeline-*.test.ts`; runtime behavior is covered by `src/audio/sample-selection*.test.ts`, `sampled-instrument-loading.test.ts`, and `sampled-instrument.playback.test.ts`. CI installs real ffmpeg plus Chromium/WebKit and runs the real encode/decode contract. The complete unit suite, build, lint, manifest validation, canonical quality audit, and browser validation remain required before merge.

## Flute, clarinet and harp

The CC0 [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE/tree/52ceb8232052f43e60090dbdccc6eff7d0252ac2)
single notes have a separate reproducible delivery check. Run from `app`.

```bash
# Verify the manifests, 75 VSCO AAC files and supplemental TinySOL flute MP3.
node --import tsx scripts/orchestral-samples.ts
npm run test:unit -- test/orchestral-samples.test.ts

# Rebuild outside the production tree with the pinned FFmpeg version.
mkdir /tmp/orchestral-check
node --import tsx scripts/orchestral-samples.ts /path/to/VSCO-2-CE /tmp/orchestral-check
```

`orchestral-sources.json` pins the repository revision, license, original WAV digests, channel,
trim, pitch correction, fade endpoint, level and delivery digests. The MIDI roots follow sounding
pitch, including the wind recordings whose octave labels differ from Keyboardia. The harp has one
recording per root. The VSCO rebuild also copies the verified TinySOL flute delivery.
See [upper wind sustains](#upper-wind-sustains) to rebuild that note. The catalog test verifies pitch and
velocity coverage, including the endpoints. The existing sample quality audit and isolated Chromium
track and master probes supply the automated acoustic checks. These checks make no claim about
listener preference.

### Playback tuning checks

From `app/`, run `node --import tsx scripts/verify-sampled-tuning.ts --verify`
to check every delivered correction against the approved manifests and a new
offline render. The samples CI job runs the same check. For a dry run, omit
`--verify` and optionally specify an instrument such as `steel-drums`.
Only `--write` edits manifests. Review the diff and refresh the playback receipt
and unwaived quality report whenever a manifest changes.

Both native pitch observations must start within 50 cents and improve to within
5 cents. A separate spectral check tracks the root across three overlapping
windows, requiring improvement in all three. The report includes the strongest
peak and the tracked peak so changes in their relative level remain visible.
A passing render verifies the measured root shift. It cannot establish preference.

## Alto saxophone and wind measurements

The saxophone uses 12 recorded notes with soft and loud layers from the
[Weresax condenser microphone](https://github.com/sfzinstruments/karoryfer.weresax/tree/a4d756b21d2a573aca0d840cce7e71ba5effd4c6).
Six added pairs reduce transposition and level changes between neighboring keys.
The second soft A♭5 take sustains longer and blends more evenly with the original
loud take. The previous soft AAC remains under `evidence/alto-sax/`. The earlier
decision about the dynamic microphone bank still applies to that candidate.

Run these commands from `app/`. The Python replay needs a local checkout of the
pinned CC0 recordings, NumPy and FFmpeg. The receipt in
`sample-pipeline/remediation-receipts/sax-roots.json` pins the inputs, encoder
and delivery hashes. Replay writes 13 files and their mapping fragment to a new
directory. The remaining 11 recordings are unchanged.

```sh
python3 scripts/prepare-sax-roots.py /path/to/weresax /tmp/new-sax-takes
npm run samples:curation:verify
npm run --silent audit:wind -- public/instruments/alto-sax > wind.json
npm run --silent audit:velocity-blend -- alto-sax --check > velocity.json
npm run --silent audit:velocity-blend:browsers -- alto-sax --check > browsers.json
```

The recording audit handles individual monophonic note files. It reports the
time to a stable pitch separately from the initial dominant partial, plus the
sustained pitch, drift, spread, modulation, spectral centroid and energy outside
the harmonic peaks. The residual includes noise and pitch estimation error.
A null measurement indicates insufficient evidence. These measures cannot
establish listener preference.

The velocity sweep tests each adjacent pair of layers and accepts a local bank
directory after the instrument ID. It plays every note across the transition
through the production sampler at 44.1 and 48 kHz. The browser command uses
Chromium and WebKit. With `--check`, the commands require increasing RMS over
the 125 ms attack, remaining 525 ms and full strike, and over the full strike
after removing the sequencer gain. They reject clipping, velocity steps of
1 dB or more and neighboring-key steps of 3 dB or more. Omit `--check` for
diagnostic reports on a failing bank.

For `velocityBlend: "measured"`, the player measures
the relative level and correlation of each mono pair once after decoding and
onset compensation. Some decoders expose the same mono signal on two channels.
The gain adjustment is common to both components and capped at 2×. True stereo,
silent or short recordings retain the linear blend. On sax, velocities 72–89
blend both takes. The default velocity 90 still plays the loud take alone.

For a fresh dry PCM check of one instrument from a clean checkout, use the same
profile ID in both commands. Scoped receipts have separate default paths. The
full verifier still requires the complete matrix.

```sh
npm run audit:instrument-quality:matrix:capture -- --instrument sampled:alto-sax
npm run audit:instrument-quality:matrix:verify -- --instrument sampled:alto-sax
```

### Catalog-wide expression checks

Run from `app/` with the native audio dependencies and local Playwright
browsers installed. Use distinct output directories so every rate and engine
keeps its own per-strike measurements.

```sh
npm run --silent audit:velocity-bank -- --check --output /tmp/velocity-native
npm run --silent audit:velocity-bank -- --check --browser chromium --output /tmp/velocity-chromium
npm run --silent audit:velocity-bank -- --check --browser webkit --output /tmp/velocity-webkit
npm run --silent audit:wind-matrix -- --recordings > pitched-recordings.json
node --import tsx scripts/verify-sampled-tuning.ts --verify
```

Append instrument IDs to restrict a run. To isolate one problematic key
without changing the bank or overwriting its results, run
`npm run audit:velocity-bank -- acoustic-snare --browser webkit --midi 29 --check --output /tmp/velocity-webkit`.
This checks every split and reachable take pair at that key at both rates.
The key-only filenames include `-midi-29`. An isolated pass leaves any
failures in the full sweep intact.

For an older or proposed bank use
`--bank-root /path/to/public/instruments`. The standard velocity audit covers every
playable MIDI key, every layer boundary with both endpoints, and each pair of
takes reachable by the sequencer's deterministic voice IDs. Holding the takes
constant across a sweep separates changes in playing strength from a change
of recording. Keys with one layer exercise the filter bypass at 89 and 90.

Every adjacent key pair must have matched strikes. At a change from two
layers to one, the audit also plays the single-layer key across its neighbor's
velocity range. On the earlier VSCO-only banks, these `neighborReference` rows added
20 strikes for French horn (MIDI 70–71) and 26 for flute (94–95) per rate. They count toward
level and peak checks and stay out of blend estimates.

To check a gain change, run the same audit version against both banks.

```sh
npm run --silent audit:velocity-bank -- --bank-root /path/to/previous/instruments --output /tmp/before flute french-horn
npm run --silent audit:velocity-bank -- --compare /tmp/before --output /tmp/after flute french-horn
```

For standard sweeps, `--compare` includes `--check`. Both runs require the same engine and, for browser
runs, the same browser version. Rates, keys, roots, splits, takes and
velocities must match. Both runs must contain valid velocity arcs.
It rejects any new neighboring step of at least 3 dB in mono or stereo,
a larger worst step, or less peak headroom at played or unity gain. Peak and worst-step comparisons allow
0.001 dB of rounding error. The comparison covers the measured velocities
and dry voices. It does not measure the master mix.

Read the attack and body sections separately. These diagnostics list every
new 3 dB crossing by key, take and velocity even when the total falls.
A short percussion strike can finish before the body window. The comparison
excludes pairs silent in both body measurements and rejects changed coverage.

The standard catalog check requires each increment in note strength to raise both
stereo and mono RMS by less than 3 dB over the first 650 ms. Neither channel
may reach full scale at the played velocity. A 3 dB jump would nearly double
power. On single-layer banks the same 3 dB limit applies to neighboring
keys at the filter bypass. Use the per-strike rows for the 125 ms attack, remaining body, gain
removed, spectral centroid and neighboring pitches. A short cymbal tail can
be silent. Distinct articulations can redistribute energy between the attack
and decay. The separate saxophone requirements above still apply to sax.

For a [full single-layer sweep](../../docs/INSTRUMENT-COVERAGE.md#single-layer-dynamics),
`--full-velocity --compare` also checks all nonzero velocities and rejects
new dry peaks at or above full scale. Existing peaks outside the filter
bypass at 89 and 90 remain visible. Include `--check` to require every
strike below full scale. These measurements precede the track limiter.

For `velocityBlend: "paired"`, the player measures the decoded mono fold of
each adjacent pair at its root after onset, tuning and gain corrections.
Short takes include silence through 650 ms. The louder take enters gradually
and a common factor targets a straight line in dB. Each recording keeps
one polarity at every velocity, including unblended endpoints. This avoids
cancelling simultaneous unison notes at adjacent velocities. The player
aligns strongly correlated pairs (absolute correlation above 0.5), starting
with equal round-robin indices and the strongest pairs. When alternate
takes form a conflicting cycle, earlier assignments win. The 2× gain cap
still applies. Weak or unusable signals fall back to a linear mix. Calibration
uses the current decoder and never changes a sample file.

The bank sweep also checks the mono waveform correlation of each adjacent
velocity pair. A negative value means aligned unison voices can interfere
destructively even when each strike alone passes every level check. This
check holds the selected takes and start time constant. Other take
combinations, arbitrary timing offsets and effects can change the result.

Check render integrity before adjusting level. With two fixed recordings
and positive blend weights, the sequence of normalized mono waveforms
follows the shortest arc between the endpoints. The tool sums the angles
between adjacent strikes and subtracts the endpoint angle. A detour of
0.05 radians or more fails `--check`. Even a monotonic level curve can
hide a timing error. This check requires a blend with intermediate points.
Two-point filter bypass sweeps have no such evidence.

For example, in a WebKit snare sweep one take paused for 128 frames and
resumed late. Its measured detour was 1.366 radians. An isolated render
of the same velocities measured less than 0.000002 radians. The flag is
evidence of inconsistent output. It cannot by itself distinguish a browser
rendering problem from a player bug. Use `--output` to preserve the rows
of completed renders, including failed level checks. Isolate the MIDI key,
split and alternate takes reported by the check. Never adjust a recording
solely to offset a missing block of audio.

The WebKit sweep now schedules the whole voice, including note-off, then
hands ownership to the offline audio graph. This releases JavaScript
references to the source nodes before rendering. The graph still uses
the browser's decoder, sample playback, envelopes, filters and pitch.
Live voices keep their handles for release, choking and voice stealing.

Each WebKit batch renders up to eight stereo strikes alongside eight
independent copies with the same voice IDs. The tool compares every
sample in both channels before measuring loudness or correlation.
A mismatch stops the sweep and reports the voice, channel and first
disagreeing frame. Neither copy is substituted for the other. The
`verifiedStereoPairs` count must match `renders`. This comparison also
covers single-layer keys. It cannot detect identical corruption in both
copies, so the arc and level checks still apply.

Run `node scripts/audit-webkit-offline.mjs` to exercise the source cursor
at 44.1 and 48 kHz. It checks exact synthetic ramps and a production
clarinet sweep, then injects the [captured 128-frame interruption](../../docs/webkit-offline/README.md)
into one channel of the comparison to verify rejection.

`remediation-receipts/expression.json` records the changed widths, trims
and tuning. The curation verifier reverses the changes and checks the old
manifest hashes. To search for additional fine tuning candidates use
`node --import tsx scripts/verify-sampled-tuning.ts --expression`. A candidate
must improve two pitch observations and three spectral windows, and move
the median held pitch from at least five cents off to within five cents at
both sample rates. This search is read-only.

For the complete catalog including synthesized sounds, start from a clean
commit and use the unscoped matrix.

```sh
npm run audit:instrument-quality:matrix:capture
npm run audit:instrument-quality:matrix:verify
npm run --silent audit:wind-matrix > expression.json
```

The last step reads the verified PCM sidecars and measures single-note gates
only. Percussion, noise and complex spectra retain envelope and brightness
diagnostics. Their periodicities are unsuitable for automatic retuning.
Multi-note cases keep the matrix's own checks. Missing or ambiguous pitch
observations remain explicit in the report.

### Comparing gain changes on individual velocity layers

A common gain correction for a recorded pitch moves the soft attack and
the sustained loud note equally. They can need opposite corrections.
For example, on finger bass a common trim reduced full-note jumps but
introduced jumps during the first 125 ms or during the rest of the note.
The `layerTrims` entries in `remediation-receipts/expression.json` record
the additional dB change for each MIDI root and minimum velocity. Every
alternate take in the layer receives the same change. Reversing those
edits must restore the exact preceding manifest before undoing root trims.

For gain-only work, collect `audit:velocity-bank -- --output DIR` reports
before and after the change. Use separate `native`, `chromium` and `webkit`
directories under each report tree. The two browser runs use
`--browser chromium` and `--browser webkit`. From `app/`, run the following
against the delivered manifests.

```sh
node --import tsx scripts/check-layer-calibration.ts before after \
  finger-bass string-section flute clarinet marimba french-horn slap-bass piano
```

The comparison requires every planned note, split, velocity and reachable
take pair at both rates. It checks mono and stereo level, the first 125 ms
and the remaining 525 ms independently. A new 3 dB crossing fails even if
the total drops. Mean and maximum steps and peak headroom must each stay
within 0.001 dB of their previous values or improve. A silent tail carries
no body-level measurement. At each unblended endpoint the measured
change must match the layer trim to within 0.001 dB, including zero for
unchanged layers. This rejects replaying an older control as the new bank.

At the recorded pitch the paired blend targets a linear interpolation
in dB. The tool compares each measured level change with the interpolated
endpoint changes. More than 0.1 dB of unexplained drift fails the check.
This catches an incorrect gain curve even if all normalized PCM vectors
trace the expected arc. WebKit candidates also require a stereo witness
for every measured strike. These checks measure continuity. They do not
measure musical preference.

### Soft steel-string guitar

The [Meta Steel Guitar v1.0.1 WAV archive](https://github.com/facebookincubator/Meta-open-sound/releases/download/meta-steel-guitar-v1.0.1/meta-open-sound-meta-steel-guitar-wav.zip)
contains 375 individual notes under CC0. Keyboardia takes 15 soft
recordings from its Vel01 layer, one at each of the original Martin pitches.
MIDI 37 adds a spectral extension of the soft E2 to match the existing
modeled Martin E2 extension. Both low extensions retain their source
recordings' durations. Only 15 of the 16 added mappings are new performances.

Velocities 1–7 use the soft recording, 8–39 use a measured blend and 40–127
use the original Martin recording. The velocity filter and the separate key
balance still shape the output. The previous single-take manifest can be
recovered exactly by rolling back the key balance and then the soft layer.
The recipe in `guitar-dynamics.json` binds the archive, license, individual
sources, changes in gain and pitch, and the output bytes.

From `app/`, use Python 3.11 or later, NumPy and SciPy at the versions in
`remediation-receipts/modeled-roots.json`, and FFmpeg 7.1.5 with libmp3lame.
Choose a new output directory for the rebuild.

```sh
python3 scripts/guitar-dynamics.py /path/to/meta-open-sound-meta-steel-guitar-wav.zip /tmp/guitar-check
npm run test:unit -- test/guitar-dynamics.test.ts test/sample-modeled-roots.test.ts
npm run audit:velocity-bank -- --check acoustic-guitar
```

The rebuild checks all 16 deliveries. The tests check the historical
mapping, compare aligned power and correlation at both sample rates and
check pitch and energy distribution at the modeled root. Neither a new
filename nor a second encode counts as another performance.

## Upper wind sustains

French horn MIDI 74 and 77 now use separate TinySOL fortissimo takes
above velocity 80. Flute MIDI 96 uses a TinySOL mezzo-forte take above
velocity 76. The lower side of each crossfade retains the original VSCO
performance. All three additions are continuous recordings of the target
pitch and use the ordinary sustained articulation. The flute has a measured
pitch and level correction over the hold. None of these takes loops.

[The source notice](rights/tinysol-6.0.md) identifies the license and
published checksums. `wind-dynamics.json` binds the source WAV and delivery
MP3 hashes, trim, retuning, level and flute correction curves. The script
expects the `Winds` and `Brass` directories under the source path. Use the
Python, NumPy, SciPy and FFmpeg environment described above for guitar.
From `app/`, rebuild into a new directory and check the delivered banks.

```sh
python3 scripts/wind-dynamics.py /path/to/unpacked/TinySOL /tmp/wind-check
npm run test:unit -- test/wind-dynamics.test.ts test/check-wind-sustain.test.ts
```

Check the three loud takes at velocity 100. The optional bank directory
contains both instrument subdirectories and defaults to `public/instruments`.

```sh
node --import tsx scripts/check-wind-sustain.ts
node --import tsx scripts/check-wind-sustain.ts /path/to/candidate-banks
```

An alternate take can sound through the entire 650 ms velocity check and
fall silent halfway through a held note. This check loads the bank into the
production sampler and holds each note for 3.75 seconds at 44.1 and 48 kHz.
It requires stereo RMS above −70 dBFS in the early window (100–650 ms) and
in every 100 ms window from 2.8 to 3.6 seconds. JSON `null` denotes digital
silence. Run the velocity and pitch checks separately.
