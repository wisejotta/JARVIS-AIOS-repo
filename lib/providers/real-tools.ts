// ============================================================================
// Real Tools
// ============================================================================
// Real ToolDefinitions built from provider adapters (types.ts). Every slug,
// risk level, category, and allowedAgents list here matches demo-tools.ts
// exactly — that parity is what makes DEMO_MODE -> REAL_MODE a config flip
// rather than a rewrite (spec §55). Only `execute` differs: real network
// calls, isSimulated: false.
// ============================================================================

import type {
  CalendarProvider,
  CRMProvider,
  EmailProvider,
  GitHubProvider,
  MessagingProvider,
  SearchProvider,
  ToolDefinition,
} from '../types';

export interface RealToolProviders {
  search: SearchProvider;
  email: EmailProvider;
  messaging: MessagingProvider;
  calendar: CalendarProvider;
  github: GitHubProvider;
  crm?: CRMProvider;
}

export function buildRealTools(providers: RealToolProviders): ToolDefinition[] {
  const searchWebTool: ToolDefinition = {
    id: 'tool-search-web',
    slug: 'searchWeb',
    name: 'Search Web',
    description: 'Searches the web for the given query.',
    category: 'search',
    risk: 'read',
    allowedAgents: ['research', 'business', 'creative'],
    executionSemantics: 'read_only',
    cacheable: true,
    execute: async (input) => {
      const { query } = input as { query: string };
      const results = await providers.search.search(query);
      return { success: true, output: { query, resultCount: results.length, results }, isSimulated: false };
    },
  };

  const sendEmailTool: ToolDefinition = {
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
      const { to, subject, body } = input as { to: string; subject: string; body: string };
      const result = await providers.email.send({ to, subject, body });
      return { success: true, output: result, isSimulated: false };
    },
  };

  const sendWhatsAppTool: ToolDefinition = {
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
      const { to, body } = input as { to: string; body: string };
      const result = await providers.messaging.send({ to, body });
      return { success: true, output: result, isSimulated: false };
    },
  };

  const scheduleMeetingTool: ToolDefinition = {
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
      const meeting = input as {
        title: string;
        attendees: string[];
        startTime: string;
        endTime: string;
      };
      const result = await providers.calendar.scheduleMeeting(meeting);
      return { success: true, output: result, isSimulated: false };
    },
  };

  const createGitHubIssueTool: ToolDefinition = {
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
      const { repo, title, body } = input as { repo: string; title: string; body: string };
      const result = await providers.github.createIssue({ repo, title, body });
      return { success: true, output: result, isSimulated: false };
    },
  };

  const tools = [searchWebTool, sendEmailTool, sendWhatsAppTool, scheduleMeetingTool, createGitHubIssueTool];

  if (providers.crm) {
    const crm = providers.crm;
    const createLeadTool: ToolDefinition = {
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
        const lead = await crm.upsertLead(input as Record<string, unknown>);
        return { success: true, output: lead, isSimulated: false };
      },
    };
    tools.push(createLeadTool);
  }

  return tools;
}
