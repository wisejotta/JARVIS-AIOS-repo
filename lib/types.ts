// ============================================================================
// JARVIS — Core Contract Types
// ============================================================================
// These types are the boundary contracts between the Commander, agents,
// the tool registry, and the UI. They are provider- and framework-agnostic:
// no AI SDK types, no Supabase client types leak in here. Keep it that way.
// ============================================================================

// ----------------------------------------------------------------------------
// Shared primitives
// ----------------------------------------------------------------------------

export type UUID = string;
export type ISODateTime = string;

export type RiskLevel = 'read' | 'low' | 'medium' | 'high' | 'critical';

export type TaskStatus =
  | 'pending'
  | 'queued'
  | 'running'
  | 'waiting'
  | 'approval_required'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type ApprovalStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'cancelled';

export type AgentStatus = 'online' | 'offline' | 'degraded' | 'disabled';

export type AutonomyLevel = 'manual' | 'assisted' | 'supervised' | 'autonomous';

export type OrgRole =
  | 'owner'
  | 'administrator'
  | 'operator'
  | 'manager'
  | 'analyst'
  | 'viewer';

export interface ApprovalPolicy {
  /** Risk levels that always require human approval, regardless of autonomy level. */
  alwaysRequireApprovalFor: RiskLevel[];
  /** Risk levels that may auto-execute when autonomy level permits it. */
  autoApproveUpTo: RiskLevel;
  /** Minutes before a pending approval auto-expires. Omit for no expiry. */
  expiresAfterMinutes?: number;
}

export interface ModelPolicy {
  /** Preferred model id for this agent's default reasoning. */
  primaryModel: string;
  /** Fallback model if primary is unavailable or rate-limited. */
  fallbackModel?: string;
  /** Override model selection for specific task types (e.g. 'coding' -> model id). */
  taskOverrides?: Record<string, string>;
  maxTokensPerRequest?: number;
  temperature?: number;
}

// ----------------------------------------------------------------------------
// Agent contract
// ----------------------------------------------------------------------------

