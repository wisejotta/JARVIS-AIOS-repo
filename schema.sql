-- ============================================================================
-- JARVIS — Database Schema (Postgres / Supabase)
-- ============================================================================
-- Conventions:
--   - UUID primary keys (gen_random_uuid())
--   - Every tenant-scoped table carries organization_id
--   - created_at / updated_at on all mutable tables
--   - created_by references profiles(id) where a human actor is meaningful
--   - Enums are used for closed sets (status, risk, role) to keep the schema
--     self-documenting; application code should treat them as the source
--     of truth for valid states.
--   - Row-Level Security is enabled on every public table. Policies at the
--     bottom derive tenant scope and write access from the authenticated
--     profile; validate them against a clean Supabase/Postgres instance.
-- ============================================================================

create extension if not exists "pgcrypto";      -- gen_random_uuid()
create extension if not exists "vector";        -- knowledge_chunks embeddings

-- ============================================================================
-- ENUMS
-- ============================================================================

create type org_role as enum (
  'owner', 'administrator', 'operator', 'manager', 'analyst', 'viewer'
);

create type risk_level as enum (
  'read', 'low', 'medium', 'high', 'critical'
);

create type approval_status as enum (
  'pending', 'approved', 'rejected', 'expired', 'cancelled'
);

create type task_status as enum (
  'pending', 'queued', 'running', 'waiting',
  'approval_required', 'completed', 'failed', 'cancelled'
);

create type agent_status as enum (
  'online', 'offline', 'degraded', 'disabled'
);

create type autonomy_level as enum (
  'manual', 'assisted', 'supervised', 'autonomous'
);

create type lead_status as enum (
  'new', 'researching', 'qualified', 'disqualified',
  'contacted', 'engaged', 'meeting_scheduled', 'won', 'lost'
);

create type activity_type as enum (
  'email', 'whatsapp', 'call', 'meeting', 'note', 'task'
);

create type integration_status as enum (
  'not_connected', 'connected', 'error', 'disabled'
);

create type notification_channel as enum (
  'in_app', 'email', 'push', 'whatsapp'
);

create type controller_directive_action as enum (
  'proceed', 'redirect', 'request_revision', 'escalate_to_human', 'block'
);

create type escalation_severity as enum ('info', 'warning', 'critical');
create type escalation_status as enum ('open', 'acknowledged', 'resolved');

create type collaboration_message_type as enum (
  'handoff', 'request_assistance', 'share_finding', 'objection', 'status_update'
);
create type collaboration_status as enum ('open', 'acknowledged', 'resolved');

create type super_admin_action_type as enum (
  'force_approve', 'force_reject', 'override_controller_directive', 'resolve_escalation',
  'pause_agent', 'resume_agent', 'pause_organization', 'resume_organization',
  'set_autonomy_level', 'issue_directive'
);

-- ============================================================================
-- CORE: ORGANIZATIONS & PROFILES
-- ============================================================================

