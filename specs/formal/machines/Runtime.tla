---- MODULE Runtime ----
EXTENDS Naturals
CONSTANT Fault
\* Each of two starts owns both base initialization and later preparation.
VARIABLES generation, status, jobs, owner
Init == generation = 0 /\ status = "locked" /\ jobs = {} /\ owner = 0
Start == /\ generation < 3 /\ status \in {"locked", "disposed", "failed"}
         /\ generation' = generation + 1 /\ owner' = generation'
         /\ status' = "starting" /\ jobs' = jobs \cup {generation'}
Prepare == /\ status \in {"base-ready", "ready"}
           /\ status' = "preparing" /\ jobs' = jobs \cup {generation}
           /\ UNCHANGED <<generation, owner>>
Complete(k, ok) ==
    /\ k \in jobs /\ jobs' = jobs \ {k}
    /\ IF k = generation \/ (ok /\ Fault = "lateReady") \/ (~ok /\ Fault = "lateFailure")
       THEN /\ status' = IF ~ok THEN "failed"
                         ELSE IF status = "starting" THEN "base-ready" ELSE "ready"
            /\ owner' = k
       ELSE UNCHANGED <<status, owner>>
    /\ UNCHANGED generation
Dispose == /\ status # "disposed" /\ generation' = generation + 1
           /\ owner' = generation' /\ status' = "disposed" /\ UNCHANGED jobs
Next == Start \/ Prepare \/ Dispose \/ \E k \in 1..3, ok \in BOOLEAN : Complete(k, ok)
Fresh == owner = generation
====
