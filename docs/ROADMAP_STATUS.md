# JARVIS AIOS — Roadmap Status

## F0.1 — Trusted API authentication (implementation added; verification pending)

The API now requires a Supabase Bearer access token on every route. The
server verifies the token through Supabase Auth, loads the matching
`profiles` row using the verified Auth user id, derives the organization
from that profile, and uses the verified user id for approval and admin
audit actors. A supplied `x-organization-id` is accepted only when it
matches that membership; `x-user-id`, `actorId`, and `resolvedBy` are no
longer identity sources.

Bearer authentication fits the current API-only project: there is no
frontend login/session flow, and `lib/db/supabase-client.ts` already has a
user client that accepts an access token. Verification uses
`supabase.auth.getUser(token)` so the server checks the token with Auth.
Organization membership uses the server-only service-role client, scoped
to the verified user id.

Regression coverage was added for token parsing, invalid tokens, missing
membership, organization-header mismatch, identity service failures, and
unauthenticated requests across all API methods. The live objective-path
suite now injects a test identity while preserving the same route logic.
`npm test` now passes all 11 suites (33 Jest wrapper tests), and
`npm run typecheck` completes cleanly. Two pre-existing workspace suites
were made Windows-portable by using the OS temp directory instead of a
hard-coded `/tmp` path.

This phase is **not yet marked complete**: the Supabase tools report no
linked project, and no local `.env.local` is present, so a real signed-in
request has not been exercised. Configure a Supabase project and verify
token validation plus profile lookup before treating F0.1 as complete.

**As of:** the "add a first real Workflow provider" commit (on top of "add
a minimal Verification layer", on top of "add Jest + CI", on top of "wire
capability and context engines into live commander", on top of `0e82f5f`;
tag `mcp-foundation-v1` at `c81f888`, frozen and untouched).
**Method:** every claim below was re-verified against the actual compiled
code — a fresh compile and all nine `verify:*` suites were re-executed
from scratch, and the real wiring in `lib/server/jarvis-context.ts`,
`app/api/objectives/route.ts`, `lib/agents/runtime.ts` /
`lib/agents/llm-runtime.ts`, and (this pass) `lib/capabilities/matcher.ts`
was exercised directly. Four findings from earlier revisions of this
document are now **resolved**: the capability/context layer was dormant in
production (fixed), automated testing was manual-scripts-only (fixed), the
previous "Verification Layer: 0%" claim was wrong (corrected), and
`providerType: 'workflow'` was always unavailable (now real — see below).

## F0.2 — Role authorization and tenant scoping (implementation added; live verification pending)

Organization writes and approval resolution are limited to `owner`,
`administrator`, `operator`, and `manager` memberships. Read-only roles and
unknown role values fail closed. The admin action and escalation endpoints,
including super-admin history, require the verified profile's
`is_super_admin` flag. The gateway also rechecks that flag from the server-side
profile row before accepting a privileged action.

Approval, escalation, and task reads/updates now require the authenticated
organization in their store APIs. Super-admin actions must use a target type
that matches the action, validate the target against that organization, and
include a non-empty reason. Action history and the general audit trail record
the verified actor, organization, action, target, and reason. No schema/RLS
changes were included; those remain in F1.

Added authorization-role and cross-tenant store regression tests. At this
revision, `npm.cmd run typecheck` succeeds and `npm.cmd test -- --runInBand`
passes 13 suites / 39 tests. A live Supabase integration check remains
unavailable because no project credentials are configured in this workspace.

**As of:** 2026-12-02.

## F0.3 — Workspace filesystem isolation (path hardening implemented; OS race isolation pending)

Workspace inputs now reject traversal segments, POSIX and Windows absolute
paths, drive-qualified paths, UNC paths, and unsafe rename names. Every
workspace tool validates the configured root and each existing path component
with `lstat` and `realpath`; symlinks and paths outside the pinned workspace
root are rejected. Move source/destination, rename source/destination, search,
read, create, update, and delete all pass through that boundary. Recursive
search skips symlinks, and operations cannot move, rename, or remove the root.

Added adversarial Jest coverage for traversal, absolute and UNC paths,
external symlink targets, symlinked parents, rename traversal, move and delete
through links, and a redirected workspace root. `npm.cmd run typecheck`
passes, and the complete suite passes 14 suites / 49 tests.

F0.3 remains **incomplete** for hostile concurrent filesystem changes: Node's
portable path APIs cannot make a multi-component operation atomic against a
process racing symlink or directory replacement. The checks narrow that
window and detect root replacement, but production use still needs an OS
workspace sandbox (or equivalent descriptor-relative safe operations) before
the full F0 acceptance criteria can be claimed.

**As of:** 2026-12-02.

## F0 security verification

The combined security suite covers missing/invalid bearer tokens, forged
identity headers, cross-organization header rejection, role denial,
ordinary-member super-admin denial, cross-organization approval resolution,
tenant-scoped stores, and workspace traversal/symlink attacks. The API auth
test invokes every exported route method without credentials. Live Supabase
verification and OS-level filesystem race isolation remain open.