create table organizations (
  id                uuid primary key default gen_random_uuid(),
  name              text not null,
  slug              text not null unique,
  settings          jsonb not null default '{}',
  autonomy_level    autonomy_level not null default 'manual',
  daily_budget_usd  numeric(12,2),
  monthly_budget_usd numeric(12,2),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table profiles (
  id                uuid primary key references auth.users(id) on delete cascade,
  organization_id   uuid not null references organizations(id) on delete cascade,
  role              org_role not null default 'viewer',
  -- A narrow authority above every org_role, including 'owner' — see
  -- lib/admin/super-admin.ts. An org can have several owners and still have
  -- only one (or a small fixed set of) super admin(s). Never set this via
  -- self-service; it should only ever be flipped by direct DB access or a
  -- separate, tightly-controlled admin tool.
  is_super_admin    boolean not null default false,
  full_name         text,
  email             text not null,
  avatar_url        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_profiles_org on profiles(organization_id);

-- ============================================================================
-- AGENTS
-- ============================================================================

create table agents (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  slug              text not null,               -- e.g. 'research', 'business'
  name              text not null,
  purpose           text not null,
  status            agent_status not null default 'offline',
  capabilities      text[] not null default '{}',
  allowed_tools     text[] not null default '{}', -- tool_definitions.slug
  permissions       jsonb not null default '{}',   -- structured Permission[]
  model_policy      jsonb not null default '{}',   -- ModelPolicy
  approval_policy   jsonb not null default '{}',   -- ApprovalPolicy
  -- AgentCapabilityProfile (lib/agents/capability-profiles.ts): domains,
  -- specialties, decision authority, quality bar, escalation triggers.
  -- Stored so the profile is queryable/editable per-org rather than only
  -- living in code — the in-memory demo build still ships the code version
  -- as the default and only writes here once an org customizes a role.
  capability_profile jsonb,
  system_prompt     text,
  current_version   int not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, slug)
);
create index idx_agents_org on agents(organization_id);

-- Immutable version history for agent contracts (system prompt, tools, permissions)
create table agent_versions (
  id                uuid primary key default gen_random_uuid(),
  agent_id          uuid not null references agents(id) on delete cascade,
  version           int not null,
  definition        jsonb not null,   -- full AgentDefinition snapshot
  created_by        uuid references profiles(id),
  created_at        timestamptz not null default now(),
  unique (agent_id, version)
);
create index idx_agent_versions_created_by on agent_versions(created_by);

create table agent_permissions (
  id                uuid primary key default gen_random_uuid(),
  agent_id          uuid not null references agents(id) on delete cascade,
  tool_slug         text not null,
  can_read          boolean not null default true,
  can_write         boolean not null default false,
  can_execute       boolean not null default false,
  requires_approval boolean not null default true,
  created_at        timestamptz not null default now(),
  unique (agent_id, tool_slug)
);

-- Per-run execution record (one row per agent invocation)
create table agent_runs (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  agent_id          uuid not null references agents(id) on delete cascade,
  task_id           uuid,
  status            task_status not null default 'running',
  input             jsonb,
  output            jsonb,
  model_used        text,
  input_tokens      int,
  output_tokens     int,
  cost_usd          numeric(12,6),
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  error             text,
  constraint agent_runs_completion_timestamp_check check (
    (status in ('completed', 'failed', 'cancelled') and completed_at is not null and completed_at >= started_at)
    or (status not in ('completed', 'failed', 'cancelled') and completed_at is null)
  )
);
create index idx_agent_runs_org on agent_runs(organization_id);
create index idx_agent_runs_agent on agent_runs(agent_id);

-- Individual actions an agent took within a run (maps to tool_calls, but
-- also captures non-tool reasoning/planning steps for the audit trail)
create table agent_actions (
  id                uuid primary key default gen_random_uuid(),
  agent_run_id      uuid not null references agent_runs(id) on delete cascade,
  action_type       text not null,     -- 'plan' | 'tool_call' | 'verify' | 'report'
  description       text,
  payload           jsonb,
  created_at        timestamptz not null default now()
);
create index idx_agent_actions_run on agent_actions(agent_run_id);

-- ============================================================================
-- TOOLS
-- ============================================================================

create table tool_definitions (
  id                uuid primary key default gen_random_uuid(),
  slug              text not null unique,        -- 'searchWeb', 'sendEmail', ...
  name              text not null,
  description       text,
  category          text not null,                -- 'search' | 'crm' | 'communications' | ...
  risk              risk_level not null default 'medium',
  requires_approval boolean not null default false,
  execution_semantics text not null default 'side_effect'
    check (execution_semantics in ('read_only', 'idempotent', 'side_effect', 'destructive')),
  provider          text,                          -- backing ProviderAdapter key
  input_schema      jsonb,                          -- JSON Schema for validation
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);

create table tool_calls (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  agent_id          uuid not null references agents(id) on delete cascade,
  agent_run_id      uuid references agent_runs(id) on delete set null,
  task_id           uuid,
  tool_slug         text not null references tool_definitions(slug),
  idempotency_key   text,
  risk              risk_level not null,
  approval_id       uuid,
  input             jsonb,
  output            jsonb,
  status            task_status not null default 'pending',
  is_simulated      boolean not null default false,   -- demo mode marker
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  error             text,
  constraint tool_calls_completion_timestamp_check check (
    (status in ('completed', 'failed', 'cancelled') and completed_at is not null and completed_at >= started_at)
    or (status not in ('completed', 'failed', 'cancelled') and completed_at is null)
  )
);
create index idx_tool_calls_org on tool_calls(organization_id);
create index idx_tool_calls_agent on tool_calls(agent_id);
create index idx_tool_calls_run on tool_calls(agent_run_id);
create index idx_tool_calls_task on tool_calls(task_id);
create index idx_tool_calls_approval on tool_calls(approval_id);
create index idx_tool_calls_tool_slug on tool_calls(tool_slug);
create unique index idx_tool_calls_idempotency
  on tool_calls(organization_id, tool_slug, idempotency_key)
  where idempotency_key is not null;

-- ============================================================================
-- OBJECTIVES / PLANS / TASKS
-- ============================================================================

-- Projects are created before objectives because objectives and several
-- later tables reference projects(id).
create table projects (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  name              text not null,
  description       text,
  type              text,            -- 'software' | 'business' | 'internal'
  status            text not null default 'active',
  repository_url    text,
  deployment_url    text,
  environment       text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_projects_org on projects(organization_id);

create table objectives (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  project_id        uuid references projects(id) on delete set null,
  title             text not null,
  raw_command       text not null,      -- what the human actually typed
  status            task_status not null default 'pending',
  created_by        uuid references profiles(id),
  estimated_cost_usd numeric(12,2),
  actual_cost_usd   numeric(12,2) default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_objectives_org on objectives(organization_id);
create index idx_objectives_project on objectives(project_id);
create index idx_objectives_created_by on objectives(created_by);

create table plans (
  id                uuid primary key default gen_random_uuid(),
  objective_id      uuid not null references objectives(id) on delete cascade,
  version           int not null default 1,
  summary           text,
  agent_slugs       text[] not null default '{}',
  created_at        timestamptz not null default now()
);
create index idx_plans_objective on plans(objective_id);

create table tasks (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  objective_id      uuid references objectives(id) on delete cascade,
  plan_id           uuid references plans(id) on delete set null,
  parent_task_id    uuid references tasks(id) on delete cascade,
  agent_id          uuid references agents(id) on delete set null,
  expected_outcome  text,
  requires_tool_execution boolean not null default false,
  title             text not null,
  description       text,
  status            task_status not null default 'pending',
  priority          int not null default 0,
  progress          numeric(5,2) not null default 0,   -- 0..100
  cost_usd          numeric(12,6) default 0,
  started_at        timestamptz,
  completed_at      timestamptz,
  output            jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint tasks_progress_range_check check (progress between 0 and 100),
  constraint tasks_cost_nonnegative_check check (cost_usd is null or cost_usd >= 0),
  constraint tasks_expected_outcome_check check (expected_outcome is null or length(btrim(expected_outcome)) > 0),
  constraint tasks_started_timestamp_check check (started_at is null or started_at >= created_at),
  constraint tasks_completion_timestamp_check check (
    (status in ('completed', 'failed', 'cancelled') and completed_at is not null
      and completed_at >= coalesce(started_at, created_at))
    or (status not in ('completed', 'failed', 'cancelled') and completed_at is null)
  )
);
create index idx_tasks_org on tasks(organization_id);
create index idx_tasks_objective on tasks(objective_id);
create index idx_tasks_parent on tasks(parent_task_id);
create index idx_tasks_plan on tasks(plan_id);
create index idx_tasks_agent on tasks(agent_id);

create table task_steps (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid not null references tasks(id) on delete cascade,
  sequence          int not null,
  description       text not null,
  status            task_status not null default 'pending',
  tool_call_id      uuid references tool_calls(id) on delete set null,
  created_at        timestamptz not null default now()
);
create index idx_task_steps_task on task_steps(task_id);
create index idx_task_steps_tool_call on task_steps(tool_call_id);

-- DAG edges: task_id depends on depends_on_task_id
create table task_dependencies (
  task_id           uuid not null references tasks(id) on delete cascade,
  depends_on_task_id uuid not null references tasks(id) on delete cascade,
  primary key (task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id)
);
create index idx_task_dependencies_depends_on on task_dependencies(depends_on_task_id);

-- ============================================================================
-- APPROVALS
-- ============================================================================

create table approvals (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  action            text not null,
  agent_id          uuid not null references agents(id) on delete cascade,
  task_id           uuid references tasks(id) on delete set null,
  tool_slug         text references tool_definitions(slug),
  risk              risk_level not null,
  proposed_input    jsonb not null,
  expected_effect   text,
  status            approval_status not null default 'pending',
  expires_at        timestamptz,
  approved_by       uuid references profiles(id),
  approved_at       timestamptz,
  resolved_by       uuid references profiles(id),
  resolved_at       timestamptz,
  execution_checkpoint jsonb,
  created_at        timestamptz not null default now(),
  constraint approvals_resolution_metadata_check check (
    (status = 'pending' and approved_by is null and approved_at is null and resolved_by is null and resolved_at is null)
    or (status = 'approved' and approved_by is not null and approved_at is not null
      and resolved_by = approved_by and resolved_at = approved_at)
    or (status = 'rejected' and approved_by is null and approved_at is null
      and resolved_by is not null and resolved_at is not null)
    or (status = 'expired' and approved_by is null and approved_at is null
      and resolved_by is null and resolved_at is not null)
    or (status = 'cancelled' and approved_by is null and approved_at is null
      and resolved_at is not null)
  ),
  constraint approvals_resolution_after_creation_check check (resolved_at is null or resolved_at >= created_at),
  constraint approvals_expiry_after_creation_check check (expires_at is null or expires_at > created_at),
  constraint approvals_execution_checkpoint_check check (
    execution_checkpoint is null or (
      jsonb_typeof(execution_checkpoint) = 'object'
      and execution_checkpoint ?& array[
        'approvalId', 'objectiveId', 'taskId', 'agentId', 'pendingToolCallId',
        'toolSlug', 'stepIndex', 'taskState', 'runtime', 'executionStatus', 'remainingExecutionSteps'
      ]
      and task_id is not null
      and tool_slug is not null
      and execution_checkpoint ->> 'approvalId' = id::text
      and execution_checkpoint ->> 'objectiveId' is not null
      and execution_checkpoint ->> 'taskId' = task_id::text
      and execution_checkpoint ->> 'agentId' = agent_id::text
      and execution_checkpoint ->> 'pendingToolCallId' is not null
      and execution_checkpoint ->> 'toolSlug' = tool_slug
      and execution_checkpoint ->> 'stepIndex' ~ '^[0-9]+$'
      and execution_checkpoint ->> 'taskState' = 'approval_required'
      and execution_checkpoint ->> 'runtime' in ('mock', 'llm')
      and execution_checkpoint ->> 'executionStatus' in ('awaiting_approval', 'approved', 'executing', 'completed', 'failed', 'rejected', 'expired')
      and jsonb_typeof(execution_checkpoint -> 'remainingExecutionSteps') is not distinct from 'array'
    )
  )
);
create index idx_approvals_org on approvals(organization_id);
create index idx_approvals_status on approvals(status);
create index idx_approvals_task on approvals(task_id);
create index idx_approvals_agent on approvals(agent_id);
create index idx_approvals_tool_slug on approvals(tool_slug);
create index idx_approvals_approved_by on approvals(approved_by);

-- Resolve execution-cycle references after both tasks and approvals exist.
-- These constraints are intentionally declared once, here.
alter table agent_runs
  add constraint fk_agent_runs_task
  foreign key (task_id) references tasks(id) on delete set null;

alter table tool_calls
  add constraint fk_tool_calls_task
  foreign key (task_id) references tasks(id) on delete set null;

alter table tool_calls
  add constraint fk_tool_calls_approval
  foreign key (approval_id) references approvals(id) on delete set null;

-- ============================================================================
-- AI CONTROLLER LAYER
-- ============================================================================

-- One row per pre- or post-execution Controller review (lib/controller/ai-controller.ts).
-- Distinct from audit_logs: this is specifically the Controller's judgment
-- calls, queryable on their own for "how often does the Controller redirect
-- Communications?" style questions without filtering the whole audit trail.
create table controller_reviews (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  task_id           uuid references tasks(id) on delete cascade,
  agent_id          uuid not null references agents(id) on delete cascade,
  phase             text not null,   -- 'pre_execution' | 'post_execution'
  action            controller_directive_action not null,
  reason            text,
  guidance          text,
  created_at        timestamptz not null default now()
);
create index idx_controller_reviews_org on controller_reviews(organization_id);
create index idx_controller_reviews_task on controller_reviews(task_id);
create index idx_controller_reviews_agent on controller_reviews(agent_id);

-- Broader than an approval ("may this one tool call run?") — "a human needs
-- to look at this." Always routes to the super admin, never a generic
-- approver (see types.ts Escalation vs Approval).
create table escalations (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  raised_by         text not null,     -- 'controller' or an agent slug
  task_id           uuid references tasks(id) on delete set null,
  agent_id          uuid references agents(id) on delete set null,
  reason            text not null,
  severity          escalation_severity not null default 'warning',
  status            escalation_status not null default 'open',
  resolved_by       uuid references profiles(id),
  resolved_at       timestamptz,
  resolution_note   text,
  created_at        timestamptz not null default now(),
  constraint escalations_resolution_metadata_check check (
    (status = 'resolved' and resolved_by is not null and resolved_at is not null and resolved_at >= created_at)
    or (status <> 'resolved' and resolved_by is null and resolved_at is null)
  )
);
create index idx_escalations_org on escalations(organization_id);
create index idx_escalations_status on escalations(status);
create index idx_escalations_task on escalations(task_id);
create index idx_escalations_agent on escalations(agent_id);
create index idx_escalations_resolved_by on escalations(resolved_by);

-- Inter-agent handoffs, peer-review requests, shared findings, objections —
-- traffic between agents that doesn't need a full Commander task graph entry.
create table collaboration_messages (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  task_id           uuid references tasks(id) on delete set null,
  from_agent_slug   text not null,
  to_agent_slug     text not null,   -- a specific agent slug, 'controller', or 'broadcast'
  type              collaboration_message_type not null,
  content           text not null,
  payload           jsonb,
  status            collaboration_status not null default 'open',
  resolution_note   text,
  resolved_at       timestamptz,
  created_at        timestamptz not null default now()
);
create index idx_collaboration_org on collaboration_messages(organization_id);
create index idx_collaboration_to_agent on collaboration_messages(to_agent_slug, status);
create index idx_collaboration_task on collaboration_messages(task_id);

-- Every super-admin action, kept separate from the general audit_logs so
-- "what has the one authority above the Controller actually done" is its
-- own queryable, un-mixed history (lib/admin/super-admin.ts).
create table super_admin_actions (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  actor_id          uuid not null references profiles(id),
  type              super_admin_action_type not null,
  target_type       text not null,   -- 'agent' | 'task' | 'approval' | 'escalation' | 'organization' | 'controller'
  target_id         uuid,
  payload           jsonb,
  reason            text not null check (length(btrim(reason)) > 0),
  created_at        timestamptz not null default now(),
  constraint super_admin_actions_target_type_check check (target_type in ('agent', 'task', 'approval', 'escalation', 'organization', 'controller')),
  constraint super_admin_actions_target_id_check check (target_type in ('organization', 'controller') or target_id is not null)
);
create index idx_super_admin_actions_org on super_admin_actions(organization_id);
create index idx_super_admin_actions_actor on super_admin_actions(actor_id);

-- ============================================================================
-- MEMORY & KNOWLEDGE
-- ============================================================================

create table memories (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  scope             text not null,     -- 'user' | 'business' | 'project' | 'execution'
  project_id        uuid references projects(id) on delete set null,
  user_id           uuid references profiles(id) on delete set null,
  content           text not null,
  metadata          jsonb not null default '{}',
  embedding         vector(1536),
  created_at        timestamptz not null default now()
);
create index idx_memories_org_scope on memories(organization_id, scope);
create index idx_memories_project on memories(project_id);
create index idx_memories_user on memories(user_id);

create table knowledge_documents (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  project_id        uuid references projects(id) on delete set null,
  title             text not null,
  source_type       text not null,     -- 'pdf' | 'docx' | 'txt' | 'csv' | 'web'
  source_url        text,
  storage_path      text,
  status            text not null default 'processed',
  created_by        uuid references profiles(id),
  created_at        timestamptz not null default now()
);
create index idx_knowledge_documents_project on knowledge_documents(project_id);
create index idx_knowledge_documents_org on knowledge_documents(organization_id);
create index idx_knowledge_documents_created_by on knowledge_documents(created_by);

create table knowledge_chunks (
  id                uuid primary key default gen_random_uuid(),
  document_id       uuid not null references knowledge_documents(id) on delete cascade,
  chunk_index       int not null,
  content           text not null,
  embedding         vector(1536),
  metadata          jsonb not null default '{}',
  created_at        timestamptz not null default now()
);
create index idx_knowledge_chunks_document on knowledge_chunks(document_id);

-- ============================================================================
-- CRM
-- ============================================================================

create table companies (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  name              text not null,
  industry          text,
  country            text,
  website           text,
  size              text,
  description       text,
  source            text,             -- how it was discovered (agent/tool)
  status            text not null default 'new',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_companies_org on companies(organization_id);

create table contacts (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  company_id        uuid references companies(id) on delete cascade,
  name              text not null,
  role              text,
  email             text,
  linkedin_url      text,
  comm_status       text default 'not_contacted',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_contacts_company on contacts(company_id);
create index idx_contacts_org on contacts(organization_id);

create table leads (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  company_id        uuid references companies(id) on delete cascade,
  contact_id        uuid references contacts(id) on delete set null,
  project_id        uuid references projects(id) on delete set null,
  source            text,
  status            lead_status not null default 'new',
  agent_id          uuid references agents(id) on delete set null,
  score             int,
  next_action       text,
  last_activity_at  timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_leads_org on leads(organization_id);
create index idx_leads_status on leads(status);
create index idx_leads_company on leads(company_id);
create index idx_leads_contact on leads(contact_id);
create index idx_leads_project on leads(project_id);
create index idx_leads_agent on leads(agent_id);

create table activities (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  lead_id           uuid references leads(id) on delete cascade,
  contact_id        uuid references contacts(id) on delete set null,
  type              activity_type not null,
  agent_id          uuid references agents(id) on delete set null,
  summary           text,
  metadata          jsonb not null default '{}',
  occurred_at       timestamptz not null default now()
);
create index idx_activities_lead on activities(lead_id);
create index idx_activities_contact on activities(contact_id);
create index idx_activities_agent on activities(agent_id);
create index idx_activities_org on activities(organization_id);

create table deals (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  lead_id           uuid references leads(id) on delete set null,
  company_id        uuid references companies(id) on delete cascade,
  title             text not null,
  value_usd         numeric(14,2),
  stage             text not null default 'open',
  closed_at         timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index idx_deals_lead on deals(lead_id);
create index idx_deals_company on deals(company_id);
create index idx_deals_org on deals(organization_id);

create table project_tasks (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references projects(id) on delete cascade,
  task_id           uuid references tasks(id) on delete cascade,
  title             text not null,
  status            task_status not null default 'pending',
  created_at        timestamptz not null default now()
);
create index idx_project_tasks_project on project_tasks(project_id);
create index idx_project_tasks_task on project_tasks(task_id);

-- ============================================================================
-- INTEGRATIONS & CREDENTIALS
-- ============================================================================

create table integrations (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  provider          text not null,        -- 'github' | 'whatsapp' | 'luno' | ...
  category          text not null,        -- 'ai' | 'development' | 'communications' | ...
  status            integration_status not null default 'not_connected',
  config            jsonb not null default '{}',   -- non-secret configuration only
  last_sync_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, provider)
);

-- Secrets never touch the browser; service-role only access via RLS below.
create table api_credentials (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  integration_id    uuid not null references integrations(id) on delete cascade,
  encrypted_value    text not null,   -- encrypted at rest (e.g. via pgsodium / KMS)
  created_at        timestamptz not null default now(),
  rotated_at        timestamptz
);
create index idx_api_credentials_org on api_credentials(organization_id);
create index idx_api_credentials_integration on api_credentials(integration_id);

-- ============================================================================
-- AUDIT, NOTIFICATIONS, USAGE
-- ============================================================================

create table audit_logs (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  actor             text not null,          -- profile id or 'system'
  actor_type        text not null,          -- 'human' | 'agent' | 'system'
  agent_id          uuid references agents(id) on delete set null,
  task_id           uuid references tasks(id) on delete set null,
  tool_slug         text references tool_definitions(slug),
  action            text not null,
  input             jsonb,
  output            jsonb,
  status            text not null,
  risk              risk_level,
  approval_id       uuid references approvals(id) on delete set null,
  metadata          jsonb not null default '{}',
  created_at        timestamptz not null default now(),
  constraint audit_logs_actor_type_check check (actor_type in ('human', 'agent', 'system'))
);
create index idx_audit_logs_org on audit_logs(organization_id);
create index idx_audit_logs_created on audit_logs(created_at desc);
create index idx_audit_logs_agent on audit_logs(agent_id);
create index idx_audit_logs_task on audit_logs(task_id);
create index idx_audit_logs_approval on audit_logs(approval_id);
create index idx_audit_logs_tool_slug on audit_logs(tool_slug);

create table notifications (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  user_id           uuid references profiles(id) on delete cascade,
  channel           notification_channel not null default 'in_app',
  title             text not null,
  body              text,
  is_read           boolean not null default false,
  metadata          jsonb not null default '{}',
  created_at        timestamptz not null default now()
);
create index idx_notifications_org on notifications(organization_id);
create index idx_notifications_user on notifications(user_id, is_read);

create table usage (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  period_start      date not null,
  period_end        date not null,
  total_requests    int not null default 0,
  total_input_tokens  bigint not null default 0,
  total_output_tokens bigint not null default 0,
  total_cost_usd    numeric(14,4) not null default 0,
  created_at        timestamptz not null default now()
);

create table ai_costs (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  agent_run_id      uuid references agent_runs(id) on delete set null,
  provider          text not null,
  model             text not null,
  input_tokens      int not null default 0,
  output_tokens     int not null default 0,
  cost_usd          numeric(12,6) not null default 0,
  created_at        timestamptz not null default now()
);
create index idx_ai_costs_org on ai_costs(organization_id);
create index idx_ai_costs_agent_run on ai_costs(agent_run_id);
create index idx_usage_org on usage(organization_id);

-- ============================================================================
-- DATA INTEGRITY CONSTRAINTS
-- ============================================================================

-- Insert task rows and their dependency edges atomically. A sequence of
-- PostgREST table inserts can persist tasks while silently losing their DAG
-- edges if a later request fails; this RPC gives the adapter one transaction.
create or replace function public.insert_tasks_with_dependencies(p_payload jsonb)
returns setof public.tasks
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if jsonb_typeof(p_payload -> 'tasks') is distinct from 'array' then
    raise exception 'Task payload must include a tasks array' using errcode = '22023';
  end if;
  if p_payload ? 'dependencies' and jsonb_typeof(p_payload -> 'dependencies') is distinct from 'array' then
    raise exception 'Task dependencies must be an array' using errcode = '22023';
  end if;

  return query
    insert into public.tasks (
      id, organization_id, objective_id, plan_id, parent_task_id, agent_id,
      expected_outcome, requires_tool_execution, title, description, status, priority, progress, cost_usd,
      started_at, completed_at, output
    )
    select input_row.id, input_row.organization_id, input_row.objective_id,
      input_row.plan_id, input_row.parent_task_id, input_row.agent_id,
      input_row.expected_outcome, input_row.requires_tool_execution,
      input_row.title, input_row.description, input_row.status, input_row.priority,
      input_row.progress, input_row.cost_usd, input_row.started_at,
      input_row.completed_at, input_row.output
    from jsonb_to_recordset(p_payload -> 'tasks') as input_row(
      id uuid, organization_id uuid, objective_id uuid, plan_id uuid,
      parent_task_id uuid, agent_id uuid, expected_outcome text,
      requires_tool_execution boolean, title text, description text,
      status public.task_status, priority integer, progress numeric,
      cost_usd numeric, started_at timestamptz, completed_at timestamptz,
      output jsonb
    )
    returning *;

  insert into public.task_dependencies (task_id, depends_on_task_id)
    select input_dependency.task_id, input_dependency.depends_on_task_id
    from jsonb_to_recordset(coalesce(p_payload -> 'dependencies', '[]'::jsonb))
      as input_dependency(task_id uuid, depends_on_task_id uuid);
end;
$$;

revoke all on function public.insert_tasks_with_dependencies(jsonb) from public, anon;
grant execute on function public.insert_tasks_with_dependencies(jsonb) to authenticated, service_role;

-- Resolve a parent row's tenant under a fixed search path. SECURITY DEFINER
-- lets the integrity trigger compare parents even when the caller's RLS policy
-- would otherwise hide a cross-tenant row. Call access is revoked below.
create or replace function public.lookup_organization_id(parent_table text, parent_id uuid)
returns uuid language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare parent_organization_id uuid;
begin
  if parent_id is null then return null; end if;

  if parent_table = 'plans' then
    select o.organization_id into parent_organization_id
    from public.plans p
    join public.objectives o on o.id = p.objective_id
    where p.id = parent_id
    for share of p, o;
    return parent_organization_id;
  end if;

  if parent_table not in (
    'profiles', 'agents', 'agent_runs', 'tool_calls', 'projects', 'objectives',
    'tasks', 'approvals', 'controller_reviews', 'escalations', 'companies',
    'contacts', 'leads', 'integrations', 'knowledge_documents'
  ) then
    raise exception 'Unsupported organization parent lookup' using errcode = '22023';
  end if;

  execute format('select organization_id from public.%I where id = $1 for share', parent_table)
    into parent_organization_id using parent_id;
  return parent_organization_id;
end;
$$;

create or replace function public.assert_same_organization(parent_table text, parent_id uuid, expected_organization_id uuid)
returns void language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare actual_organization_id uuid;
begin
  if parent_id is null then return; end if;
  actual_organization_id := public.lookup_organization_id(parent_table, parent_id);
  if actual_organization_id is distinct from expected_organization_id then
    raise exception 'Related record must belong to the same organization' using errcode = '23514';
  end if;
end;
$$;

-- Atomically claim an approved checkpoint once. Subsequent webhook retries or
-- duplicate requests get no row and therefore cannot replay its side effect.
create or replace function public.claim_approval_execution(p_organization_id uuid, p_approval_id uuid)
returns setof public.approvals
language sql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
  update public.approvals a
  set execution_checkpoint = jsonb_set(a.execution_checkpoint, '{executionStatus}', to_jsonb('executing'::text), false)
  where a.organization_id = p_organization_id
    and a.id = p_approval_id
    and a.status = 'approved'
    and a.execution_checkpoint ->> 'executionStatus' = 'approved'
  returning a.*;
$$;

create or replace function public.finish_approval_execution(
  p_organization_id uuid,
  p_approval_id uuid,
  p_execution_status text,
  p_result jsonb default null
)
returns setof public.approvals
language plpgsql
security invoker
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_execution_status not in ('completed', 'failed') then
    raise exception 'Invalid approval execution result state' using errcode = '22023';
  end if;
  return query
    update public.approvals a
    set execution_checkpoint = jsonb_set(
      jsonb_set(a.execution_checkpoint, '{executionStatus}', to_jsonb(p_execution_status), false),
      '{runtimeState}',
      coalesce(a.execution_checkpoint -> 'runtimeState', '{}'::jsonb) || jsonb_build_object('result', p_result),
      true
    )
    where a.organization_id = p_organization_id
      and a.id = p_approval_id
      and a.status = 'approved'
      and a.execution_checkpoint ->> 'executionStatus' = 'executing'
    returning a.*;
end;
$$;

revoke all on function public.lookup_organization_id(text, uuid) from public;
revoke all on function public.assert_same_organization(text, uuid, uuid) from public;
revoke all on function public.claim_approval_execution(uuid, uuid) from public, anon, authenticated;
revoke all on function public.finish_approval_execution(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_approval_execution(uuid, uuid) to service_role;
grant execute on function public.finish_approval_execution(uuid, uuid, text, jsonb) to service_role;

create or replace function public.enforce_organization_links()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  expected_organization_id uuid;
  actor_is_super_admin boolean;
  tool_semantics text;
  linked_objective_id uuid;
begin
  case tg_table_name
    when 'agent_versions' then
      expected_organization_id := public.lookup_organization_id('agents', new.agent_id);
      perform public.assert_same_organization('profiles', new.created_by, expected_organization_id);
    when 'agent_permissions' then
      expected_organization_id := public.lookup_organization_id('agents', new.agent_id);
    when 'agent_actions' then
      expected_organization_id := public.lookup_organization_id('agent_runs', new.agent_run_id);
    when 'plans' then
      expected_organization_id := public.lookup_organization_id('objectives', new.objective_id);
    when 'task_steps' then
      expected_organization_id := public.lookup_organization_id('tasks', new.task_id);
      perform public.assert_same_organization('tool_calls', new.tool_call_id, expected_organization_id);
    when 'task_dependencies' then
      expected_organization_id := public.lookup_organization_id('tasks', new.task_id);
      perform public.assert_same_organization('tasks', new.depends_on_task_id, expected_organization_id);
    when 'knowledge_chunks' then
      expected_organization_id := public.lookup_organization_id('knowledge_documents', new.document_id);
    when 'project_tasks' then
      expected_organization_id := public.lookup_organization_id('projects', new.project_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
    else
      expected_organization_id := new.organization_id;
  end case;

  if expected_organization_id is null then
    raise exception 'Owning organization could not be established' using errcode = '23514';
  end if;

  case tg_table_name
    when 'objectives' then
      perform public.assert_same_organization('projects', new.project_id, expected_organization_id);
      perform public.assert_same_organization('profiles', new.created_by, expected_organization_id);
    when 'tasks' then
      perform public.assert_same_organization('objectives', new.objective_id, expected_organization_id);
      perform public.assert_same_organization('plans', new.plan_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.parent_task_id, expected_organization_id);
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
    when 'agent_runs' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
    when 'tool_calls' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('agent_runs', new.agent_run_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
      perform public.assert_same_organization('approvals', new.approval_id, expected_organization_id);
      select td.execution_semantics into tool_semantics
      from public.tool_definitions td where td.slug = new.tool_slug;
      if tool_semantics = 'idempotent' and nullif(btrim(new.idempotency_key), '') is null then
        raise exception 'Idempotent tool calls require an idempotency key' using errcode = '23514';
      end if;
    when 'approvals' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
      perform public.assert_same_organization('profiles', new.approved_by, expected_organization_id);
      perform public.assert_same_organization('profiles', new.resolved_by, expected_organization_id);
      if new.execution_checkpoint is not null then
        select t.objective_id into linked_objective_id from public.tasks t where t.id = new.task_id;
        if linked_objective_id is null or linked_objective_id::text <> (new.execution_checkpoint ->> 'objectiveId') then
          raise exception 'Approval checkpoint objective must match its task' using errcode = '23514';
        end if;
      end if;
    when 'controller_reviews' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
    when 'escalations' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
      perform public.assert_same_organization('profiles', new.resolved_by, expected_organization_id);
      if new.raised_by <> 'controller' and not exists (
        select 1 from public.agents a where a.organization_id = expected_organization_id and a.slug = new.raised_by
      ) then
        raise exception 'Escalation agent must belong to the same organization' using errcode = '23514';
      end if;
    when 'collaboration_messages' then
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
      if new.from_agent_slug <> 'controller' and not exists (
        select 1 from public.agents a where a.organization_id = expected_organization_id and a.slug = new.from_agent_slug
      ) then
        raise exception 'Source agent must belong to the same organization' using errcode = '23514';
      end if;
      if new.to_agent_slug not in ('controller', 'broadcast') and not exists (
        select 1 from public.agents a where a.organization_id = expected_organization_id and a.slug = new.to_agent_slug
      ) then
        raise exception 'Target agent must belong to the same organization' using errcode = '23514';
      end if;
    when 'contacts' then
      perform public.assert_same_organization('companies', new.company_id, expected_organization_id);
    when 'leads' then
      perform public.assert_same_organization('companies', new.company_id, expected_organization_id);
      perform public.assert_same_organization('contacts', new.contact_id, expected_organization_id);
      perform public.assert_same_organization('projects', new.project_id, expected_organization_id);
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
    when 'activities' then
      perform public.assert_same_organization('leads', new.lead_id, expected_organization_id);
      perform public.assert_same_organization('contacts', new.contact_id, expected_organization_id);
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
    when 'deals' then
      perform public.assert_same_organization('leads', new.lead_id, expected_organization_id);
      perform public.assert_same_organization('companies', new.company_id, expected_organization_id);
    when 'api_credentials' then
      perform public.assert_same_organization('integrations', new.integration_id, expected_organization_id);
    when 'audit_logs' then
      perform public.assert_same_organization('agents', new.agent_id, expected_organization_id);
      perform public.assert_same_organization('tasks', new.task_id, expected_organization_id);
      perform public.assert_same_organization('approvals', new.approval_id, expected_organization_id);
      if new.actor_type = 'human' then
        if new.actor !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
          raise exception 'Human audit actors must be profile UUIDs' using errcode = '23514';
        end if;
        perform public.assert_same_organization('profiles', new.actor::uuid, expected_organization_id);
      end if;
    when 'super_admin_actions' then
      perform public.assert_same_organization('profiles', new.actor_id, expected_organization_id);
      select p.is_super_admin into actor_is_super_admin from public.profiles p where p.id = new.actor_id;
      if actor_is_super_admin is distinct from true then
        raise exception 'Super-admin action actor must be an authorized super administrator' using errcode = '23514';
      end if;
      case new.target_type
        when 'agent' then perform public.assert_same_organization('agents', new.target_id, expected_organization_id);
        when 'task' then perform public.assert_same_organization('tasks', new.target_id, expected_organization_id);
        when 'approval' then perform public.assert_same_organization('approvals', new.target_id, expected_organization_id);
        when 'escalation' then perform public.assert_same_organization('escalations', new.target_id, expected_organization_id);
        when 'organization' then
          if new.target_id is not null and new.target_id <> expected_organization_id then
            raise exception 'Organization target must match the action organization' using errcode = '23514';
          end if;
        when 'controller' then null;
      end case;
    when 'memories' then
      perform public.assert_same_organization('projects', new.project_id, expected_organization_id);
      perform public.assert_same_organization('profiles', new.user_id, expected_organization_id);
    when 'knowledge_documents' then
      perform public.assert_same_organization('projects', new.project_id, expected_organization_id);
      perform public.assert_same_organization('profiles', new.created_by, expected_organization_id);
    when 'notifications' then
      perform public.assert_same_organization('profiles', new.user_id, expected_organization_id);
    when 'ai_costs' then
      perform public.assert_same_organization('agent_runs', new.agent_run_id, expected_organization_id);
  end case;

  return new;
end;
$$;

revoke all on function public.enforce_organization_links() from public;

create or replace function public.prevent_organization_reassignment()
returns trigger language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.organization_id is distinct from old.organization_id then
    raise exception 'Organization ownership is immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.enforce_task_status_transition()
returns trigger language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
declare allowed boolean := false;
begin
  if tg_op = 'INSERT' then
    if new.status not in ('pending', 'queued') then
      raise exception 'Tasks must be created pending or queued' using errcode = '23514';
    end if;
  elsif old.status is distinct from new.status then
    allowed := case old.status
      when 'pending' then new.status in ('queued', 'running', 'waiting', 'approval_required', 'failed', 'cancelled')
      when 'queued' then new.status in ('running', 'waiting', 'approval_required', 'failed', 'cancelled')
      when 'running' then new.status in ('waiting', 'approval_required', 'completed', 'failed', 'cancelled')
      when 'waiting' then new.status in ('queued', 'running', 'approval_required', 'failed', 'cancelled')
      when 'approval_required' then new.status in ('running', 'waiting', 'failed', 'cancelled')
      else false
    end;
    if not allowed then
      raise exception 'Invalid task status transition: % to %', old.status, new.status using errcode = '23514';
    end if;
  end if;

  if new.status in ('completed', 'failed', 'cancelled') then
    new.completed_at := coalesce(new.completed_at, clock_timestamp());
  elsif new.completed_at is not null then
    raise exception 'Nonterminal tasks cannot have completed_at' using errcode = '23514';
  end if;
  if new.status in ('running', 'completed', 'failed', 'cancelled') then
    new.started_at := coalesce(new.started_at, clock_timestamp());
  end if;
  return new;
end;
$$;

create or replace function public.enforce_approval_status_transition()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare service_request boolean := coalesce((auth.jwt() ->> 'role') = 'service_role', false);
begin
  if tg_op = 'INSERT' and new.status <> 'pending' then
    raise exception 'Approvals must be created pending' using errcode = '23514';
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    if old.execution_checkpoint ->> 'executionStatus' in ('executing', 'completed', 'failed', 'rejected', 'expired') then
      raise exception 'A claimed or terminal approval checkpoint cannot be reopened or replayed' using errcode = '23514';
    end if;
    if new.status = 'approved' and old.execution_checkpoint ->> 'executionStatus' in ('rejected', 'expired') then
      raise exception 'Rejected or expired approval checkpoints cannot execute' using errcode = '23514';
    end if;
    if old.status = 'pending' then
      if new.status not in ('approved', 'rejected', 'expired', 'cancelled') then
        raise exception 'Invalid approval status transition: % to %', old.status, new.status using errcode = '23514';
      end if;
    elsif not (service_request and old.status in ('approved', 'rejected', 'expired', 'cancelled')
      and new.status in ('approved', 'rejected', 'expired', 'cancelled')) then
      raise exception 'Resolved approvals cannot be reopened or changed by ordinary callers' using errcode = '23514';
    end if;
  end if;

  case new.status
    when 'pending' then
      new.approved_by := null; new.approved_at := null; new.resolved_by := null; new.resolved_at := null;
    when 'approved' then
      new.resolved_by := coalesce(new.resolved_by, new.approved_by, auth.uid());
      if new.resolved_by is null then raise exception 'Approved decisions require a recorded actor' using errcode = '23514'; end if;
      new.resolved_at := coalesce(new.resolved_at, new.approved_at, clock_timestamp());
      new.approved_by := new.resolved_by; new.approved_at := new.resolved_at;
    when 'rejected' then
      new.resolved_by := coalesce(new.resolved_by, auth.uid());
      if new.resolved_by is null then raise exception 'Rejected decisions require a recorded actor' using errcode = '23514'; end if;
      new.resolved_at := coalesce(new.resolved_at, clock_timestamp());
      new.approved_by := null; new.approved_at := null;
    when 'expired' then
      if new.expires_at is null or new.expires_at > clock_timestamp() then
        raise exception 'Only expired approvals may transition to expired' using errcode = '23514';
      end if;
      new.resolved_at := coalesce(new.resolved_at, clock_timestamp());
      new.resolved_by := null; new.approved_by := null; new.approved_at := null;
    when 'cancelled' then
      new.resolved_at := coalesce(new.resolved_at, clock_timestamp());
      new.resolved_by := coalesce(new.resolved_by, auth.uid());
      new.approved_by := null; new.approved_at := null;
  end case;
  if new.execution_checkpoint is not null then
    new.execution_checkpoint := jsonb_set(new.execution_checkpoint, '{approvalId}', to_jsonb(new.id), true);
    if tg_op = 'INSERT' or old.status is distinct from new.status then
      new.execution_checkpoint := jsonb_set(new.execution_checkpoint, '{executionStatus}',
        to_jsonb(case new.status
          when 'pending' then 'awaiting_approval'
          when 'approved' then 'approved'
          when 'rejected' then 'rejected'
          when 'expired' then 'expired'
          when 'cancelled' then 'rejected'
        end), true);
    end if;
  end if;
  perform public.assert_same_organization('profiles', new.resolved_by, new.organization_id);
  return new;
end;
$$;

create or replace function public.enforce_escalation_status_transition()
returns trigger language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if tg_op = 'INSERT' and new.status <> 'open' then
    raise exception 'Escalations must be created open' using errcode = '23514';
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    if not ((old.status = 'open' and new.status in ('acknowledged', 'resolved'))
      or (old.status = 'acknowledged' and new.status = 'resolved')) then
      raise exception 'Invalid escalation status transition: % to %', old.status, new.status using errcode = '23514';
    end if;
  end if;
  if new.status = 'resolved' then
    new.resolved_by := coalesce(new.resolved_by, auth.uid());
    if new.resolved_by is null then raise exception 'Resolved escalations require a recorded actor' using errcode = '23514'; end if;
    new.resolved_at := coalesce(new.resolved_at, clock_timestamp());
    perform public.assert_same_organization('profiles', new.resolved_by, new.organization_id);
  elsif new.resolved_by is not null or new.resolved_at is not null then
    raise exception 'Unresolved escalations cannot have resolution metadata' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function public.enforce_execution_timestamps()
returns trigger language plpgsql
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if new.status in ('completed', 'failed', 'cancelled') then
    new.completed_at := coalesce(new.completed_at, clock_timestamp());
  elsif new.completed_at is not null then
    raise exception 'Nonterminal execution records cannot have completed_at' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Organization ownership cannot be reassigned after insert.
do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'agents', 'agent_runs', 'tool_calls', 'projects', 'objectives', 'tasks',
    'approvals', 'controller_reviews', 'escalations', 'collaboration_messages', 'super_admin_actions',
    'memories', 'knowledge_documents', 'companies', 'contacts', 'leads', 'activities', 'deals',
    'integrations', 'api_credentials', 'audit_logs', 'notifications', 'usage', 'ai_costs'
  ] loop
    execute format('create trigger trg_immutable_organization before update of organization_id on public.%I for each row execute function public.prevent_organization_reassignment()', t);
  end loop;
end $$;

-- Cross-table ownership checks cover both direct tenant rows and children
-- whose organization is inherited from their parent.
do $$
declare t text;
begin
  foreach t in array array[
    'agent_versions', 'agent_permissions', 'agent_runs', 'agent_actions', 'tool_calls',
    'objectives', 'plans', 'tasks', 'task_steps', 'task_dependencies', 'approvals',
    'controller_reviews', 'escalations', 'collaboration_messages', 'super_admin_actions',
    'memories', 'knowledge_documents', 'knowledge_chunks', 'contacts', 'leads', 'activities',
    'deals', 'project_tasks', 'api_credentials', 'audit_logs', 'notifications', 'ai_costs'
  ] loop
    execute format('create trigger trg_organization_links before insert or update on public.%I for each row execute function public.enforce_organization_links()', t);
  end loop;
end $$;

create trigger trg_task_status_transition before insert or update on public.tasks
  for each row execute function public.enforce_task_status_transition();
create trigger trg_approval_status_transition before insert or update on public.approvals
  for each row execute function public.enforce_approval_status_transition();
create trigger trg_escalation_status_transition before insert or update on public.escalations
  for each row execute function public.enforce_escalation_status_transition();
create trigger trg_agent_run_timestamps before insert or update on public.agent_runs
  for each row execute function public.enforce_execution_timestamps();
create trigger trg_tool_call_timestamps before insert or update on public.tool_calls
  for each row execute function public.enforce_execution_timestamps();

revoke all on function public.enforce_organization_links() from public;
revoke all on function public.prevent_organization_reassignment() from public;
revoke all on function public.enforce_task_status_transition() from public;
revoke all on function public.enforce_approval_status_transition() from public;
revoke all on function public.enforce_escalation_status_transition() from public;
revoke all on function public.enforce_execution_timestamps() from public;

-- ============================================================================
-- updated_at trigger (applied to every mutable table)
-- ============================================================================

create or replace function set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

do $$
declare t text;
begin
  for t in
    select table_name from information_schema.columns
    where column_name = 'updated_at' and table_schema = 'public'
  loop
    execute format(
      'create trigger trg_set_updated_at before update on %I
       for each row execute function set_updated_at();', t
    );
  end loop;
end $$;

-- ============================================================================
-- ROW-LEVEL SECURITY (enforced policies)
-- ============================================================================

-- Actual tenant policies for every public table created above.
create or replace function public.current_user_organization_id()
returns uuid language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select p.organization_id from public.profiles p
  where p.id = (select auth.uid()) limit 1
$$;

create or replace function public.current_user_org_role()
returns public.org_role language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select p.role from public.profiles p
  where p.id = (select auth.uid()) limit 1
$$;

create or replace function public.is_org_operator(target_organization_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.current_user_organization_id() = target_organization_id
     and public.current_user_org_role() in ('owner', 'administrator', 'operator', 'manager')
$$;

create or replace function public.is_org_admin(target_organization_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select public.current_user_organization_id() = target_organization_id
     and public.current_user_org_role() in ('owner', 'administrator')
$$;

create or replace function public.is_org_super_admin(target_organization_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, public, pg_temp
as $$
  select coalesce((select p.is_super_admin from public.profiles p
    where p.id = (select auth.uid()) and p.organization_id = target_organization_id limit 1), false)
$$;

revoke all on function public.current_user_organization_id() from public;
revoke all on function public.current_user_org_role() from public;
revoke all on function public.is_org_operator(uuid) from public;
revoke all on function public.is_org_admin(uuid) from public;
revoke all on function public.is_org_super_admin(uuid) from public;
grant execute on function public.current_user_organization_id() to authenticated;
grant execute on function public.current_user_org_role() to authenticated;
grant execute on function public.is_org_operator(uuid) to authenticated;
grant execute on function public.is_org_admin(uuid) to authenticated;
grant execute on function public.is_org_super_admin(uuid) to authenticated;

-- Ensure every public table is protected, including system and child tables.
do $$
declare t text;
begin
  foreach t in array array[
    'organizations', 'profiles', 'agents', 'agent_versions', 'agent_permissions',
    'agent_runs', 'agent_actions', 'tool_definitions', 'tool_calls', 'projects',
    'objectives', 'plans', 'tasks', 'task_steps', 'task_dependencies', 'approvals',
    'controller_reviews', 'escalations', 'collaboration_messages', 'super_admin_actions',
    'memories', 'knowledge_documents', 'knowledge_chunks', 'companies', 'contacts',
    'leads', 'activities', 'deals', 'project_tasks', 'integrations', 'api_credentials',
    'audit_logs', 'notifications', 'usage', 'ai_costs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Organization data managed by ordinary operators. Read access is scoped
-- to membership; mutations are role-gated, and deletes are admin-only.
do $$
declare t text;
begin
  foreach t in array array[
    'objectives', 'tasks', 'companies', 'contacts', 'leads', 'activities',
    'deals', 'projects', 'memories', 'knowledge_documents', 'collaboration_messages'
  ] loop
    execute format('create policy %I on public.%I for select to authenticated using (organization_id = (select public.current_user_organization_id()))', 'tenant_' || t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_org_operator(organization_id))', 'tenant_' || t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_org_operator(organization_id)) with check (public.is_org_operator(organization_id))', 'tenant_' || t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.is_org_admin(organization_id))', 'tenant_' || t || '_delete', t);
  end loop;
end $$;

-- Organization/profile access. No client policy can change membership or
-- super-admin authority. Self-service profile edits are column-limited.
create policy organizations_member_select on public.organizations for select to authenticated
  using (id = (select public.current_user_organization_id()));
create policy profiles_self_select on public.profiles for select to authenticated
  using (id = (select auth.uid()));
create policy profiles_self_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke insert, update, delete on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, avatar_url) on public.profiles to authenticated;

-- Agent definitions and integrations are organization-readable but only
-- organization administrators can modify configuration.
create policy agents_member_select on public.agents for select to authenticated
  using (organization_id = (select public.current_user_organization_id()));
create policy agents_admin_insert on public.agents for insert to authenticated with check (public.is_org_admin(organization_id));
create policy agents_admin_update on public.agents for update to authenticated using (public.is_org_admin(organization_id)) with check (public.is_org_admin(organization_id));
create policy agents_admin_delete on public.agents for delete to authenticated using (public.is_org_admin(organization_id));
create policy integrations_member_select on public.integrations for select to authenticated
  using (organization_id = (select public.current_user_organization_id()));
create policy integrations_admin_insert on public.integrations for insert to authenticated with check (public.is_org_admin(organization_id));
create policy integrations_admin_update on public.integrations for update to authenticated using (public.is_org_admin(organization_id)) with check (public.is_org_admin(organization_id));
create policy integrations_admin_delete on public.integrations for delete to authenticated using (public.is_org_admin(organization_id));

-- Approval decisions require a pending, same-organization record and bind
-- the human decision to the authenticated user.
create policy approvals_member_select on public.approvals for select to authenticated
  using (organization_id = (select public.current_user_organization_id()));
create policy approvals_operator_insert on public.approvals for insert to authenticated
  with check (public.is_org_operator(organization_id) and status = 'pending');
create policy approvals_operator_resolve on public.approvals for update to authenticated
  using (public.is_org_operator(organization_id) and status = 'pending')
  with check (public.is_org_operator(organization_id) and status in ('approved', 'rejected', 'cancelled')
    and ((status = 'approved' and approved_by = (select auth.uid()) and resolved_by = (select auth.uid()))
      or (status = 'rejected' and approved_by is null and resolved_by = (select auth.uid()))
      or (status = 'cancelled' and (resolved_by is null or resolved_by = (select auth.uid())))));

-- Child rows derive their tenant through the parent record.
create policy agent_versions_parent_select on public.agent_versions for select to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and a.organization_id = (select public.current_user_organization_id())));
create policy agent_versions_parent_insert on public.agent_versions for insert to authenticated
  with check (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)) and (created_by is null or created_by = (select auth.uid())));
create policy agent_versions_parent_update on public.agent_versions for update to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)))
  with check (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)));
create policy agent_versions_parent_delete on public.agent_versions for delete to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)));