export interface AgentDefinition {
  id: UUID;
  organizationId: UUID;
  slug: string; // 'commander' | 'research' | 'business' | 'communications' | 'engineering' | 'creative' | ...
  name: string;
  purpose: string;
  status: AgentStatus;
  capabilities: string[];
  // NOTE: there is deliberately no `allowedTools` field here (removed —
  // was always set to [] and never read). The actual tool-access decision
  // is, and should stay, ToolDefinition.allowedAgents (see
  // assertAgentCanCallTool / InMemoryToolRegistry.listForAgent in
  // lib/tools/registry.ts) — tool-side, not agent-side, same direction as
  // the deleted `permissions` field. lib/agents/capability-profiles.ts's
  // own header comment calls this out directly: an agent role is meant to
  // stop being "an AgentDefinition with a different allowedTools list."
  modelPolicy: ModelPolicy;
  approvalPolicy: ApprovalPolicy;
  systemPrompt?: string;
  version: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** What the Commander sends when invoking an agent. */
export interface AgentInput {
  taskId: UUID;
  objectiveId: UUID;
  instruction: string;
  context: AgentContext;
  attachments?: AgentAttachment[];
}

export interface AgentAttachment {
  type: 'document' | 'image' | 'data';
  url?: string;
  storagePath?: string;
  mimeType?: string;
}

/** Retrieved, scoped memory/knowledge handed to an agent for one run.
 * Never the full memory store — see retrieval note in the product spec. */
export interface AgentContext {
  userMemory?: string[];
  projectMemory?: string[];
  businessMemory?: string[];
  executionMemory?: string[];
  knowledgeRefs?: UUID[]; // knowledge_documents / knowledge_chunks ids
  /** Pre-flight capability coverage, computed by the Commander (see
   * lib/capabilities) from Objective.requiredCapabilities BEFORE planning
   * — informational for the planner, never a hard gate by itself (the
   * Commander only hard-blocks the rare case where every required
   * capability gaps; see lib/orchestration/commander.ts). Typed loosely
   * here rather than importing CapabilityPlan directly, to avoid a
   * circular import between this file and lib/capabilities/types.ts
   * (which itself imports RiskLevel/ToolExecutionSemantics from here) —
   * the shape is kept in sync by hand; see lib/capabilities/types.ts for
   * the authoritative version. */
  capabilityPlan?: {
    required: { capabilityId: string; reason?: string }[];
    assignments: { capabilityId: string; providerType: string; providerRef: string; context?: Record<string, unknown> }[];
    gaps: { capabilityId: string; reason: string; detail: string }[];
  };
}

export interface AgentResult {
  taskId: UUID;
  status: TaskStatus;
  output?: unknown;
  toolCalls: ToolCallRecord[];
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  durationMs: number;
  error?: string;
}

/** Runtime interface every agent implementation must satisfy, regardless of
 * which model provider or framework backs it. */
export interface AgentRuntime {
  run(input: AgentInput): Promise<AgentResult>;
  plan(input: PlanningInput): Promise<Plan>;
  /** Resume exactly one persisted, previously approved tool checkpoint. */
  resumeApproved?(checkpoint: ExecutionCheckpoint): Promise<AgentResult>;
  /** budget is optional so existing callers/implementations keep working —
   * when the Commander has classified the objective (see lib/economy), it
   * passes the resulting ExecutionBudget through here; a runtime that
   * ignores it just falls back to its own default. */
  execute(task: Task, budget?: ExecutionBudget): Promise<TaskResult>;
  verify(result: TaskResult): Promise<VerificationResult>;
}

// ----------------------------------------------------------------------------
// Tools
// ----------------------------------------------------------------------------

export type ToolExecutor = (
  input: unknown,
  ctx: ToolExecutionContext
) => Promise<ToolExecutionResult>;

export interface ToolExecutionContext {
  organizationId: UUID;
  agentId: UUID;
  taskId?: UUID;
  isDemoMode: boolean;
}

export interface ToolExecutionResult {
  success: boolean;
  output?: unknown;
  error?: string;
  isSimulated: boolean;
}

/** What kind of effect a tool call has — orthogonal to risk, and the thing
 * that actually decides whether a repeat call is safe to serve from cache.
 * A tool can be low-risk and still not idempotent (creating a lead), or
 * high-risk and read-only (reading a secret). Never infer this from the
 * tool's name or its risk level — set it explicitly per tool. */
export type ToolExecutionSemantics = 'read_only' | 'idempotent' | 'side_effect' | 'destructive';

export interface ToolDefinition {
  id: UUID;
  slug: string; // 'searchWeb' | 'sendEmail' | 'createLead' | ...
  name: string;
  description: string;
  category: string; // 'search' | 'crm' | 'communications' | 'engineering' | 'finance' | 'crypto' | ...
  risk: RiskLevel;
  allowedAgents: string[]; // AgentDefinition.slug[]
  // NOTE: there is deliberately no `requiresApproval` field here. Whether a
  // call needs approval is never a property of the tool alone — it depends
  // on the calling agent's ApprovalPolicy and the org's AutonomyLevel too,
  // so it can only be computed at call time via
  // ApprovalEngine.requiresApproval({ risk, agentPolicy, orgAutonomy }).
  // A static per-tool flag here previously existed, was set on every tool,
  // and was never read by the actual gating logic (llm-runtime.ts /
  // runtime.ts / fast-path.ts all call approvalEngine.requiresApproval
  // directly) — a second source of truth that could silently disagree with
  // the real decision. Don't reintroduce it; call the engine instead.
  inputSchema?: Record<string, unknown>; // JSON Schema
  execute: ToolExecutor;
  /** Defaults to 'side_effect' (the conservative assumption) when omitted —
   * an unmarked tool is treated as NOT safe to repeat blindly. */
  executionSemantics?: ToolExecutionSemantics;
  /** Whether an identical repeat call may be served from the loop
   * detector's cache instead of re-executing. IMPORTANT: idempotency does
   * NOT imply cacheability (an idempotent write still has a real effect
   * worth re-confirming) — this is a separate, explicit flag, not derived
   * from executionSemantics. The runtime additionally hard-clamps this to
   * false whenever executionSemantics is 'side_effect' or 'destructive',
   * regardless of what this field says, so a misconfigured tool can never
   * be treated as cacheable by mistake (see lib/agents/llm-runtime.ts). */
  cacheable?: boolean;
}

/** Persisted record of one tool invocation — the row that lands in tool_calls. */
export interface ToolCallRecord {
  id: UUID;
  organizationId: UUID;
  agentId: UUID;
  agentRunId?: UUID;
  taskId?: UUID;
  toolSlug: string;
  risk: RiskLevel;
  approvalId?: UUID;
  input: unknown;
  output?: unknown;
  status: TaskStatus;
  isSimulated: boolean;
  startedAt: ISODateTime;
  completedAt?: ISODateTime;
  error?: string;
}

/** Registry contract — new tools register without touching the Commander. */
export interface ToolRegistry {
  register(tool: ToolDefinition): void;
  get(slug: string): ToolDefinition | undefined;
  listForAgent(agentSlug: string): ToolDefinition[];
  listByCategory(category: string): ToolDefinition[];
}

// ----------------------------------------------------------------------------
// Objectives / Plans / Tasks
// ----------------------------------------------------------------------------

export interface Objective {
  id: UUID;
  organizationId: UUID;
  projectId?: UUID;
  title: string;
  rawCommand: string;
  status: TaskStatus;
  createdBy?: UUID;
  estimatedCostUsd?: number;
  actualCostUsd: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Capability ids (see lib/capabilities) this objective is already known
   * to require, if the caller knows that up front — e.g. a UI that lets
   * someone pick from a checklist, or a future classifier. NOT auto-derived
   * from rawCommand by anything today; decomposing free text into required
   * capabilities is real, unimplemented work (most plausibly an LLM step
   * of its own), not a heuristic like classifyTask's regex patterns. When
   * absent, the Commander skips capability pre-flight entirely and behaves
   * exactly as it did before this field existed. */
  requiredCapabilities?: string[];
}

export interface PlanningInput {
  objective: Objective;
  context: AgentContext;
  availableAgents: AgentDefinition[];
}

export interface Plan {
  id: UUID;
  objectiveId: UUID;
  version: number;
  summary: string;
  agentSlugs: string[];
  tasks: TaskDraft[];
}

/** A task before it's persisted — the Commander's proposed graph node. */
export interface TaskDraft {
  title: string;
  description?: string;
  agentSlug: string;
  priority?: number;
  dependsOnDraftIndexes?: number[]; // indexes into the same TaskDraft[] array
  expectedOutcome: string;
  requiresToolExecution: boolean;
}

export interface Task {
  id: UUID;
  organizationId: UUID;
  objectiveId?: UUID;
  planId?: UUID;
  parentTaskId?: UUID;
  agentId?: UUID;
  /** Planner-authored acceptance outcome retained through persistence. */
  expectedOutcome?: string;
  /** True when completion must be supported by at least one executed tool call. */
  requiresToolExecution?: boolean;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: number;
  progress: number; // 0..100
  costUsd: number;
  dependsOn: UUID[]; // task_dependencies -> depends_on_task_id
  startedAt?: ISODateTime;
  completedAt?: ISODateTime;
  output?: unknown;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface TaskStep {
  id: UUID;
  taskId: UUID;
  sequence: number;
  description: string;
  status: TaskStatus;
  toolCallId?: UUID;
}

export interface TaskResult {
  taskId: UUID;
  status: TaskStatus;
  output?: unknown;
  error?: string;
  toolCalls: ToolCallRecord[];
  expectedOutcome?: string;
  requiresToolExecution?: boolean;
}

export interface VerificationResult {
  taskId: UUID;
  passed: boolean;
  checks: VerificationCheck[];
  recommendation?: string;
}

export interface VerificationCheck {
  name: string;
  passed: boolean;
  detail?: string;
}

// ----------------------------------------------------------------------------
// Approvals
// ----------------------------------------------------------------------------

export type ApprovalExecutionStatus =
  | 'awaiting_approval'
  | 'approved'
  | 'executing'
  | 'completed'
  | 'failed'
  | 'rejected'
  | 'expired';

export interface ExecutionStepCheckpoint {
  toolSlug: string;
  input: unknown;
  providerCallId?: string;
}

/** Persisted continuation state for one approval-gated tool operation. */
export interface ExecutionCheckpoint {
  version: 1;
  objectiveId: UUID;
  taskId: UUID;
  agentId: UUID;
  pendingToolCallId: UUID;
  approvalId?: UUID;
  toolSlug: string;
  originalToolInput: unknown;
  stepIndex: number;
  remainingExecutionSteps: ExecutionStepCheckpoint[];
  taskState: 'approval_required';
  runtime: 'mock' | 'llm';
  executionStatus: ApprovalExecutionStatus;
  runtimeState?: Record<string, unknown>;
}

export interface Approval {
  id: UUID;
  organizationId: UUID;
  action: string;
  agentId: UUID;
  taskId?: UUID;
  toolSlug?: string;
  risk: RiskLevel;
  proposedInput: unknown;
  expectedEffect?: string;
  status: ApprovalStatus;
  createdAt: ISODateTime;
  expiresAt?: ISODateTime;
  approvedBy?: UUID;
  approvedAt?: ISODateTime;
  resolvedBy?: UUID;
  resolvedAt?: ISODateTime;
  executionCheckpoint?: ExecutionCheckpoint;
}

/** Engine that decides whether a proposed action needs a human gate,
 * given the org's autonomy level and the agent's own approval policy. */
export interface ApprovalEngine {
  requiresApproval(params: {
    risk: RiskLevel;
    agentPolicy: ApprovalPolicy;
    orgAutonomy: AutonomyLevel;
  }): boolean;
  createApproval(input: Omit<Approval, 'id' | 'status' | 'createdAt'>): Promise<Approval>;
  resolve(
    approvalId: UUID,
    decision: 'approved' | 'rejected',
    resolvedBy: UUID
  ): Promise<Approval>;
}

// ----------------------------------------------------------------------------
// Audit
// ----------------------------------------------------------------------------

export interface AuditLogEntry {
  id: UUID;
  organizationId: UUID;
  actor: string; // profile id or 'system'
  actorType: 'human' | 'agent' | 'system';
  agentId?: UUID;
  taskId?: UUID;
  toolSlug?: string;
  action: string;
  input?: unknown;
  output?: unknown;
  status: string;
  risk?: RiskLevel;
  approvalId?: UUID;
  metadata?: Record<string, unknown>;
  createdAt: ISODateTime;
}

// ----------------------------------------------------------------------------
// Provider adapters (keep the app decoupled from any single vendor)
// ----------------------------------------------------------------------------

export interface ModelProvider {
  generate(input: GenerateInput): Promise<GenerateOutput>;
  stream(input: GenerateInput): AsyncIterable<string>;
  structuredOutput<T>(input: GenerateInput, schema: Record<string, unknown>): Promise<T>;
  embed(text: string): Promise<number[]>;
}

export interface GenerateInput {
  systemPrompt?: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
  model: string;
  maxTokens?: number;
  temperature?: number;
}

export interface GenerateOutput {
  content: string;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

// ----------------------------------------------------------------------------
// LLM Tool-Calling Protocol
// ----------------------------------------------------------------------------
// GenerateInput/GenerateOutput above are for plain text generation. Real
// agent reasoning (LLMAgentRuntime) needs the model to propose tool calls
// and receive results back in the same conversation — this is the protocol
// for that loop, kept provider-agnostic. The model NEVER executes anything
// itself: it only ever proposes a { tool, arguments } request; the Tool
// Registry + Approval Engine + Controller decide whether it actually runs
// (see lib/agents/llm-runtime.ts).
// ----------------------------------------------------------------------------

export type ConversationBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean };

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: ConversationBlock[];
}

/** A tool description in the shape a model's tool-use API expects — derived
 * from ToolDefinition, not a replacement for it. */
export interface ToolSpecForModel {
  name: string; // ToolDefinition.slug
  description: string;
  inputSchema: Record<string, unknown>;
}

export type ModelStopReason = 'end_turn' | 'tool_use' | 'max_tokens' | 'stop_sequence';

export interface ToolCallBlock {
  /** The provider's own id for this call, needed to correlate the eventual
   * tool_result back to it — not the same as ToolCallRecord.id. */
  providerCallId: string;
  toolSlug: string;
  input: unknown;
}

export interface ModelTurnOutput {
  textContent: string;
  toolCalls: ToolCallBlock[];
  stopReason: ModelStopReason;
  inputTokens: number;
  outputTokens: number;
  model: string;
}

export interface ToolCallingGenerateInput {
  systemPrompt?: string;
  messages: ConversationMessage[];
  model: string;
  maxTokens?: number;
  temperature?: number;
  tools: ToolSpecForModel[];
}

/** A ModelProvider that can also run the propose-tool / receive-result loop.
 * Not every provider needs to implement this — plain text-only providers
 * are still valid ModelProviders — but LLMAgentRuntime requires one that does. */
export interface ToolCallingModelProvider extends ModelProvider {
  generateWithTools(input: ToolCallingGenerateInput): Promise<ModelTurnOutput>;
}

export interface SearchProvider {
  search(query: string): Promise<{ title: string; url: string; snippet: string }[]>;
}

export interface CRMProvider {
  upsertCompany(input: Partial<Company>): Promise<Company>;
  upsertLead(input: Partial<Lead>): Promise<Lead>;
}

export interface EmailProvider {
  send(input: { to: string; subject: string; body: string }): Promise<{ messageId: string }>;
}

export interface MessagingProvider {
  send(input: { to: string; body: string }): Promise<{ messageId: string }>;
}

export interface CalendarProvider {
  scheduleMeeting(input: {
    title: string;
    attendees: string[];
    startTime: ISODateTime;
    endTime: ISODateTime;
  }): Promise<{ eventId: string }>;
}

export interface GitHubProvider {
  createIssue(input: { repo: string; title: string; body: string }): Promise<{ issueId: string }>;
  createBranch(input: { repo: string; branchName: string; baseBranch: string }): Promise<void>;
}

export interface DeploymentProvider {
  deployPreview(input: { repo: string; branch: string }): Promise<{ previewUrl: string }>;
}

export interface CryptoProvider {
  getBalance(): Promise<{ asset: string; amount: number }[]>;
  getMarketPrice(pair: string): Promise<{ pair: string; price: number }>;
}

// ----------------------------------------------------------------------------
// CRM domain (mirrors schema.sql companies / leads for app-layer use)
// ----------------------------------------------------------------------------

export type LeadStatus =
  | 'new'
  | 'researching'
  | 'qualified'
  | 'disqualified'
  | 'contacted'
  | 'engaged'
  | 'meeting_scheduled'
  | 'won'
  | 'lost';

export interface Company {
  id: UUID;
  organizationId: UUID;
  name: string;
  industry?: string;
  country?: string;
  website?: string;
  size?: string;
  description?: string;
  source?: string;
  status: string;
}

export interface Contact {
  id: UUID;
  organizationId: UUID;
  companyId?: UUID;
  name: string;
  role?: string;
  email?: string;
  linkedinUrl?: string;
  commStatus: string;
}

export interface Lead {
  id: UUID;
  organizationId: UUID;
  companyId?: UUID;
  contactId?: UUID;
  projectId?: UUID;
  source?: string;
  status: LeadStatus;
  agentId?: UUID;
  score?: number;
  nextAction?: string;
  lastActivityAt?: ISODateTime;
}

// ----------------------------------------------------------------------------
// Cost tracking
// ----------------------------------------------------------------------------

export interface CostRecord {
  organizationId: UUID;
  agentRunId?: UUID;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  createdAt: ISODateTime;
}

export interface BudgetPolicy {
  perTaskUsd?: number;
  perProjectUsd?: number;
  perOrganizationDailyUsd?: number;
  perOrganizationMonthlyUsd?: number;
}

// ============================================================================
// Agent Capability Profiles
// ============================================================================
// AgentDefinition (above) is the runtime contract — what an agent is allowed
// to touch. AgentCapabilityProfile is the role design — what an agent is
// actually *for*, how much it's trusted to decide alone, what "good work"
// means for it, and when it must hand off instead of pushing forward. Every
// agent in the roster gets its own profile; no two roles should look alike.
// ============================================================================

export type CapabilityDomain =
  | 'planning'
  | 'research'
  | 'analysis'
  | 'writing'
  | 'coding'
  | 'design'
  | 'sales'
  | 'scheduling'
  | 'finance'
  | 'security'
  | 'verification';

/** How much an agent may decide on its own before a human (or the
 * Controller) needs to be in the loop, independent of tool-level risk. */
export type DecisionAuthorityLevel =
  | 'advisory'              // proposes only; never takes the final action itself
  | 'execute_with_review'   // acts, but Controller/quality-bar review is mandatory
  | 'execute_autonomously'; // acts within its permission set, no standing review

export interface QualityBar {
  /** Minimum number of verification checks a task from this agent must pass. */
  minVerificationChecks: number;
  /** Other agents whose sanity-check this role's output should get before
   * being treated as final (e.g. Research double-checks Business's leads). */
  requiresPeerReview?: string[];
  /** Whether the AI Controller Layer must review this agent's work itself,
   * regardless of individual tool risk. */
  requiresControllerReview: boolean;
}

export interface EscalationTrigger {
  /** Human-readable condition — evaluated by the Controller, not compiled. */
  condition: string;
  escalatesTo: 'controller' | 'super_admin';
}

export interface AgentCapabilityProfile {
  agentSlug: string;
  domains: CapabilityDomain[];
  /** Concrete things this role is good at — used for plan-time agent
   * selection and shown in the Agent Center. */
  specialties: string[];
  decisionAuthority: DecisionAuthorityLevel;
  qualityBar: QualityBar;
  /** Which memory/knowledge scopes (see AgentContext) this role should pull
   * from by default. */
  knowledgeScopes: string[];
  /** Agents this role most commonly hands work to or asks for help. */
  collaboratesWith: string[];
  escalationTriggers: EscalationTrigger[];
}

// ============================================================================
// Inter-Agent Collaboration
// ============================================================================
// Agents are specialists, not silos. A CollaborationMessage is how one agent
// hands off work, asks a peer for a sanity-check, or flags something the
// Controller should know about, without going through the Commander's
// top-down task graph for every exchange.
// ============================================================================

export type CollaborationMessageType =
  | 'handoff'             // "I'm done with my part, this continues with you"
  | 'request_assistance'  // "I'm stuck / need a peer review before finishing"
  | 'share_finding'       // "here's something the rest of the team should know"
  | 'objection'           // "I disagree with a plan/result and think it's wrong"
  | 'status_update';      // routine progress note, no response expected

export type CollaborationStatus = 'open' | 'acknowledged' | 'resolved';

export interface CollaborationMessage {
  id: UUID;
  organizationId: UUID;
  taskId?: UUID;
  fromAgentSlug: string;
  /** A specific agent slug, 'controller', or 'broadcast' (any agent may pick it up). */
  toAgentSlug: string;
  type: CollaborationMessageType;
  content: string;
  payload?: unknown;
  status: CollaborationStatus;
  createdAt: ISODateTime;
  resolvedAt?: ISODateTime;
  resolutionNote?: string;
}

export interface CollaborationBus {
  post(message: Omit<CollaborationMessage, 'id' | 'createdAt' | 'status'>): Promise<CollaborationMessage>;
  inbox(agentSlug: string, organizationId: UUID): Promise<CollaborationMessage[]>;
  acknowledge(messageId: UUID): Promise<CollaborationMessage>;
  resolve(messageId: UUID, resolutionNote?: string): Promise<CollaborationMessage>;
}

// ============================================================================
// AI Controller Layer
// ============================================================================
// Sits between the Commander and individual agent runs. Where the Approval
// Engine gates a single risky tool call, the Controller judges the work as
// a whole: is this agent the right one for this instruction, does the
// result meet its role's quality bar, does anything here need a human
// (specifically the super admin, not just any approver) before it counts as
// done? The Controller is deliberately rule-based/deterministic
// infrastructure here — it can be backed by a ModelProvider for judgment
// calls later without changing this interface.
// ============================================================================

export type ControllerDirectiveAction =
  | 'proceed'             // work is fine, continue as planned
  | 'redirect'            // continue, but with amended instruction/guidance
  | 'request_revision'    // send back to the agent to redo before it counts as complete
  | 'escalate_to_human'   // stop and wait for the super admin
  | 'block';              // do not execute / do not accept this result at all

export interface ControllerDirective {
  action: ControllerDirectiveAction;
  reason: string;
  /** Amended instruction or feedback to feed back to the agent, when redirecting or requesting revision. */
  guidance?: string;
  escalateTo?: 'super_admin';
}

export interface ControllerReviewInput {
  agent: AgentDefinition;
  profile?: AgentCapabilityProfile;
  task: Task;
  /** Present for a pre-execution review; absent for post-execution review. */
  proposedInstruction?: string;
  /** Present for a post-execution review; absent for pre-execution review.
   * Typed as TaskResult (not the richer AgentResult) because the Commander
   * only ever has a TaskResult on hand at this point — it calls
   * AgentRuntime.execute(), not .run(). Everything the Controller actually
   * inspects (status, toolCalls) is present on both. */
  result?: TaskResult;
}

export interface AIController {
  reviewBeforeExecution(input: ControllerReviewInput): Promise<ControllerDirective>;
  reviewAfterExecution(input: ControllerReviewInput): Promise<ControllerDirective>;
}

// ============================================================================
// Escalations
// ============================================================================
// Broader than an Approval (which is always "may this one tool call run?").
// An Escalation is "a human needs to look at this" — a failed plan, a
// Controller block, an agent's own objection, a budget concern — and it
// always routes to the super admin, not to any approver.
// ============================================================================

export type EscalationSeverity = 'info' | 'warning' | 'critical';
export type EscalationStatus = 'open' | 'acknowledged' | 'resolved';

export interface Escalation {
  id: UUID;
  organizationId: UUID;
  raisedBy: 'controller' | string; // 'controller' or an agent slug
  taskId?: UUID;
  agentId?: UUID;
  reason: string;
  severity: EscalationSeverity;
  status: EscalationStatus;
  createdAt: ISODateTime;
  resolvedBy?: UUID;
  resolvedAt?: ISODateTime;
  resolutionNote?: string;
}

// ============================================================================
// Super Admin
// ============================================================================
// A super admin is a human authority above every org role in schema.sql
// (owner included) and above the Controller itself — the one seat that can
// override a Controller directive, force-resolve any approval or
// escalation, pause/resume an individual agent, pause the whole
// organization, or change the autonomy dial in real time. It is a distinct,
// narrow concept from `owner`: an organization can have several owners and
// still have exactly one (or a small fixed set of) super admin(s).
// ============================================================================

export type SuperAdminActionType =
  | 'force_approve'
  | 'force_reject'
  | 'override_controller_directive'
  | 'resolve_escalation'
  | 'pause_agent'
  | 'resume_agent'
  | 'pause_organization'
  | 'resume_organization'
  | 'set_autonomy_level'
  | 'issue_directive'; // a direct instruction injected straight to an agent or the Controller

export interface SuperAdminAction {
  id: UUID;
  organizationId: UUID;
  actorId: UUID; // the super admin's profile id
  type: SuperAdminActionType;
  targetType: 'agent' | 'task' | 'approval' | 'escalation' | 'organization' | 'controller';
  targetId?: UUID;
  payload?: unknown;
  reason?: string;
  createdAt: ISODateTime;
}

export interface SuperAdminGateway {
  isSuperAdmin(userId: UUID): Promise<boolean>;
  act(action: Omit<SuperAdminAction, 'id' | 'createdAt'>): Promise<SuperAdminAction>;
  history(organizationId: UUID): Promise<SuperAdminAction[]>;
}

// ============================================================================
// Execution Economy — Deterministic First, Intelligent Second
// ============================================================================
// "Use the cheapest reliable reasoning necessary to complete the task, take
// the smallest number of actions necessary, and never repeat an action
// without new information." This section is the type contract for that
// principle: task classification decides how much machinery a request
// deserves, an ExecutionBudget bounds however much it gets, and error
// classification decides whether a failure is even worth retrying.
// ============================================================================

/** What kind of request this is — decides how much machinery it deserves. */
export type TaskComplexity =
  | 'trivial'              // answer directly, no tools
  | 'lookup'                // one deterministic retrieval, then answer
  | 'simple_action'         // one or a few deterministic tool calls
  | 'multi_step'            // short plan -> execute -> verify
  | 'complex_engineering';  // full plan -> delegate -> execute -> test -> report

/** The reasoning budget tier — most work should live at L0-L2. The system
 * earns the right to use L3/L4, it doesn't default to them. */
export type ReasoningLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4';

export interface TaskClassification {
  complexity: TaskComplexity;
  reasoningLevel: ReasoningLevel;
  /** Short human-readable explanation of why this classification was chosen
   * — surfaced in audit logs so classification decisions are inspectable,
   * not opaque. */
  rationale: string;
  suggestedBudget: ExecutionBudget;
}

/** Hard limits for a single run. Every execution gets one; none of these
 * are optional in practice — a missing field just means "use the default
 * for this reasoning level," not "unlimited." */
export interface ExecutionBudget {
  maxSteps: number;
  maxToolCalls: number;
  maxModelCalls: number;
  maxWallTimeMs: number;
  maxTokens: number;
  maxCostUsd: number;
  maxRetries: number;
}

export interface BudgetUsage {
  steps: number;
  toolCalls: number;
  modelCalls: number;
  wallTimeMs: number;
  tokens: number;
  costUsd: number;
  retries: number;
}

export interface BudgetCheckResult {
  withinBudget: boolean;
  /** Which field tripped the limit, when withinBudget is false. */
  exceededField?: keyof ExecutionBudget;
  reason?: string;
}

/** Why a tool/model call failed, and what that implies about retrying —
 * matches the doc's error taxonomy exactly so classification and retry
 * policy can't drift apart. */
export type ErrorCategory =
  | 'transient'      // network blip, timeout — retry
  | 'rate_limit'     // provider rate limit — retry with backoff
  | 'auth'           // bad/missing credentials — stop, never retry
  | 'permission'     // not allowed — stop, never retry
  | 'invalid_input'  // bad arguments — fix or ask, don't blindly retry
  | 'not_found'      // target doesn't exist — change strategy, don't retry same call
  | 'logic_error'    // the approach itself is wrong — stop and reconsider
  | 'unknown';       // unclassified — escalate rather than loop

export interface ClassifiedError {
  category: ErrorCategory;
  retryable: boolean;
  backoffMs?: number;
  message: string;
}

/** Result of checking a proposed tool call against recent history before
 * executing it — the loop-prevention gate (doc rules 4 and 5). */
export interface LoopCheckResult {
  /** Exact same tool + same arguments already ran this turn with no new
   * information since — reuse the cached result instead of re-executing. */
  isDuplicate: boolean;
  cachedOutput?: unknown;
  /** A short alternating pattern (A->B->A->B...) was detected — the run
   * should change strategy or stop, not just keep going. */
  isCyclicLoop: boolean;
}
