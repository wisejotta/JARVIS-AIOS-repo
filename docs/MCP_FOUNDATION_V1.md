# MCP Runtime Foundation — v1 (frozen)

**Status:** frozen baseline. Tagged `mcp-foundation-v1` in git.
**Verification:** `scripts/verify-mcp.ts` — 35/35 checks passing against the
real compiled runtime (not a mock), most recently re-run after every change
listed below.

This document is the freeze record: what "done" means for the MCP runtime
foundation, where each guarantee lives in the code, and what is explicitly
*not* covered yet (so the next layer — Capability Registry — doesn't
accidentally build on an assumption this layer doesn't actually make).

Nothing under `lib/mcp/`, `lib/economy/`, `lib/approvals/`, or the
MCP-relevant parts of `lib/agents/llm-runtime.ts` should change without
updating this document and re-running `scripts/verify-mcp.ts`.

---

## 1. Policy ownership

**Owner:** `lib/mcp/policy.ts` (`resolveToolPolicy`, `FAIL_CLOSED_MCP_TOOL_POLICY`).

An MCP server's own opinion of its tools (`McpToolMetadata.serverSuggested`,
`lib/mcp/types.ts`) is advisory only and is never read when building a
`ToolDefinition`. The only two sources for `risk` / `executionSemantics` /
`cacheable` / `allowedAgents` are:

1. `McpServerConfig.toolPolicies[toolId]` — JARVIS's own manifest, authored
   by whoever registers the server.
2. The fail-closed default — used automatically when a tool has no manifest
   entry.