create policy agent_permissions_parent_select on public.agent_permissions for select to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and a.organization_id = (select public.current_user_organization_id())));
create policy agent_permissions_parent_insert on public.agent_permissions for insert to authenticated
  with check (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)));
create policy agent_permissions_parent_update on public.agent_permissions for update to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)))
  with check (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)));
create policy agent_permissions_parent_delete on public.agent_permissions for delete to authenticated
  using (exists (select 1 from public.agents a where a.id = agent_id and public.is_org_admin(a.organization_id)));

create policy agent_actions_parent_select on public.agent_actions for select to authenticated
  using (exists (select 1 from public.agent_runs r where r.id = agent_run_id and r.organization_id = (select public.current_user_organization_id())));
create policy plans_parent_select on public.plans for select to authenticated
  using (exists (select 1 from public.objectives o where o.id = objective_id and o.organization_id = (select public.current_user_organization_id())));
create policy plans_parent_insert on public.plans for insert to authenticated
  with check (exists (select 1 from public.objectives o where o.id = objective_id and public.is_org_operator(o.organization_id)));
create policy plans_parent_update on public.plans for update to authenticated
  using (exists (select 1 from public.objectives o where o.id = objective_id and public.is_org_operator(o.organization_id)))
  with check (exists (select 1 from public.objectives o where o.id = objective_id and public.is_org_operator(o.organization_id)));
