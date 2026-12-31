---- MODULE EditorHandoff ----
EXTENDS Naturals
CONSTANT Fault
\* Waiting for a save and waiting for New / Remix are both edit windows.
VARIABLES local, saved, capture, request, switched, cancelled
Init == local = 0 /\ saved = 0 /\ capture = 0 /\ request = "idle" /\ switched = FALSE /\ cancelled = FALSE
Edit == /\ ~switched /\ local < 2 /\ local' = local + 1
        /\ UNCHANGED <<saved, capture, request, switched, cancelled>>
Begin == /\ request = "idle" /\ ~switched /\ request' = "saving" /\ capture' = local
         /\ cancelled' = FALSE /\ UNCHANGED <<local, saved, switched>>
Reply(ok) ==
    /\ request = "saving"
    /\ saved' = IF ok THEN capture ELSE saved
    /\ request' = IF ok \/ Fault = "ignoreFailure" THEN "switching" ELSE "idle"
    /\ UNCHANGED <<local, capture, switched, cancelled>>
Cancel == /\ request # "idle" /\ cancelled' = TRUE
          /\ UNCHANGED <<local, saved, capture, request, switched>>
ResolveSwitch ==
    /\ request = "switching"
    /\ switched' = ((~cancelled \/ Fault = "stale") /\
                   (saved = local \/ Fault = "lateEdit" \/ (Fault = "ignoreFailure" /\ capture = local)))
    /\ request' = IF switched' \/ cancelled THEN "idle" ELSE "saving"
    /\ capture' = local
    /\ UNCHANGED <<local, saved, cancelled>>
Next == Edit \/ Begin \/ Cancel \/ ResolveSwitch \/ \E ok \in BOOLEAN : Reply(ok)
CleanSwitch == switched => saved = local /\ ~cancelled
====
