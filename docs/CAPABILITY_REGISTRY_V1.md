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
`scripts/verify-commander-capabilities.ts` — **16/16 passing**, covering:
no-op when `requiredCapabilities` is absent, full coverage (context
carries the real assignment, planner still runs), partial coverage
(not blocked, gaps surfaced alongside the assignment), total gap (hard
block, planner never called), and capabilityRegistry supplied without the
tool registry (silently skips pre-flight rather than partially running).

```
npm run verify:commander-capabilities
```

Expected: 16 passed, 0 failed.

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

## What this is still NOT

- **No ranking.** The gap detector picks the *first* available candidate,
  not the best one. Multiple available candidates (e.g. three specialists
  all qualified) aren't compared against each other yet.
- **No workflow engine.** `providerType: 'workflow'` is modeled in the
  type system so `CapabilityGapReason` can name `missing_workflow`
  meaningfully, but no workflow can ever actually be assigned yet.
- **`requiredContext` / `verification` / `prerequisites` are informational
  only.** Nothing enforces them yet — that's the Context Engine and a
  verification layer, both still unbuilt (see the JARVIS AIOS roadmap in
  the jarvis-core project memory).
- **Only 10 capabilities.** Deliberately small per the original proposal
  ("we don't need hundreds of capabilities immediately... prove the
  architecture, then expand organically").

## How to verify this yourself

```
npm install
npm run typecheck
npm run verify:capabilities
npm run verify:commander-capabilities
```

Expected: 17 passed, 0 failed (capabilities), then 16 passed, 0 failed
(commander integration).