create policy plans_parent_delete on public.plans for delete to authenticated
  using (exists (select 1 from public.objectives o where o.id = objective_id and public.is_org_admin(o.organization_id)));

create policy task_steps_parent_select on public.task_steps for select to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id and t.organization_id = (select public.current_user_organization_id())));
create policy task_steps_parent_insert on public.task_steps for insert to authenticated
  with check (exists (select 1 from public.tasks t where t.id = task_id and public.is_org_operator(t.organization_id)));
create policy task_steps_parent_update on public.task_steps for update to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id and public.is_org_operator(t.organization_id)))
  with check (exists (select 1 from public.tasks t where t.id = task_id and public.is_org_operator(t.organization_id)));
create policy task_steps_parent_delete on public.task_steps for delete to authenticated
  using (exists (select 1 from public.tasks t where t.id = task_id and public.is_org_admin(t.organization_id)));

create policy task_dependencies_parent_select on public.task_dependencies for select to authenticated
  using (exists (select 1 from public.tasks a join public.tasks b on b.id = depends_on_task_id
    where a.id = task_id and a.organization_id = b.organization_id and a.organization_id = (select public.current_user_organization_id())));
create policy task_dependencies_parent_insert on public.task_dependencies for insert to authenticated
  with check (exists (select 1 from public.tasks a join public.tasks b on b.id = depends_on_task_id
    where a.id = task_id and a.organization_id = b.organization_id and public.is_org_operator(a.organization_id)));
