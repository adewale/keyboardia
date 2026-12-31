---- MODULE Preparation ----
EXTENDS Naturals
CONSTANT Fault
\* A prewarm for track A may overlap Play and a peer switching to track B.
\* owner identifies the native graph. Retrying warm-up must reuse it.
VARIABLES track, job, wanted, joined, started, failed, owner
Init == /\ track = 1 /\ job = 1 /\ wanted = FALSE /\ joined = 0
        /\ started = 0 /\ failed = FALSE /\ owner = 1
Play == /\ ~wanted /\ started = 0 /\ wanted' = TRUE
        /\ UNCHANGED <<track, job, joined, started, failed, owner>>
Swap == /\ track = 1 /\ started = 0 /\ track' = 2
        /\ UNCHANGED <<job, wanted, joined, started, failed, owner>>
Prepare ==
    /\ wanted /\ joined = 0 /\ started = 0
    /\ job \in {0, track} \/ Fault = "share"
    /\ job' = IF job = 0 THEN track ELSE job
    /\ joined' = track
    /\ owner' = IF failed /\ Fault = "retry" THEN 2 ELSE owner
    /\ UNCHANGED <<track, wanted, started, failed>>
Finish(ok) ==
    /\ job # 0 /\ job' = 0 /\ failed' = ~ok /\ joined' = 0
    /\ started' = IF ok /\ joined # 0 /\ (job = track \/ Fault = "unchecked")
                  THEN job ELSE 0
    /\ wanted' = (wanted /\ started' = 0 /\ (joined = 0 \/ job # track))
    /\ UNCHANGED <<track, owner>>
Next == Play \/ Swap \/ Prepare \/ \E ok \in BOOLEAN : Finish(ok)
CorrectRenderer ==
    /\ owner = 1
    /\ started \in {0, track}
    /\ joined # 0 => wanted /\ job = joined
====
