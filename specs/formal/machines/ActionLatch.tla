---- MODULE ActionLatch ----
EXTENDS Naturals
CONSTANT Fault
\* Cancellation invalidates the callback immediately, but ownership lasts
\* until settlement. A successful start callback lives until cancel or re-entry.
VARIABLES generation, active, current, cancelled, committed, outstanding
Init == outstanding = FALSE /\ generation = 0 /\ active = FALSE /\ current = FALSE /\ cancelled = FALSE /\ committed = FALSE
Run == /\ ~active /\ generation < 2 /\ outstanding' = TRUE /\ generation' = generation + 1
       /\ active' = TRUE /\ current' = TRUE /\ cancelled' = FALSE /\ committed' = FALSE
Cancel == /\ current /\ UNCHANGED outstanding /\ cancelled' = TRUE /\ current' = (Fault = "stale")
          /\ active' = (active /\ Fault # "unlock")
          /\ committed' = FALSE /\ UNCHANGED generation
Settle == /\ active /\ outstanding' = FALSE /\ active' = FALSE /\ committed' = current
          /\ UNCHANGED <<generation, current, cancelled>>
\* A canceled invocation with an unreturned promise still owns the latch.
Next == Run \/ Cancel \/ Settle
Exclusive == /\ (~cancelled \/ (~current /\ ~committed))
             /\ active = outstanding
====