**Evidence:** `npm.cmd run typecheck` succeeds; `npm.cmd test -- --runInBand`
passes 14 suites / 49 tests; `git diff --check` passes.

## F1.1 — SQL dependency ordering (source corrected; fresh-database verification pending)

Moved `projects` before the tables that reference it. Deferred the
`agent_runs.task_id` and `tool_calls.task_id` / `tool_calls.approval_id`
foreign keys until their target tables exist, removing the duplicate inline
approval foreign key. A static dependency scan of all table foreign keys
reports no forward references, and a scan finds no foreign-key column lacking
a leading index. Added indexes for missing lookup paths, including task
dependencies, execution records, approvals, and CRM relations.

Fresh PostgreSQL execution remains unverified: `psql` is unavailable and
Docker Desktop's engine is not running in this workspace. No data migration
or destructive table changes were made. F1.1 stays open until the schema is
applied to a clean database and the migration path is exercised.

**As of:** 2026-12-02.

## F1.2 — Row-Level Security policies (implementation added; database verification pending)

Replaced the enable-only RLS sketch with policies and enabled RLS across all
35 public tables. Fixed-search-path `SECURITY DEFINER` helpers read the
authenticated profile without recursively invoking the profiles policy and
derive organization, role, and super-admin authority from that row. Tenant
members receive organization-scoped reads; operator roles can mutate selected
business records; deletes and agent/integration configuration are limited to
organization administrators. Child tables derive access through their
owning agent, run, objective, task, document, or project. Task dependency and
project-task policies require same-organization parents. Escalations and
super-admin history are super-admin-only; API credentials and system-managed
records have no authenticated write policy. Profile edits are limited to
`full_name` and `avatar_url`.

Static coverage checks find RLS enabled on all 35 tables, at least one policy
on every table except intentionally service-role-only `api_credentials`, and
no duplicate policy names. The policies have not been executed against
PostgreSQL or Supabase because the local Docker engine is unavailable and no
project is linked. Service-role clients still bypass RLS, so application
organization scoping remains required. F1.2 is not marked complete until
cross-tenant read/write behavior is exercised using authenticated database
roles.

**As of:** 2026-12-02.

## F1.3 — Database integrity constraints (source updated; live verification pending)

Added database checks and triggers for lifecycle and tenant integrity. Tasks
can only move through the declared execution-state transitions; approvals
start pending and can be resolved once, with terminal-state overrides
reserved for Supabase service-role requests. Expiration requires an elapsed
`expires_at`. Escalations follow open → acknowledged/resolved → resolved,
and terminal task, run, and tool-call records receive consistent completion
timestamps. Approval resolution metadata now records the resolving profile
and timestamp for approved/rejected decisions, while expiration and
cancellation remain distinct.

`enforce_organization_links` validates same-organization references across
tasks and dependencies, approvals, tool calls, runs, agents, projects,
documents, CRM records, audit actors, and other linked rows. Organization
ownership is immutable. Human audit actors and approval/escalation resolvers
must be profiles in that organization. Idempotent tool definitions require
an idempotency key, with a unique per-organization/per-tool key index.
Progress, nonnegative task cost, resolution metadata, expiry ordering, and
audit actor type have explicit check constraints.

`npm.cmd run typecheck` succeeds; `npm.cmd test -- --runInBand --silent`
passes 14 suites / 49 tests; and `git diff --check` is clean. These checks
do not execute the SQL. A fresh PostgreSQL/Supabase application and
cross-tenant trigger tests remain pending because Docker Desktop's engine is
unavailable and no Supabase project is linked. F1.3 therefore remains open
until the schema is applied to a clean database and its transitions and
cross-organization rejection cases are exercised against PostgreSQL.

**As of:** 2026-12-02.

## F1.4 — Persistence contracts (adapter checks added; live integration pending)

The Supabase approval, audit, and task adapters now have Jest contract tests
for tenant filters, row mapping, decision metadata, audit query filters,
task dependency round-tripping, and database error propagation. These use a
recording Supabase-client double: they verify the adapter's requests and
mapping, but are not PostgreSQL/Supabase integration tests. An opt-in real
database suite is also in place; it creates an isolated organization fixture,
round-trips task dependencies, a pending approval, and an audit event, then
deletes that fixture. Run it only against a dedicated test project by setting
`RUN_SUPABASE_INTEGRATION=1`, `JARVIS_TEST_SUPABASE_URL`, and
`JARVIS_TEST_SUPABASE_SERVICE_ROLE_KEY`, then running
`npm.cmd test -- --runInBand tests/persistence-stores.integration.test.ts`.

The task adapter previously inserted task rows while dropping each task's
`dependsOn` edges. `SupabaseTaskStore.insertMany()` now sends rows and edges
through `insert_tasks_with_dependencies(jsonb)`, a `SECURITY INVOKER` SQL
function that writes both within one database transaction. The schema
function's table inserts still pass through RLS and the F1.3 tenant-link
triggers. The adapter reads the persisted dependency rows back after insert.

