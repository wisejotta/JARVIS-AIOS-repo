# Capability Registry — v1 (in progress, not yet wired into dispatch)

**Status:** first layer implemented and verified standalone. **Not yet
called by the Commander or LLMAgentRuntime** — see "What this is NOT yet"
below before assuming a task's tools get chosen this way today.
**Verification:** `scripts/verify-capabilities.ts` — 17/17 checks passing
against the real `InMemoryToolRegistry` (with the actual default demo tool
set registered) and the real, frozen MCP foundation (`mcp-foundation-v1`).

## Why this layer exists

Today the dispatch shape is: pick an agent -> agent's allowed tools decide
what it can do. The Capability Registry sits in front of that as a
planning/selection layer: decompose what a request actually needs done
into discrete capabilities, find every provider (native tool, MCP tool,
specialist agent, or — not implemented yet — workflow) that could satisfy
each one, and surface exactly what's missing when nothing can. It does not
replace or bypass the existing runtime; a `CapabilityAssignment` is only
ever a pointer (`providerType` + `providerRef` — a `ToolDefinition.slug` or
an `AgentDefinition.slug`). The actual call still goes through
`InMemoryToolRegistry -> ApprovalEngine -> BudgetTracker -> LoopDetector ->
execute -> audit` exactly as it does today (`verify-capabilities.ts` check
6 confirms an assignment carries no embedded approval/budget/cache
decision of its own).

## Where it lives

- `lib/capabilities/types.ts` — `CapabilityDefinition`,
  `CapabilityProviderMapping`, `AgentCapability`, `CapabilityGap`,
  `CapabilityMatch`, `CapabilityPlan`, and the `CapabilityLevel` (L0-L4)
  scale with `meetsCapabilityLevel()`.
- `lib/capabilities/registry.ts` — `CapabilityRegistry`: pure bookkeeping
  (definitions, provider mappings, agent proficiencies). No execution
  logic, same separation `InMemoryToolRegistry` keeps from
  approval/budget.
- `lib/capabilities/matcher.ts` — `CapabilityMatcher`: the only piece that
  cross-references the registry against the **live**
  `InMemoryToolRegistry`. Read-only. A `native_tool`/`mcp` candidate is
  available iff the tool is registered AND has at least one allowed agent
  (so a fail-closed MCP tool — empty `allowedAgents`, see
  `docs/MCP_FOUNDATION_V1.md` §10 — is listed as a candidate but correctly
  reported unavailable). A `specialist` candidate is available iff the
  named agent has a declared `AgentCapability` at or above the
  definition's `minimumLevel`.
- `lib/capabilities/gap-detector.ts` — `CapabilityGapDetector`: turns each
  required capability into an assignment (first available candidate) or a
  typed `CapabilityGap` (`no_provider` / `missing_authority` /
  `no_specialist` / `missing_workflow` / ... — the other reasons in
  `CapabilityGapReason` are reserved for the not-yet-built Context Engine
  and verification layer).
- `lib/capabilities/seed.ts` — the actual v1 taxonomy: **10 capabilities**,
  deliberately small and mapped only to tools/agents that already exist
  (`DEMO_TOOLS`, `WORKSPACE_TOOLS`, the agent roster in
  `lib/agents/demo-agents.ts`) — nothing aspirational. One deliberate
  exception: `engineering.deploy` also carries an unregistered
  `mcp.vercel.deploy` mapping, kept specifically to demonstrate a
  mapped-but-unavailable MCP candidate sitting alongside an available
  native one.

## What `verify-capabilities.ts` actually proves

Not just "the types compile" — it exercises this against the real
runtime:

- Definitions seed and are queryable by domain.
- A capability with several equally-valid native tools
  (`engineering.workspace.read` → 7 workspace tools) returns every one as
  a candidate, all available.
- An agent qualifies as a **specialist provider** by declared proficiency
  (`engineering` at `L3` for `engineering.deploy`, whose `minimumLevel` is
  `L3`) — agents genuinely participate as capability providers, not just
  tools.
- **The MCP-as-provider claim, proven against real code, not asserted:**
  it connects the actual frozen MCP foundation (`McpGateway` +
  `TestMcpClient`), registers a brand-new capability mapped directly onto
  the live `mcp.test.echo` slug, and confirms the matcher resolves it
  exactly like a native tool — no special-casing anywhere in
  `matcher.ts` beyond the `providerType` branch. It also maps a capability
  onto the deliberately-unconfigured `mcp.test.get_status` (fail-closed
  default) and confirms the capability layer reports that unavailable too,
  rather than silently trusting it.
- The gap detector, given 6 required capabilities (2 real + 1 unknown + 3
  purpose-built to exercise one gap reason each), assigns the 2 covered
  ones to their actually-available provider and correctly classifies all 4
  gaps by reason.

## Commander integration (added after this doc's first version)

`lib/orchestration/commander.ts#Commander.runObjective` now runs a
capability pre-flight — **opt-in and purely additive**:

