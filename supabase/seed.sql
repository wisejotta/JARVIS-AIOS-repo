-- ============================================================================
-- JARVIS — Demo Seed Data (spec §53)
-- ============================================================================
-- Run against a fresh schema (after schema.sql) to make the dashboard look
-- alive on first launch. Everything here is fictional. Safe to re-run: it
-- deletes its own fixed-UUID rows first, so re-seeding doesn't duplicate.
--
--   psql "$DATABASE_URL" -f schema.sql
--   psql "$DATABASE_URL" -f supabase/seed.sql
-- ============================================================================

begin;

-- Fixed org id so this file is idempotent and easy to reference from the app
-- (set NEXT_PUBLIC_DEMO_ORG_ID to this value when pointing the UI at seed data).
do $$
declare
  v_org_id  uuid := '00000000-0000-0000-0000-000000000001';
  v_obj_id  uuid;
  v_plan_id uuid;
begin

  -- Clean slate for this org (idempotent re-seed)
  delete from audit_logs where organization_id = v_org_id;
  delete from tool_calls where organization_id = v_org_id;
  delete from approvals where organization_id = v_org_id;
  delete from activities where organization_id = v_org_id;
  delete from deals where organization_id = v_org_id;
  delete from leads where organization_id = v_org_id;
  delete from contacts where organization_id = v_org_id;
  delete from companies where organization_id = v_org_id;
  delete from task_dependencies where task_id in (select id from tasks where organization_id = v_org_id);
  delete from task_steps where task_id in (select id from tasks where organization_id = v_org_id);
  delete from tasks where organization_id = v_org_id;
  delete from plans where objective_id in (select id from objectives where organization_id = v_org_id);
  delete from objectives where organization_id = v_org_id;
  delete from project_tasks where project_id in (select id from projects where organization_id = v_org_id);
  delete from projects where organization_id = v_org_id;
  delete from api_credentials where organization_id = v_org_id;
  delete from integrations where organization_id = v_org_id;
  delete from agent_actions where agent_run_id in (select id from agent_runs where organization_id = v_org_id);
  delete from agent_runs where organization_id = v_org_id;
  delete from agent_permissions where agent_id in (select id from agents where organization_id = v_org_id);
  delete from agent_versions where agent_id in (select id from agents where organization_id = v_org_id);
  delete from agents where organization_id = v_org_id;
  delete from organizations where id = v_org_id;

  -- ---- Organization ---------------------------------------------------------
  insert into organizations (id, name, slug, autonomy_level, daily_budget_usd, monthly_budget_usd)
  values (v_org_id, 'Demo Organization', 'demo-org', 'supervised', 25.00, 500.00);

  -- ---- Agents (6) -------------------------------------------------------------
  insert into agents (organization_id, slug, name, purpose, status, capabilities, allowed_tools)
  values
    (v_org_id, 'commander', 'Commander', 'Strategic planning and orchestration.', 'online',
      array['planning', 'delegation', 'reporting'], array[]::text[]),
    (v_org_id, 'research', 'Research Agent', 'Research, discovery, verification and analysis.', 'online',
      array['web research', 'document analysis', 'lead research', 'competitive intelligence'],
      array['searchWeb', 'queryCRM']),
    (v_org_id, 'business', 'Business Agent', 'CRM, leads, sales and qualification.', 'online',
      array['lead qualification', 'crm management'], array['queryCRM', 'createLead']),
    (v_org_id, 'communications', 'Communications Agent', 'Email, WhatsApp, follow-ups and scheduling.', 'online',
      array['outreach', 'scheduling'], array['sendEmail', 'sendWhatsApp', 'scheduleMeeting']),
    (v_org_id, 'engineering', 'Engineering Agent', 'Software development, GitHub, testing and deployments.', 'online',
      array['coding', 'code review', 'deployment'], array['createGitHubIssue', 'deployProduction']),
    (v_org_id, 'creative', 'Creative Agent', 'Design, branding, content and marketing assets.', 'offline',
      array['content generation', 'design'], array['searchWeb']);

  -- ---- Projects (4) ------------------------------------------------------------
  insert into projects (organization_id, name, description, type, status)
  values
    (v_org_id, 'Safe Portal', 'Security industry SaaS platform.', 'software', 'active'),
    (v_org_id, 'GoodMove', 'Logistics coordination product.', 'software', 'active'),
    (v_org_id, 'Infinite Care', 'Care-sector management platform.', 'software', 'active'),
    (v_org_id, 'JARVIS', 'This system — the AI operating system itself.', 'internal', 'active');

  -- ---- Integrations (10) ---------------------------------------------------------
  insert into integrations (organization_id, provider, category, status)
  values
    (v_org_id, 'openai', 'ai', 'not_connected'),
    (v_org_id, 'anthropic', 'ai', 'connected'),
    (v_org_id, 'github', 'development', 'connected'),
    (v_org_id, 'vercel', 'development', 'connected'),
    (v_org_id, 'supabase', 'development', 'connected'),
    (v_org_id, 'notion', 'productivity', 'not_connected'),
    (v_org_id, 'microsoft_graph', 'productivity', 'not_connected'),
    (v_org_id, 'email', 'communications', 'connected'),
    (v_org_id, 'whatsapp', 'communications', 'not_connected'),
    (v_org_id, 'luno', 'crypto', 'not_connected');

  -- ---- Companies (20) + Contacts (20) -------------------------------------------
  insert into companies (organization_id, name, industry, country, website, size, source, status)
  select
    v_org_id,
    'Prospect Security Co ' || i,
    'Private Security',
    (array['Angola','South Africa','Namibia','Mozambique','Zambia'])[1 + (i % 5)],
    'https://example.com/company-' || i,
    (array['1-10','11-50','51-200','201-500'])[1 + (i % 4)],
    'Research Agent — web search',
    (array['new','researching','qualified'])[1 + (i % 3)]
  from generate_series(1, 20) as i;

  insert into contacts (organization_id, company_id, name, role, email, comm_status)
  select
    v_org_id,
    c.id,
    'Contact ' || row_number() over (order by c.id),
    (array['Operations Manager','Head of Security','CEO','Procurement Lead'])[1 + (row_number() over (order by c.id) % 4)],
    'contact' || row_number() over (order by c.id) || '@example.com',
    'not_contacted'
  from companies c
  where c.organization_id = v_org_id;

  -- ---- Leads (30) ------------------------------------------------------------------
  insert into leads (organization_id, company_id, contact_id, project_id, source, status, score, next_action)
  select
    v_org_id,
    c.id,
    ct.id,
    (select id from projects where organization_id = v_org_id and name = 'Safe Portal'),
    'Research Agent',
    (array['new','researching','qualified','contacted','engaged','meeting_scheduled']::lead_status[])[1 + (n % 6)],
    40 + (n % 60),
    (array['Send intro email','Schedule call','Await reply','Qualify further'])[1 + (n % 4)]
  from (
    select c.id as company_id, ct.id as contact_id, row_number() over () as n
    from companies c
    join contacts ct on ct.company_id = c.id
    where c.organization_id = v_org_id
    limit 30
  ) x
  join companies c on c.id = x.company_id
  join contacts ct on ct.id = x.contact_id;

  -- ---- Objective + Plan + Tasks (15) --------------------------------------------
  insert into objectives (organization_id, project_id, title, raw_command, status, estimated_cost_usd, actual_cost_usd)
  select v_org_id,
         (select id from projects where organization_id = v_org_id and name = 'Safe Portal'),
         'Safe Portal Lead Campaign — Angola',
         'Find potential Safe Portal clients in Angola, prepare outreach and schedule interested prospects.',
         'running', 4.50, 2.18
  returning id into v_obj_id;

  insert into plans (objective_id, version, summary, agent_slugs)
  values (v_obj_id, 1, 'Research -> qualify -> outreach -> schedule', array['research','business','communications'])
  returning id into v_plan_id;

  insert into tasks (organization_id, objective_id, plan_id, agent_id, title, status, priority, progress)
  select
    v_org_id, v_obj_id, v_plan_id,
    (select id from agents where organization_id = v_org_id and slug = t.agent_slug),
    t.title, t.status::task_status, t.priority, t.progress
  from (values
    ('research', 'Define target market', 'completed', 1, 100),
    ('research', 'Research security companies in Angola', 'completed', 2, 100),
    ('research', 'Verify company details', 'completed', 3, 100),
    ('research', 'Research decision makers', 'running', 4, 65),
    ('business', 'Qualify leads', 'running', 5, 40),
    ('business', 'Store qualified leads in CRM', 'pending', 6, 0),
    ('communications', 'Draft personalized outreach', 'pending', 7, 0),
    ('communications', 'Send outreach (pending approval)', 'approval_required', 8, 0),
    ('communications', 'Monitor replies', 'pending', 9, 0),
    ('communications', 'Schedule meetings with interested prospects', 'pending', 10, 0),
    ('engineering', 'Fix CRM duplicate-detection bug', 'completed', 1, 100),
    ('engineering', 'Add lead scoring endpoint', 'running', 2, 30),
    ('creative', 'Draft LinkedIn campaign creative', 'pending', 1, 0),
    ('research', 'Competitive intelligence — regional competitors', 'completed', 1, 100),
    ('commander', 'Weekly priorities briefing', 'completed', 1, 100)
  ) as t(agent_slug, title, status, priority, progress);

  -- ---- Approvals (5) ------------------------------------------------------------
  insert into approvals (organization_id, action, agent_id, task_id, tool_slug, risk, proposed_input, expected_effect, status)
  select
    v_org_id,
    'Communications Agent wants to send 12 personalized emails',
    (select id from agents where organization_id = v_org_id and slug = 'communications'),
    (select id from tasks where organization_id = v_org_id and title = 'Send outreach (pending approval)'),
    'sendEmail', 'high',
    jsonb_build_object('recipientCount', 12, 'campaign', 'Safe Portal Angola'),
    'Sends 12 outreach emails to qualified Safe Portal prospects.',
    'pending'
  union all
  select
    v_org_id, 'Engineering Agent wants to deploy lead-scoring endpoint to production',
    (select id from agents where organization_id = v_org_id and slug = 'engineering'),
    (select id from tasks where organization_id = v_org_id and title = 'Add lead scoring endpoint'),
    'deployProduction', 'critical',
    jsonb_build_object('environment', 'production', 'branch', 'feature/lead-scoring'),
    'Deploys the new lead scoring endpoint to production.',
    'pending'
  union all
  select
    v_org_id, 'Communications Agent wants to schedule a call with a prospect',
    (select id from agents where organization_id = v_org_id and slug = 'communications'),
    null, 'scheduleMeeting', 'high',
    jsonb_build_object('attendee', 'prospect@example.com'),
    'Creates a calendar invite with an external prospect.',
    'approved'
  union all
  select
    v_org_id, 'Business Agent wants to create a lead record',
    (select id from agents where organization_id = v_org_id and slug = 'business'),
    null, 'createLead', 'medium',
    jsonb_build_object('companyName', 'Prospect Security Co 4'),
    'Creates a new lead in the CRM.',
    'approved'
  union all
  select
    v_org_id, 'Communications Agent wants to send a WhatsApp follow-up',
    (select id from agents where organization_id = v_org_id and slug = 'communications'),
    null, 'sendWhatsApp', 'high',
    jsonb_build_object('recipientCount', 1),
    'Sends a WhatsApp follow-up to an engaged lead.',
    'rejected';

  -- ---- Activities (50) --------------------------------------------------------------
  insert into activities (organization_id, lead_id, type, agent_id, summary, occurred_at)
  select
    v_org_id,
    l.id,
    (array['email','whatsapp','call','meeting','note','task']::activity_type[])[1 + (n % 6)],
    (select id from agents where organization_id = v_org_id
       order by random() limit 1),
    'Simulated activity #' || n || ' on lead',
    now() - (n || ' minutes')::interval
  from generate_series(1, 50) as n
  join lateral (
    select id from leads where organization_id = v_org_id order by random() limit 1
  ) l on true;

end $$;

commit;
