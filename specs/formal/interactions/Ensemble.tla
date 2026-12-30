---- MODULE Ensemble ----
EXTENDS Naturals
CONSTANT Fault
\* The eleven machines are projected onto their ownership handoffs. A single
\* session replacement may overlap both playback preparation and room recovery.
VARIABLES session, phase, bank, decode, bytes, runtime, playing, latch,
          socket, recovery, delivery, save, wanted
Init == /\ session = 1 /\ phase = "applying" /\ bank = "loading" /\ decode = {1}
        /\ bytes = 0 /\ runtime = 0 /\ playing = 0 /\ latch = FALSE
        /\ socket = "opening" /\ recovery = FALSE /\ delivery = "idle"
        /\ save = 0 /\ wanted = FALSE
Apply == /\ phase = "applying" /\ phase' = "ready"
         /\ UNCHANGED <<session,bank,decode,bytes,runtime,playing,latch,socket,recovery,delivery,save,wanted>>
Decoded(k) ==
    /\ k \in decode /\ decode' = decode \ {k}
    /\ bank' = IF k = session \/ Fault = "lateBank" THEN "ready" ELSE bank
    /\ bytes' = IF k = session \/ Fault = "oldBytes" THEN k ELSE bytes
    /\ UNCHANGED <<session,phase,runtime,playing,latch,socket,recovery,delivery,save,wanted>>
Play == /\ ~wanted /\ wanted' = TRUE /\ latch' = TRUE
        /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,playing,socket,recovery,delivery,save>>
Ready == /\ latch /\ bank = "ready" /\ phase = "ready"
         /\ runtime' = session /\ playing' = session /\ latch' = FALSE
         /\ UNCHANGED <<session,phase,bank,decode,bytes,socket,recovery,delivery,save,wanted>>
Stop == /\ wanted /\ wanted' = FALSE /\ playing' = 0 /\ latch' = (latch /\ Fault = "restart")
        /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,socket,recovery,delivery,save>>
Grant == /\ socket = "opening" \/ recovery
         /\ socket' = "open" /\ recovery' = FALSE
         /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,playing,latch,delivery,save,wanted>>
Gap == /\ socket = "open" /\ recovery' = TRUE
       /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,playing,latch,socket,delivery,save,wanted>>
Edit == /\ phase = "ready" \/ Fault = "unapplied"
        /\ delivery' = IF socket = "open" THEN "pending" ELSE "queued"
        /\ save' = session
        /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,playing,latch,socket,recovery,wanted>>
Flush == /\ save # 0 /\ save' = 0 /\ delivery' = "idle"
         /\ UNCHANGED <<session,phase,bank,decode,bytes,runtime,playing,latch,socket,recovery,wanted>>
New == /\ session = 1 /\ (save = 0 \/ Fault = "carry")
       /\ session' = 2 /\ phase' = "applying" /\ decode' = decode \cup {2}
       /\ bytes' = 0 /\ bank' = "loading" /\ runtime' = 0
       /\ playing' = IF Fault = "keepPlaying" THEN playing ELSE 0
       /\ wanted' = FALSE /\ latch' = FALSE /\ socket' = "opening"
       /\ recovery' = (recovery /\ Fault = "stuck")
       /\ UNCHANGED <<save,delivery>>
Next == Apply \/ Play \/ Ready \/ Stop \/ Grant \/ Gap \/ Edit \/ Flush \/ New
        \/ \E k \in 1..2 : Decoded(k)
Aligned == /\ bytes \in {0,session} /\ (bank = "ready") = (bytes = session)
           /\ playing # 0 => wanted /\ runtime = session /\ playing = runtime
           /\ recovery => socket = "open"
           /\ delivery # "idle" => phase = "ready" /\ save = session
====