- Only activates when `Objective.requiredCapabilities` (a new optional
  `string[]` field) is set AND both `CommanderDeps.capabilityRegistry` and
  `CommanderDeps.registry` (the tool registry) are supplied. Without
  either, behavior is byte-for-byte what it was before this existed — no
  new audit events, no `capabilityPlan` in the planner's context.
- When active: builds a `CapabilityMatcher` + `CapabilityGapDetector` over
  the real, live tool registry, logs a `capability_plan_created` audit
  event (assignments/gaps), and passes the result to the planner via a new
  `AgentContext.capabilityPlan` field — informational, the planner isn't
  forced to use it.
- **Hard-blocks only the unambiguous case**: every declared required
  capability gaps (zero assignments). Same conservative philosophy as
  `tryFastPath` only ever firing on an unambiguous deterministic match —
  a *partial* gap is surfaced as context, not treated as a reason to
  refuse the whole objective, since the v1 taxonomy is deliberately small
  and a planner/agent may have a path the taxonomy doesn't know about.
  A hard block happens **before** `plannerRuntime.plan()` is even called,
  so a genuinely uncoverable objective doesn't waste a planning call.
- Deciding *what* an objective's `requiredCapabilities` are is still the
  caller's job — nothing here infers them from `rawCommand`. See "What
  this is still NOT" below.

Verified end to end (real `Commander`, real `CapabilityRegistry`/
`Matcher`/`GapDetector`, the real default tool graph; only the
`commander` planner agent's `AgentRuntime` is a recording stub, so the
exact `PlanningInput.context` it receives can be inspected) by
`scripts/verify-commander-capabilities.ts`, covering: no-op when
`requiredCapabilities` is absent, full coverage (context carries the real
assignment, planner still runs), partial coverage (not blocked, gaps
surfaced alongside the assignment), total gap (hard block, planner never
called), and capabilityRegistry supplied without the tool registry
(silently skips pre-flight rather than partially running). Later sections
below add more cases to this same file as the Capability Classifier and
Context Engine are wired in — see "How to verify this yourself" at the end
of this document for the current total.

```
npm run verify:commander-capabilities
```

## Capability Classifier (the free-text -> required-capabilities step)

`lib/capabilities/classifier.ts#classifyCapabilities(instruction)` — a
conservative regex/keyword heuristic, deliberately in the same spirit as
`classifyTask` but optimizing in the OPPOSITE direction. `classifyTask`
classifies UP when unsure (under-provisioning a real task is worse).
`classifyCapabilities` classifies NARROW when unsure — returning fewer
ids, or none — because a false-positive capability match risks wrongly
suggesting a requirement the request never had. Most instructions
correctly yield `[]`; that is the expected, conservative answer for a
10-capability taxonomy, not a failure of the classifier.

**The Commander now calls this automatically** when `capabilityRegistry` +
`registry` are wired in and the objective did NOT declare explicit
`requiredCapabilities` — but the two sources are treated asymmetrically,
and this distinction is load-bearing:

| source | can hard-block on total gap? |
|---|---|
| `Objective.requiredCapabilities` (caller-asserted) | **yes** |
| `classifyCapabilities(rawCommand)` (heuristic guess) | **no, never** |

An inferred capability is always informational-only in the planner's
context, logged as `capability_plan_inferred` (vs `capability_plan_created`
for explicit) with `metadata.source` set accordingly — regardless of how
total the gap is. A misfiring regex must never be able to silently refuse
someone's real work; only an explicit caller assertion earns that power.

