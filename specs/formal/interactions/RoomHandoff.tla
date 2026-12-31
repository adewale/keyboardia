---- MODULE RoomHandoff ----
EXTENDS Naturals
CONSTANT Fault
\* A single client edit traverses queue, socket, tracker and snapshot recovery.
VARIABLES connection, gate, edit, room, seen, visible
Init == /\ connection = "offline" /\ gate = FALSE /\ edit = "none"
        /\ room = 0 /\ seen = 0 /\ visible = 0
Dial == /\ connection = "offline" /\ connection' = "opening"
        /\ UNCHANGED <<gate, edit, room, seen, visible>>
Toggle == /\ edit = "none" /\ edit' = "queued" /\ visible' = 1
          /\ UNCHANGED <<connection, gate, room, seen>>
Send == /\ edit = "queued" /\ (connection = "open" \/ Fault = "beforeGrant")
        /\ edit' = "pending" /\ UNCHANGED <<connection, gate, room, seen, visible>>
Commit == /\ edit = "pending" /\ room = 0 /\ room' = 1
          /\ UNCHANGED <<connection, gate, edit, seen, visible>>
Echo == /\ room = 1 /\ connection = "open" /\ edit' = "retired" /\ seen' = room
        /\ UNCHANGED <<connection, gate, room, visible>>
Gap == /\ connection = "open" /\ gate' = TRUE
       /\ UNCHANGED <<connection, edit, room, seen, visible>>
Cut == /\ connection = "open" /\ connection' = "offline"
       /\ gate' = (gate /\ Fault = "wait")
       /\ edit' = IF edit = "pending" THEN "queued" ELSE edit
       /\ UNCHANGED <<room, seen, visible>>
Snapshot ==
    /\ connection = "opening" \/ gate
    /\ connection' = "open" /\ seen' = room /\ gate' = FALSE
    /\ edit' = IF room = 1 THEN "retired" ELSE edit
    /\ visible' = IF room = 1 /\ Fault = "retoggle" THEN 0
                  ELSE IF edit = "none" \/ Fault = "erase" THEN room ELSE 1
    /\ UNCHANGED room
Next == Dial \/ Toggle \/ Send \/ Commit \/ Echo \/ Gap \/ Cut \/ Snapshot
ConnectedView == /\ edit = "pending" \/ gate => connection = "open"
                 /\ edit # "none" => visible = 1
                 /\ seen <= room
====
