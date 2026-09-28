# JARVIS AIOS — Roadmap Status

**As of:** the "wire capability and context engines into live commander"
commit (on top of `0e82f5f`; tag `mcp-foundation-v1` at `c81f888`, frozen
and untouched).
**Method:** every claim below was re-verified against the actual compiled
code — a fresh compile and all seven `verify:*` suites were re-executed
from scratch, and the real wiring in `lib/server/jarvis-context.ts` and
`app/api/objectives/route.ts` was exercised through the real route handlers.
The previous revision of this document reported the capability/context layer
as **dormant** in production; that finding is now **resolved** (below).

## Verification snapshot (re-run this pass)

| Suite | Checks | Result |
|---|---|---|
| `verify:mcp` | 35 | 35 passed, 0 failed |
| `verify:capabilities` | 17 | 17 passed, 0 failed |
| `verify:commander-capabilities` | 28 | 28 passed, 0 failed |
| `verify:capability-classifier` | 18 | 18 passed, 0 failed |
| `verify:context` | 10 | 10 passed, 0 failed |
| `verify:ranking` | 10 | 10 passed, 0 failed |
| `verify:live-capabilities` (new) | 37 | 37 passed, 0 failed |
| **Total** | **155** | **155 passed, 0 failed** (118 prior + 37 live-path) |

**Typecheck / build / test — honest status.** The sandbox this was verified
in has no registry access, so the repo's own commands could not run to
completion, and that is an **environment** limitation, not a code result:

- `npm install` -> `403 Forbidden` from the npm registry (ENVIRONMENT).
- `npm run typecheck` -> `TS2688: Cannot find type definition file for
  'node'` (ENVIRONMENT: `@types/node` not installable) and `TS5107` from the
  sandbox's global TypeScript 6.0.3 vs the repo's pinned `^5.4.0`
  (ENVIRONMENT: tool-version mismatch). **Not a clean typecheck result.**
- The suites were instead compiled with a stricter-than-repo harness
  (`strict: true`, `lib/`, `scripts/` and `app/` included) with `node`
  types and `next/server` **stubbed**; it reports zero errors except one
  pre-existing, unrelated error in `lib/orchestration/demo-workflow.ts`
  (`module.main`). No supabase-dependent file is on the verified path.
- The live-path suite's API calls ran against a **sandbox stub of
  `next/server`** whose `NextResponse` extends the real global `Response`;
  the real Next.js `NextResponse` was not exercised here. Run
  `npm install && npm run verify:live-capabilities` to confirm against real
  `next`.
- `package.json` defines **no `build` and no `test` script**; there is
  nothing to run for either.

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
| Automated Testing | ~50% | ~68% (see caveat) | Went from 27 to 155 checks, across 7 independent suites, most driving the real compiled runtime rather than isolated components; the newest drives the real route handlers. **Caveat: still not "automated" in the CI sense** — no jest/vitest, no CI pipeline; every suite is a manual `ts-node` script run by hand. That gap is unchanged in kind, just covers far more ground now. |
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
6. (Minor, process-only) A commit message — never any code or doc file —
   was briefly garbled by unescaped backticks being interpreted by the
   shell; caught and fixed via `git commit --amend`.

## Recommended next steps, in priority order

1. ~~Wire the Capability Registry + Context Engine into the live
   `Commander`~~ — **done** (see "Resolved" above).
2. **Move `scripts/verify-*.ts` into a real test framework (jest/vitest)
   + CI**, and add `build`/`test` scripts. Flagged in the very first review
   and still true: 155 checks currently require a human to run seven
   commands by hand, and this environment could not run the repo's own
   `typecheck` at all — CI on a machine with `npm install` would.
3. **Confirm `verify:live-capabilities` against real `next`** on an
   installed checkout (it ran here against a `next/server` stub).
4. **A minimal Verification layer.** Still `execute -> audit` with nothing
   checking that a capability's declared outcome actually held.
5. **A first real Workflow provider**, even a trivial fixed sequence of two
   existing capabilities, to prove `providerType: 'workflow'` end to end.
6. **More real context resolvers**, as real data sources come online (e.g. a
   per-project deployment settings store) — until then `engineering.deploy`
   stays a `missing_context` gap by design.
7. **Expand the 10-capability taxonomy** only as real usage demands it.
