---- MODULE Delivery ----
EXTENDS Naturals
CONSTANT Fault
\* Confirmed sequence 2 cannot be retired by snapshot 1. This models
\* one tracked mutation before its age-based expiration.
VARIABLES state, confirmed, seen
Init == state = "empty" /\ confirmed = 0 /\ seen = 0
Send == /\ state = "empty" /\ state' = "pending" /\ UNCHANGED <<confirmed, seen>>
Echo(s) == /\ state = "pending" /\ state' = "confirmed" /\ confirmed' = s
           /\ UNCHANGED seen
Snapshot(s) ==
    /\ state \in {"pending", "confirmed"}
    /\ seen' = s
    /\ state' = IF (state = "confirmed" /\ (s >= confirmed \/ Fault = "stale"))
                   \/ (state = "pending" /\ Fault = "clearPending")
                THEN "retired" ELSE state
    /\ UNCHANGED confirmed
Next == Send \/ \E s \in 1..2 : Echo(s) \/ Snapshot(s)
RetainUncovered == state = "retired" => confirmed > 0 /\ seen >= confirmed
====
