# Copilot adapter

Use only the canonical repository control plane:

1. `AGENTS.md`
2. `ARCHITECTURE.md`
3. `TASKS.md`
4. The assigned `agent-tasks/NNN-*.md`

Do not create a separate Copilot/VS Code planning system, task board, handoff, completion definition, or agent hierarchy. Preserve the production-safety and owner-approval gates in `AGENTS.md`.

<!-- SESSION_CLOSURE_POLICY_START -->
## Session closing report and clean closure (managed, same in every repo)

End your last message of every session, and of every working day, with this report, even when nothing changed:

```
Closing report
Goal: <the project's goal in one line>
Pending before the goal: <N> points
1. <point> | owner: agent or Prakash | for Prakash: what to do, and your recommendation
Waiting on Prakash: <M> (point numbers)
Workspace: clean, or <K> half files / stray folders (listed)
Done this session: <one line>
```

- Count every open point between this repository and its goal, not only this session's task. Read the backlog, handoff and known-issues files first.
- Mark a point "Prakash" only when it needs his decision, account, money, device, secret or approval, and give one concrete recommendation he can answer with yes or no.
- Keep it under 15 lines and in this order, so the counts compare across sessions and agents.

Before you call a task or the project done, leave it clean:
- No half-written files: no stub or `TODO: implement` bodies you added, no empty files, conflict markers, `.bak`/`.orig`/`.tmp`/copy files, or files that fail their own syntax check.
- No stray agent output: scratch, tmp or worktree folders, loose report/summary/handoff files at the root, or committed `.venv`, `node_modules`, caches and build output. Each new file goes in the folder the repo's architecture map or README assigns to its kind.
- Where AI Work Factory is installed, run its read-only audit (`node D:/Github/ai-work-factory/broker/cli.mjs audit <repo-root>`) and fix or list what it reports.
- Never delete or move files that another agent or the owner made in order to get clean; list them in the closing report for Prakash to decide.
<!-- SESSION_CLOSURE_POLICY_END -->
