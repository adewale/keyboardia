---- MODULE Playback ----
EXTENDS Naturals
CONSTANT Fault
\* A second play can arrive while the first prepare() is still unresolved.
VARIABLES ticket, desired, running, pending
Init == ticket = 0 /\ desired = FALSE /\ running = 0 /\ pending = {}
Play == /\ ~desired /\ ticket < 2 /\ ticket' = ticket + 1
        /\ desired' = TRUE /\ pending' = pending \cup {ticket'} /\ UNCHANGED running
Stop == /\ desired /\ desired' = FALSE
        /\ running' = IF Fault = "keep" THEN running ELSE 0
        /\ UNCHANGED <<ticket, pending>>
Ready(k) ==
    /\ k \in pending /\ pending' = pending \ {k}
    /\ running' = IF (desired \/ Fault = "late") /\ (k = ticket \/ Fault = "old")
                  THEN k ELSE running
    /\ UNCHANGED <<ticket, desired>>
Next == Play \/ Stop \/ \E k \in pending : Ready(k)
OnlyRequested == running = 0 \/ (desired /\ running = ticket)
====
