# Two editors and one room

The [suite](../README.md) checks each bounded projection independently. Editor IDs represent distinct browser contexts. Socket callbacks, HTTP receipts and durable state have different lifetimes.

| Model | Choices and bounds | Invariant |
|---|---|---|
| [SharedSession](SharedSession.tla) | Two clients toggle either the same note or independent notes once. Each can lose replies, reconnect and recover. The room may wake from storage. | The author history determines the grid. Uncommitted gestures remain pending. A caught-up client sees the room grid. |
| [ClientOrder](ClientOrder.tla) | Each author makes one toggle, tempo change or rename. Both have local sequence number 1. A command or echo may be delayed, a snapshot can arrive before either commit, and the first socket can close late. | Only a matching receipt retires a local command. A snapshot plus its outstanding edits yields the correct view. |
| [SocketRoom](SocketRoom.tla) | Four sockets, three players, two available slots. Two sockets belong to one identity. Capacity checks race with admission, retirement, failed sends, a late close and wake. | The current roster stays within capacity and excludes retired sockets. Playing sockets are live and the new owner survives a late close. |
| [SaveRace](SaveRace.tla) | Two editors change different fields. Both can submit a captured grid or a socket edit, lose a response, retry or conflict. | Every acknowledged edit is present. A duplicate leaves the revision unchanged. A successful PUT matches the whole saved grid. |
| [WriteReceipt](WriteReceipt.tla) | One title change or grid save followed by another save. Permit response loss, wake and a peer writing the same or a different tempo. | The next edit succeeds after an owned commit. A peer revision cannot authorize the old writer's next replacement. |
| [RejectedCapture](RejectedCapture.tla) | A rejected operation at sequence 2 and a delayed capture spanning 1–3 compete with a fresh capture starting at 3. The room may wake before either save or before a delayed replay. | The old capture and rejected command cannot reappear. The fresh save still succeeds. |

## Interpreting the traces

[Worker fixtures](worker-traces.json) are checked both by Everystate and by the [client](../../../app/test/integration/formal-client-traces.test.ts) and [Ensemble](../../../app/test/integration/formal-ensemble.test.ts) integration tests. Each test compares observations from a local Durable Object with the same values the model must produce. The delivery tests control message order and run the production client and reducer. Both editors in SharedSession run in one test process, so the set of outstanding IDs is the union of the two client streams. The browser suite exercises isolated contexts separately.

- SharedSession holds both local toggles on one cell. The first author loses the acknowledgement, the room wakes and the second author commits. Both editors end with the cell off and both receipts survive.
- ClientOrder gives both writers command number 1. A peer's 145 BPM arrives before the local 138 BPM. The local edit must remain pending across that broadcast and project onto the next snapshot. The untouched 120 BPM value maps to zero in this model.
- SocketRoom fills eight seats to leave two free. Each Check observes the roster before an upgrade. Grant reads the new socket's snapshot. A test capability distinguishes two sockets with the same player ID, so a stale socket cannot masquerade as its replacement after wake.
- SaveRace loses the first PUT response. The second writer gets a conflict, then sends the missing edit on its socket. Retrying the first PUT now conflicts too because it omits the peer's step. Redelivering the first socket command leaves both steps in the grid at revision 2.
- [SaveReplay](../interactions/SaveReplay.tla) starts with a queued toggle. The HTTP save finishes and a peer changes the tempo before the socket opens. The browser must recognize the receipt in the initial snapshot and avoid replaying the toggle.
- [Ensemble](../interactions/Ensemble.tla) switches rooms with an instrument load still pending. The old completion must leave the replacement bank loading until its own decode completes.
- WriteReceipt starts at 120 BPM, commits 130, loses the HTTP reply, evicts the Durable Object and retries. The next save must use revision 1 and persist 135 at revision 2.
- RejectedCapture rejects a malformed tempo at revision 0. The next read after eviction must still show 120. A delayed replacement containing the rejection returns 409. A subsequent replacement without it can save 140. The second trace reverses those writes. The old request now matches the saved grid and returns 200 unchanged, leaving the revision and the original writer’s receipt intact. A different grid still returns 409.

A retry is correlated by identity, which provides no authentication. A sequence prefix relies on ordered delivery within one stream. The implementation retains 128 recent streams, with grid and title streams counted separately. These models stay inside that limit and the offline queue's age and size limits. They do not claim to check legacy clients, unbounded history, permanent disconnection, KV propagation timing or every possible interleaving across projections.
