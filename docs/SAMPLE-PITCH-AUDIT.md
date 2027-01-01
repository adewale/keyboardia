# Reproducing the 44-finding audit

The reference commit is `ed91af6d13a961605b733d9069e0e4ae3335425c`.
Use Node 24 and the locked dependencies. From `app/` run the following commands
with a clean checkout. The first report deliberately bypasses every waiver.

```sh
node --import tsx scripts/validate-sample-quality.ts --strict --no-baseline --require-clean-subject \
  --json /tmp/after.json --markdown /tmp/after.md
node --import tsx scripts/verify-sampled-tuning.ts --verify > /tmp/tuning.jsonl
npm run validate:instruments
npx vitest run test/{sample-pan-rebuild,slap-bass-samples,sample-quality-cli}.test.ts
```

The first two commands measure different things. The audit estimates playback
pitch from the source and its mapping. The verifier renders the exact playback
rate at 44.1 and 48 kHz. Each correction must improve both pitch observations
and finish within 5 cents of the target. Three independent measurements of the
root must all improve and reproduce the requested shift within 1 cent.
A bend or competing resonance can leave a larger error in an individual window.
For example, one D4 steel pan strike still measures about 13 cents sharp in
the early window, down from 21 cents. The new finger-bass bounds also require
each of the three rendered windows to finish within 10 cents.

## Separate analyzer changes from playback changes

Use a second worktree to run the old evaluator and the new evaluator on the
same assets. The control worktree intentionally contains only the measurement
overlay. The before and after trees remain clean. From the candidate's `app/`
directory run the following in Bash.

```bash
base=ed91af6d13a961605b733d9069e0e4ae3335425c
root=$(mktemp -d)
git worktree add --detach "$root/reference" "$base"
ln -s "$PWD/node_modules" "$root/reference/app/node_modules"
(
  cd "$root/reference/app"
  node --import tsx scripts/validate-sample-quality.ts --no-baseline \
    --json /tmp/before.json --markdown /tmp/before.md
)
cp scripts/{harmonic-pitch-evidence,modal-pitch-evidence,sample-analysis-fft,sample-quality-core,sample-quality-baseline-core,bind-sample-quality-dispositions,validate-sample-quality}.ts \
  "$root/reference/app/scripts/"
(
  cd "$root/reference/app"
  node --import tsx scripts/validate-sample-quality.ts --no-baseline \
    --json /tmp/control.json --markdown /tmp/control.md
)
node --import tsx scripts/sample-finding-delta.ts \
  /tmp/before.json /tmp/control.json /tmp/after.json > /tmp/delta.json
```

The comparison rejects missing mappings, changed thresholds, insufficient
pitch evidence, waived findings and evaluator mismatches between control and
delivery. It handles pitch and range findings. It follows an exchanged take
through its original note and velocity layer. The curation check separately
verifies both sets of files against the original hashes and recipe groups.

| Measurement | Review flags | Errors |
| --- | ---: | ---: |
| Original analyzer and assets | 44 | 0 |
| Current analyzer on original assets | 55 | 0 |
| Current analyzer and delivered assets | 0 | 0 |

Of the 44 original flags, 18 clear on the control. Another 26 clear only
after changing audio or playback. Two steel pan strikes in the first group
also received verified playback changes. The control uncovered 29 additional
flat finger-bass recordings. All 29 passed after tuning. The comparison
counts each finding once and records delivery changes separately.

## Checking the last eight repairs

Repeat the comparison with `base=dfe42eb38b58e897be3f842280bcca6b0a03f29f`.
Both evaluators flag the same seven steel pan files and the slap bass range
on this intermediate revision. All eight pass on the final delivery. The
shipped baseline has no waivers. An instrument-only audit uses the same
piano loudness reference as the complete audit, even when the selected
instrument is the only one in the output.

### Steel pan

Six C♯4 strikes have competing resonances. The dominant peak can switch
from flat to sharp or sit more than 50 cents from the target. One E5
starts sharp and ends flat. The archived files still fail the static
tuning checks. Moving the entire spectrum would also detune upper modes.

For these seven takes the offline builder starts from the original lossless
jSteelDrum recordings (The Unlicense). It requires evidence of both the
fundamental and its octave, leaves the first 12 ms of the strike intact
and reduces phase drift around the fundamental in both channels together.
The correction retains 1/16 of the movement in that band. The original
amplitude variations and upper resonances remain. The manifest, velocity
zones and round-robin choices stay the same.

At both rates the tests decode the old and new files. They require both
pitch estimates and three independent spectral measurements to land within
5 cents. Overlapping 300 ms windows must stay within 10 cents. Checks also
bound the change in the octave, stereo correlation, level, brightness and
time to reach 1%, 90% and 99% of the energy. The old files live outside
the web build under `sample-pipeline/remediation-receipts/controls/`.

### Slap bass

All 45 notes from MIDI 28 to 72 remain playable. The initial D2 and A4
additions reduced the number of notes stretched more than six semitones
from twelve to four. Adding a G♯1 mapping at MIDI 32 brings that count to
zero. The maximum distance to a sample is four semitones. The report now
retains the measured range overhang even when it passes.

G♯1 is a synthesized extension of the CC0 Growlybass D take. This bass
sounds an octave below its written pitch. The builder measures the string
harmonics over time, reconstructs the lower note and keeps the recorded
attack and high-frequency noise. This avoids lengthening the strike by
slowing the whole recording. At both rates, for each changed note from
MIDI 28 to 34, tests compare attack correlation, brightness and the time
to reach 95% of the energy against the native D take. All three must improve
over the previous mapping. The tests separately verify the pitch through
several harmonics after the attack, since the short low notes provide too
few cycles for the general pitch estimator.

### Rebuilding

The source revisions, licenses and hashes are pinned in
`sample-pipeline/remediation-receipts/steel-pan-rebuilds.json` and
`sample-pipeline/slap-bass-sources.json`. With those source checkouts and
the specified encoder, run the following in `app/`. Each output directory
must be new. The scripts check the resulting file hashes. No source
download or synthesis runs in the browser.

```sh
node --import tsx scripts/sample-pan-rebuild.ts "$PAN/jSteelDrum-flac-sfz" "$root/pan"
node --import tsx scripts/slap-bass-samples.ts "$GROWLYBASS" "$root/bass"
```

The measurements address technical defects. They do not rate listener preference.
