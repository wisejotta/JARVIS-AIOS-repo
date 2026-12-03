// ============================================================================
// JARVIS Server Context
// ============================================================================
// API routes call getJarvisContext(orgId) instead of constructing the
// Commander/registry/approval engine/Controller/super-admin gateway
// themselves. In demo mode the stores are in-memory, so this module caches
// one context per organization for the life of the server process — without
// the cache, every request would get fresh empty stores and "pending
// approvals"/"open escalations" would always read back empty.
// ============================================================================

import type { AgentDefinition, AgentRuntime, AutonomyLevel, UUID } from '../types';
import { buildRuntimeGraph, type RuntimeGraph } from '../config/runtime-mode';
import { buildAgentDefinitions, buildAgentRuntimes, type AgentToolPlans } from '../agents/demo-agents';
import { AGENT_CAPABILITY_PROFILES } from '../agents/capability-profiles';
import { Commander } from '../orchestration/commander';
import { CapabilityRegistry } from '../capabilities/registry';
import { seedCapabilityRegistry } from '../capabilities/seed';
import { ContextRegistry } from '../context/registry';
import { seedContextRegistry } from '../context/seed';
import { RuleBasedController } from '../controller/ai-controller';
import { InMemoryEscalationStore } from '../controller/escalation-store';
import { InMemoryCollaborationBus } from '../collaboration/bus';
import {
  DefaultSuperAdminGateway,
  InMemorySuperAdminActionStore,
  InMemoryOrgControlSurface,
} from '../admin/super-admin';

export interface JarvisContext {
  organizationId: UUID;
  runtime: RuntimeGraph;
  /** The org-wide autonomy dial (spec §6) — needed alongside a tool's risk
   * and the calling agent's ApprovalPolicy to compute whether a given call
   * actually requires approval; see ApprovalEngine.requiresApproval. Not
   * derivable from `runtime` alone, so exposed here explicitly. */
  orgAutonomy: AutonomyLevel;
  /** The ONE live capability catalog (lib/capabilities) — seeded from
   * CAPABILITY_DEFINITIONS / CAPABILITY_PROVIDER_MAPPINGS / AGENT_CAPABILITIES
   * exactly as the verification suites seed theirs. The same instance is
   * handed to `commander`; it is not a copy. Distinct from `commander`'s
   * `capabilities` dep (the older AgentCapabilityProfile role map). */
  capabilityRegistry: CapabilityRegistry;
  /** The ONE live context resolver registry (lib/context) — same instance
   * handed to `commander`. Only genuinely backed resolvers are registered
   * (see lib/context/seed.ts); unresolvable keys stay `missing_context`. */
  contextRegistry: ContextRegistry;
  agents: Map<string, AgentDefinition>;
  agentRuntimes: Map<string, AgentRuntime>;
  commander: Commander;
  controller: RuleBasedController;
  escalations: InMemoryEscalationStore;
  collaboration: InMemoryCollaborationBus;
  controlSurface: InMemoryOrgControlSurface;
  superAdmin: DefaultSuperAdminGateway;
}

const contextCache = new Map<UUID, JarvisContext>();

// Deterministic demo tool plans so agent runs are reproducible in dev/demo.
// A real runtime replaces this entirely with model-driven tool selection.
const DEFAULT_DEMO_TOOL_PLANS: AgentToolPlans = {
  research: [{ slug: 'searchWeb', input: { query: 'prospective clients' } }],
  business: [{ slug: 'createLead', input: { companyName: 'New Prospect' } }],
  communications: [{ slug: 'sendEmail', input: { to: 'prospect@example.com', subject: 'Intro' } }],
};

const DEFAULT_ORG_AUTONOMY: AutonomyLevel = 'supervised';

