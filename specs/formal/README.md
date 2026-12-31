# Keyboardia safety models

Start with the [transition map](../../docs/STATE-MACHINES.md). The checker reads ordinary TLA+ modules and TLC configurations. It uses Everystate for exhaustive enumeration and trace conformance. This is development tooling and adds no imports to the browser or Worker.

## Reproduce

Use Node 24 from the repository root. The app and the checker have separate lockfiles.

```sh
(cd app && npm ci)
(cd specs/formal && npm ci --ignore-scripts && npm test -- /tmp/results.json /tmp/graphs)
```

Both output paths are optional. The JSON includes the reachable-state counts, negative counterexamples and trace outcomes. The graph directory contains a Graphviz file per normal model. Counts sum distinct states from separate graphs. They are not a count of application states.

Each model has an adjacent normal configuration. The runner also changes the `Fault` constant to each quoted fault used in the module. A negative control must exit with an invariant violation, identify the configured invariant and provide a counterexample. A syntax error or timeout fails the check. To reproduce one failure with TLC, copy the configuration to a scratch directory, replace `"none"` with a fault such as `"grow"` in CacheGrowth, then run TLC with `-config` pointing to that copy.

## Scope

- All models use finite projections. Standalone models use at most two owners or three generations, three local revisions, two cache keys with a hard limit of three blocks, and one primary plus one background sample. The cache model abstracts away reference preference and LRU order. The load model allows either decode result to arrive first.
- The interaction models focus on one handoff and a small number of simultaneous operations. Ensemble combines the eleven ownership boundaries, without multiplying their full graphs together. SaveReplay admits one peer toggle or tempo update around a single captured gesture.
- Eight traces run directly against production modules in `observe.mjs`. Seven come from app tests and nine from Worker tests. Each of the 23 models requires a primary trace. An extra Worker trace covers the opposite arrival order for RejectedCapture. The separate hand-written Ensemble scenario in `scenarios.json` cannot satisfy this requirement. Each trace must match in full, then fail at the last observation when one value changes.
- These are safety checks. Terminal states are expected. The models make no fairness, eventual-delivery or permanent-partition claims. The tests in the application remain necessary to exercise real APIs, network and storage behavior.

## Compare the fixtures with running code

The checker replays saved observations. Run the producing tests too. They compare the same JSON with observations from actual session transitions, the transport, playback controls and the local Worker. Both checks matter. A conforming fixture can become stale when the implementation changes.

```sh
cd app
npm run test:unit -- session-load-race-patterns session.persistence multiplayer-transport StepSequencer.playback-lifecycle
(cd test/integration && npm ci && npm test -- --maxWorkers=1 formal-client-traces formal-ensemble editor-delivery)
```

CI runs the checker with the unit suite. Changes to [Worker fixtures](clients/worker-traces.json) also select Worker integration tests. See the [client and room models](clients/README.md) for the message schedules.

The browser suite exercises two separate storage contexts, including a dropped acknowledgement, a disconnect, simultaneous toggles and autosave conflicts. It checks both editors against a separate HTTP read and repeats the check after advancing the browser clocks through the save delay. Install the Playwright browsers for the app first, then run from `app`.

```sh
npm run test:e2e:full-stack -- e2e/multiplayer.spec.ts --grep 'Delivery order' --project=chromium --project=webkit --no-deps --workers=1
```
