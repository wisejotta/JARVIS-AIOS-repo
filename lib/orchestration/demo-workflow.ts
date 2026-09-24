// ============================================================================
// Demo Workflow — "Safe Portal Lead Campaign"
// ============================================================================
// Runnable, self-contained wiring of every module built so far. This is the
// executable version of spec §32's demo workflow: it proves COMMAND -> PLAN
// -> DELEGATE -> EXECUTE -> APPROVE -> VERIFY -> REMEMBER -> REPORT end to
// end in demo mode, no real credentials required.
//
// Run with: ts-node lib/orchestration/demo-workflow.ts
// (or import runDemo() from application code / a test)
// ============================================================================

import type { Objective } from '../types';
import { InMemoryToolRegistry } from '../tools/registry';
import { DEMO_TOOLS } from '../tools/demo-tools';
import { InMemoryApprovalStore, ApprovalEngine } from '../approvals/engine';
import { InMemoryAuditSink, AuditLogger } from '../audit/logger';
import { buildAgentDefinitions, buildAgentRuntimes } from '../agents/demo-agents';
import { Commander, InMemoryTaskStore } from './commander';

const ORG_ID = 'org-demo';

export async function runDemo() {
  // ---- Wire shared infrastructure -----------------------------------------
  const registry = new InMemoryToolRegistry();
  DEMO_TOOLS.forEach((t) => registry.register(t));

  const approvalStore = new InMemoryApprovalStore();
  const approvalEngine = new ApprovalEngine(approvalStore);

  const auditSink = new InMemoryAuditSink();
  const audit = new AuditLogger(auditSink, ORG_ID);

  const orgAutonomy = 'supervised' as const;

  // ---- Define agents (spec §3) + runtimes, each with its own tool plan ----
  // In a real system the tool plan comes from the model reasoning over the
  // instruction; here it's fixed so the demo is deterministic.
  const agents = buildAgentDefinitions(ORG_ID);
  const runtimes = buildAgentRuntimes({
    agents,
    registry,
    approvalEngine,
    audit,
    orgAutonomy,
    toolPlans: {
      research: [{ slug: 'searchWeb', input: { query: 'private security companies Angola' } }],
      business: [{ slug: 'createLead', input: { companyName: 'Example Security Ltda' } }],
      // sendEmail is HIGH risk -> under 'supervised' autonomy this will
      // correctly route to approval_required instead of auto-sending.
      communications: [
        { slug: 'sendEmail', input: { to: 'prospect@example.com', subject: 'Safe Portal — quick intro' } },
      ],
    },
  });

  const taskStore = new InMemoryTaskStore();
  const commander = new Commander({
    organizationId: ORG_ID,
    orgAutonomy,
    agents,
    runtimes,
    taskStore,
    audit,
    registry,
    approvalEngine,
  });

  // ---- COMMAND: the human gives JARVIS an objective ------------------------
  const objective: Objective = {
    id: 'obj-safe-portal',
    organizationId: ORG_ID,
    title: 'Find potential Safe Portal clients in Angola and prepare outreach',
    rawCommand:
      'Find potential security companies in Angola that could use Safe Portal, qualify them, prepare outreach.',
    status: 'pending',
    actualCostUsd: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const report = await commander.runObjective(objective);

  // ---- REPORT ---------------------------------------------------------------
  console.log('\n=== JARVIS DEMO REPORT ===');
  console.log(report.summary);
  console.log('\nTasks:');
  for (const t of report.tasks) {
    console.log(`  [${t.status.padEnd(18)}] ${t.title}`);
  }

  const pendingApprovals = await approvalEngine.listPending(ORG_ID);
  if (pendingApprovals.length) {
    console.log('\nPending approvals:');
    for (const a of pendingApprovals) {
      console.log(`  - ${a.action} (risk: ${a.risk})`);
    }
  }

  console.log('\nAudit trail:');
  for (const entry of await audit.recent()) {
    console.log(`  ${entry.createdAt}  ${entry.actorType.padEnd(6)}  ${entry.action}`);
  }

  return { report, pendingApprovals, auditLog: await audit.recent() };
}

// Allow running this file directly: `ts-node demo-workflow.ts`
if (require.main === module) {
  runDemo().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
