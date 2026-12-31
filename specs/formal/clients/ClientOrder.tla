---- MODULE ClientOrder ----
EXTENDS Naturals
CONSTANT Fault
\* Two editors have equal local sequence numbers. A receives the room's
\* revisions, with a delayed command or missing echo and one replacement.
VARIABLES kind, owner, room, rev, sent, processed, peer, visible, seen, pending, caughtUp, connected
Apply(value, author) ==
    CASE kind = "toggle" -> 1 - value
      [] kind = "tempo" -> IF author = 1 THEN 138 ELSE 145
      [] OTHER -> author
Init ==
    /\ kind \in {"toggle", "tempo", "title"} /\ owner = 1 /\ room = 0 /\ rev = 0
    /\ sent = FALSE /\ processed = FALSE /\ peer = FALSE /\ visible = 0
    /\ seen = 0 /\ pending = FALSE /\ caughtUp = TRUE /\ connected = TRUE
Local ==
    /\ ~sent /\ sent' = TRUE /\ pending' = TRUE /\ visible' = Apply(visible, 1)
    /\ caughtUp' = FALSE
    /\ UNCHANGED <<kind, owner, room, rev, processed, peer, seen, connected>>
Commit(i, delivered) ==
    LET received == delivered /\ connected /\ seen = rev
    IN /\ IF i = 1 THEN sent /\ ~processed ELSE ~peer
       /\ processed' = (processed \/ i = 1) /\ peer' = (peer \/ i = 2)
       /\ room' = Apply(room, i) /\ rev' = rev + 1
       /\ pending' = (pending /\ ~(received /\ (i = 1 \/ Fault = "borrow")))
       /\ seen' = IF received THEN rev' ELSE seen
       /\ visible' = IF received THEN room' ELSE visible
       /\ caughtUp' = (received /\ ~pending')
       /\ UNCHANGED <<kind, owner, sent, connected>>
Replace ==
    /\ owner = 1 /\ owner' = 2 /\ connected' = TRUE /\ caughtUp' = FALSE
    /\ UNCHANGED <<kind,room,rev,sent,processed,peer,visible,seen,pending>>
LateClose ==
    /\ owner = 2 /\ connected' = (Fault # "close")
    /\ UNCHANGED <<kind,owner,room,rev,sent,processed,peer,visible,seen,pending,caughtUp>>
Grant ==
    /\ connected
    /\ pending' = (pending /\ (~processed \/ (Fault = "retitle" /\ kind = "title")
                               \/ (Fault = "retoggle" /\ kind = "toggle")
                               \/ (Fault = "retempo" /\ kind = "tempo")) /\ Fault # "discard")
    /\ visible' = IF pending' THEN Apply(room, 1) ELSE room
    /\ caughtUp' = TRUE /\ seen' = rev
    /\ UNCHANGED <<kind, owner, room, rev, sent, processed, peer, connected>>
Next == Local \/ Replace \/ LateClose \/ Grant
        \/ \E i \in 1..2, delivered \in BOOLEAN : Commit(i, delivered)
OwnProjection ==
    /\ connected
    /\ sent /\ ~processed => pending
    /\ caughtUp => seen = rev /\ visible = (IF sent /\ ~processed THEN Apply(room, 1) ELSE room)
====
