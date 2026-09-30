// ============================================================================
// Capability Classifier Verification
// ============================================================================
// Two things this proves: (1) classifyCapabilities matches the intended
// capability for a battery of realistic instructions, one capability at a
// time, without cross-matching an unrelated pattern in the same taxonomy;
// (2) it stays conservative on genuinely ambiguous/unrelated text (returns
// [], not a guess). Also asserts every id the classifier can emit actually
// exists in CAPABILITY_DEFINITIONS, so the classifier and the seed
// taxonomy can't silently drift apart.
// ============================================================================

import { classifyCapabilities } from '../lib/capabilities/classifier';
import { CAPABILITY_DEFINITIONS } from '../lib/capabilities/seed';

export interface CheckResult {
  label: string;
  passed: boolean;
  detail?: string;
}

let passCount = 0;
let failCount = 0;
let results: CheckResult[] = [];

function check(label: string, condition: boolean, detail?: string): void {
  results.push({ label, passed: condition, detail });
  if (condition) {
    passCount += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failCount += 1;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function sameSet(actual: string[], expected: string[]): boolean {
  if (actual.length !== expected.length) return false;
  return expected.every((id) => actual.includes(id));
}

export async function main(): Promise<{ passCount: number; failCount: number; results: CheckResult[] }> {
  passCount = 0;
  failCount = 0;
  results = [];
  console.log('=== Capability Classifier Verification ===\n');

  // ---- 1. One clear positive case per real capability, no cross-matches ---------
  const positiveCases: [string, string][] = [
    ['Please deploy the app to production', 'engineering.deploy'],
    ['Send an email to the customer about the invoice', 'communications.email.send'],
    ['Research the latest competitor pricing', 'research.web_search'],
    ['Schedule a meeting with the design team for Thursday', 'communications.meeting.schedule'],
    ['Delete the old build folder', 'engineering.workspace.delete'],
    ['List the files in the src directory', 'engineering.workspace.read'],
    ['Create a new file called notes.txt', 'engineering.workspace.write'],
    ['File a GitHub issue about the login bug', 'engineering.issue.create'],
    ['Add a new lead for Acme Corp', 'crm.lead.create'],
    ['Send a WhatsApp message to the on-call engineer', 'communications.messaging.send'],
  ];
  for (const [instruction, expectedId] of positiveCases) {
    const result = classifyCapabilities(instruction);
    check(`"${instruction}" -> exactly [${expectedId}]`, sameSet(result, [expectedId]), `got [${result.join(', ')}]`);
  }

  // ---- 2. Ambiguous / unrelated text -> conservative empty result ----------------
  const negativeCases = ["What's the weather like today?", 'Summarize this document', 'Tell me a joke', 'How does photosynthesis work?'];
  for (const instruction of negativeCases) {
    const result = classifyCapabilities(instruction);
    check(`"${instruction}" -> no capability inferred (conservative default)`, result.length === 0, `got [${result.join(', ')}]`);
  }

  // ---- 3. Empty instruction -> empty result, no crash ----------------------------
  check('Empty instruction -> []', classifyCapabilities('').length === 0);
  check('Whitespace-only instruction -> []', classifyCapabilities('   ').length === 0);

  // ---- 4. Multi-capability instruction -> both matched, in stable order ---------
  const multi = classifyCapabilities('Research the client and then send them an email');
  check(
    'A compound instruction correctly yields multiple capabilities',
    sameSet(multi, ['research.web_search', 'communications.email.send']),
    `got [${multi.join(', ')}]`
  );

  // ---- 5. Drift check: every id the classifier can emit is real ------------------
  const definitionIds = new Set(CAPABILITY_DEFINITIONS.map((d) => d.id));
  const allClassifierIds = new Set(positiveCases.map(([, id]) => id).concat(multi));
  const unknownIds = [...allClassifierIds].filter((id) => !definitionIds.has(id));
  check(
    'Every capability id used in this test battery exists in CAPABILITY_DEFINITIONS (classifier and seed taxonomy have not drifted apart)',
    unknownIds.length === 0,
    `unknown ids: ${unknownIds.join(', ')}`
  );

  // ---- Summary ------------------------------------------------------------------
  console.log(`\n=== ${passCount} passed, ${failCount} failed ===`);
  return { passCount, failCount, results };
}

// Run directly (`ts-node scripts/verify-X.ts`, or the matching `npm run
// verify:*` script): behaves EXACTLY as before this refactor -- same
// console output, same process exit code. Imported from a test file
// instead (see tests/*.test.ts): main() just returns the outcome, so it
// never calls process.exit and can be awaited inside `beforeAll`.
if (require.main === module) {
  main()
    .then(({ failCount }) => process.exit(failCount > 0 ? 1 : 0))
    .catch((err) => {
      console.error('Verification script crashed:', err);
      process.exit(1);
    });
}
