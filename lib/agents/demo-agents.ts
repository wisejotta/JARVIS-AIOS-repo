// ============================================================================
// Demo Agent Registry
// ============================================================================
// The fixed initial roster (spec §3: Commander, Research, Business,
// Communications, Engineering, Creative), each wired to a runtime chosen by
// lib/agents/runtime-factory.ts (mock toolPlan by default, or the real
// LLMAgentRuntime when JARVIS_AGENT_REASONING=llm) against a shared tool
// registry/approval engine/audit logger. This is the single place both the
// demo workflow and the API route layer build agents from, so they never
// drift apart.
// ============================================================================

import type { AgentDefinition, AgentRuntime, AutonomyLevel, UUID } from '../types';
import type { InMemoryToolRegistry } from '../tools/registry';
import type { ApprovalEngine } from '../approvals/engine';
import type { AuditLogger } from '../audit/logger';
import { buildAgentRuntime } from './runtime-factory';

export interface AgentToolPlans {
  [agentSlug: string]: { slug: string; input: unknown }[];
}

const AGENT_ROSTER: { slug: string; name: string; purpose: string }[] = [
  { slug: 'commander', name: 'Commander', purpose: 'Strategic planning and orchestration.' },
  { slug: 'research', name: 'Research Agent', purpose: 'Research, discovery, verification and analysis.' },
  { slug: 'business', name: 'Business Agent', purpose: 'CRM, leads, sales and qualification.' },
  { slug: 'communications', name: 'Communications Agent', purpose: 'Email, WhatsApp, follow-ups and scheduling.' },
  { slug: 'engineering', name: 'Engineering Agent', purpose: 'Software development, workspace access, GitHub, testing and deployments. Carries the JARVIS DEV capability set (workspace.* tools).' },
  { slug: 'creative', name: 'Creative Agent', purpose: 'Design, branding, content and marketing assets.' },
];

// Only used when JARVIS_AGENT_REASONING=llm; irrelevant to MockAgentRuntime.
// Verify the exact model id against https://docs.claude.com before deploying —
// this is a sensible current default, not a pinned/verified constant.
const DEFAULT_MODEL = process.env.JARVIS_DEFAULT_MODEL ?? 'claude-sonnet-5';

function makeAgentDefinition(organizationId: UUID, slug: string, name: string, purpose: string): AgentDefinition {
  const now = new Date().toISOString();
  return {
    id: `agent-${slug}`,
    organizationId,
    slug,
    name,
    purpose,
    status: 'online',
    capabilities: [],
    modelPolicy: { primaryModel: DEFAULT_MODEL },
    approvalPolicy: { alwaysRequireApprovalFor: ['critical'], autoApproveUpTo: 'medium' },
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildAgentDefinitions(organizationId: UUID): Map<string, AgentDefinition> {
  return new Map(
    AGENT_ROSTER.map((a) => [a.slug, makeAgentDefinition(organizationId, a.slug, a.name, a.purpose)])
  );
}

export function buildAgentRuntimes(params: {
  agents: Map<string, AgentDefinition>;
  registry: InMemoryToolRegistry;
  approvalEngine: ApprovalEngine;
  audit: AuditLogger;
  orgAutonomy: AutonomyLevel;
  getOrgAutonomy?: () => Promise<AutonomyLevel>;
  toolPlans?: AgentToolPlans; // per-agent MOCK tool plan; ignored in 'llm' reasoning mode
}): Map<string, AgentRuntime> {
  const runtimes = new Map<string, AgentRuntime>();
  for (const [slug, agent] of params.agents) {
    runtimes.set(
      slug,
      buildAgentRuntime({
        agent,
        registry: params.registry,
        approvalEngine: params.approvalEngine,
        audit: params.audit,
        orgAutonomy: params.orgAutonomy,
        getOrgAutonomy: params.getOrgAutonomy,
        mockToolPlan: params.toolPlans?.[slug] ?? [],
      })
    );
  }
  return runtimes;
}
