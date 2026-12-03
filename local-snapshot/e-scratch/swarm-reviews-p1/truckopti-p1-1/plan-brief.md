# Job: turn a code review into small fix jobs (read-only planning)
You are a planner. Do NOT edit files. Read the review report at E:/scratch/swarm-reviews-p1\truckopti-p1-1\REVIEW.md (and, if needed, the code under E:/scratch/truckopti-ultra\.).
For every P0, P1 and P2 finding write one fix job. Group findings that touch the same files into ONE job; different jobs MUST touch disjoint files.
Each job brief must contain: what is wrong (quote the failing input), the exact fix wanted, the allowed files, 'tests first: failing at runtime, then fix, then green', and a report format asking for pasted test output.
Answer with ONE JSON object only, in a ```json fenced block, with this shape:
{"jobs":[{"id":"short-id","allow":["extensions/vibe-code/src/..."],"depends":[],"brief":"full markdown brief text"}]}
Use at most 6 jobs. ASCII only. No other text outside the JSON block.
