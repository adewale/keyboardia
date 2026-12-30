---- MODULE SaveReplay ----
EXTENDS Naturals
CONSTANT Fault
\* A peer may send an independent equal toggle or an unrelated tempo.
\* Even a stale equal PUT cannot certify the sender's gesture.
VARIABLES phase, rev, note, peer, committed, receipt, visible, sent
Init == /\ phase = "idle" /\ rev = 0 /\ note = FALSE /\ peer = "none"
        /\ committed = FALSE /\ receipt = FALSE /\ visible = FALSE /\ sent = 0
Toggle == /\ phase = "idle" /\ visible' = TRUE /\ phase' = "queued"
          /\ UNCHANGED <<rev,note,peer,committed,receipt,sent>>
Capture == /\ phase = "queued" /\ phase' = "captured"
           /\ UNCHANGED <<rev,note,peer,committed,receipt,visible,sent>>
Put == /\ phase = "captured" /\ phase' = "reconnect"
       /\ committed' = (rev = 0) /\ note' = TRUE /\ rev' = rev + (IF rev = 0 THEN 1 ELSE 0)
       /\ receipt' = (committed' \/ Fault = "equal")
       /\ UNCHANGED <<peer,visible,sent>>
Peer(kind) ==
    /\ peer = "none" /\ (phase = "reconnect" \/ (phase = "captured" /\ kind = "toggle"))
    /\ note' = IF kind = "toggle" THEN ~note ELSE note
    /\ peer' = kind /\ rev' = rev + 1
    /\ UNCHANGED <<phase,committed,receipt,visible,sent>>
Grant ==
    LET covered == receipt /\ Fault # "noReceipt" /\ (peer # "tempo" \/ Fault # "unrelated")
    IN /\ phase = "reconnect" /\ phase' = "granted"
       /\ visible' = IF covered THEN note ELSE ~note
       /\ sent' = IF covered THEN 0 ELSE 1
       /\ UNCHANGED <<rev,note,peer,committed,receipt>>
Save == /\ phase = "granted" /\ phase' = "done"
        /\ note' = visible /\ rev' = rev + sent /\ committed' = TRUE
        /\ UNCHANGED <<peer,receipt,visible,sent>>
Next == Toggle \/ Capture \/ Put \/ Grant \/ Save \/ \E kind \in {"toggle","tempo"} : Peer(kind)
OneGesture == /\ phase = "granted" => (sent = 0) = committed
              /\ phase = "done" => note = (peer # "toggle") /\ rev = (IF peer = "none" THEN 1 ELSE 2)
====
