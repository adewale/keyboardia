---- MODULE SessionLoad ----
EXTENDS Naturals
CONSTANT Fault
\* Navigation and React applying a LOAD_STATE dispatch are separate actions.
VARIABLES target, phase, requests, grid, outgoing
Init == target = 0 /\ phase = "idle" /\ requests = {} /\ grid = 0 /\ outgoing = {}
Navigate == /\ target < 2 /\ target' = target + 1 /\ phase' = "loading"
            /\ requests' = requests \cup {target'} /\ UNCHANGED <<grid, outgoing>>
Resolve(k) ==
    /\ k \in requests /\ requests' = requests \ {k}
    /\ phase' = IF k = target \/ Fault = "stale" THEN "applying" ELSE phase
    /\ UNCHANGED <<target, grid, outgoing>>
Apply == /\ phase = "applying" /\ phase' = "ready" /\ grid' = target
         /\ UNCHANGED <<target, requests, outgoing>>
Save == /\ phase = "ready" \/ (Fault = "early" /\ phase = "applying")
        /\ outgoing' = outgoing \cup {<<target, grid>>}
        /\ UNCHANGED <<target, grid, requests, phase>>
Next == Navigate \/ Apply \/ Save \/ \E k \in requests : Resolve(k)
AppliedBeforeSave ==
    /\ phase \in {"applying", "ready"} => target \notin requests
    /\ \A pair \in outgoing : pair[1] = pair[2]
====
