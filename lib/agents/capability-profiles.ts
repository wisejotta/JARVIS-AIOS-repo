// ============================================================================
// Agent Capability Profiles
// ============================================================================
// This is where each agent role stops being "an AgentDefinition with a
// different allowedTools list" and becomes a distinct role: what it's
// actually good at, how much it's trusted to decide alone, what "done well"
// means for it, and which conditions it must not push through on its own.
//
// These profiles are read by:
//   - the Commander, for plan-time agent selection (best-fit, not just any
//     agent that's technically permitted)
//   - the AI Controller Layer, to decide whether a run needs review
//   - the Agent Center UI, to show what each role is actually for
// ============================================================================

import type { AgentCapabilityProfile } from '../types';

export const AGENT_CAPABILITY_PROFILES: Record<string, AgentCapabilityProfile> = {
  commander: {
    agentSlug: 'commander',
    domains: ['planning'],
    specialties: [
      'objective decomposition',
      'task graph design',
      'agent-to-task assignment',
      'resource and cost estimation',
    ],
    decisionAuthority: 'execute_with_review',
    qualityBar: {
      minVerificationChecks: 1,
      requiresControllerReview: true, // every plan gets a sanity pass before tasks are dispatched
    },
    knowledgeScopes: ['business', 'project', 'execution'],
    collaboratesWith: ['research', 'business', 'communications', 'engineering', 'creative'],
    escalationTriggers: [
      { condition: 'objective\u2019s estimated cost exceeds the org\u2019s daily budget', escalatesTo: 'super_admin' },
      { condition: 'plan requires an agent or tool that does not yet exist / is not permitted', escalatesTo: 'controller' },
    ],
  },

  research: {
    agentSlug: 'research',
    domains: ['research', 'analysis'],
    specialties: [
      'web research',
      'company and market discovery',
      'competitive intelligence',
      'source verification',
    ],
    decisionAuthority: 'execute_autonomously', // READ-risk tools only; nothing here mutates external state
    qualityBar: {
      minVerificationChecks: 2, // cross-check at least two sources before treating a finding as fact
      requiresControllerReview: false,
    },
    knowledgeScopes: ['business', 'project'],
    collaboratesWith: ['business', 'commander'],
    escalationTriggers: [
      { condition: 'findings from different sources materially contradict each other', escalatesTo: 'controller' },
    ],
  },

  business: {
    agentSlug: 'business',
    domains: ['sales', 'analysis'],
    specialties: [
      'lead qualification',
      'CRM data hygiene',
      'deal scoring',
      'pipeline prioritization',
    ],
    decisionAuthority: 'execute_with_review',
    qualityBar: {
      minVerificationChecks: 1,
      requiresPeerReview: ['research'], // Research sanity-checks company data before a lead is treated as qualified
      requiresControllerReview: false,
    },
    knowledgeScopes: ['business', 'execution'],
    collaboratesWith: ['research', 'communications'],
    escalationTriggers: [
      { condition: 'a lead\u2019s score diverges sharply from the agent\u2019s own qualitative judgment', escalatesTo: 'controller' },
    ],
  },

  communications: {
    agentSlug: 'communications',
    domains: ['writing', 'sales', 'scheduling'],
    specialties: [
      'outreach copywriting',
      'follow-up cadence design',
      'meeting scheduling',
      'tone-matching per recipient',
    ],
    // Advisory on anything that reaches outside the org, even though the
    // underlying tools (sendEmail etc.) are already HIGH risk and gated by
    // the Approval Engine — the Controller adds a second, role-level check
    // (message quality, targeting) on top of the tool-level risk gate.
    decisionAuthority: 'advisory',
    qualityBar: {
      minVerificationChecks: 1,
      requiresControllerReview: true,
    },
    knowledgeScopes: ['business', 'project'],
    collaboratesWith: ['business', 'creative'],
    escalationTriggers: [
      { condition: 'recipient list exceeds the org\u2019s single-send threshold', escalatesTo: 'super_admin' },
      { condition: 'a recipient is flagged VIP, legal-sensitive, or previously opted out', escalatesTo: 'super_admin' },
    ],
  },

  engineering: {
    agentSlug: 'engineering',
    domains: ['coding', 'security'],
    specialties: [
      'bug fixes',
      'API development',
      'test authoring',
      'deployment and rollback',
    ],
    decisionAuthority: 'execute_with_review',
    qualityBar: {
      minVerificationChecks: 3, // tests pass, build succeeds, diff reviewed — see spec §24 verification chain
      requiresControllerReview: true,
    },
    knowledgeScopes: ['project', 'execution'],
    collaboratesWith: ['commander'],
    escalationTriggers: [
      { condition: 'change touches production deployment', escalatesTo: 'super_admin' },
      { condition: 'change touches auth, permissions, or secret handling', escalatesTo: 'super_admin' },
    ],
  },

  creative: {
    agentSlug: 'creative',
    domains: ['design', 'writing'],
    specialties: [
      'campaign concepts',
      'brand-consistent content drafts',
      'visual direction briefs',
    ],
    decisionAuthority: 'execute_autonomously', // for drafts only — publishing is Communications' job, not Creative's
    qualityBar: {
      minVerificationChecks: 1,
      requiresPeerReview: ['communications'],
      requiresControllerReview: false,
    },
    knowledgeScopes: ['project', 'business'],
    collaboratesWith: ['communications'],
    escalationTriggers: [
      { condition: 'draft references a real, named public figure or third-party brand', escalatesTo: 'controller' },
    ],
  },
};

export function getCapabilityProfile(agentSlug: string): AgentCapabilityProfile | undefined {
  return AGENT_CAPABILITY_PROFILES[agentSlug];
}