`lib/mcp/tool-adapter.ts#toToolDefinition` takes an already-resolved
`McpToolPolicy` as a parameter and has no access to the server's suggestion
at all — the separation is enforced at the type level, not just by
convention. Proven by `verify-mcp.ts` checks 3a/3b (manifest overrides a
divergent server suggestion; an unconfigured tool gets the fail-closed
default, not the server's easy suggestion).

## 2. Approval ownership

**Owner:** `lib/approvals/engine.ts` (`ApprovalEngine.requiresApproval`) —
the *only* place this decision is made, computed from `{ risk, agentPolicy,
orgAutonomy }` at call time.

There is deliberately no `requiresApproval` field on `ToolDefinition` or
`McpToolPolicy` — one used to exist, was set on every tool, and was never
read by the actual gate (only surfaced read-only in the Agent Center API).
`app/api/agents/route.ts` now computes it live via the same
`ApprovalEngine` call the runtime uses, per tool per agent, so it can never
diverge from the real decision.

## 3. Execution semantics

**Owner:** `ToolExecutionSemantics` (`lib/types.ts`): `read_only` |
`idempotent` | `side_effect` | `destructive`. Idempotent is explicitly NOT
the same as cacheable — a tool can be safe to retry without being safe to
serve from cache.

## 4. Cache rules

**Owner:** `lib/agents/llm-runtime.ts` (`isCacheable` clamp) +
`lib/economy/loop-detector.ts`.

A tool is only ever treated as cacheable when it explicitly sets
`cacheable: true` AND its `executionSemantics` is neither `side_effect` nor
`destructive` — this second clamp means a misconfigured tool can never
cause a real side-effecting action to be silently skipped on repeat.
Cyclic-pattern (loop) detection is a separate concern from cache policy and
applies to every tool regardless of cacheability.
Proven by `verify-mcp.ts` checks 5-6 (cacheable read tool: repeat is a real
cache hit, server invoked once; side-effect tool: repeat is never treated
as a duplicate, server invoked every time).

## 5. Budget enforcement

**Owner:** `lib/economy/execution-budget.ts` (`BudgetTracker`).

Fixed in this pass: `check()` used `used > limit`, but every caller in
`llm-runtime.ts` follows check-THEN-record, so a budget of e.g.
`maxToolCalls: 1` let *two* calls through before blocking the third. Now
`used >= limit`, matching the check-before-act contract documented on the
method. This was a real production bug, not a test gap — caught by driving
the actual `LLMAgentRuntime` (not just `BudgetTracker` in isolation) with a
budget-capped run and watching the MCP test server's real invocation
counter (`verify-mcp.ts`, step 9).

## 6. Error classification

**Owner:** `lib/economy/error-classifier.ts` (`classifyError`) — one
taxonomy, extended (not duplicated) for MCP-sourced errors: TIMEOUT /
NETWORK_ERROR / SERVER_ERROR / PERMISSION_ERROR / VALIDATION_ERROR map onto
the existing transient/permission/invalid_input/etc. categories.

## 7. Audit

**Owner:** `lib/audit/logger.ts` (`AuditLogger`), called from
`llm-runtime.ts` at every decision point that matters: run start/finish,
tool_not_found, tool_permission_denied, loop_detected, approval_requested,
tool_call_completed. MCP tool calls pass through this exact same runtime
path — there is no separate MCP audit trail.

## 8. Filesystem boundary

**Owner:** `lib/tools/workspace-tool.ts` + `lib/config/workspace-boundary.ts`
— the sole filesystem capability, sandboxed to `JARVIS_WORKSPACE_ROOT`.
Proven NOT duplicated by MCP: `verify-mcp.ts` step 11 registers the real
`WORKSPACE_TOOLS` array (the same one `lib/config/runtime-mode.ts` uses in
production) into the same registry MCP tools live in, then checks by
**object identity**, not just slug, that the `workspace` category is still
exactly and only that native set.

## 9. Lifecycle

**Owner:** `lib/mcp/gateway.ts` (`McpGateway`) + `lib/mcp/server-registry.ts`
(`McpServerRegistry`). Full path: connect → health → discover → normalize
(policy resolution) → register; and unregister → disconnect → remove
server. Disabling a server and unregistering removes all of its tools from
the live `InMemoryToolRegistry` — proven in `verify-mcp.ts` step 10.

## 10. Fail-closed behavior

**Owner:** `lib/mcp/policy.ts#FAIL_CLOSED_MCP_TOOL_POLICY`. An MCP tool
with no manifest entry still registers (so it's visible/inspectable) but
as `{ riskLevel: 'critical', executionSemantics: 'side_effect', cacheable:
false, allowedAgents: [] }` — inert, not "safe-ish by default." `critical`
risk alone forces `ApprovalEngine`'s hard floor regardless of any agent's
policy or the org's autonomy level. `McpGateway.registerTools()` reports
which slugs are running on this default via `usingFailClosedDefault`.

## 11. Regression coverage

`scripts/verify-mcp.ts` — a manual verification harness (no jest/vitest is
installed yet; **migrating this into real automated tests remains an open
follow-up**, not part of this freeze) that runs against the actual compiled
`InMemoryToolRegistry`, `ApprovalEngine`, `LoopDetector`, `BudgetTracker`,
`error-classifier`, `McpGateway`, and — as of this pass — the real
`LLMAgentRuntime` and real `WORKSPACE_TOOLS`. 35 checks, 0 failures at
freeze time.

---

## Also resolved in this pass (not MCP-specific, but same class of bug)

- **`Permission` interface / `AgentDefinition.permissions`** — deleted.
  Always set to `[]`, never read anywhere; the real access decision was
  always `ToolDefinition.allowedAgents` + `ApprovalEngine`. A second,
  unused source of truth for the same decision `requiresApproval` already
  had a live copy of.
- **`AgentDefinition.allowedTools`** — deleted. Same pattern: always `[]`,
  never read for gating. `lib/agents/capability-profiles.ts`'s own header
  comment already named this as the model the codebase moved away from
  ("an AgentDefinition with a different allowedTools list").

## Explicitly NOT covered by this freeze

- Automated (jest/vitest) test suite — `verify-mcp.ts` is a manual harness.
- External/untrusted MCP servers in practice — the trust boundary (§1) is
  implemented and proven with a local test server; it hasn't yet been
  exercised against a real third-party MCP server.
- Capability Registry / Capability Matcher / Capability Gap Detection —
  next layer, not started as of this tag.
- Context Engine, Workflow Engine, Experience, Self-Improvement — not
  started.

## How to verify this freeze yourself

```
npm install
npm run typecheck
npm run verify:mcp
```

Expected: 35 passed, 0 failed.
