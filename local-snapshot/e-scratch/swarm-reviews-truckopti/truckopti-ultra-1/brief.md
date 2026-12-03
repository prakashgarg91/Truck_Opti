INDEPENDENT REVIEW, 25-MINUTE TIME-BOX. Read-only. Candidate: E:/scratch/truckopti-ultra\. (git repo, HEAD 4fa92db6). Base: E:/scratch/truckopti-base.
Full diff: diff -ruN -x node_modules -x out -x .git E:/scratch/truckopti-base E:/scratch/truckopti-ultra\. . Scratch only in E:/scratch/swarm-reviews-truckopti\truckopti-ultra-1. No recursive deletes. Do not run npm test or install.

Review for: correctness, security (secrets, trust, path and link containment, command execution), data loss, races, wrong claims in docs, tests that prove nothing.
Re-verify earlier findings with your own repro inputs. For every NEW problem give file:line and a concrete failing input.
Verdict per area PASS/FIX; overall line exactly: `Overall: **PASS**` or `Overall: **FIX — N P0, N P1, N P2**`. Overall PASS only if no P0/P1/P2.
Write the report to E:/scratch/swarm-reviews-truckopti\truckopti-ultra-1/REVIEW.md.
