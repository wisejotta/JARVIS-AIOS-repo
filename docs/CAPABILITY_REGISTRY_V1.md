# Capability Registry — v1 (live in the Commander / Objectives path)

**Status:** implemented, verified, and **live**: the real
`POST /api/objectives` -> `getJarvisContext()` -> `Commander` path now runs
capability/context pre-flight (see "Live integration" below). It remains a
*planning* layer only — it never executes anything; the existing planner ->
agent runtime -> tool registry -> governance path is unchanged and still
authoritative.
**Verification:** `scripts/verify-capabilities.ts` — 17/17 against the real
`InMemoryToolRegistry` and the frozen MCP foundation (`mcp-foundation-v1`);
plus the Commander/classifier/context/ranking suites and the live-path
suite `scripts/verify-live-capability-path.ts` (37/37, drives the real
route handler). Current totals are at the end of this document.

## Why this layer exists

Today the dispatch shape is: pick an agent -> agent's allowed tools decide
what it can do. The Capability Registry sits in front of that as a
planning/selection layer: decompose what a request actually needs done
into discrete capabilities, find every provider (native tool, MCP tool,
specialist agent, or workflow — see "Workflow Provider" below) that could
satisfy each one, and surface exactly what's missing when nothing can. It does not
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
  required capability into an assignment (best-ranked available candidate; see
  Candidate Ranking below) or a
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
   tool call. `workflow` ranks last because, even now that it's real (see
   "Workflow Provider" below), a multi-step sequence still costs more than
   a single direct call when a single-step alternative exists —
   `scripts/verify-workflow.ts` proves a native tool is still chosen over
   an available workflow candidate for the same capability.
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

## Live integration (POST /api/objectives -> Commander)

Until this commit, everything above was built and tested but **dormant**:
`getJarvisContext()` constructed the live `Commander` without
`capabilityRegistry` / `contextRegistry`, so pre-flight never ran for a real
objective. That is fixed; the actual runtime construction path is now:

```
POST /api/objectives                      app/api/objectives/route.ts
  body: { title, rawCommand, projectId?, requiredCapabilities?: string[] }
  -> getJarvisContext(orgId)              lib/server/jarvis-context.ts  (cached per org)
       builds ONCE, shares by reference:
         runtime.toolRegistry             the single executable tool registry
         capabilityRegistry               new CapabilityRegistry() + seedCapabilityRegistry()
         contextRegistry                  new ContextRegistry()    + seedContextRegistry()
       -> new Commander({ ..., registry: runtime.toolRegistry,
                               capabilityRegistry, contextRegistry })
  -> Commander.runObjective(objective)
       task classification (unchanged)
       requiredIds = explicit objective.requiredCapabilities   (source: explicit)
                     else classifyCapabilities(rawCommand)      (source: inferred)
       CapabilityMatcher(capabilityRegistry, runtime.toolRegistry)  live availability
       ContextRegistry.resolveMany(def.requiredContext)             per assigned capability
       CapabilityGapDetector.plan()  -> rankCandidates() picks the provider
       audit: capability_plan_created | capability_plan_inferred
       context.capabilityPlan -> existing planner (plannerRuntime.plan)
  -> existing agent runtime -> tool/MCP registry -> ApprovalEngine/BudgetTracker -> audit
```

There is exactly one `CapabilityRegistry`, one `ContextRegistry`, and one
executable tool registry per org context; the Commander holds the same
instances the context exposes (`ctx.capabilityRegistry`,
`ctx.contextRegistry`), not copies. `JarvisContext.capabilityRegistry` is
unrelated to the older `capabilities` map (`AgentCapabilityProfile` role
profiles) that is also passed to `Commander` — a name collision, two
different systems.

**Explicit vs inferred (unchanged, now live):**

| source | how it arrives | can hard-block? |
|---|---|---|
| explicit | `requiredCapabilities` in the request body (validated: array of non-empty strings, else 400) | yes — only when **every** declared capability is a gap; the planner is then never called |
| inferred | `classifyCapabilities(rawCommand)` when nothing explicit was declared | **never**, even at a 100% gap; advisory context only |

A *partial* explicit gap does not block; the planner receives the plan with
both assignments and gaps.

