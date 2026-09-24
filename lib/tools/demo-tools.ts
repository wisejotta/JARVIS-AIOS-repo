// ============================================================================
// Demo Tools
// ============================================================================
// Realistic, deterministic-ish mock tool implementations. These let the
// entire product work with zero API credentials (spec §54 DEMO MODE).
// Every result is flagged isSimulated: true so the UI/audit trail never
// implies a real external action happened.
//
// Swapping to real providers later means registering a tool with the same
// slug and a real `execute`, via ToolRegistry.override() — nothing else
// in the Commander, agents, or UI needs to change (spec §55 REAL MODE).
// ============================================================================

import type { ToolDefinition, ToolExecutionResult } from '../types';

function simulated(output: unknown): ToolExecutionResult {
  return { success: true, output, isSimulated: true };
}

async function fakeLatency(minMs = 200, maxMs = 900): Promise<void> {
  const ms = minMs + Math.random() * (maxMs - minMs);
  await new Promise((resolve) => setTimeout(resolve, ms));
}

// ----------------------------------------------------------------------------
// READ risk tools
// ----------------------------------------------------------------------------

export const searchWebTool: ToolDefinition = {
  id: 'tool-search-web',
  slug: 'searchWeb',
  name: 'Search Web',
  description: 'Searches the web for the given query.',
  category: 'search',
  risk: 'read',
  allowedAgents: ['research', 'business', 'creative'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  execute: async (input, ctx) => {
    await fakeLatency();
    const { query } = input as { query: string };
    const resultCount = 20 + Math.floor(Math.random() * 40);
    return simulated({
      query,
      resultCount,
      results: Array.from({ length: Math.min(5, resultCount) }, (_, i) => ({
        title: `${query} — result ${i + 1}`,
        url: `https://example.com/result-${i + 1}`,
        snippet: `Simulated snippet for "${query}" (demo mode, org ${ctx.organizationId}).`,
      })),
    });
  },
};

export const queryCRMTool: ToolDefinition = {
  id: 'tool-query-crm',
  slug: 'queryCRM',
  name: 'Query CRM',
  description: 'Reads companies, contacts, or leads from the CRM.',
  category: 'crm',
  risk: 'read',
  allowedAgents: ['business', 'research'],
  executionSemantics: 'read_only',
  cacheable: true,
  execute: async (input) => {
    await fakeLatency(50, 200);
    return simulated({ matched: 0, records: [], note: 'demo mode — no persisted CRM data queried' });
  },
};

// ----------------------------------------------------------------------------
// LOW risk tools
// ----------------------------------------------------------------------------

export const createTaskTool: ToolDefinition = {
  id: 'tool-create-task',
  slug: 'createTask',
  name: 'Create Internal Task',
  description: 'Creates a new internal task record.',
  category: 'internal',
  risk: 'low',
  allowedAgents: ['commander', 'research', 'business', 'communications', 'engineering', 'creative'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency(50, 150);
    return simulated({ taskId: `demo-task-${Date.now()}`, ...(input as object) });
  },
};

// ----------------------------------------------------------------------------
// MEDIUM risk tools
// ----------------------------------------------------------------------------

export const createLeadTool: ToolDefinition = {
  id: 'tool-create-lead',
  slug: 'createLead',
  name: 'Create Lead',
  description: 'Creates a new qualified lead in the CRM.',
  category: 'crm',
  risk: 'medium',
  allowedAgents: ['business'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency();
    const { companyName } = input as { companyName: string };
    return simulated({
      leadId: `demo-lead-${Date.now()}`,
      companyName,
      status: 'qualified',
    });
  },
};

export const createGitHubIssueTool: ToolDefinition = {
  id: 'tool-github-issue',
  slug: 'createGitHubIssue',
  name: 'Create GitHub Issue',
  description: 'Opens a new issue in the target repository.',
  category: 'engineering',
  risk: 'medium',
  allowedAgents: ['engineering'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency();
    const { repo, title } = input as { repo: string; title: string };
    return simulated({ issueId: `demo-issue-${Date.now()}`, repo, title, url: `https://github.com/${repo}/issues/0` });
  },
};

// ----------------------------------------------------------------------------
// HIGH risk tools
// ----------------------------------------------------------------------------

export const sendEmailTool: ToolDefinition = {
  id: 'tool-send-email',
  slug: 'sendEmail',
  name: 'Send Email',
  description: 'Sends an email to an external recipient.',
  category: 'communications',
  risk: 'high',
  allowedAgents: ['communications'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency();
    const { to, subject } = input as { to: string; subject: string };
    return simulated({ messageId: `demo-msg-${Date.now()}`, to, subject, delivered: true });
  },
};

export const sendWhatsAppTool: ToolDefinition = {
  id: 'tool-send-whatsapp',
  slug: 'sendWhatsApp',
  name: 'Send WhatsApp Message',
  description: 'Sends a WhatsApp message to an external recipient.',
  category: 'communications',
  risk: 'high',
  allowedAgents: ['communications'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency();
    return simulated({ messageId: `demo-wa-${Date.now()}`, delivered: true });
  },
};

export const scheduleMeetingTool: ToolDefinition = {
  id: 'tool-schedule-meeting',
  slug: 'scheduleMeeting',
  name: 'Schedule Meeting',
  description: 'Creates a calendar event with an external attendee.',
  category: 'communications',
  risk: 'high',
  allowedAgents: ['communications'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency();
    return simulated({ eventId: `demo-evt-${Date.now()}` });
  },
};

// ----------------------------------------------------------------------------
// CRITICAL risk tools
// ----------------------------------------------------------------------------

export const deployProductionTool: ToolDefinition = {
  id: 'tool-deploy-production',
  slug: 'deployProduction',
  name: 'Deploy to Production',
  description: 'Deploys the current build to the production environment.',
  category: 'engineering',
  risk: 'critical',
  allowedAgents: ['engineering'],
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async (input) => {
    await fakeLatency(500, 1500);
    return simulated({ deploymentId: `demo-deploy-${Date.now()}`, environment: 'production' });
  },
};

export const getLunoBalanceTool: ToolDefinition = {
  id: 'tool-luno-balance',
  slug: 'getLunoBalance',
  name: 'Get Luno Balance',
  description: 'Reads the current portfolio balance from Luno.',
  category: 'crypto',
  risk: 'read',
  allowedAgents: ['commander'],
  executionSemantics: 'read_only',
  cacheable: true,
  execute: async () => {
    await fakeLatency();
    return simulated({ balances: [{ asset: 'BTC', amount: 0 }, { asset: 'ZAR', amount: 0 }] });
  },
};

export const placeLunoOrderTool: ToolDefinition = {
  id: 'tool-luno-order',
  slug: 'placeLunoOrder',
  name: 'Place Luno Order',
  description: 'Places a buy or sell order on Luno.',
  category: 'crypto',
  risk: 'critical',
  allowedAgents: [], // not assigned to any agent by default — must be explicitly enabled
  executionSemantics: 'side_effect',
  cacheable: false,
  execute: async () => {
    await fakeLatency();
    return simulated({ orderId: `demo-order-${Date.now()}`, note: 'demo mode — no real order placed' });
  },
};

// ----------------------------------------------------------------------------
export const DEMO_TOOLS: ToolDefinition[] = [
  searchWebTool,
  queryCRMTool,
  createTaskTool,
  createLeadTool,
  createGitHubIssueTool,
  sendEmailTool,
  sendWhatsAppTool,
  scheduleMeetingTool,
  deployProductionTool,
  getLunoBalanceTool,
  placeLunoOrderTool,
];
