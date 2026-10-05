// ============================================================================
// Jest wrapper for scripts/verify-workflow.ts — the first real
// providerType: 'workflow' (lib/workflows/)
// ============================================================================
// Same pattern as every other tests/*.test.ts: imports main() from the
// original script (unchanged logic, still runnable directly via
// `ts-node scripts/verify-workflow.ts` / `npm run verify:workflow`).
// ============================================================================

import { main } from '../scripts/verify-workflow';

describe('verify-workflow -- first real Workflow provider', () => {
  let outcome: Awaited<ReturnType<typeof main>>;

  beforeAll(async () => {
    outcome = await main();
  });

  test('produced check results (the suite actually ran)', () => {
    expect(outcome.results.length).toBeGreaterThan(0);
  });

  test('every check passed', () => {
    const failed = outcome.results.filter((r) => !r.passed);
    expect(failed).toEqual([]);
  });

  test('matches the documented check count (13)', () => {
    expect(outcome.results.length).toBe(13);
  });
});
