# Stack A identity gate

This gate verifies that the CSS-only Stack A refactor preserves the explicitly
covered rendered and interactive contracts. It compares the merge base with
the working tree in the same canonical browser process across the states in
the reviewed identity manifest.

## Run it

```sh
npm run test:identity
```

The comparison server creates a temporary worktree at the merge base, builds
both revisions, and serves them at `/base` and `/head`. It removes the worktree
when the run finishes. Set `STACK_A_BASE_REF` to compare against a ref other
than `origin/main`. If the default local ports are occupied, set
`STACK_A_COMPARISON_PORT`, `STACK_A_BASE_PRODUCT_PORT`, and
`STACK_A_HEAD_PRODUCT_PORT` to three free ports.

## What is compared

Every state must preserve all three contracts:

- viewport screenshot pixels with at most 6/255 per-channel raster noise;
- the Playwright ARIA snapshot;
- computed presentation styles and element geometry.

The screenshot comparator requires zero pixels beyond that narrow channel
allowance. It reports the raw pixel count and largest observed channel delta on
failure. Computed styles and geometry remain exact, so the tolerance cannot
hide a CSS value or layout change. Finite animations are advanced
to their end state and infinite animations are paused at time zero before
capture.

The reviewed manifest covers desktop, mobile portrait, and both narrow and wide
mobile landscape, including
open, closed, selected, focused, disabled, reduced-motion, and interaction
outcomes. Failed runs retain before, after, diff, screenshot, and trace
artifacts.

## Why a catalogue instead of Storybook

The repository did not have Storybook and installing new Storybook packages was
not available in the implementation environment. `stack-a.html` and
`src/stack-a-catalog/` provide the relevant Storybook property here: isolated,
named, deterministic component states driven by real controls. The catalogue
has a separate Vite entry and is not part of the production application bundle.

Storybook can replace the catalogue later without changing the identity
manifest or the three comparison contracts.

## One-PR bootstrap and future authority

The merge base for this first PR predates the harness. To make its before/after
comparison possible, the server copies only the catalogue and Vite entry into
that temporary base checkout; it never copies components or product CSS.

Once the harness exists in the merge base, the server uses the base-owned
catalogue and checks protected identity files for changes. Land harness
updates as explicit prerequisite PRs using `STACK_A_ALLOW_HARNESS_CHANGES=1`.
The comparison server lists the single-PR migrations by exact merge base.

Portrait and landscape entries exercise responsive CSS in canonical Chromium.
A separate mobile-WebKit project uses emulated touch (`hasTouch`). Neither lane
claims physical-device safe-area, browser-chrome, audio, or gesture coverage.

## Comparing the 99 and 102 instrument catalogues

For the migration from `aa67598560f8eaf2509a3ad4bc73edee2f8bea8a`, the
protected files that can change are the comparison server, its catalogue
fixture and the manifest. The temporary reference build adds Harp, Flute
and Clarinet to its own catalogue.
This gives both versions of the picker the same input. The fixture checks the
entire catalogue against those three insertions and the entire manifest
against the two button count changes. The base keeps its components and CSS.
The comparison server reports `catalogFixture: true` and refuses to generate
historical Stack B receipts with this input.

The comparison still checks every identity state. To review the actual
change in button positions, compare the Linux Chromium `sample-picker`
snapshots in `e2e/visual.spec.ts-snapshots` across the two commits. The
fixture expires at any other merge base.

## Comparing the Upright Bass label

At merge base `b760cfc63d096c9e9ad28e6aed862e17b7b6d87e`, the temporary
reference catalogue uses `Upright Bass` for the existing `sampled:finger-bass`
entry. The server derives that reference from the base catalogue and requires
an exact match to the candidate after changing the one label and adding its
compatibility comment. Only the fixture and its server wiring can change
among protected files. The picker components, CSS, comparison rules, state
manifest and test inventory retain their existing checks.

The fixture cannot write historical receipts and expires at any other merge
base. Review the visible label change in the Linux Chromium `sample-picker`
and `desktop-wide` snapshots under `e2e/visual.spec.ts-snapshots`.

## Comparing step durations

At merge base `ed696e1fb048914be65ee31c3f5deb50d62931ee`, the temporary
reference menu derives the new labels from four steps per beat. It includes
the new group heading and accessible names. The server checks the entire
candidate dropdown against that reference, including the preset values,
their order and the rendering code. The original visual comparison caught
the intentional change in `step-count-open`.

Only the fixture and its server wiring may change among protected files.
The fixture cannot write historical receipts and expires at any other merge
base. The pixel, geometry and accessibility comparisons run as usual.
