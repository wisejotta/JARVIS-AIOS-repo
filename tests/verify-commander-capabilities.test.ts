// ============================================================================
// Jest wrapper for scripts/verify-commander-capabilities.ts — Commander capability pre-flight (explicit vs inferred, blocking)
// ============================================================================
// This test file adds NO new assertions of its own beyond a sanity check
// and an aggregate pass/fail; every one of the 28 individual checks
// below still lives in, and is still run by, the original script's own
// main() (unchanged logic -- this refactor only made main() importable
// and non-exiting instead of a bare CLI entrypoint; see the comment above
// `if (require.main === module)` in that file). Running
// `ts-node scripts/verify-commander-capabilities.ts` directly still works exactly as before,
// with identical console output and exit codes.
//
// `results` on the resolved value is the same {label, passed, detail}[]
// the console PASS/FAIL lines are generated from, so a failure here shows
// every failing check's exact label and detail in the Jest diff -- not
// just an aggregate count. See docs/CAPABILITY_REGISTRY_V1.md for what this suite proves.
// ============================================================================

import { main } from '../scripts/verify-commander-capabilities';

describe('verify-commander-capabilities -- Commander capability pre-flight (explicit vs inferred, blocking)', () => {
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

  test('matches the documented check count (28)', () => {
    expect(outcome.results.length).toBe(28);
  });
});
