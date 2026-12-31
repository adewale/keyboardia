---- MODULE SampleLoad ----
EXTENDS Naturals
CONSTANT Fault
\* One primary mapping and one optional background mapping. An interrupted
\* background mapping can be retried, and a late decode can outlive disposal.
VARIABLES phase, primary, extra, work, disposed
Init == /\ phase = "idle" /\ disposed = FALSE /\ primary = FALSE /\ extra = FALSE /\ work = {}
Load == /\ phase = "idle" /\ work' = {"main", "rest"} /\ phase' = "loading"
        /\ UNCHANGED <<primary, extra, disposed>>
Decode(k) ==
    /\ k \in work /\ UNCHANGED disposed /\ work' = work \ {k}
    /\ IF phase = "disposed" /\ Fault # "stale"
       THEN UNCHANGED <<phase, primary, extra>>
       ELSE /\ primary' = (primary \/ k = "main")
            /\ extra' = (extra \/ k = "rest")
            /\ phase' = IF primary' /\ extra' THEN "full"
                         ELSE IF primary' \/ Fault = "early" THEN "ready" ELSE "loading"
Fail == /\ "rest" \in work /\ phase = "ready" /\ work' = {}
        /\ phase' = IF Fault = "partial" THEN "full" ELSE "degraded"
        /\ UNCHANGED <<primary, extra, disposed>>
Retry == /\ phase = "degraded" /\ phase' = "ready" /\ work' = {"rest"}
         /\ UNCHANGED <<primary, extra, disposed>>
Dispose == /\ phase # "disposed" /\ phase' = "disposed" /\ disposed' = TRUE
           /\ primary' = FALSE /\ extra' = FALSE /\ UNCHANGED work

Next == Load \/ (\E k \in {"main", "rest"} : Decode(k)) \/ Fail \/ Retry \/ Dispose
CompleteBank == /\ disposed => phase = "disposed"
                /\ phase \in {"full", "ready", "degraded"} => primary
                /\ phase = "full" => extra
                /\ phase = "loading" => "main" \in work
====
