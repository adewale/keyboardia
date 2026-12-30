---- MODULE CacheGrowth ----
EXTENDS Naturals
CONSTANT Fault
\* Two samples. A replacement charges only the new size and may evict
\* the other entry. One size unit stands for an arbitrary block of bytes.
VARIABLES a, b, bytes
Init == a = 0 /\ b = 0 /\ bytes = 0
Set(k, n) ==
    LET other == IF k = "a" THEN b ELSE a
        prior == IF k = "a" THEN a ELSE b
        keep == n + other <= 3 \/ (Fault = "grow" /\ prior > 0)
        kept == IF keep THEN other ELSE 0
    IN /\ n <= 3 \/ Fault = "oversize"
       /\ a' = IF k = "a" THEN n ELSE kept
       /\ b' = IF k = "b" THEN n ELSE kept
       /\ bytes' = n + kept + (IF Fault = "charge" THEN prior ELSE 0)
Clear == a' = 0 /\ b' = 0 /\ bytes' = 0
Next == Clear \/ \E k \in {"a", "b"}, n \in 1..4 : Set(k, n)
Bounded == bytes = a + b /\ bytes <= 3
====
