# JARVIS AIOS — Roadmap Status

**As of:** commit `e9b1811` (tag `mcp-foundation-v1` at `c81f888`, frozen and untouched).
**Method:** every claim below was re-verified against the actual compiled
code in this pass — a fresh `tsc` run and all six `verify:*` suites were
re-executed from scratch, and the real wiring in `lib/server/jarvis-context.ts`
and `app/api/objectives/route.ts` was re-read line by line rather than
assumed from prior notes. One assumption from earlier in this project
turned out to be wrong and is corrected below (§"A real LLM path exists").

## Verification snapshot (re-run this pass)

| Suite | Checks | Result |
|---|---|---|
| `verify:mcp` | 35 | 35 passed, 0 failed |
| `verify:capabilities` | 17 | 17 passed, 0 failed |
| `verify:commander-capabilities` | 28 | 28 passed, 0 failed |
| `verify:capability-classifier` | 18 | 18 passed, 0 failed |
| `verify:context` | 10 | 10 passed, 0 failed |
| `verify:ranking` | 10 | 10 passed, 0 failed |
| **Total** | **118** | **118 passed, 0 failed** |

`npm run typecheck` equivalent (via a sandbox with node/next stubbed, no
`node_modules` available in this environment): clean except one
pre-existing, unrelated error in `lib/orchestration/demo-workflow.ts`
(`module.main` — present before this engagement, not touched).

## The roadmap diagram, revisited

```
                 JARVIS
             ┌─────────────┐
             │   Planning  │  <- NOT built (see below)
             └──────┬──────┘
                    │
             ┌──────▼──────┐
             │ Capabilities│  <- v1 built + tested; DORMANT in production (see below)
             └──────┬──────┘
                    │
             ┌──────▼──────┐
             │   Context   │  <- v1 built + tested; DORMANT in production; 1 real resolver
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

## The most important finding of this pass: dormant, not dead

Every layer built across the Capability Registry / Context Engine /
Classifier / Ranking work (5 commits, 118 checks) is real, correct, and
proven against the actual compiled runtime — not mocked, not aspirational.
**But it is not currently switched on in the one live code path that
matters.**

`app/api/objectives/route.ts` (`POST /api/objectives`, a real, working
Next.js route) calls `context.commander.runObjective(objective)`, where
`context` comes from `lib/server/jarvis-context.ts#getJarvisContext`. That
function constructs the real `Commander` like this:

```
const commander = new Commander({
  organizationId, orgAutonomy: DEFAULT_ORG_AUTONOMY, agents,
  runtimes: agentRuntimes, taskStore: runtime.taskStore, audit: runtime.audit,
  controller, capabilities, collaborationBus: collaboration, controlSurface,
  registry: runtime.toolRegistry, approvalEngine: runtime.approvalEngine,
});
```

Note what's absent: **no `capabilityRegistry`, no `contextRegistry`**.
(`capabilities` here is a different, pre-existing thing —
`Map<string, AgentCapabilityProfile>` from `AGENT_CAPABILITY_PROFILES`,
the coarse-grained role-design profile system that predates this whole
engagement. It is not the new `lib/capabilities/registry.ts#CapabilityRegistry`,
despite the name collision.)

Because `Commander`'s capability pre-flight is opt-in by design (exactly
so it could be added safely without touching existing behavior — see
`docs/CAPABILITY_REGISTRY_V1.md`), this means: **today, a real
`POST /api/objectives` call never runs capability pre-flight, never
consults the context engine, and `Objective.requiredCapabilities` is
inert even if a caller sets it.** The layer is fully built, fully tested,
and one small wiring change away from being live — but it is not live.

This is not a defect in what was built; it was built additively and
correctly on purpose. It is a gap in *finishing the delivery*, and the
most valuable next step available (see "Recommended next steps" below).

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
| Automated Testing | ~50% | ~65% (see caveat) | Went from 27 to 118 checks, across 6 independent suites, most driving the real compiled runtime rather than isolated components. **Caveat: still not "automated" in the CI sense** — no jest/vitest, no CI pipeline; every suite is a manual `ts-node` script run by hand. That gap is unchanged in kind, just covers far more ground now. |
| Capability System (new) | n/a | ~75%, **not live** | `lib/capabilities/*`: registry, matcher, gap detector, classifier, ranking — a small (10-capability), honest, fully-tested v1. Not wired into the real Commander instance (see above). |
| Capability System (original — `AgentCapabilityProfile`) | ~40% | ~40% | Untouched this engagement; still the pre-existing role-design system, unrelated to the new registry above. |
| Context System | ~25% | ~35%, **not live** | Real mechanism (`ContextRegistry`, resolver pattern), but only ONE real resolver (`'project'`) — everything else `requiredContext` names is genuinely unresolvable today, by honest design, not oversight. Also not wired into the live Commander. |
| Workflow Engine | n/a | 0% | `providerType: 'workflow'` is modeled in types so gap reasons can name it, but nothing can ever be assigned as a workflow — no engine exists. |
| Verification Layer | n/a | 0% | `CapabilityDefinition.verification` is a purely informational hint. No layer checks that a capability's declared postconditions actually held after execution. |
| Experience/Learning | ~15% | ~15% | Untouched this engagement. |
| Self-Improvement | conceptual | conceptual | Untouched, as instructed at the start ("should not be started yet"). |

## Track record of this engagement (for calibration)

Five real, verified bugs/gaps were found and fixed along the way — not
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
5. (Minor, process-only) A commit message — never any code or doc file —
   was briefly garbled by unescaped backticks being interpreted by the
   shell; caught and fixed via `git commit --amend`.

## Recommended next steps, in priority order

1. **Wire the Capability Registry + Context Engine into the live
   `Commander`** (`lib/server/jarvis-context.ts`). This is almost pure
   connective work at this point — the layers themselves are done and
   tested — but it's the single highest-leverage thing left undone: right
   now the last five commits of work have zero effect on a real
   `POST /api/objectives` call.
2. **Move `scripts/verify-*.ts` into a real test framework (jest/vitest)
   + CI.** Flagged as a gap in the very first review of this codebase and
   still true — 118 checks is meaningful coverage that currently requires
   a human to remember to run six commands by hand.
3. **A minimal Verification layer.** Currently `execute -> audit` with
   nothing checking that a capability's declared outcome actually held.
   Even a small "did the tool report success AND does a follow-up
   read-only check agree" pass would close a real loop the original
   design doc called out.
4. **A first real Workflow provider**, even a trivial one (a fixed
   sequence of two existing capabilities), to prove `providerType:
   'workflow'` end to end instead of only existing in the type system.
5. **More real context resolvers**, as real data sources come online
   (e.g. an actual per-project deployment settings store) — this is
   product/data work more than architecture work, so it should follow
   real needs rather than be built speculatively.
6. **Expand the 10-capability taxonomy** — but only as real usage
   demands it, per the original design doc's own instinct ("prove the
   architecture, then expand organically").
