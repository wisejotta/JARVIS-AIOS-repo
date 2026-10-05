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

## CI

`.github/workflows/ci.yml` runs `npm ci`, `npm run typecheck`, `npm test`,
and `npm run build` on push/PR. It has not yet had a real run as of the
commit that added it — see `docs/ROADMAP_STATUS.md` for why (this codebase
was developed in a sandbox with no package-registry access, so `npm
install` itself could not be verified end to end there).
