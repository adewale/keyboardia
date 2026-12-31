---- MODULE Transport ----
EXTENDS Naturals
CONSTANT Fault
\* Socket callbacks can fire after close(), including during redial.
VARIABLES serial, owner, opening, open, retiring
Init == serial = 0 /\ owner = 0 /\ opening = {} /\ open = 0 /\ retiring = {}
Dial == /\ serial < 2 /\ serial' = serial + 1 /\ owner' = serial'
        /\ opening' = opening \cup {owner'} /\ open' = 0
        /\ retiring' = IF owner = 0 THEN retiring ELSE retiring \cup {owner}
Ready(k) == /\ k \in opening /\ opening' = opening \ {k}
            /\ open' = IF owner = k \/ Fault = "staleOpen" THEN k ELSE open
            /\ UNCHANGED <<serial, owner, retiring>>
Close(k) ==
    /\ k = owner \/ k \in retiring
    /\ owner' = IF k = owner THEN 0 ELSE owner
    /\ retiring' = retiring \ {k} /\ opening' = opening \ {k}
    /\ open' = IF k = owner \/ Fault = "lateClose" THEN 0 ELSE open
    /\ UNCHANGED serial
Next == Dial \/ \E k \in 1..2 : Ready(k) \/ Close(k)
CurrentSocket == open = (IF owner \in opening THEN 0 ELSE owner)
====
