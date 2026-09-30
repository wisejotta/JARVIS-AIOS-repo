// ============================================================================
// Jest wrapper for scripts/verify-context.ts — Context Engine (ContextRegistry + Gap Detector integration)
// ============================================================================
// This test file adds NO new assertions of its own beyond a sanity check
// and an aggregate pass/fail; every one of the 10 individual checks
// below still lives in, and is still run by, the original script's own
// main() (unchanged logic -- this refactor only made main() importable
// and non-exiting instead of a bare CLI entrypoint; see the comment above
// `if (require.main === module)` in that file). Running
// `ts-node scripts/verify-context.ts` directly still works exactly as before,
// with identical console output and exit codes.
//
// `results` on the resolved value is the same {label, passed, detail}[]
// the console PASS/FAIL lines are generated from, so a failure here shows
// every failing check's exact label and detail in the Jest diff -- not
// just an aggregate count. See docs/CAPABILITY_REGISTRY_V1.md for what this suite proves.
// ============================================================================

import { main } from '../scripts/verify-context';

describe('verify-context -- Context Engine (ContextRegistry + Gap Detector integration)', () => {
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