**Mode contract:** demo mode intentionally keeps approvals, audit entries,
tasks, and the executable tool registry in memory. In the runtime-mode
builder, real mode uses Supabase for approvals, audit entries, and tasks;
tool registry definitions remain in memory because they are function
references. Capability/context registries are seeded process configuration.
Escalations, collaboration messages, super-admin action history, organization
control state, and the per-organization context cache are still in memory,
including in real mode; they are not restart-safe persistence.

The live `getJarvisContext()` path still calls `buildRuntimeGraph()` without
a Supabase client or real tool providers. Therefore setting `JARVIS_MODE=real`
currently fails early with a configuration error, rather than switching live
API routes to persistent stores. This wiring is deferred to the later
real-runtime integration work. `schema.sql` remains the only database
baseline; no existing-database migration path is implemented or exercised.

Current checks: `npm.cmd run typecheck` succeeds; Jest passes 15 suites / 53
tests, with the opt-in database integration suite skipped because no test
project credentials are configured. Docker's local engine remains
unavailable, and the Supabase project-list tool could not connect, so real
store integration and fresh-schema checks remain open. F1.4 and overall F1
are not complete until those checks and a reproducible migration path are in
place.

**As of:** 2026-12-02.

## F2.1 — Validated specialist planning (implementation in progress; tests deferred)

Mock and LLM-backed runtimes now share a deterministic first-pass planner.
It selects specialist agents from objective intent and available capability
assignments instead of assigning the objective to Commander. The Commander
validates plan identity/metadata, non-empty tasks, same-organization available
specialists, declared outcomes, tool-execution requirements, priorities,
agent roster consistency, and backward-only dependency edges before creating
tasks. Invalid and empty plans fail closed.

Materialized task IDs are UUIDs. Task rows retain `expectedOutcome` and
`requiresToolExecution`, and dependency edges are preserved in memory and by
the Supabase batch-insert RPC. The sequential Commander now holds dependent
tasks in `waiting` unless every prerequisite completed. A task that requires
a tool call fails rather than completing when no successful tool call was
recorded.

Planning is still heuristic rather than model-generated; the LLM runtime does
not yet ask its model to return a structured task graph. Acceptance and
regression tests are intentionally deferred until the final verification
pass, per the current instruction. F2.1 remains provisional until then.

**As of:** 2026-12-02.

## F2.2 — Persisted approval checkpoints (implementation in progress; tests deferred)

Risk-gated tool calls now save a versioned checkpoint containing the exact
task, objective, agent, tool input, tool-call identity, step index, remaining
steps, runtime kind, and runtime-specific continuation state. Both the mock
and LLM runtimes expose a resume path that executes the approved pending
operation and continues from the saved state. The API resolution route invokes
that path for task-bound approvals; rejection, cancellation, and expiry mark
the task cancelled without executing the saved tool operation.

Execution claims and completion/failure updates are persisted through
organization-scoped database RPCs. Claiming transitions an approved checkpoint
to `executing` atomically, which prevents a second worker from claiming it.
Executing and terminal checkpoints cannot be reopened, including through the
super-admin force-resolution path. The in-memory store implements the same
state transitions for deterministic use.

Acceptance tests, typecheck, migration application, and real database
concurrency checks are deferred to the final verification pass as requested.
The SQL remains part of the fresh-schema baseline; a migration for an already
deployed database and recovery for a worker crash after claim still need to be
handled in that pass. A claimed checkpoint is deliberately not replayed after
an ambiguous crash, since replay could duplicate an external side effect.

**As of:** 2026-12-02.

## F2.3 — Dependency-aware task execution (implementation in progress; tests deferred)

Plan dependencies may now refer to any task in the plan. The planner
validator checks dependency indexes and duplicates, then runs a stable
topological sort and rejects cycles before materializing tasks. The Commander
executes in that topological order while retaining the original dependency
edges in persistence. Dependents whose prerequisites are still pending remain
`waiting`; dependents of failed or cancelled prerequisites are cancelled with
the blocker IDs recorded.

When an approval resolves, the Commander re-reads the objective's persisted
tasks and resumes dependency-waiting tasks whose prerequisites completed. It
also propagates failure/cancellation to newly blocked descendants. This
remains a sequential in-process scheduler; distributed queueing and
cross-instance task claiming are not implemented yet. Tests, typecheck, and
live database checks remain deferred to the final verification pass.

**As of:** 2026-12-03.

## F2.4 — Record every failed tool attempt (implementation in progress; tests deferred)

Both runtimes now append a failed `ToolCallRecord` when a planned or
model-proposed tool is missing or denied by the agent permission policy.
Unknown tools use critical risk because their risk cannot be established;
registered but disallowed tools retain their registry risk. Provider
exceptions continue to become failed records through the tool execution
wrapper. Regression tests remain deferred to the final verification pass.

**As of:** 2026-12-03.

