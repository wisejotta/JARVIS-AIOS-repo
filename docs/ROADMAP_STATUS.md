# JARVIS AIOS — Roadmap Status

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
