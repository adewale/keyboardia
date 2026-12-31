---- MODULE RejectedCapture ----
EXTENDS Naturals
CONSTANT Fault
\* Edit 2 is rejected at the current room revision. Edit 3 is legitimate.
\* Captures carry only the first and last IDs of each ordered stream.
VARIABLES rejected, recorded, fence, late, fresh, duplicate, woke, revision, tempo
Init == /\ rejected = FALSE /\ recorded = FALSE /\ fence = FALSE
        /\ late = "pending" /\ fresh = "pending" /\ duplicate = "pending"
        /\ woke = FALSE /\ revision = 0 /\ tempo = 120
Reject ==
    /\ ~rejected /\ rejected' = TRUE /\ recorded' = (Fault # "forget")
    /\ fence' = (Fault # "omitted")
    /\ UNCHANGED <<late, fresh, duplicate, woke, revision, tempo>>
Wake ==
    /\ rejected /\ ~woke /\ woke' = TRUE
    /\ fence' = (fence /\ Fault # "volatile") /\ recorded' = (recorded /\ Fault # "ghost")
    /\ UNCHANGED <<rejected, late, fresh, duplicate, revision, tempo>>
Put(first,last) ==
    LET contains == (IF Fault = "lastOnly" THEN last <= 2 ELSE first <= 2) /\ 2 <= last
        blocked == revision # 0 \/ (fence /\ (contains \/ Fault = "blocked"))
        \* Both captures request 140. If the fresh one arrived first,
        \* the older grid is identical and returns no new receipt.
        answer == IF revision # 0 /\ tempo = 140 THEN "unchanged"
                  ELSE IF blocked THEN "conflict" ELSE "accepted"
    IN /\ rejected /\ last = 3
       /\ IF first = 1 THEN late = "pending" ELSE fresh = "pending"
       /\ late' = IF first = 1 THEN answer ELSE late
       /\ fresh' = IF first = 3 THEN answer ELSE fresh
       /\ revision' = IF blocked THEN revision ELSE 1
       /\ tempo' = IF blocked THEN tempo ELSE 140
       /\ UNCHANGED <<rejected, recorded, fence, duplicate, woke>>
Replay ==
    /\ rejected /\ duplicate = "pending"
    /\ duplicate' = IF recorded THEN "ignored" ELSE "applied"
    /\ UNCHANGED <<rejected, recorded, fence, late, fresh, woke, revision, tempo>>
Next == Reject \/ Wake \/ Replay \/ \E first \in {1,3} : Put(first,3)
NoResurrection == /\ late # "accepted" /\ fresh # "conflict" /\ duplicate # "applied"
                  /\ (tempo = 140) = (fresh = "accepted")
====
