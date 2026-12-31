---- MODULE SharedSession ----
EXTENDS Naturals
CONSTANT Fault
\* Clients 1 and 2 each toggle once. The set of lit notes represents the grid.
\* "applied" is the reference history, "receipts" is the room's saved metadata.
Clients == {1, 2}
VARIABLES same, sent, pending, applied, receipts, online, cut, grid, local, clean, woke
Note(i) == IF same THEN 1 ELSE i
Flip(bits, n) == IF n \in bits THEN bits \ {n} ELSE bits \cup {n}
Result(done) == IF same THEN (IF done = {} \/ done = Clients THEN {} ELSE {1}) ELSE done

Init ==
    /\ same \in BOOLEAN /\ sent = {} /\ pending = {} /\ applied = {} /\ receipts = {}
    /\ online = Clients /\ cut = {} /\ grid = {} /\ local = [i \in Clients |-> {}]
    /\ clean = Clients /\ woke = FALSE
Edit(i) ==
    /\ i \notin sent /\ sent' = sent \cup {i} /\ pending' = pending \cup {i}
    /\ local' = [local EXCEPT ![i] = Flip(@, Note(i))]
    /\ clean' = clean \ {i}
    /\ UNCHANGED <<same, applied, receipts, online, cut, grid, woke>>
Deliver(i, acknowledged) ==
    /\ i \in online \cap pending
    /\ applied' = applied \cup {i}
    /\ grid' = IF i \in receipts /\ Fault # "duplicate" THEN grid ELSE Flip(grid, Note(i))
    /\ receipts' = IF Fault = "sequenceOnly" THEN Clients ELSE receipts \cup {i}
    /\ pending' = IF acknowledged THEN pending \ {i} ELSE pending
    /\ local' = IF acknowledged THEN [local EXCEPT ![i] = grid'] ELSE local
    /\ clean' = IF acknowledged THEN {i} ELSE {}
    /\ UNCHANGED <<same, sent, online, cut, woke>>
Disconnect(i) ==
    /\ i \in online \ cut /\ online' = online \ {i} /\ cut' = cut \cup {i}
    /\ pending' = IF Fault = "drop" THEN pending \ {i} ELSE pending
    /\ clean' = clean \ {i}
    /\ UNCHANGED <<same, sent, applied, receipts, grid, local, woke>>
Grant(i) ==
    LET needReplay == i \in pending \ receipts
    IN /\ online' = online \cup {i}
       /\ pending' = IF needReplay THEN pending ELSE pending \ {i}
       /\ local' = [local EXCEPT ![i] = IF needReplay \/ (Fault = "replay" /\ i \in pending)
                                         THEN Flip(grid, Note(i)) ELSE grid]
       /\ clean' = IF needReplay THEN clean ELSE clean \cup {i}
       /\ UNCHANGED <<same, sent, applied, receipts, cut, grid, woke>>
Wake ==
    /\ ~woke /\ woke' = TRUE
    /\ receipts' = IF Fault = "forget" THEN {} ELSE receipts
    /\ UNCHANGED <<same, sent, pending, applied, online, cut, grid, local, clean>>
Next == Wake \/ \E i \in Clients : Edit(i) \/ Disconnect(i) \/ Grant(i)
                                \/ \E ack \in BOOLEAN : Deliver(i, ack)
Consistent ==
    /\ grid = Result(applied)
    /\ sent = applied \cup pending
    /\ \A i \in clean : local[i] = grid
====