create policy task_dependencies_parent_delete on public.task_dependencies for delete to authenticated
  using (exists (select 1 from public.tasks a join public.tasks b on b.id = depends_on_task_id
    where a.id = task_id and a.organization_id = b.organization_id and public.is_org_admin(a.organization_id)));

create policy knowledge_chunks_parent_select on public.knowledge_chunks for select to authenticated
  using (exists (select 1 from public.knowledge_documents d where d.id = document_id and d.organization_id = (select public.current_user_organization_id())));
create policy knowledge_chunks_parent_insert on public.knowledge_chunks for insert to authenticated
  with check (exists (select 1 from public.knowledge_documents d where d.id = document_id and public.is_org_operator(d.organization_id)));
create policy knowledge_chunks_parent_delete on public.knowledge_chunks for delete to authenticated
  using (exists (select 1 from public.knowledge_documents d where d.id = document_id and public.is_org_admin(d.organization_id)));

create policy project_tasks_parent_select on public.project_tasks for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.organization_id = (select public.current_user_organization_id()))
    and (task_id is null or exists (select 1 from public.tasks t where t.id = task_id and t.organization_id = (select public.current_user_organization_id()))));
create policy project_tasks_parent_insert on public.project_tasks for insert to authenticated
  with check (exists (select 1 from public.projects p where p.id = project_id and public.is_org_operator(p.organization_id))
    and (task_id is null or exists (select 1 from public.tasks t join public.projects p on p.id = project_id
      where t.id = task_id and t.organization_id = p.organization_id and public.is_org_operator(p.organization_id))));
