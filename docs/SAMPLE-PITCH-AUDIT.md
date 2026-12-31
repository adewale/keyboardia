# Reproducing the 44-finding audit

The reference commit is `ed91af6d13a961605b733d9069e0e4ae3335425c`.
Use Node 24 and the locked dependencies. From `app/` run the following commands
with a clean checkout. The first report deliberately bypasses every waiver.

```sh
node --import tsx scripts/validate-sample-quality.ts --no-baseline --require-clean-subject \
  --json /tmp/after.json --markdown /tmp/after.md
node --import tsx scripts/verify-sampled-tuning.ts --verify > /tmp/tuning.jsonl
npm run validate:instruments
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
| Current analyzer and delivered assets | 8 | 0 |

Of the 44 original flags, 18 clear on the control. Another 18 clear only
after changing audio or playback. Two steel pan strikes in the first group
also received verified playback changes. The control uncovered 29 additional
flat finger-bass recordings. All 29 passed after tuning. The comparison
counts each finding once and records delivery changes separately.

## Remaining findings

- Four steel pan C♯4 takes change dominant resonance from flat to sharp.
  Two others have a dominant peak beyond the 50-cent correction limit.
- One steel pan E5 take starts sharp and ends slightly flat. A static shift
  that helps the attack worsens the tail.
- Slap bass still stretches MIDI 28–31 by 7–10 semitones. All 45 notes remain
  playable. The new D2 and A4 samples reduce the count over six semitones
  from twelve to four.

The regression tests replay the archived controls, inspect attack and decay,
and verify the new notes at both sample rates. The source receipts under
`app/sample-pipeline/` pin the CC0 VCSL kalimba recording, Growlybass
staccato recordings and encoder versions. The recipes run offline once the
pinned source files are available. These measurements address technical
defects and do not rate timbre.
