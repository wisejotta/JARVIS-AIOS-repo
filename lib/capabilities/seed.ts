// ============================================================================
// Capability Seed — v1 taxonomy
// ============================================================================
// Deliberately small (10 capabilities) and mapped ONLY to tools/agents that
// already exist and are already registered by lib/config/runtime-mode.ts's
// default (demo) graph: DEMO_TOOLS + WORKSPACE_TOOLS, and the agent roster
// in lib/agents/demo-agents.ts. Nothing here is aspirational — the point is
// to prove the Capability Registry -> Matcher -> Gap Detector shape works
// against the real runtime before expanding the taxonomy.
//
// One exception, by design: 'engineering.deploy' has TWO provider mappings
// — the native 'deployProduction' tool AND a placeholder MCP mapping
// ('mcp.vercel.deploy', not currently registered by anything) — specifically
// to demonstrate the gap detector distinguishing "covered via the native
// tool" from "would also gap if that were the only mapping," and to make
// concrete the document's point that an MCP tool is just another provider
// alongside a native one for the exact same capability. See
// scripts/verify-capabilities.ts for how a live MCP-backed mapping (against
// the actual TestMcpClient from the MCP foundation) is proven end to end.
// ============================================================================

import type { CapabilityDefinition, CapabilityProviderMapping, AgentCapability } from './types';
import type { CapabilityRegistry } from './registry';

export const CAPABILITY_DEFINITIONS: CapabilityDefinition[] = [
  {
    id: 'research.web_search',
    name: 'Web Search',
    domain: 'research',
    description: 'Search the web for information relevant to a research task.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['native_tool', 'mcp'],
  },
  {
    id: 'communications.email.send',
    name: 'Send Email',
    domain: 'communications',
    description: 'Send an email on the organization\u2019s behalf.',
    minimumLevel: 'L2',
    riskLevel: 'high',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'mcp'],
  },
  {
    id: 'communications.messaging.send',
    name: 'Send Message',
    domain: 'communications',
    description: 'Send a WhatsApp (or equivalent) message on the organization\u2019s behalf.',
    minimumLevel: 'L2',
    riskLevel: 'high',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'mcp'],
  },
  {
    id: 'communications.meeting.schedule',
    name: 'Schedule Meeting',
    domain: 'communications',
    description: 'Schedule a meeting with one or more participants.',
    minimumLevel: 'L2',
    riskLevel: 'high',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'mcp'],
  },
  {
    id: 'crm.lead.create',
    name: 'Create CRM Lead',
    domain: 'sales',
    description: 'Create a new lead record in the CRM.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool'],
  },
  {
    id: 'engineering.issue.create',
    name: 'Create GitHub Issue',
    domain: 'coding',
    description: 'File an issue in the project\u2019s GitHub repository.',
    minimumLevel: 'L1',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool', 'mcp'],
  },
  {
    id: 'engineering.workspace.read',
    name: 'Read Workspace',
    domain: 'coding',
    subdomain: 'workspace',
    description: 'List, read, or search files in the sandboxed workspace \u2014 never mutates anything.',
    minimumLevel: 'L1',
    riskLevel: 'read',
    executionSemantics: ['read_only'],
    providerTypes: ['native_tool'],
  },
  {
    id: 'engineering.workspace.write',
    name: 'Write Workspace',
    domain: 'coding',
    subdomain: 'workspace',
    description: 'Create, update, move, or rename files in the sandboxed workspace.',
    prerequisites: ['engineering.workspace.read'],
    minimumLevel: 'L2',
    riskLevel: 'medium',
    executionSemantics: ['side_effect'],
    providerTypes: ['native_tool'],
  },
  {
    id: 'engineering.workspace.delete',
    name: 'Delete From Workspace',
    domain: 'coding',
    subdomain: 'workspace',
    description: 'Delete files, directories, or empty the trash in the sandboxed workspace. Always requires approval \u2014 no exceptions.',
    prerequisites: ['engineering.workspace.read'],
    minimumLevel: 'L3',
    riskLevel: 'critical',
    executionSemantics: ['destructive'],
    providerTypes: ['native_tool'],
  },
  {
    id: 'engineering.deploy',
    name: 'Deploy Application',
    domain: 'coding',
    subdomain: 'deployment',
    description: 'Deploy the application to production.',
    prerequisites: ['engineering.workspace.read'],
    requiredContext: ['project', 'deploymentTarget', 'environment'],
    minimumLevel: 'L3',
    riskLevel: 'critical',
    executionSemantics: ['side_effect'],
    verification: ['deployment.status', 'health.check'],
    providerTypes: ['native_tool', 'mcp'],
  },
];

