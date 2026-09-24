// ============================================================================
// Runtime Mode — DEMO vs REAL, config-driven
// ============================================================================
// The single place that decides: in-memory stores or Supabase? Mock tools or
// real provider-backed tools? Nothing else in the codebase branches on env
// vars — the Commander, agents, and approval engine only ever see interfaces
// (spec §55: "DEMO MODE -> REAL PROVIDERS without rebuilding the UI").
//
// JARVIS_MODE=demo (default) — zero credentials required, everything mocked.
// JARVIS_MODE=real            — requires Supabase + provider credentials;
//                                throws early with a clear message if any
//                                required env var is missing, rather than
//                                silently falling back to demo behavior.
// ============================================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { InMemoryToolRegistry } from '../tools/registry';
import { DEMO_TOOLS } from '../tools/demo-tools';
import { WORKSPACE_TOOLS } from '../tools/workspace-tool';
import { buildRealTools, type RealToolProviders } from '../providers/real-tools';
import { InMemoryApprovalStore, ApprovalEngine } from '../approvals/engine';
import { InMemoryAuditSink, AuditLogger } from '../audit/logger';
import { InMemoryTaskStore } from '../orchestration/commander';
import type { ApprovalStore } from '../approvals/engine';
import type { AuditSink } from '../audit/logger';
import type { TaskStore } from '../orchestration/commander';
import type { UUID } from '../types';

export type RuntimeMode = 'demo' | 'real';

export interface RuntimeGraph {
  mode: RuntimeMode;
  toolRegistry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  taskStore: TaskStore;
}

export function getRuntimeMode(): RuntimeMode {
  const mode = (process.env.JARVIS_MODE ?? 'demo').toLowerCase();
  if (mode !== 'demo' && mode !== 'real') {
    throw new Error(`Invalid JARVIS_MODE "${mode}" — expected "demo" or "real".`);
  }
  return mode;
}

/**
 * Builds the full set of infrastructure the Commander needs, wired for
 * whichever mode is configured. Call this once per request/process, not
 * per task — stores and registries are meant to be shared.
 */
export function buildRuntimeGraph(params: {
  organizationId: UUID;
  supabaseClient?: SupabaseClient; // required when mode === 'real'
  realProviders?: RealToolProviders; // required when mode === 'real'
}): RuntimeGraph {
  const mode = getRuntimeMode();

  const toolRegistry = new InMemoryToolRegistry(); // registry itself is always in-memory —
  // it holds function references, not data, so there's nothing to persist.

  let approvalStore: ApprovalStore;
  let auditSink: AuditSink;
  let taskStore: TaskStore;

  // Workspace tools (JARVIS DEV — sandboxed local filesystem access) are
  // real I/O either way: there's no "vendor" behind them to mock, only a
  // sandbox boundary (lib/config/workspace-boundary.ts). They're registered
  // in both modes; JARVIS_WORKSPACE_ROOT is only required at the moment a
  // workspace tool actually runs, not at registry-build time.
  WORKSPACE_TOOLS.forEach((t) => toolRegistry.register(t));

  if (mode === 'demo') {
    DEMO_TOOLS.forEach((t) => toolRegistry.register(t));
    approvalStore = new InMemoryApprovalStore();
    auditSink = new InMemoryAuditSink();
    taskStore = new InMemoryTaskStore();
  } else {
    if (!params.supabaseClient) {
      throw new Error('JARVIS_MODE=real requires a Supabase client — pass supabaseClient.');
    }
    if (!params.realProviders) {
      throw new Error('JARVIS_MODE=real requires realProviders (search/email/messaging/calendar/github).');
    }

    // Lazy-import the Supabase-backed stores so demo mode never needs the
    // @supabase/supabase-js dependency resolved at runtime.
    const { SupabaseApprovalStore } = require('../db/supabase-approval-store');
    const { SupabaseAuditSink } = require('../db/supabase-audit-sink');
    const { SupabaseTaskStore } = require('../db/supabase-task-store');

    buildRealTools(params.realProviders).forEach((t) => toolRegistry.register(t));
    approvalStore = new SupabaseApprovalStore(params.supabaseClient);
    auditSink = new SupabaseAuditSink(params.supabaseClient);
    taskStore = new SupabaseTaskStore(params.supabaseClient);
  }

  const approvalEngine = new ApprovalEngine(approvalStore);
  const audit = new AuditLogger(auditSink, params.organizationId);

  return { mode, toolRegistry, approvalEngine, audit, taskStore };
}
