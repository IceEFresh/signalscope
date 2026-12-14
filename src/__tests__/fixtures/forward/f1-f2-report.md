# Forward tests F1 / F2: triggers from 2026-12-01 to 2026-12-04, 2026-12-05 (abc)

Pre-registered in PHASE3-PREREG "Forward tests F1 and F2" (Chris, 2026-11-30). Bars from the live harvest's bar store; every trade is out of sample (no held-out split). Until ≥ 150 trades / pairs and ≥ 3 months since 2026-12-01 every look is INTERIM and can't KEEP.

1 symbols, 3 sessions. Stop entry, exit B with the event and earnings rules, P3-0k3 fill and fudge rules, fixed size 1.0 (R is the measure). Controls: after-trigger matched (seed 20261125). F2's variant keeps exit B's 3R trail trigger price (3 × the original risk).

Matured trades only: triggers dated 2026-12-02 or earlier, at least 60 sessions (the exit-B cap) before the last bar 2026-12-04. Maturing, not counted: 0 F1, 0 exit-B and 0 variant trades.

| group | trades | net exp R | win | reached 3R | controls | control exp R |
|---|---|---|---|---|---|---|
| F1 population: butn long (fwd_butn_long) | 1 | 0.400 | 100.0% | 0.0% | 1 | 0.000 |
| all P3-0k3 triggers, exit B as run (fwd_all) | 1 | -1.000 | 0.0% | 0.0% | 1 | 0.000 |
| all P3-0k3 triggers, stop 0.5 ATR wider (fwd_stop05) | 1 | -0.500 | 0.0% | 0.0% | 1 | 0.000 |
| fwd_all, long | 1 | -1.000 | 0.0% | 0.0% | 1 | 0.000 |
| fwd_all, short | 0 | n/a | n/a | n/a | 0 | n/a |

| F2 pairs (variant R − exit B R) | pairs | mean diff R | variant better |
|---|---|---|---|
| all | 1 | 0.500 | 100.0% |
| long | 1 | 0.500 | 100.0% |
| short | 0 | n/a | n/a |
| first half (older triggers) | 1 | 0.500 | 100.0% |
| second half (newer triggers) | 0 | n/a | n/a |

Unpaired: 0 exit-B trades and 0 variant trades have no partner (the one-position-open skip differs when the wider stop holds a trade longer, a variant share count rounds to 0, or ATR14(D) is missing). Pairs match on symbol, trigger date, direction and trigger type.

**Forward verdicts (fwd:butn:vs-control:long INTERIM, fwd:stop05:paired INTERIM).**

| test | verdict | n | months | whole | whole control | half 1 | half 2 | long | short | reason |
|---|---|---|---|---|---|---|---|---|---|---|
| F1: butn long (no gates; earnings ≤ 5 excluded) vs its after-trigger matched control | INTERIM | 1 | 0.1 | 0.400 | 0.000 | 0.400 (n 1) | n/a (n 0) | – | – | interim: 1 trades (need 150) over 0.1 months (need 3); can't KEEP |
| F2: stop 0.5 × ATR14 further out (same dollar risk) minus exit B as run, paired by trade | INTERIM | 1 | 0.1 | 0.500 | n/a | 0.500 (n 1) | n/a (n 0) | 0.500 (n 1) | n/a (n 0) | interim: 1 pairs (need 150) over 0.1 months (need 3); can't KEEP |
