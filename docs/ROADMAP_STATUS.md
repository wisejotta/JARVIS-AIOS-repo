# JARVIS AIOS — Roadmap Status

**As of:** the "add Jest + CI, make scripts/verify-*.ts real automated
tests" commit (on top of "wire capability and context engines into live
commander", on top of `0e82f5f`; tag `mcp-foundation-v1` at `c81f888`,
frozen and untouched).
**Method:** every claim below was re-verified against the actual compiled
code — a fresh compile and all seven `verify:*` suites were re-executed
from scratch, and the real wiring in `lib/server/jarvis-context.ts` and
`app/api/objectives/route.ts` was exercised through the real route handlers.
Two findings from the previous revision of this document are now
**resolved**: the capability/context layer was dormant in production
(fixed, see below), and automated testing was manual-scripts-only (fixed,
see below).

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
| **Total** | **155** | **155 passed, 0 failed** (118 prior + 37 live-path) |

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
       │      (frozen v1)   NOT built at all
       └────────────┼────────────┘
                    ▼
             Governance
                    │
                    ▼
              Verification        <- NOT built at all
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
| Workflow Engine | n/a | 0% | `providerType: 'workflow'` is modeled in types so gap reasons can name it, but nothing can ever be assigned as a workflow — no engine exists. |
| Verification Layer | n/a | 0% | `CapabilityDefinition.verification` is a purely informational hint. No layer checks that a capability's declared postconditions actually held after execution. |
| Experience/Learning | ~15% | ~15% | Untouched this engagement. |
| Self-Improvement | conceptual | conceptual | Untouched, as instructed at the start ("should not be started yet"). |

## Track record of this engagement (for calibration)

Six real, verified bugs/gaps were found and fixed along the way — not
just features added:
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
4. **A minimal Verification layer.** Still `execute -> audit` with nothing
   checking that a capability's declared outcome actually held.
5. **A first real Workflow provider**, even a trivial fixed sequence of two
   existing capabilities, to prove `providerType: 'workflow'` end to end.
6. **More real context resolvers**, as real data sources come online (e.g. a
   per-project deployment settings store) — until then `engineering.deploy`
   stays a `missing_context` gap by design.
7. **Expand the 10-capability taxonomy** only as real usage demands it.
