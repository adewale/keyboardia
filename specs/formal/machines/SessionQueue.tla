---- MODULE SessionQueue ----
EXTENDS Naturals
CONSTANT Fault
\* A single session has one debounced save and at most one in-flight PUT.
VARIABLES latest, queued, inflight, stored
Init == latest = 0 /\ queued = 0 /\ inflight = 0 /\ stored = 0
Edit == /\ latest < 3 /\ latest' = latest + 1 /\ queued' = latest'
        /\ UNCHANGED <<inflight, stored>>
Flush == /\ queued # 0 /\ inflight = 0 /\ inflight' = queued /\ queued' = 0
         /\ UNCHANGED <<latest, stored>>
Reply(ok) ==
    /\ inflight # 0 /\ inflight' = 0
    /\ stored' = IF ok THEN inflight ELSE stored
    /\ queued' = IF ok THEN (IF Fault = "clear" THEN 0 ELSE queued)
                 ELSE IF Fault = "forget" THEN queued
                 ELSE IF queued = 0 \/ Fault = "overwrite" THEN inflight ELSE queued
    /\ UNCHANGED latest
Next == Edit \/ Flush \/ \E ok \in BOOLEAN : Reply(ok)
LatestRetained ==
    /\ latest \in {queued, inflight, stored}
    /\ queued # 0 => queued = latest
    /\ inflight # 0 => inflight > stored
====
