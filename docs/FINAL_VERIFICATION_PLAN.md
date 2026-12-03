# Final Verification Plan

Run this after implementation work is complete. Tests and typechecking were
intentionally deferred during the current implementation pass.

## Local code checks

- Install the locked/pinned project dependencies in a network-enabled checkout.
- Run `npm test` with real Jest, including authorization, tenant-scope,
  workspace-boundary, persistence, planning, checkpoint, dependency,
  tool-failure, verification, and runtime-control coverage.
- Run `npm run typecheck` and `npm run build` with the repository's pinned
  TypeScript and real Next.js dependencies.
- Run each `verify:*` script and compare it with its Jest wrapper; do not use
  the previous hand-written Jest shim as acceptance evidence.

## F2 end-to-end acceptance path

Exercise the authenticated objective route through the real Commander,
specialist runtime, approval store, resumed tool call, verification, and audit
trail. Confirm that the approval checkpoint preserves the exact input and
remaining steps; reject and expire variants must produce no tool side effect.
Attempt duplicate approval resolution and concurrent claims; only one claim
may execute. Cover forward dependency edges, stable topological order, cycle
rejection, downstream cancellation after prerequisite failure, and resumption
of newly eligible tasks. Verify that missing tools, permission denials, and
provider exceptions are visible as failed tool-call records, and that tasks
without required evidence cannot complete. Change autonomy in a live runtime
and confirm the next tool decision uses the new level while critical-risk
approval remains mandatory.

## Supabase and deployment checks

- Apply the complete schema to a clean PostgreSQL/Supabase project and verify
  foreign keys, indexes, triggers, RLS policies, checkpoint RPCs, and task
  dependency persistence.
- Create and exercise a reproducible migration path for already deployed
  databases without dropping existing data.
- Run the opt-in integration suite with isolated test credentials. Cover
  tenant-scoped task/approval/audit stores and concurrent approval claims.
- Wire and exercise real-mode Supabase persistence and real provider adapters
  through `getJarvisContext()`; keep the service-role credential server-only.
- Persist organization autonomy and pause state, and verify behavior across
  process restarts and multiple server instances. Add safe mid-task pause
  checkpoints before claiming that pause interrupts a multi-tool task.
- Review the first real CI run using real Jest, TypeScript, and Next.js.

## Completion rule

Keep F0, F1, and F2 marked provisional until their applicable checks above
have passed with real project dependencies and, where required, a live
database. Record command output, database/project setup, and any environment
limitations in `docs/ROADMAP_STATUS.md`.
