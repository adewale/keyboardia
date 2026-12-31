---- MODULE WriteReceipt ----
EXTENDS Naturals
CONSTANT Fault
\* One title change or PUT. A peer may win the revision, including by
\* independently producing the same value. Only an exact retry may advance.
VARIABLES phase, first, revision, view, own, receipt, tempo, peer, dropped
Init == /\ phase = "idle" /\ first = "none" /\ revision = 0 /\ view = 0
        /\ own = FALSE /\ receipt = FALSE /\ tempo = 120 /\ peer = FALSE /\ dropped = FALSE
Start(kind) ==
    /\ phase = "idle" /\ first' = kind /\ phase' = "writing"
    /\ UNCHANGED <<revision, view, own, receipt, tempo, peer, dropped>>
Submit ==
    /\ phase = "writing" /\ revision = view /\ phase' = "waiting"
    /\ own' = TRUE /\ receipt' = TRUE /\ revision' = revision + 1
    /\ tempo' = IF first = "grid" THEN 130 ELSE tempo
    /\ UNCHANGED <<first, view, peer, dropped>>
Lose == /\ phase = "waiting" /\ ~dropped /\ dropped' = TRUE /\ phase' = "retry"
        /\ UNCHANGED <<first, revision, view, own, receipt, tempo, peer>>
Wake == /\ receipt' = (receipt /\ Fault # "volatile")
        /\ UNCHANGED <<phase, first, revision, view, own, tempo, peer, dropped>>
Peer(value) ==
    /\ ~peer /\ phase \in {"writing", "retry", "saved"}
    /\ peer' = TRUE /\ revision' = revision + 1 /\ receipt' = FALSE /\ tempo' = value
    /\ UNCHANGED <<phase, first, view, own, dropped>>
Reply ==
    /\ phase \in {"waiting", "retry"} \/ (phase = "writing" /\ peer)
    /\ phase' = "saved"
    /\ view' = IF (receipt /\ (Fault # "lost" \/ ~dropped) /\ (Fault # "rename" \/ first # "title"))
               \/ (Fault = "borrow" /\ tempo = 130)
               THEN revision ELSE view
    /\ UNCHANGED <<first, revision, own, receipt, tempo, peer, dropped>>
NextSave ==
    /\ phase = "saved" /\ phase' = "done"
    /\ tempo' = IF view = revision THEN 135 ELSE tempo
    /\ revision' = IF view = revision THEN revision + 1 ELSE revision
    /\ UNCHANGED <<first, view, own, receipt, peer, dropped>>
Next == Submit \/ Lose \/ Reply \/ Wake \/ NextSave
        \/ (\E k \in {"title", "grid"} : Start(k)) \/ (\E value \in {130, 145} : Peer(value))
Writable == /\ phase = "done" /\ ~peer => tempo = 135 /\ revision = 2
            /\ phase = "done" /\ peer => tempo # 135
====
