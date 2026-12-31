# Keyboardia safety models

Start with the [transition map](../../docs/STATE-MACHINES.md). The checker reads ordinary TLA+ modules and TLC configurations. It uses Everystate for exhaustive enumeration and trace conformance. This is development tooling and adds no imports to the browser or Worker.

## Reproduce

Use Node 24. From the repository root install the locked app dependencies for the production traces, then run the pinned checker in a separate tools directory.

```sh
(cd app && npm ci)
tools=$(mktemp -d)
npm install --prefix "$tools" --no-audit --no-fund everystate@0.4.14
EVERYSTATE="$tools/node_modules/.bin/everystate" node specs/formal/check.mjs "$tools/results.json" "$tools/graphs"
```

Both output paths are optional. The JSON includes the reachable-state counts, negative counterexamples and trace outcomes. The graph directory contains a Graphviz file per normal model. Counts sum distinct states from separate graphs. They are not a count of application states.

Each model has an adjacent normal configuration. The runner also changes the `Fault` constant to each quoted fault used in the module. A negative control must exit with an invariant violation, identify the configured invariant and provide a counterexample. A syntax error or timeout fails the check. To reproduce one failure with TLC, copy the configuration to a scratch directory, replace `"none"` with a fault such as `"grow"` in CacheGrowth, then run TLC with `-config` pointing to that copy.

## Scope

- All models use finite projections. Standalone models use at most two owners or three generations, three local revisions, two cache keys with a hard limit of three blocks, and one primary plus one background sample. The cache model abstracts away reference preference and LRU order. The load model allows either decode result to arrive first.
- The interaction models focus on one handoff and a small number of simultaneous operations. Ensemble combines the eleven ownership boundaries, without multiplying their full graphs together. SaveReplay admits one peer toggle or tempo update around a single captured gesture.
- `observe.mjs` runs six production classes with controlled inputs. `scenarios.json` contains separate, hand-written interaction examples. Each trace is checked step by step and must then fail at its last observation when a value is altered. A successful example proves that path is allowed, not equivalence of the entire implementation.
- These are safety checks. Terminal states are expected. The models make no fairness, eventual-delivery or permanent-partition claims. The tests in the application remain necessary to exercise real APIs, network and storage behavior.

## Multi-client verification

The [client and room models](clients/README.md) add six bounded checks. Two traces in `clients/worker-traces.json` are shared fixtures. Run their source comparisons against a local Worker as well as the checker above.

```sh
cd app/test/integration
npm ci
npm test -- --maxWorkers=1 formal-client-traces.test.ts
```

`formal-client-traces.test.ts` builds observations from production code and checks them against the fixtures. The checker verifies the fixtures against the TLA+ transition relations. Both commands are necessary to establish this link.