Verified by `scripts/verify-capability-classifier.ts` (**18/18** — one
positive case per real capability with no cross-matches, several
ambiguous/unrelated negative cases, empty/whitespace input, a
multi-capability compound instruction, and a drift check that every id the
classifier can emit still exists in `CAPABILITY_DEFINITIONS`) and by the
new cases in `scripts/verify-commander-capabilities.ts` (**24/24** total
now — added: inferred capability from `rawCommand` informs context and is
never blocking, including against a deliberately gap-only registry proving
a *total* inferred gap still doesn't block).

```
npm run verify:capability-classifier
```

Expected: 18 passed, 0 failed.

## Context Engine (the requiredContext step)

`lib/context/{types,registry,seed}.ts` — a small `ContextRegistry` of
per-key resolvers, mirroring `CapabilityRegistry`'s own bookkeeping/
resolution split. `CapabilityGapDetector` now optionally takes a
`ContextRegistry` (third constructor argument) and, when `plan()` is also
given `ContextResolutionParams`, resolves each ASSIGNED capability's
`requiredContext` keys before finalizing it as an assignment. **A provider
being available is now necessary but no longer sufficient** — a capability
whose provider exists and is callable, but whose required context can't be
resolved, correctly becomes a `missing_context` gap instead of a false
"covered." This fills a gap (`CapabilityGapReason.missing_context`) that
had existed in the types since the first version of this document but was
never actually checked by anything.

Deliberately minimal and honest at v1: exactly **one real resolver**
(`'project'`, read straight off `Objective.projectId`) is registered in
`lib/context/seed.ts`. `engineering.deploy`'s other two `requiredContext`
keys — `'deploymentTarget'`, `'environment'` — are left genuinely
**unregistered**, because no real backing data for them exists anywhere in
this codebase yet (no per-project deployment settings store). Faking
resolvers for those would hide exactly the gap this engine exists to
surface; as a result, `engineering.deploy` currently ALWAYS shows a
`missing_context` gap in practice, even though its provider (the native
`deployProduction` tool, or the `engineering` specialist) is available.
That's the honest current state, not a test artifact.

Same opt-in, fully-backward-compatible pattern as everything else in this
layer: omit the `ContextRegistry` (from the detector's constructor, or
from `CommanderDeps.contextRegistry`) and `requiredContext` is simply never
looked at — exactly the pre-Context-Engine behavior.

Verified by `scripts/verify-context.ts` (**10/10** — resolver registration
against real `Objective` data, missing-key reporting, a throwing resolver
caught rather than propagated, the Gap Detector correctly downgrading an
available-but-context-incomplete capability to a gap, the fully-backward-
compatible no-`ContextRegistry` path, a capability with no `requiredContext`
being unaffected either way, and the fully-resolved case producing a real
assignment carrying the resolved context values) and a new Commander-level
case in `scripts/verify-commander-capabilities.ts` (now **28/28** — an
explicit requirement with a real available provider still hard-blocks when
its context can't be resolved, and the block reason correctly names
`missing_context`, not a misleading "no provider").

```
npm run verify:context
```

Expected: 10 passed, 0 failed.

## Candidate Ranking

`lib/capabilities/ranking.ts#rankCandidates` — the gap detector no longer
picks the first available candidate in registration-array order (an
accident of iteration order, not a real decision); it ranks them first:

1. `native_tool` > `mcp` > `specialist` > `workflow`. A native tool call is
   direct, cheap, and deterministic; an MCP call crosses the trust
   boundary `lib/mcp/policy.ts` manages (fine once resolved, but a
   first-party tool needs no such boundary at all); a specialist costs an
   entire additional agent planning/execution cycle rather than one direct
   tool call. `workflow` ranks last because it can never actually be
   available yet (see `lib/capabilities/matcher.ts`) — asserted for when a
   workflow engine exists, not exercised today.
2. Among specialists specifically, higher declared `proficiency`
   (`CapabilityProviderCandidate.proficiency`, now populated by the
   matcher) wins.
3. Everything else is a stable tie-break on original registration order —
   honestly, because there is no signal analogous to "proficiency" for two
   native tools or two MCP tools yet, not a hidden second policy.

Verified by `scripts/verify-ranking.ts` (**10/10**) — and every proof
deliberately registers the WORSE candidate first and the better one
second, so a test can't accidentally pass just because array order already
happened to match the right answer (which is exactly how the pre-ranking
code coincidentally looked correct in the earlier verification scripts:
native tools were always mapped before specialists in `seed.ts`, so
"first-available" and "best-ranked" produced the same result by luck,
never actually proving ranking worked). Confirmed the existing 108 checks
across the other five suites are unaffected — `rankCandidates` only
changes tie-breaking among multiple available candidates, and none of the
existing test capabilities had a case where the old first-available order
disagreed with the new ranked order.

```
npm run verify:ranking
```

Expected: 10 passed, 0 failed.

## What this is still NOT

- **No workflow engine.** `providerType: 'workflow'` is modeled in the
  type system so `CapabilityGapReason` can name `missing_workflow`
  meaningfully, but no workflow can ever actually be assigned yet.
- **`verification` / `prerequisites` are still informational only.**
  `requiredContext` is now enforced (see Context Engine above);
  `verification` hints and `prerequisites` sequencing are not — no
  verification layer exists yet, and nothing checks that a capability's
  prerequisites were actually satisfied first.
- **Only one real context resolver.** `'project'`, from
  `Objective.projectId`. Everything else `requiredContext` names across the
  taxonomy (`'deploymentTarget'`, `'environment'`, `'repository'`,
  `'credentials'`, etc. if the taxonomy grows) has no backing data source
  yet — registering a real resolver for one is separate work per data
  source, not a Context Engine limitation to fix in the abstract.
- **Only 10 capabilities.** Deliberately small per the original proposal
  ("we don't need hundreds of capabilities immediately... prove the
  architecture, then expand organically").

## How to verify this yourself

```
npm install
npm run typecheck
npm run verify:capabilities
npm run verify:commander-capabilities
npm run verify:capability-classifier
npm run verify:context
npm run verify:ranking
```

Current expected totals: 17 passed (capabilities) — 28 passed (commander
integration, includes the classifier's and context engine's Commander-level
cases) — 18 passed (capability classifier, standalone) — 10 passed
(context engine, standalone) — 10 passed (ranking, standalone). 0 failed in
each. Together with `verify:mcp`'s 35 (see `docs/MCP_FOUNDATION_V1.md`),
that's 118 checks across the whole stack as of this document's latest
revision.
