---- MODULE SaveRace ----
EXTENDS Naturals, FiniteSets
CONSTANT Fault
\* Two editors touch different fields. A captured grid contains one fresh
\* edit plus the values visible at capture. A socket updates just one field.
Editors == {1,2}
VARIABLES rev, grid, captured, base, written, acked, failed
Init == /\ rev = 0 /\ grid = {} /\ captured = [i \in Editors |-> {}]
        /\ base = [i \in Editors |-> 0] /\ written = {} /\ acked = {} /\ failed = {}
Capture(i) ==
    /\ captured[i] = {} /\ captured' = [captured EXCEPT ![i] = grid \cup {i}]
    /\ base' = [base EXCEPT ![i] = rev]
    /\ UNCHANGED <<rev, grid, written, acked, failed>>
Write(i, method, reply) ==
    LET duplicate == i \in written
        allowed == method = "ws" \/ base[i] = rev \/ Fault = "stale"
        change == allowed /\ (~duplicate \/ Fault = "repeat")
        ok == duplicate \/ allowed \/ (Fault = "conflict" /\ i \in failed)
    IN /\ i \in captured[i] /\ i \notin acked
       /\ grid' = IF ~change THEN grid ELSE IF method = "ws" THEN grid \cup {i} ELSE captured[i]
       /\ rev' = IF change THEN rev + 1 ELSE rev
       /\ written' = IF change THEN written \cup {i} ELSE written
       /\ acked' = IF ok /\ reply THEN acked \cup {i} ELSE acked
       /\ failed' = IF ~ok THEN failed \cup {i} ELSE failed
       /\ UNCHANGED <<captured, base>>
Next == \E i \in Editors : Capture(i) \/ \E method \in {"ws", "put"}, reply \in BOOLEAN : Write(i, method, reply)
PreserveEdits == acked \subseteq grid /\ written = grid /\ Cardinality(written) = rev
====
