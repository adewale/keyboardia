---- MODULE SocketRoom ----
EXTENDS Naturals, FiniteSets
CONSTANT Fault
\* Socket 1 and 2 share an identity. Socket 3 and 4 are distinct players.
\* Serializing admission must preserve the cap across upgrade and wake.
Sockets == 1..4
Id(s) == IF s = 2 THEN 1 ELSE s
Replace(s) == {k \in Sockets : Id(k) = Id(s)}
VARIABLES admitted, live, saved, playing, closed, capacitySeen
Init == admitted = {} /\ live = {} /\ saved = {} /\ playing = {} /\ closed = {} /\ capacitySeen = {}
Check(s) ==
    /\ s \notin admitted /\ Cardinality(live \ Replace(s)) < 2
    /\ capacitySeen' = capacitySeen \cup {s}
    /\ UNCHANGED <<admitted, live, saved, playing, closed>>
Grant(s) ==
    LET prior == live \cap Replace(s)
    IN /\ s \in capacitySeen \ admitted
       /\ Cardinality(live \ prior) < 2 \/ Fault = "reservation"
       /\ live' = (IF Fault = "duplicate" THEN live ELSE live \ prior) \cup {s}
       /\ admitted' = admitted \cup {s}
       /\ closed' = closed \cup prior
       /\ saved' = IF Fault = "zombie" THEN saved \cup {s} ELSE live'
       /\ playing' = playing \ prior
       /\ UNCHANGED capacitySeen
Play(s) == /\ s \in live /\ playing' = playing \cup {s}
           /\ UNCHANGED <<admitted, live, saved, closed, capacitySeen>>
Retire(s) ==
    /\ s \in live /\ live' = live \ {s} /\ closed' = closed \cup {s}
    /\ saved' = IF Fault = "failedSend" THEN saved ELSE live'
    /\ playing' = IF Fault = "playing" THEN playing ELSE playing \ {s}
    /\ UNCHANGED <<admitted, capacitySeen>>
LateClose(s) ==
    /\ s \in closed
    /\ live' = IF Fault = "closeById" THEN live \ Replace(s) ELSE live
    /\ UNCHANGED <<admitted, saved, playing, closed, capacitySeen>>
Wake == /\ live' = saved /\ UNCHANGED <<admitted, saved, playing, closed, capacitySeen>>
Next == Wake \/ \E s \in Sockets : Check(s) \/ Grant(s) \/ Play(s) \/ Retire(s) \/ LateClose(s)
Roster == /\ Cardinality(live) <= 2 /\ live = admitted \ closed
          /\ playing \subseteq live /\ Cardinality({Id(s) : s \in live}) = Cardinality(live)
====