## F2.5 — Require explicit verification evidence (implementation in progress; tests deferred)

The shared verifier now receives each task's declared expected outcome and
tool-execution requirement. A tool-required task needs at least one completed
tool call; a reasoning-only task needs non-empty text output. Every task must
declare an expected outcome, and failed, denied, or missing tool records fail
the shared baseline checks. Existing read-only postcondition checks continue
to add business-effect evidence where a genuine checker exists.

This provides explicit evidence-presence checks but does not yet judge whether
free-form text semantically satisfies the expected outcome. Domain-specific
acceptance validators remain necessary for that. Regression tests and
typechecking remain deferred to the final verification pass.

**As of:** 2026-12-03.

## F2.6 — Read current organization controls (implementation in progress; tests deferred)

The runtime now reads organization autonomy from the control surface at each
tool approval decision, including resumed LLM calls. The fast path reads the
current value before dispatch, and the Agent Center reports approval needs
using the current setting. Tasks stop at organization pause boundaries and
the admin resume action retries dependency-eligible tasks marked as paused.

The current control surface is still process-local memory, not the
`organizations.autonomy_level` database column, so settings do not survive
restarts or coordinate across server instances. A pause also takes effect
between task dispatches; interrupting a multi-tool task safely requires a
persisted runtime checkpoint, which is not yet implemented. Those persistence,
mid-task interruption, and live Supabase checks remain for the final pass.

**As of:** 2026-12-03.

The deferred acceptance and environment checks are tracked in
[FINAL_VERIFICATION_PLAN.md](./FINAL_VERIFICATION_PLAN.md). F0–F2 remain
provisional until those applicable checks have real results.

## Verification snapshot (re-run this pass)

| Suite | Checks | Result |
|---|---|---|
| `verify:mcp` | 35 | 35 passed, 0 failed |
| `verify:capabilities` | 17 | 17 passed, 0 failed |
| `verify:commander-capabilities` | 28 | 28 passed, 0 failed |
| `verify:capability-classifier` | 18 | 18 passed, 0 failed |
| `verify:context` | 10 | 10 passed, 0 failed |
| `verify:ranking` | 10 | 10 passed, 0 failed |
| `verify:live-capabilities` | 37 | 37 passed, 0 failed |
| `verify:postcondition-checks` | 10 | 10 passed, 0 failed |
| `verify:workflow` (new) | 13 | 13 passed, 0 failed |
| **Total** | **178** | **178 passed, 0 failed** (165 prior + 13 workflow) |

Every `verify:*` script above is now ALSO run through a real test framework
(`tests/*.test.ts`, one Jest file per suite — see "Resolved: automated
testing" below) rather than only being runnable by hand. Both entry points
exercise the exact same `main()` logic; there are not two sets of checks.

**Typecheck / build / test / CI — honest status.** The sandbox this was
verified in has no registry access, so the repo's own commands could not
run to completion, and that is an **environment** limitation, not a code
result:

- `npm install` -> `403 Forbidden` from the npm registry (ENVIRONMENT).
  This blocks not just `next`/`@supabase/supabase-js` but also the
  newly-added `jest`/`ts-jest`/`@types/jest` — **real Jest has not been run
  in this sandbox**, for the same reason.
- `npm run typecheck` -> `TS2688: Cannot find type definition file for
  'node'` (ENVIRONMENT: `@types/node` not installable) and `TS5107` from the
  sandbox's global TypeScript 6.0.3 vs the repo's pinned `^5.4.0`
  (ENVIRONMENT: tool-version mismatch). **Not a clean typecheck result.**
- The suites were instead compiled with a stricter-than-repo harness
  (`strict: true`, `lib/`, `scripts/`, `tests/`, and `app/` included) with
  `node`, `next/server`, and minimal ambient `describe`/`test`/`expect`/
  `beforeAll` globals **stubbed**; it reports zero errors except one
  pre-existing, unrelated error in `lib/orchestration/demo-workflow.ts`
  (`module.main`). No supabase-dependent file is on the verified path.
- The Jest wrapper files (`tests/*.test.ts`) were run through a **~90-line,
  hand-written, non-Jest shim runner** implementing just `describe`/`test`/
  `beforeAll`/`expect().toBe/toEqual/toBeGreaterThan` — enough to prove the
  test files' *logic* is self-consistent (including a mutation check: a
  deliberately-broken assertion surfaced with the exact failing check's
  label and detail in the diff, then was reverted), but this is **not
  real Jest** — its assertion semantics, config resolution, and error
  formatting were not exercised. Run `npm install && npm test` on a
  networked machine to confirm against real Jest.
- The live-path suite's API calls ran against a **sandbox stub of
  `next/server`** whose `NextResponse` extends the real global `Response`;
  the real Next.js `NextResponse` was not exercised here.
- `.github/workflows/ci.yml` (new) has **never had a real run** — GitHub
  Actions was not reachable from this sandbox either. Its first real run
  should be reviewed before relying on it.
