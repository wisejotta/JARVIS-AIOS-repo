// ============================================================================
// Jest wrapper for scripts/verify-postcondition-checks.ts — minimal
// Verification layer (real, read-only postcondition checks)
// ============================================================================
// Same pattern as every other tests/*.test.ts: imports main() from the
// original script (unchanged logic, still runnable directly via
// `ts-node scripts/verify-postcondition-checks.ts` / `npm run
// verify:postcondition-checks`) and wraps it in a real Jest describe.
// ============================================================================

import { main } from '../scripts/verify-postcondition-checks';

describe('verify-postcondition-checks -- minimal Verification layer (real postcondition checks)', () => {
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

  test('matches the documented check count (10)', () => {
    expect(outcome.results.length).toBe(10);
  });
});
