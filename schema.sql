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
--   - Row-Level Security is enabled on every tenant-scoped table. Policies
--     are sketched at the bottom — flesh out per-role rules before launch.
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
  task_id           uuid references tasks(id) on delete set null,
  status            task_status not null default 'running',
  input             jsonb,
  output            jsonb,
  model_used        text,
  input_tokens      int,
  output_tokens     int,
  cost_usd          numeric(12,6),
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  error             text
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
  task_id           uuid references tasks(id) on delete set null,
  tool_slug         text not null references tool_definitions(slug),
  risk              risk_level not null,
  approval_id       uuid references approvals(id) on delete set null,
  input             jsonb,
  output            jsonb,
  status            task_status not null default 'pending',
  is_simulated      boolean not null default false,   -- demo mode marker
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  error             text
);
create index idx_tool_calls_org on tool_calls(organization_id);
create index idx_tool_calls_agent on tool_calls(agent_id);

-- ============================================================================
-- OBJECTIVES / PLANS / TASKS
-- ============================================================================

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

create table plans (
  id                uuid primary key default gen_random_uuid(),
  objective_id      uuid not null references objectives(id) on delete cascade,
  version           int not null default 1,
  summary           text,
  agent_slugs       text[] not null default '{}',
  created_at        timestamptz not null default now()
);

create table tasks (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations(id) on delete cascade,
  objective_id      uuid references objectives(id) on delete cascade,
  plan_id           uuid references plans(id) on delete set null,
  parent_task_id    uuid references tasks(id) on delete cascade,
  agent_id          uuid references agents(id) on delete set null,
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
  updated_at        timestamptz not null default now()
);
create index idx_tasks_org on tasks(organization_id);
create index idx_tasks_objective on tasks(objective_id);
create index idx_tasks_parent on tasks(parent_task_id);

create table task_steps (
  id                uuid primary key default gen_random_uuid(),
  task_id           uuid not null references tasks(id) on delete cascade,
  sequence          int not null,
  description       text not null,
  status            task_status not null default 'pending',
  tool_call_id      uuid references tool_calls(id) on delete set null,
  created_at        timestamptz not null default now()
);

-- DAG edges: task_id depends on depends_on_task_id
create table task_dependencies (
  task_id           uuid not null references tasks(id) on delete cascade,
  depends_on_task_id uuid not null references tasks(id) on delete cascade,
  primary key (task_id, depends_on_task_id),
  check (task_id <> depends_on_task_id)
);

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
  created_at        timestamptz not null default now()
);
create index idx_approvals_org on approvals(organization_id);
create index idx_approvals_status on approvals(status);

-- add the FK from tool_calls now that approvals exists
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
  created_at        timestamptz not null default now()
);
create index idx_escalations_org on escalations(organization_id);
create index idx_escalations_status on escalations(status);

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
  reason            text,
  created_at        timestamptz not null default now()
);
create index idx_super_admin_actions_org on super_admin_actions(organization_id);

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

-- ============================================================================
-- PROJECTS
-- ============================================================================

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

create table project_tasks (
  id                uuid primary key default gen_random_uuid(),
  project_id        uuid not null references projects(id) on delete cascade,
  task_id           uuid references tasks(id) on delete cascade,
  title             text not null,
  status            task_status not null default 'pending',
  created_at        timestamptz not null default now()
);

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
  created_at        timestamptz not null default now()
);
create index idx_audit_logs_org on audit_logs(organization_id);
create index idx_audit_logs_created on audit_logs(created_at desc);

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
-- ROW-LEVEL SECURITY (sketch — extend per role before production)
-- ============================================================================

alter table organizations enable row level security;
alter table profiles enable row level security;
alter table agents enable row level security;
alter table tasks enable row level security;
alter table approvals enable row level security;
alter table companies enable row level security;
alter table contacts enable row level security;
alter table leads enable row level security;
alter table projects enable row level security;
alter table integrations enable row level security;
alter table api_credentials enable row level security;
alter table audit_logs enable row level security;
alter table escalations enable row level security;
alter table collaboration_messages enable row level security;
alter table super_admin_actions enable row level security;
alter table controller_reviews enable row level security;

-- super_admin_actions should have NO policy granting ordinary authenticated
-- write access — only the service role (or a policy checking
-- profiles.is_super_admin = true) may insert into it.

-- Example tenant-isolation policy pattern (repeat per table, adjust per role):
-- create policy tenant_isolation on tasks
--   for all
--   using (organization_id = (select organization_id from profiles where id = auth.uid()))
--   with check (organization_id = (select organization_id from profiles where id = auth.uid()));

-- api_credentials should have NO policy granting anon/authenticated access;
-- only the service role (bypasses RLS) may read/write it.