**Context resolution (live):** only `'project'` (from `Objective.projectId`)
is backed by real data. `engineering.deploy` requires `deploymentTarget` and
`environment`, which have no resolver, so in the live configuration
`engineering.deploy` is **always** a `missing_context` gap even though its
provider is available. Consequences, by design and not a bug: an
*explicit* `['engineering.deploy']` objective is refused before planning
with a summary naming the missing keys; an *inferred* deploy (e.g. "deploy to
production") is audited as a total gap but still reaches the planner. Missing
context is never converted into success.

**Backward compatibility:** an objective with no explicit requirement and no
inferable capability (e.g. "Summarize this document") reaches the planner with
`context === {}` and produces no capability audit events. A `Commander`
constructed without `capabilityRegistry`/`contextRegistry` ignores
`requiredCapabilities` entirely.

**MCP:** MCP tools registered into the live tool registry are candidates
through the identical matcher path as native tools. A fail-closed MCP tool
(no JARVIS-owned policy entry, `allowedAgents: []`) stays unavailable
(`missing_authority`). Capability planning never calls an MCP server. The
frozen MCP Foundation v1 invariants are untouched.

Verified by `scripts/verify-live-capability-path.ts` (37 checks): it calls
the real exported `POST`/`GET` route handlers with real `Request`s, against
the real `getJarvisContext()` per throwaway org, observing the planner via a
passthrough wrapper on the live `commander` runtime entry. Test-only
capability fixtures (`test.live_*`) are registered into a per-test context's
live registries, never into `seed.ts`. It was mutation-checked: with the
Commander built the old way (no capability/context deps) 22 of its checks
fail; with only `contextRegistry` omitted (registry present, context engine
absent — where `engineering.deploy` is falsely "covered") 10 fail.

```
npm run verify:live-capabilities
```

Needs `npm install` (the route imports `next/server`).

## Workflow Provider

`lib/workflows/{types,registry,runner}.ts` — `providerType: 'workflow'` has
been in the type system since the first version of this document, always
reported unavailable by the matcher ("not implemented yet"). It's real
now, deliberately minimal: a `WorkflowDefinition` is a named, reusable
version of something that already existed ad hoc —
`MockAgentRuntimeDeps.toolPlan` (`lib/agents/runtime.ts`), "tool slugs to
call for this task, in order." Running one
(`runWorkflow(workflow, deps, input)`) is NOT a new execution engine: it
builds a `MockAgentRuntime` with the workflow's steps as its `toolPlan` and
calls `.run()` — every step still goes through the real, unchanged
`ApprovalEngine`/tool registry/audit path.

`CapabilityMatcher` takes an optional third constructor argument,
`WorkflowRegistry` — omitted, every `'workflow'` mapping stays unavailable
exactly as before this existed. Supplied, a workflow candidate is available
iff **every step's tool** passes the same availability check a direct
`native_tool`/`mcp` mapping gets (registered, non-empty `allowedAgents`) —
one unavailable step makes the whole workflow unavailable; there's no
partial credit. `CapabilityGapDetector` needed no changes at all to make
this work — it already treated "available" generically across provider
types, which is itself a small, genuine validation of the original design.

Honest limitation, not fixed here: a step's `input` is **static** — fixed
at definition time, never derived from an earlier step's output, and nothing
halts the sequence early if one step fails or needs approval (it keeps
going to the next step regardless, which is `MockAgentRuntime`'s existing,
unchanged behavior, reused as-is rather than extended). Real step-to-step
data flow and control flow are separate, larger work.

No workflow is registered in `lib/capabilities/seed.ts` — same restraint as
every other "first real" piece here: prove the mechanism via dedicated,
test-only fixtures (`scripts/verify-workflow.ts`'s
`workflow.create_and_confirm_file`, a genuine 2-step `workspace.create_file`
→ `workspace.get_file_metadata` sequence) rather than expand the production
taxonomy speculatively.

Verified by `scripts/verify-workflow.ts` (**13/13**): registry bookkeeping;
the no-`WorkflowRegistry` backward-compatible path; an unknown workflow id;
the core claim both ways (every step available → the workflow is available;
one unavailable step → the whole workflow is unavailable, naming which
step); `CapabilityGapDetector` genuinely assigning a workflow for the first
time, never as a gap; proof that matching/planning executes nothing (the
workflow's output file does not exist on disk until `runWorkflow()` is
explicitly called); ranking still preferring an available native tool over
an available workflow; and real end-to-end execution — `runWorkflow()`
actually runs both steps through `MockAgentRuntime`, the file genuinely
exists afterward, and real audit events were logged. Mutation-checked: a
mutation that made the matcher ignore per-step failures was caught
correctly (pinpointing the exact check), then reverted.

```
npm run verify:workflow
```

Expected: 13 passed, 0 failed.

## What this is still NOT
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

Every suite below now also runs as a real Jest test (`npm test` — see
`docs/ROADMAP_STATUS.md`, "Resolved: automated testing"). The standalone
`npm run verify:*` commands still work exactly as before and are the
quickest way to see one suite's console output directly:

```
npm install
npm run typecheck
npm test                              # all suites, via Jest
# -- or, individually --
npm run verify:mcp
npm run verify:capabilities
npm run verify:commander-capabilities
npm run verify:capability-classifier
npm run verify:context
npm run verify:ranking
npm run verify:live-capabilities
npm run verify:postcondition-checks
npm run verify:workflow
```

Current expected totals: mcp 35, capabilities 17, commander-capabilities 28,
capability-classifier 18, context 10, ranking 10, live-capabilities 37,
postcondition-checks 10, workflow 13 = **178 checks, 0 failed**. See
`docs/ROADMAP_STATUS.md` for the full, re-verified breakdown and the
honest caveats around running these in a sandboxed, no-network environment.