- `npm run build` (`tsc -p tsconfig.json`, new) was exercised only via the
  same stubbed harness as typecheck, for the same reason.

## The roadmap diagram, revisited

```
                 JARVIS
             ┌─────────────┐
             │   Planning  │  <- NOT built (see below)
             └──────┬──────┘
                    │
             ┌──────▼──────┐
             │ Capabilities│  <- v1 built, tested, and LIVE in POST /api/objectives
             └──────┬──────┘
                    │
             ┌──────▼──────┐
             │   Context   │  <- v1 built, tested, LIVE; only 1 real resolver ('project')
             └──────┬──────┘
                    │
             ┌──────▼──────┐
             │   Runtime   │  <- strong; 1 real bug found+fixed (budget off-by-one)
             └──────┬──────┘
                    │
       ┌────────────┼────────────┐
       ▼            ▼            ▼
     Native        MCP        Workflows
       │            │            │
       │      (frozen v1)   real as of this pass (minimal:
       │                     static steps, no step-to-step
       │                     data/control flow — see below)
       └────────────┼────────────┘
                    ▼
             Governance
                    │
                    ▼
              Verification        <- baseline existed already; now has a
                                      real (if small) postcondition-check
                                      extension point too, see below
                    │
                    ▼
                  Audit            <- strong, extended
```

## Resolved: the capability/context layer is now live

The previous revision found that `getJarvisContext()` built the real
`Commander` without `capabilityRegistry` / `contextRegistry`, leaving five
commits of tested work with zero effect on a real `POST /api/objectives`.
That is fixed, with one construction path (details and the full call chain
in `docs/CAPABILITY_REGISTRY_V1.md`, "Live integration"):

- `lib/server/jarvis-context.ts` builds one `CapabilityRegistry`
  (`seedCapabilityRegistry`) and one `ContextRegistry`
  (`seedContextRegistry`) per org context, exposes them on `JarvisContext`,
  and passes the same instances to the `Commander` alongside the existing
  single executable tool registry. No second registry, matcher, ranker,
  planner, approval, budget, cache, or audit system was created.
- `app/api/objectives/route.ts` now accepts an optional, validated
  `requiredCapabilities: string[]` (400 on malformed input). Before this,
  explicit requirements could not arrive over the API at all even if the
  Commander were wired.
- Proven end to end by `scripts/verify-live-capability-path.ts` (37
  checks, real route handlers). The suite was mutation-checked: built the
  original (dormant) way it fails 22 checks; with only `contextRegistry`
  omitted it fails 10 — including the hazardous state where
  `engineering.deploy` is reported as covered because context is never
  consulted.

**Live behavior worth knowing (all intentional, all documented):**

- Explicit `requiredCapabilities` may hard-block (only on a total gap,
  before the planner is called); inferred capabilities never block, even at
  100% gap; partial explicit gaps do not block.
- `engineering.deploy` is **always** a `missing_context` gap in the live
  configuration, because `deploymentTarget` / `environment` have no
  real backing data and none was invented. So an explicit
  `['engineering.deploy']` objective is refused with a summary naming those
  keys; an inferred one reaches the planner with the gap in its context.
- Objectives with no capability signal reach the planner with
  `context === {}` and log no capability events; a `Commander` built without
  the two registries ignores `requiredCapabilities` entirely.
- Capability planning never executes anything (asserted for MCP: zero
  server calls); execution still flows planner -> agent runtime -> tool
  registry -> `ApprovalEngine` / `BudgetTracker` -> audit.

## Resolved: automated testing is now a real test framework + CI

The previous revision flagged this as the top remaining gap: 155 checks
that "currently require a human to remember to run seven commands by
hand." Fixed, as pure connective/infrastructure work — no suite's
assertions were rewritten, no coverage was added or removed:

- Every `scripts/verify-*.ts` was refactored identically and mechanically:
  `main()` is now `export`ed and returns `{ passCount, failCount, results }`
  instead of calling `process.exit()` itself; a `results: { label, passed,
  detail }[]` array is populated by the same `check()` calls as before
  (unchanged pass/fail logic, unchanged console output). A guarded
  `if (require.main === module)` block at the bottom preserves the CLI
  entry point byte-for-byte — `npm run verify:mcp` and friends still work
  exactly as before, same output, same exit code.
- `tests/*.test.ts` (new, one per suite) import that `main()` and wrap it
  in a real Jest `describe` with three `test`s: the suite produced results,
  every check passed (a failure here shows every failing check's exact
  label/detail, not just a count), and the result count matches the
  documented total (catches a check silently added/removed without the
  docs being updated).
- `jest.config.js` (new, `ts-jest` preset), `jest`/`ts-jest`/`@types/jest`
  added to `devDependencies`, `npm test` (new) runs the whole suite.