create policy project_tasks_parent_delete on public.project_tasks for delete to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and public.is_org_admin(p.organization_id)));

-- System records are read-only to clients. Service-role code bypasses RLS.
create policy tool_definitions_authenticated_read on public.tool_definitions for select to authenticated using (true);
create policy agent_runs_member_select on public.agent_runs for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy tool_calls_member_select on public.tool_calls for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy controller_reviews_member_select on public.controller_reviews for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy audit_logs_member_select on public.audit_logs for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy usage_member_select on public.usage for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy ai_costs_member_select on public.ai_costs for select to authenticated using (organization_id = (select public.current_user_organization_id()));
create policy escalations_super_admin_select on public.escalations for select to authenticated
  using (organization_id = (select public.current_user_organization_id()) and public.is_org_super_admin(organization_id));
create policy super_admin_actions_super_admin_select on public.super_admin_actions for select to authenticated
  using (organization_id = (select public.current_user_organization_id()) and public.is_org_super_admin(organization_id));
create policy notifications_owner_select on public.notifications for select to authenticated
  using (organization_id = (select public.current_user_organization_id()) and user_id = (select auth.uid()));
create policy notifications_owner_update on public.notifications for update to authenticated
  using (organization_id = (select public.current_user_organization_id()) and user_id = (select auth.uid()))
  with check (organization_id = (select public.current_user_organization_id()) and user_id = (select auth.uid()));
-- api_credentials intentionally has no client policy.
