
<!-- STITCH_MCP_POLICY_START -->
### Stitch MCP policy (managed)

- Stitch MCP is the preferred design tool for UI/UX work when it is available. It is
  not called for backend-only, documentation-only, or non-visual work.
- Before any Stitch work: read this repository's instructions; inspect dirty state;
  understand the UI stack and the existing design system; call `stitch_status` and
  require `keyConfigured=true`; require `repoRoot` to equal this canonical repository.
- Call `stitch_guide` and follow its current workflow before the first design task in
  a session.
- List and reuse existing Stitch projects before creating new ones.
- One repository owns one Stitch project. Confirm project identity before mapping.
- Never expose credentials, including `STITCH_API_KEY`.
- Never retry a mutating call automatically (create, edit, delete, generate, variants,
  design-system mutations, delete_project, map). For ambiguous or timed-out mutations,
  recover through read-only inspection (`stitch_list_projects`, `stitch_list_screens`,
  `stitch_get_project`, `stitch_get_screen`).
- Retrieve journaled artifacts instead of repeatedly fetching or pasting oversized
  payloads.
- Adapt generated designs to this repository's existing components, design tokens,
  routing, APIs, state management, authentication, and accessibility requirements.
  Never paste generated code unchanged.
- Professional completion requires: route/screen coverage; action/button mapping; API
  mapping; loading, empty, error, success, and permission states; responsive behavior;
  keyboard navigation; contrast and semantic accessibility; typecheck; tests; and
  browser verification at desktop and mobile sizes.
- Repository restrictions override global standing permissions.
- Do not claim application completion merely because a design was generated.
- Report project IDs, screen IDs, artifact paths, mutation count, retry count, changed
  files, test evidence, and screenshots.
- Do not modify Stitch projects for non-UI tasks.
<!-- STITCH_MCP_POLICY_END -->

<!-- MAIN_ONLY_POLICY_START -->
### Main-only Git policy (managed)

- `main` is the only persistent branch; the primary checkout is the only persistent
  worktree.
- Do not create forks, feature branches, or worktrees without explicit owner approval.
- Writing agents are serialized on `main`: one writer at a time.
- Inspect dirty state before editing; never overwrite another agent's changes.
- Commit cohesive, verified changes directly to `main`.
- Fetch before work; pull only when fast-forward-safe.
- Never force-push.
- Push `main` only after tests pass.
- If concurrent writes are detected, stop rather than creating an automatic worktree.
- Temporary isolation (extra branches, worktrees, stashes) is prohibited unless the
  owner explicitly changes this policy.
- Owner exception (2026-11-06, given in chat): AI Work Factory / ZCode worker jobs MAY use
  temporary worktrees and `awf/*` or detached job checkouts under the factory state root.
  Nothing from a job branch is pushed or merged as a branch: only a reviewed patch is applied
  to the primary checkout and committed on `main` (one writer at a time, full gates first),
  and finished job worktrees/branches are cleaned with `zcode_task.py clean --id`. Stashes
  and any other extra branches stay prohibited.
<!-- MAIN_ONLY_POLICY_END -->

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