export const CAPABILITY_PROVIDER_MAPPINGS: CapabilityProviderMapping[] = [
  { capabilityId: 'research.web_search', providerType: 'native_tool', providerRef: 'searchWeb' },
  { capabilityId: 'communications.email.send', providerType: 'native_tool', providerRef: 'sendEmail' },
  { capabilityId: 'communications.messaging.send', providerType: 'native_tool', providerRef: 'sendWhatsApp' },
  { capabilityId: 'communications.meeting.schedule', providerType: 'native_tool', providerRef: 'scheduleMeeting' },
  { capabilityId: 'crm.lead.create', providerType: 'native_tool', providerRef: 'createLead' },
  { capabilityId: 'engineering.issue.create', providerType: 'native_tool', providerRef: 'createGitHubIssue' },

  // Several native tools all satisfy the same read-only workspace
  // capability — the matcher returns every one as a candidate.
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.list_directory' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.read_file' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.search_files' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.search_text' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.project_tree' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.detect_project' },
  { capabilityId: 'engineering.workspace.read', providerType: 'native_tool', providerRef: 'workspace.get_file_metadata' },

  { capabilityId: 'engineering.workspace.write', providerType: 'native_tool', providerRef: 'workspace.create_file' },
  { capabilityId: 'engineering.workspace.write', providerType: 'native_tool', providerRef: 'workspace.update_file' },
  { capabilityId: 'engineering.workspace.write', providerType: 'native_tool', providerRef: 'workspace.move_file' },
  { capabilityId: 'engineering.workspace.write', providerType: 'native_tool', providerRef: 'workspace.rename_file' },

  { capabilityId: 'engineering.workspace.delete', providerType: 'native_tool', providerRef: 'workspace.delete_file' },
  { capabilityId: 'engineering.workspace.delete', providerType: 'native_tool', providerRef: 'workspace.delete_directory' },
  { capabilityId: 'engineering.workspace.delete', providerType: 'native_tool', providerRef: 'workspace.empty_trash' },

  { capabilityId: 'engineering.deploy', providerType: 'native_tool', providerRef: 'deployProduction' },
  // Not registered by anything at v1 — deliberately shows a mapped-but-
  // unavailable MCP candidate alongside an available native one. See
  // scripts/verify-capabilities.ts for a genuinely connected MCP mapping.
  { capabilityId: 'engineering.deploy', providerType: 'mcp', providerRef: 'mcp.vercel.deploy' },
];

/** Specialist proficiencies, aligned with each tool's real allowedAgents in
 * lib/tools/demo-tools.ts / lib/tools/workspace-tool.ts \u2014 an agent is only
 * listed here for a capability it can already actually exercise via a real
 * tool mapping above. Proficiency levels are a first pass, not tuned. */
export const AGENT_CAPABILITIES: AgentCapability[] = [
  { agentSlug: 'research', capabilityId: 'research.web_search', proficiency: 'L2' },
  { agentSlug: 'business', capabilityId: 'research.web_search', proficiency: 'L1' },
  { agentSlug: 'business', capabilityId: 'crm.lead.create', proficiency: 'L2' },
  { agentSlug: 'communications', capabilityId: 'communications.email.send', proficiency: 'L2' },
  { agentSlug: 'communications', capabilityId: 'communications.messaging.send', proficiency: 'L2' },
  { agentSlug: 'communications', capabilityId: 'communications.meeting.schedule', proficiency: 'L2' },
  { agentSlug: 'engineering', capabilityId: 'engineering.issue.create', proficiency: 'L2' },
  { agentSlug: 'engineering', capabilityId: 'engineering.workspace.read', proficiency: 'L3' },
  { agentSlug: 'engineering', capabilityId: 'engineering.workspace.write', proficiency: 'L3' },
  { agentSlug: 'engineering', capabilityId: 'engineering.workspace.delete', proficiency: 'L3' },
  { agentSlug: 'engineering', capabilityId: 'engineering.deploy', proficiency: 'L3' },
];

/** Loads the v1 taxonomy into a fresh (or existing) CapabilityRegistry.
 * Throws if any definition id is already registered \u2014 same
 * fail-loud-on-collision behavior as InMemoryToolRegistry.register(). Every
 * AGENT_CAPABILITIES entry also gets a matching 'specialist'
 * CapabilityProviderMapping \u2014 a declared proficiency alone wouldn't make
 * an agent show up as a matcher candidate; the mapping is what actually
 * makes "agents are capability providers too" real rather than aspirational. */
export function seedCapabilityRegistry(registry: CapabilityRegistry): void {
  for (const def of CAPABILITY_DEFINITIONS) registry.registerDefinition(def);
  for (const mapping of CAPABILITY_PROVIDER_MAPPINGS) registry.registerProviderMapping(mapping);
  for (const cap of AGENT_CAPABILITIES) {
    registry.registerAgentCapability(cap);
    registry.registerProviderMapping({ capabilityId: cap.capabilityId, providerType: 'specialist', providerRef: cap.agentSlug });
  }
}
