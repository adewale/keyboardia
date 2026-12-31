# State boundaries in Keyboardia

This map describes observable transitions in the browser and Worker. Each linked TLA+ model is a finite safety specification. See the [verification instructions](../specs/formal/README.md) for the bounds, fault controls and code-backed traces.

## Eleven local machines

| Model | Implementation under app/src | States and transitions | Safety question |
|---|---|---|---|
| [Registry](../specs/formal/machines/Registry.tla) | audio/sampled-instrument.ts, SampledInstrumentRegistry | register → idle → loading → ready or error → retry. Dispose unregisters the instrument. | Can an obsolete load publish into a new owner of the same key? |
| [SampleLoad](../specs/formal/machines/SampleLoad.tla) | audio/sampled-instrument.ts, SampledInstrument | loading → priority-ready → complete or degraded → retry. The model covers a failed background mapping after priority success. Production can also degrade on a manifest or priority failure. | Can a partial or retired bank be advertised as complete? |
| [CacheGrowth](../specs/formal/machines/CacheGrowth.tla) | audio/lru-sample-cache.ts | absent → inserted → replaced or evicted. Acquire and release affect eviction preference. | Do retained bytes still fit the hard limit after replacement? |
| [Runtime](../specs/formal/machines/Runtime.tla) | audio/audio-runtime-readiness.ts | locked → starting → base ready → preparing → ready. Dispose can invalidate a start. A later prepare failure can retry on the same graph. | Does a completion belong to the active generation? |
| [Playback](../specs/formal/machines/Playback.tla) | components/StepSequencer.tsx | stopped → requested → running. Pause invalidates the pending start while warm-up may still finish. A new play can queue a restart. | Can an obsolete request start playback? |
| [ActionLatch](../specs/formal/machines/ActionLatch.tla) | utils/AsyncActionLatch.ts and App.tsx | idle → active → canceled or settled. Cancel invalidates callbacks while retaining ownership until settlement. | Can canceled work publish, or its replacement run concurrently? |
| [SessionLoad](../specs/formal/machines/SessionLoad.tla) | hooks/useSession.ts | idle → loading → applying → ready. The model requires a later navigation to supersede the earlier view. | Can an old grid be saved into a new session before React applies the load? |
| [SessionQueue](../specs/formal/machines/SessionQueue.tla) | sync/session.ts | clean → debounced → writing → saved or queued for retry. Another edit can arrive during a write. | Does failure or success of the old write erase the newest capture? |
| [Transport](../specs/formal/machines/Transport.tla) | sync/multiplayer.ts | offline → opening → open → retiring. Old events can arrive during a redial. | Can an old open or close callback claim the new socket? |
| [Recovery](../specs/formal/machines/Recovery.tla) | sync/RecoveryManager.ts | gap → request → reply, timeout or disconnect. A send that throws or returns false releases the latch immediately. The debounce interval is abstracted away. | Can a request remain latched when no reply is possible? |
| [Delivery](../specs/formal/machines/Delivery.tla) | sync/mutation-tracker.ts | pending → confirmed with server sequence → retired by a covering snapshot. | Does a stale snapshot discard an uncovered mutation? |

## Where the machines meet

- [BankHandoff](../specs/formal/interactions/BankHandoff.tla) follows a track from registration through decode, cache, readiness and playback. Swap and stop are allowed during preparation.
- [Preparation](../specs/formal/interactions/Preparation.tla) follows a prewarm, a Play request and a peer swapping renderers. It separates sharing the same in-flight work from checking the current tracks at scheduler start. One failure can be followed by a retry on the same native graph.
- [EditorHandoff](../specs/formal/interactions/EditorHandoff.tla) follows New or Remix from capture through save and a delayed switch. Another local edit can appear during either wait. This is a requirement on durable grid revisions. A separate session rename is outside this model, as are the transient loading and saving labels.
- [RoomHandoff](../specs/formal/interactions/RoomHandoff.tla) follows an edit from offline queuing through send, commit, receipt, recovery and reconnect.
- [Ensemble](../specs/formal/interactions/Ensemble.tla) combines projections of all eleven. It allows an old decode to finish on either side of a session replacement while a save, recovery or play request is pending.
- [SaveReplay](../specs/formal/interactions/SaveReplay.tla) follows one gesture through a whole-grid save, a peer edit, a snapshot, replay and the next save. Equal note values alone cannot identify the author.

## Concrete failure paths

The audio preparation tests cover competing track lists, a failed preparation followed by retry on the same graph and obsolete initialization callbacks after disposal. The playback lifecycle tests cover changing tracks before the scheduler starts and invoking retained Media Session handlers after cleanup. See [audio-runtime-preparation.test.ts](../app/src/audio/audio-runtime-preparation.test.ts) and [StepSequencer.playback-lifecycle.test.tsx](../app/src/components/StepSequencer.playback-lifecycle.test.tsx).

Growing a one-block cache entry to three blocks next to an existing two-block entry used to exceed a three-block limit. Replacements now follow the same admission checks as new entries while retaining the replaced key's owners. A removed instrument could also report readiness or background degradation after another registration took its name. The registry now verifies object ownership before publishing. Concurrent manifest callers share one settled success or failure, and an old request cannot clear the next generation's promise.

A refused or throwing snapshot send previously left recovery waiting for a response. The failed request now releases its own timer and debounce. A synchronous redial that already owns a different timer is left alone. Focused regression cases exercise these paths in the cache, sampled-instrument loading and recovery test files.

## Multiple editors

A network failure separates a local gesture from its delivery, application and acknowledgement. The six [network models](../specs/formal/clients/README.md) explore those boundaries. The implementation lives in `app/src/sync` and `app/src/worker`. A client identifies edits by editor, stream and sequence. The room retains a bounded prefix for each recent stream and reports those prefixes during recovery. Working from equivalent note values alone would incorrectly suppress a second author's toggle.

An HTTP write also has a conditional base revision. A lost response can be retried with the same identity. A rejection may leave the base unchanged, so the Worker records rejected ranges independently and checks delayed captures against them. The Worker integration tests compare two such histories with the exact same JSON observations checked by the models.
