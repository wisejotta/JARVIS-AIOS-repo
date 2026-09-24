// ============================================================================
// Test MCP Server (local, in-process, zero external dependencies)
// ============================================================================
// The "one minimal MCP server" the directive asks Phase 1 to prove the
// pipeline against before any real server is connected. Exposes:
//   - echo, get_status      READ_ONLY, cacheable   — trivial proof of discovery+call
//   - getValue              READ_ONLY, cacheable   — increments callCount only on
//                                                     a REAL invocation, so a cache
//                                                     hit is externally observable
//                                                     (callCount stays flat)
//   - sendMessage           SIDE_EFFECT, NOT cacheable — increments sendCount on
//                                                     every real call, proving an
//                                                     identical repeat is NOT served
//                                                     from cache
//   - simulateTimeout / simulatePermissionError / simulateInvalidArgs /
//     simulateServerError   — deliberate failures for error-classifier proof,
//                                                     using the exact marker
//                                                     prefixes error-classifier.ts
//                                                     recognizes
//
// This is a 'local' transport: no subprocess, no network — callTool() runs
// in-process. A real stdio/SSE McpClient implements the same interface.
// ============================================================================

import type { McpClient, McpServerHealth, McpToolMetadata } from '../types';

export class TestMcpClient implements McpClient {
  private connected = false;
  private valueStore = new Map<string, unknown>();
  private getValueCallCount = 0;
  private sendMessageCallCount = 0;
  private readonly startedAt = Date.now();

  async connect(): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async health(): Promise<McpServerHealth> {
    return this.connected ? 'available' : 'unavailable';
  }

  async discoverTools(): Promise<McpToolMetadata[]> {
    const base = { isLocal: true, isExternal: false };
    // serverSuggested below is this (trusted, local, test-only) server's OWN
    // opinion of its tools — advisory only. The gateway does not read it;
    // verify-mcp.ts's server config carries the actual JARVIS-authored
    // toolPolicies manifest that governs what gets built, and deliberately
    // sets one tool's real policy stricter than its suggestion to prove the
    // suggestion is ignored (see scripts/verify-mcp.ts).
    return [
      {
        toolId: 'echo',
        name: 'Echo',
        description: 'Returns whatever input it was given. Trivial connectivity proof.',
        inputSchema: { type: 'object', properties: { message: { type: 'string' } } },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: true,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'get_status',
        name: 'Get Status',
        description: 'Reports this test server\u2019s uptime and connection state.',
        inputSchema: { type: 'object', properties: {} },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: true,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'getValue',
        name: 'Get Value',
        description: 'Reads a stored value by key. READ_ONLY/cacheable — a repeat call may be served from cache.',
        inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
        category: 'memory',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: true,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'sendMessage',
        name: 'Send Message',
        description: 'Simulates sending a message to an external recipient. SIDE_EFFECT — never cached, always requires approval.',
        inputSchema: { type: 'object', properties: { to: { type: 'string' }, body: { type: 'string' } }, required: ['to'] },
        category: 'communication',
        serverSuggested: {
          riskLevel: 'high',
          executionSemantics: 'side_effect',
          cacheable: false,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'simulateTimeout',
        name: 'Simulate Timeout',
        description: 'Deliberately throws a TIMEOUT-classified error, for error-classifier verification.',
        inputSchema: { type: 'object', properties: {} },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'simulatePermissionError',
        name: 'Simulate Permission Error',
        description: 'Deliberately throws a PERMISSION_ERROR-classified error.',
        inputSchema: { type: 'object', properties: {} },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'simulateInvalidArgs',
        name: 'Simulate Invalid Arguments',
        description: 'Deliberately throws a VALIDATION_ERROR-classified error.',
        inputSchema: { type: 'object', properties: {} },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        ...base,
      },
      {
        toolId: 'simulateServerError',
        name: 'Simulate Server Error',
        description: 'Deliberately throws a SERVER_ERROR-classified error.',
        inputSchema: { type: 'object', properties: {} },
        category: 'system',
        serverSuggested: {
          riskLevel: 'read',
          executionSemantics: 'read_only',
          cacheable: false,
          allowedAgents: ['research'],
        },
        ...base,
      },
    ];
  }

  async callTool(toolId: string, input: unknown): Promise<{ success: boolean; output?: unknown; error?: string }> {
    if (!this.connected) {
      return { success: false, error: 'SERVER_ERROR: not connected' };
    }

    switch (toolId) {
      case 'echo':
        return { success: true, output: { echoed: (input as { message?: string })?.message ?? null } };

      case 'get_status':
        return { success: true, output: { status: 'ok', uptimeMs: Date.now() - this.startedAt } };

      case 'getValue': {
        this.getValueCallCount += 1;
        const key = (input as { key: string }).key;
        return {
          success: true,
          output: { key, value: this.valueStore.get(key) ?? null, realCallCount: this.getValueCallCount },
        };
      }

      case 'sendMessage': {
        this.sendMessageCallCount += 1;
        const { to } = input as { to: string; body?: string };
        return {
          success: true,
          output: { messageId: `test-msg-${this.sendMessageCallCount}`, to, realCallCount: this.sendMessageCallCount },
        };
      }

      case 'simulateTimeout':
        throw new Error('TIMEOUT: request exceeded configured timeout');

      case 'simulatePermissionError':
        throw new Error('PERMISSION_ERROR: not permitted to perform this operation');

      case 'simulateInvalidArgs':
        throw new Error('VALIDATION_ERROR: invalid arguments supplied');

      case 'simulateServerError':
        throw new Error('SERVER_ERROR: 500 internal error');

      default:
        return { success: false, error: `NOT_FOUND: unknown tool "${toolId}"` };
    }
  }

  /** Test-only helpers, not part of McpClient — let the verification script
   * observe real-call counts directly. */
  getRealCallCounts() {
    return { getValueCallCount: this.getValueCallCount, sendMessageCallCount: this.sendMessageCallCount };
  }
}
