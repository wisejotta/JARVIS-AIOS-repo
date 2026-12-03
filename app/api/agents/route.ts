// ============================================================================
// GET /api/agents
// ============================================================================
// Feeds the Agent Center (spec §12): the fixed initial roster plus each
// agent's currently allowed tools (resolved from the live tool registry,
// not just the static definition, so REAL_MODE tool swaps show up here too).
// ============================================================================

import { NextResponse } from 'next/server';
import { AGENT_CAPABILITY_PROFILES } from '../../../lib/agents/capability-profiles';
import { getJarvisContext } from '../../../lib/server/jarvis-context';
import { withRequestContext } from '../../../lib/server/request-context';

export const GET = withRequestContext(async (_request, { organizationId }) => {
  const context = getJarvisContext(organizationId);
  const orgAutonomy = await context.controlSurface.getOrganizationAutonomy(organizationId) ?? context.orgAutonomy;

  const agents = await Promise.all(
    [...context.agents.values()].map(async (agent) => ({
      ...agent,
      // Live status can differ from the static roster once a super admin
      // has paused this specific agent — reflect that here, not just the
      // AgentDefinition snapshot.
      liveStatus: (await context.controlSurface.getAgentStatus(agent.id)) ?? agent.status,
      capabilityProfile: AGENT_CAPABILITY_PROFILES[agent.slug],
      // requiresApproval is computed here, per tool per agent, rather than
      // read off a static field on the tool — it depends on this agent's
      // ApprovalPolicy and the org's AutonomyLevel too, not on the tool
      // alone. See the note on ToolDefinition in lib/types.ts.
      resolvedTools: context.runtime.toolRegistry.listForAgent(agent.slug).map((t) => ({
        slug: t.slug,
        name: t.name,
        risk: t.risk,
        requiresApproval: context.runtime.approvalEngine.requiresApproval({
          risk: t.risk,
          agentPolicy: agent.approvalPolicy,
          orgAutonomy,
        }),
      })),
    }))
  );

  return NextResponse.json({ agents, mode: context.runtime.mode });
});