/** Super-admin authority comes from the verified profile row and fails closed. */
function buildIsSuperAdmin() {
  return async (userId: UUID) => {
    try {
      const { getServerClient } = await import('../db/supabase-client');
      const { data, error } = await getServerClient().from('profiles').select('is_super_admin').eq('id', userId).maybeSingle();
      return !error && data?.is_super_admin === true;
    } catch {
      return false;
    }
  };
}

export function getJarvisContext(organizationId: UUID): JarvisContext {
  const cached = contextCache.get(organizationId);
  if (cached) return cached;

  const runtime = buildRuntimeGraph({ organizationId });
  const agents = buildAgentDefinitions(organizationId);
  const controlSurface = new InMemoryOrgControlSurface();
  const agentRuntimes = buildAgentRuntimes({
    agents,
    registry: runtime.toolRegistry,
    approvalEngine: runtime.approvalEngine,
    audit: runtime.audit,
    orgAutonomy: DEFAULT_ORG_AUTONOMY,
    getOrgAutonomy: async () => await controlSurface.getOrganizationAutonomy(organizationId) ?? DEFAULT_ORG_AUTONOMY,
    toolPlans: DEFAULT_DEMO_TOOL_PLANS,
  });

  const capabilities = new Map(Object.entries(AGENT_CAPABILITY_PROFILES));

  // Capability/context pre-flight (lib/capabilities, lib/context): a planning
  // layer in front of the existing planner/runtime, never an execution path.
  // Built exactly once, here, and shared by reference — the Commander below
  // and anything else reading `context.capabilityRegistry` see the same
  // registry. The capability Matcher cross-references `runtime.toolRegistry`
  // (the single executable tool registry), so availability is live, not
  // inferred from static mappings.
  const capabilityRegistry = new CapabilityRegistry();
  seedCapabilityRegistry(capabilityRegistry);
  const contextRegistry = new ContextRegistry();
  seedContextRegistry(contextRegistry);

  const escalations = new InMemoryEscalationStore();
  const collaboration = new InMemoryCollaborationBus();
  const controller = new RuleBasedController({
    capabilities,
    escalations,
    audit: runtime.audit,
    organizationId,
  });

  const superAdmin = new DefaultSuperAdminGateway({
    isSuperAdmin: buildIsSuperAdmin(),
    validateTarget: async (targetOrganizationId, targetType, targetId) => {
      if (targetOrganizationId !== organizationId) return false;
      switch (targetType) {
        case 'agent':
          return !!targetId && [...agents.values()].some((agent) => agent.id === targetId && agent.organizationId === organizationId);
        case 'task':
          return !!targetId && !!(await runtime.taskStore.get(organizationId, targetId));
        case 'approval':
          return !!targetId && !!(await runtime.approvalEngine.get(organizationId, targetId));
        case 'escalation':
          return !!targetId && !!(await escalations.get(organizationId, targetId));
        case 'organization':
          return !targetId || targetId === organizationId;
        case 'controller':
          return !targetId || targetId === organizationId;
      }
    },
    approvalEngine: runtime.approvalEngine,
    escalations,
    controlSurface,
    actionStore: new InMemorySuperAdminActionStore(),
    audit: runtime.audit,
  });

  const commander = new Commander({
    organizationId,
    orgAutonomy: DEFAULT_ORG_AUTONOMY,
    agents,
    runtimes: agentRuntimes,
    taskStore: runtime.taskStore,
    audit: runtime.audit,
    controller,
    capabilities,
    collaborationBus: collaboration,
    controlSurface,
    registry: runtime.toolRegistry,
    approvalEngine: runtime.approvalEngine,
    capabilityRegistry,
    contextRegistry,
  });

  const context: JarvisContext = {
    organizationId,
    runtime,
    orgAutonomy: DEFAULT_ORG_AUTONOMY,
    capabilityRegistry,
    contextRegistry,
    agents,
    agentRuntimes,
    commander,
    controller,
    escalations,
    collaboration,
    controlSurface,
    superAdmin,
  };
  contextCache.set(organizationId, context);
  return context;
}
