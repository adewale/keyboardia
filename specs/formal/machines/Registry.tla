---- MODULE Registry ----
EXTENDS Naturals
CONSTANT Fault
\* A late callback carries the registration it closed over. A key can be reused.
VARIABLES registered, view, pending, publisher
Init == /\ registered = 1 /\ view = "idle" /\ pending = {} /\ publisher = 0

Load == /\ registered # 0 /\ view \in {"idle", "error"}
        /\ view' = "loading" /\ pending' = pending \cup {registered}
        /\ publisher' = registered /\ UNCHANGED registered
Dispose == /\ registered # 0
           /\ registered' = 0 /\ view' = "idle" /\ publisher' = 0
           /\ UNCHANGED pending
Register == /\ registered = 0 /\ 2 \notin pending
            /\ registered' = 2 /\ UNCHANGED <<view, pending, publisher>>
Complete(k, result) ==
    /\ k \in pending
    /\ pending' = pending \ {k}
    /\ IF k = registered \/ (Fault = "dispose" /\ registered = 0)
                         \/ (Fault = "reuse" /\ registered # 0)
       THEN /\ view' = result /\ publisher' = k
       ELSE UNCHANGED <<view, publisher>>
    /\ UNCHANGED registered

Next == Load \/ Dispose \/ Register
        \/ \E k \in 1..2, result \in {"ready", "error"} : Complete(k, result)
Owner == /\ registered = 0 => view = "idle"
         /\ view # "idle" => publisher = registered
====