- `npm run build` (new, `tsc -p tsconfig.json`) and `.github/workflows/
  ci.yml` (new: checkout, setup-node, `npm ci`, typecheck, test, build) —
  closing both gaps this document previously flagged ("no build/test
  script", "no CI").
- `tsconfig.json`'s `include` widened to cover `scripts/`, `tests/`, and
  `app/` (previously only `lib/` was typechecked at all — `npm run
  typecheck` was silently not checking the verification scripts or the API
  routes).
- `README.md` (new — none existed) documents every script.

**Neither real Jest nor the new CI workflow has actually been run in this
sandbox** (no network) — see the honest-status list above. What's proven
here is that the refactor doesn't change any suite's behavior (the
identical 155/155 before and after) and that the Jest wrapper files' logic
is sound (via the shim + mutation check above). Confirming against real
Jest and a real CI run is the natural next step on a networked machine.

## Resolved (and corrected): a minimal Verification layer

**The previous revision of this document was wrong to say "Verification
Layer: 0%."** Investigating this pass turned up `lib/agents/verify.ts`
(`verifyToolCallResult`), already called by both `MockAgentRuntime.verify()`
and `LLMAgentRuntime.verify()` on every single task via
`lib/orchestration/commander.ts`'s execution loop — a real, always-on
verification step, not a 0%/unbuilt one. Its own header comment even
named exactly what was missing: *"A real verifier would run domain-specific
checks (spec §24 — tests, duplicate checks, etc.)."* That's what this pass
adds — correcting the roadmap's prior claim, not building from nothing.

What existed before this pass (unchanged, still true): the baseline check
is **transport-level only** — did a tool call error, or is it legitimately
waiting on a human. A `workspace.create_file` call that returned success
was marked "passed" whether or not a file actually exists afterward.

What's new: `POSTCONDITION_CHECKS` in `lib/agents/verify.ts` — a small map,
keyed by tool slug, of real, read-only checks that confirm a call's claimed
effect actually happened, reusing the existing `VerificationCheck`/
`VerificationResult` types (no new, second verification system). Same
honesty discipline as `lib/context/seed.ts`'s one real resolver: a tool
slug gets an entry only when a genuine, read-only way to confirm its
outcome exists — no invented checks for things this codebase has no real
way to observe (there is still no real "did the deployment actually go
live" check, for exactly the same reason `engineering.deploy`'s context
stays unresolvable). At v1: `workspace.create_file` and
`workspace.update_file`, confirmed via the already-existing, read-only
`workspace.get_file_metadata`.

A hard safety guard, enforced at call time rather than assumed: a
postcondition check refuses to run against anything but an
`executionSemantics: 'read_only'` tool, so verification itself can never
cause a side effect — even a deliberately misconfigured checker pointed at
a side-effecting tool is refused rather than silently executed (proven in
`verify-postcondition-checks.ts`, check 8).

`verifyToolCallResult(result, registry?)` — `registry` is a new, optional
second parameter; omitting it (as both runtime call sites did before this
pass) skips postcondition checks entirely, unchanged from before. Both
`MockAgentRuntime.verify()` and `LLMAgentRuntime.verify()` now pass
`this.deps.registry`, so the feature is live for every task, not opt-in
per caller — the opt-in is at the `POSTCONDITION_CHECKS` map, not the call
site, same shape as "a tool slug with no entry behaves as before."

Verified by `scripts/verify-postcondition-checks.ts` (**10/10**), including
the actual core claim proven both ways: a file that genuinely exists makes
the check pass, and — the important direction — a tool call that *claims*
success for a file that was never actually created makes the baseline
check pass but the postcondition check correctly fail, so the overall
result fails. This was mutation-checked: a first, too-narrow mutation
(forcing only the success-path return to `passed: true`) was *not* caught,
because the real missing-file case actually goes through a different code
path (`workspace.get_file_metadata` throws `ENOENT` rather than returning
`{success:false}`) — a genuinely useful finding, since it means the first
version of this test would have missed a regression in that path. A
second, complete mutation (forcing both the success and the catch path to
always report `passed: true`) *was* caught correctly, pinpointing the
exact check, then reverted. Check 9 proves the end-to-end wiring through
the real `MockAgentRuntime.run()` → `.verify()`.

```
npm run verify:postcondition-checks
```

Expected: 10 passed, 0 failed.

## Resolved: a first real Workflow provider

`providerType: 'workflow'` had been in the type system since the
Capability Registry's first commit, always reported unavailable by
`CapabilityMatcher` ("not implemented yet"). `lib/workflows/
{types,registry,runner}.ts` (new) makes it real, deliberately minimally —
same restraint as the Context Engine's one resolver and the Verification
layer's two postcondition checks.

A `WorkflowDefinition` is a named, reusable version of something that
already existed ad hoc: `MockAgentRuntimeDeps.toolPlan` — an ordered list
of `{toolSlug, input}` steps. Running one (`runWorkflow`) builds a
`MockAgentRuntime` with the workflow's steps as its `toolPlan` and calls
`.run()` — **not a new execution engine**; every step still goes through
the real, unchanged `ApprovalEngine`/tool registry/audit path.
`CapabilityMatcher` takes an optional third constructor argument
(`WorkflowRegistry`); omitted, a `'workflow'` mapping stays unavailable
exactly as before this existed. Supplied, a workflow is available iff
*every* step's tool passes the same availability check a direct
`native_tool`/`mcp` mapping already gets — one unavailable step makes the
whole workflow unavailable. Notably, `CapabilityGapDetector` needed **zero
changes** to correctly assign an available workflow — it already treated
provider availability generically across types, a small, genuine
validation that the original design held up.

Honest limitation, left alone rather than half-fixed: a step's input is
static (no step-to-step data flow), and nothing halts the sequence early
if a step fails or needs approval (`MockAgentRuntime`'s existing,
unchanged behavior, reused as-is). No workflow is registered in the
production `lib/capabilities/seed.ts` — proven instead via dedicated,
test-only fixtures, same restraint as the live-path and ranking suites
used for their respective concerns.

Verified by `scripts/verify-workflow.ts` (**13/13**): registry bookkeeping;
the no-`WorkflowRegistry` backward-compatible path; an unknown workflow id;
the core claim both ways (every step available -> available; one
unavailable step -> unavailable, naming which); `CapabilityGapDetector`
genuinely assigning a workflow rather than gapping it, for the first time
ever; proof that planning executes nothing (the workflow's output file
does not exist on disk until `runWorkflow()` is explicitly called);
ranking still preferring an available native tool over an available
workflow; and real end-to-end execution producing a real file with real
audit events. Mutation-checked: a mutation making the matcher ignore
per-step failures was caught correctly, pinpointing the exact check, then
reverted.

```
npm run verify:workflow
```

Expected: 13 passed, 0 failed.

## A real LLM path exists (correcting an assumption)

Worth stating plainly since it's easy to assume otherwise given how much
of this engagement lived in `scripts/verify-*.ts` harnesses with stub
model providers: **`lib/providers/anthropic-model-provider.ts` is a real,
non-stub implementation** — a genuine `fetch()` to
`https://api.anthropic.com/v1/messages`, correctly gated so the API key
never needs to reach a browser. It's wired end-to-end:
`app/api/objectives/route.ts` -> `getJarvisContext` ->
`buildAgentRuntimes` (`lib/agents/demo-agents.ts`) -> `buildAgentRuntime`
(`lib/agents/runtime-factory.ts`), which constructs a real
`LLMAgentRuntime` backed by `AnthropicModelProvider` when
`JARVIS_AGENT_REASONING=llm` and `ANTHROPIC_API_KEY` are set — defaulting
safely to a deterministic `MockAgentRuntime` otherwise. So the "runtime"
box in the diagram above is not just architecturally sound, it can
genuinely call a real model today, independent of anything built in this
engagement.

## Layer-by-layer status (updated from the original review's estimates)

The original review (before any of this engagement's work) gave rough
completeness estimates. Updated here with what's actually changed and why:

| Layer | Original estimate | Now | What changed |
|---|---|---|---|
| Foundation | ~90% | ~92% | Two dead scaffolding fields removed (`Permission`/`permissions`, `allowedTools`) — smaller surface, same behavior. |
| MCP Adapter | ~90% | ~97%, **frozen v1** | Policy trust boundary fixed, `requiresApproval` duplication resolved, filesystem-non-duplication test strengthened to prove real object identity. Tagged `mcp-foundation-v1`. |
| Cache Semantics | ~95% | ~95% | Unchanged — already solid; re-verified, not touched. |
| Governance Integration | ~85% | ~95% | `requiresApproval` unified to one source (`ApprovalEngine`); **a real off-by-one bug in `BudgetTracker.check()` was found and fixed** — budgets were letting exactly one extra unit of every resource through before blocking. |
| MCP Security Policy | ~60% | ~95%, **frozen v1** | This was item 1 of the original fix list — server-reported metadata is now advisory-only; JARVIS-owned policy manifest + fail-closed default is the only real source. |
| Automated Testing | ~50% | ~80% (see caveat) | Went from 27 to 155 checks across 7 independent suites, most driving the real compiled runtime; the newest drives the real route handlers. **Now also runs as real Jest tests (`npm test`) plus a CI workflow** — closing the "manual scripts only, no CI" gap. Caveat: neither real Jest nor the CI workflow has actually been run in this sandbox (no network); confirmed only via a compatible shim + a mutation check, and via the unchanged CLI scripts. |
| Capability System (new) | n/a | ~80%, **live** | `lib/capabilities/*`: registry, matcher, gap detector, classifier, ranking — a small (10-capability), honest, fully-tested v1, now wired into the real Commander via `getJarvisContext()` and reachable through `POST /api/objectives`. |
| Capability System (original — `AgentCapabilityProfile`) | ~40% | ~40% | Untouched this engagement; still the pre-existing role-design system, unrelated to the new registry above. |
| Context System | ~25% | ~40%, **live** | Real mechanism (`ContextRegistry`, resolver pattern), but only ONE real resolver (`'project'`) — everything else `requiredContext` names is genuinely unresolvable today, by honest design, not oversight. Now live in the Commander path. |
| Workflow Provider | n/a | ~40% | `lib/workflows/` is real: a workflow can be matched, assigned by the Gap Detector, ranked, and actually executed (via `MockAgentRuntime`, not a new engine). Deliberately minimal — static step inputs only, no step-to-step data/control flow, nothing registered in the production taxonomy yet. |
| Verification Layer | n/a (prior doc said 0%, which was **wrong** — see "Resolved" above) | ~35% | A real, always-on baseline (transport-level: did the call error) already existed in `lib/agents/verify.ts` and was already wired into both runtimes via Commander. Now also has real, read-only postcondition checks for 2 tool slugs (`workspace.create_file`/`update_file`). `CapabilityDefinition.verification` hints (e.g. `deployment.status`) are still purely informational — nothing connects a capability's hint strings to `POSTCONDITION_CHECKS` yet; the two are parallel, not joined. |
| Experience/Learning | ~15% | ~15% | Untouched this engagement. |
| Self-Improvement | conceptual | conceptual | Untouched, as instructed at the start ("should not be started yet"). |

## Track record of this engagement (for calibration)

Eight real, verified bugs/gaps were found and fixed along the way — not
just features added (plus one genuine positive finding, item 9, included
for completeness):
1. MCP server-reported metadata was trusted directly for
   risk/policy fields (security boundary gap).
2. `requiresApproval` existed in two places that could silently diverge.
3. **`BudgetTracker.check()`'s off-by-one** — the most significant: a
   live enforcement bug, not a design gap, caught only because a test was
   strengthened to drive the real runtime instead of testing
   `BudgetTracker` in isolation.
4. Two fully dead fields (`Permission`/`permissions`, `allowedTools`),
   confirmed unused and removed.
5. The capability/context layer was built and tested but never connected
   to the live `Commander`, and the objectives route could not even carry
   `requiredCapabilities` — found by reading the real production path, fixed
   in the live-wiring commit and pinned by a mutation-checked suite.
6. `tsconfig.json`'s `include` covered only `lib/` — `npm run typecheck`
   was silently never checking `scripts/`, `app/`, or (now) `tests/`. Fixed
   alongside the Jest migration.
7. (Minor, process-only) A commit message — never any code or doc file —
   was briefly garbled by unescaped backticks being interpreted by the
   shell; caught and fixed via `git commit --amend`.
8. **This document's own prior claim that the Verification layer was "0%,
   nothing built" was wrong.** A real, always-on baseline verification
   step already existed and was already wired into both runtimes — what
   was actually missing (a postcondition-check extension point) is now
   built. Caught by reading the actual code before writing new code,
   exactly the discipline this whole track record is an argument for.
   Also worth noting in the same spirit: the first version of the new
   postcondition-check test used a mutation that wasn't thorough enough to
   actually exercise the real failure code path (`ENOENT` thrown, not
   returned) — caught by mutation-testing the test itself, not just
   writing it and trusting it.
9. `CapabilityGapDetector` needed zero changes to correctly handle a real,
   available `'workflow'` candidate — not a gap found and fixed, but worth
   recording as a genuine positive data point: the original design's
   "treat provider availability generically across types" choice held up
   under a provider type it had never actually seen become available.

## Recommended next steps, in priority order

1. ~~Wire the Capability Registry + Context Engine into the live
   `Commander`~~ — **done** (see "Resolved" above).
2. ~~Move `scripts/verify-*.ts` into a real test framework (jest/vitest) +
   CI, and add `build`/`test` scripts~~ — **done** (see "Resolved" above),
   with one open item: **confirm `npm test` and `.github/workflows/ci.yml`
   against a real, networked install** — neither has actually run for real
   yet, only against a hand-written shim / never at all (respectively).
3. **Confirm `verify:live-capabilities` against real `next`** on an
   installed checkout (it ran here against a `next/server` stub) — CI
   (once confirmed) will do this on every push automatically.
4. ~~A minimal Verification layer~~ — **done** (see "Resolved (and
   corrected)" above), scoped to exactly 2 tool slugs. Follow-ups: item 8
   below.
5. ~~A first real Workflow provider~~ — **done** (see "Resolved: a first
   real Workflow provider" above). Natural follow-ups, not done here:
   step-to-step data flow between steps; halting a workflow early on a
   failed/approval-required step instead of continuing regardless; and
   registering a real workflow in the production `lib/capabilities/
   seed.ts` once there's an actual multi-step capability worth one.
6. **More real context resolvers**, as real data sources come online (e.g. a
   per-project deployment settings store) — until then `engineering.deploy`
   stays a `missing_context` gap by design.
7. **Expand the 10-capability taxonomy** only as real usage demands it.
8. **More postcondition checks**, as more tools get a genuine read-only way
   to confirm their effect, and actually joining
   `CapabilityDefinition.verification` hint strings to
   `POSTCONDITION_CHECKS` (today they're parallel, not connected).
