---- MODULE BankHandoff ----
EXTENDS Naturals
CONSTANT Fault
\* Two requests on either side of a swap may finish in either order.
VARIABLES track, loading, bank, cached, runtime, desired, playing
Init == /\ track = 1 /\ loading = {1} /\ bank = 0 /\ cached = {}
        /\ runtime = 0 /\ desired = FALSE /\ playing = 0
Play == desired' = TRUE /\ UNCHANGED <<track, loading, bank, cached, runtime, playing>>
Stop == desired' = FALSE /\ playing' = 0 /\ UNCHANGED <<track, loading, bank, cached, runtime>>
Swap == /\ track = 1 /\ track' = 2 /\ loading' = loading \cup {2}
        /\ bank' = 0 /\ cached' = {} /\ runtime' = 0
        /\ playing' = IF Fault = "carry" THEN playing ELSE 0
        /\ UNCHANGED desired
Decode(k) ==
    /\ k \in loading /\ loading' = loading \ {k}
    /\ bank' = IF k = track \/ Fault = "registry" THEN k ELSE bank
    /\ cached' = IF k = track \/ Fault = "refill" THEN cached \cup {k} ELSE cached
    /\ UNCHANGED <<track, runtime, desired, playing>>
Prepare == /\ bank = track \/ Fault = "empty"
           /\ runtime' = track /\ UNCHANGED <<track, loading, bank, cached, desired, playing>>
Ready == /\ runtime = track /\ (desired \/ Fault = "stop")
         /\ playing' = runtime /\ UNCHANGED <<track, loading, bank, cached, runtime, desired>>
Next == Play \/ Stop \/ Swap \/ Prepare \/ Ready \/ \E k \in loading : Decode(k)
SameBank == /\ bank \in {0, track} /\ cached \subseteq {track}
            /\ runtime # 0 => runtime = bank /\ runtime \in cached
            /\ playing # 0 => desired /\ playing = track
====
