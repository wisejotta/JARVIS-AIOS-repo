# jarvis-core

JARVIS orchestration core: agent runtime, native + MCP tool registry,
Commander/orchestration, approval engine, execution budget, audit logger,
and the Capability Registry / Context Engine planning layer in front of it.

See `docs/` for the real documentation:

- `docs/MCP_FOUNDATION_V1.md` — the frozen MCP runtime foundation (tagged
  `mcp-foundation-v1`): policy ownership, approval, cache semantics,
  budget enforcement, fail-closed behavior.
- `docs/CAPABILITY_REGISTRY_V1.md` — the Capability Registry, Matcher, Gap
  Detector, Classifier, Ranking, and Context Engine, including how they're
  wired live into `POST /api/objectives`.
- `docs/ROADMAP_STATUS.md` — current, re-verified status against the
  original roadmap, and the prioritized next steps.

## Setup

```
npm install
```

## Scripts

| Command | What it does |
|---|---|
| `npm run typecheck` | `tsc --noEmit` over `lib/`, `scripts/`, `tests/`, `app/` |
| `npm test` | Runs the Jest suite (`tests/*.test.ts`) — wraps every `scripts/verify-*.ts` suite |
| `npm run build` | `tsc -p tsconfig.json` |
| `npm run demo` | Runs the standalone demo workflow (`lib/orchestration/demo-workflow.ts`) |
| `npm run verify:mcp` | MCP foundation suite, standalone (also runnable via `npm test`) |
| `npm run verify:capabilities` | Capability Registry/Matcher/Gap Detector suite, standalone |
| `npm run verify:commander-capabilities` | Commander capability pre-flight suite, standalone |
| `npm run verify:capability-classifier` | `classifyCapabilities` heuristic suite, standalone |
| `npm run verify:context` | Context Engine suite, standalone |
| `npm run verify:ranking` | Candidate ranking suite, standalone |
| `npm run verify:live-capabilities` | Live `POST /api/objectives` capability/context path suite, standalone |
| `npm run verify:postcondition-checks` | Minimal Verification-layer suite (real postcondition checks), standalone |
| `npm run verify:workflow` | First real Workflow provider suite (`lib/workflows`), standalone |

Each `verify:*` script is still a normal, directly runnable CLI script
(`ts-node scripts/verify-X.ts`) with its own console output and process
exit code — `npm test` runs the exact same logic through Jest instead
(`tests/*.test.ts` each import that script's `main()`), so there is one
source of truth for what "passing" means, not two.

## API authentication

Every `/api/*` route requires a Supabase access token in the request header:

```
Authorization: Bearer <supabase-access-token>
```

The server verifies the token with Supabase Auth, then loads the user's
`profiles` row to establish the organization and role. Caller-supplied
`x-user-id`, `actorId`, and `resolvedBy` values are not used as identity.
An `x-organization-id` header, when present, must match the authenticated
user's profile membership. Requests without a valid membership are rejected.

Objective creation and approval resolution require an `owner`,
`administrator`, `operator`, or `manager` role. Super-admin actions, history,
and escalation access require the profile’s `is_super_admin` flag. Approval,
task, and escalation reads and updates are scoped to the authenticated
organization, and privileged actions require a reason and an organization-owned target.

The API currently has no browser login/session flow; API clients must obtain
an access token through Supabase Auth. `SUPABASE_SERVICE_ROLE_KEY` is used
only by server-side profile lookup and must never be exposed to a client.

The schema enables Row-Level Security across its public tables. Policies
derive tenant scope from the authenticated profile; child rows inherit scope
from their parent. API credentials and system-managed audit/execution records
remain server-only. Server-side service-role clients bypass RLS and therefore
must continue to apply explicit organization filters.

Workspace tools accept only relative paths under `JARVIS_WORKSPACE_ROOT`.
Traversal, absolute paths, symlinked path components, and unsafe rename
names are rejected. The boundary checks do not eliminate races from a hostile
local process changing directories or symlinks during an operation; run the
workspace in an OS-level sandbox for that threat model.

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, `npm test`,
and `npm run build` on push/PR. It has not yet had a real run as of the
commit that added it — see `docs/ROADMAP_STATUS.md` for why (this codebase
was developed in a sandbox with no package-registry access, so `npm
install` itself could not be verified end to end there).
