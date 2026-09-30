/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts'],
  // Several suites (verify-live-capability-path especially) connect an MCP
  // gateway, register tools, and drive the real objectives route handler —
  // fast, but async and sequential; the default 5s Jest timeout is too
  // tight for a slow CI runner.
  testTimeout: 30000,
  verbose: true,
};
