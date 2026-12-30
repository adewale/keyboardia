---- MODULE Recovery ----
EXTENDS Naturals
CONSTANT Fault
\* A failed snapshot request, timeout or disconnect must release the latch.
VARIABLES connected, outstanding, waiting, gap
Init == connected = TRUE /\ outstanding = FALSE /\ waiting = FALSE /\ gap = FALSE
Gap == /\ connected /\ gap' = TRUE /\ UNCHANGED <<connected, waiting, outstanding>>
Request(sent) ==
    /\ gap /\ connected /\ ~waiting /\ outstanding' = sent
    /\ waiting' = (sent \/ Fault = "failedSend")
    /\ UNCHANGED <<connected, gap>>
End(reply) ==
    /\ waiting /\ waiting' = (~reply /\ Fault = "stuck")
    /\ outstanding' = FALSE /\ gap' = ~reply /\ UNCHANGED connected
Cut == /\ connected /\ connected' = FALSE /\ outstanding' = FALSE
       /\ waiting' = (Fault = "disconnect" /\ waiting) /\ gap' = FALSE
Redial == /\ ~connected /\ connected' = TRUE /\ UNCHANGED <<outstanding, waiting, gap>>
Next == Gap \/ Cut \/ Redial \/ \E b \in BOOLEAN : Request(b) \/ End(b)
Recoverable == waiting = outstanding /\ (waiting => connected /\ gap)
====
