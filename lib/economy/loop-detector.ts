// ============================================================================
// Loop Detector
// ============================================================================
// "same tool + same arguments + same state + same result = STOP" — but only
// for calls where a repeat is actually safe to skip. Cyclic-pattern
// detection (oscillating between the same two or three calls with no
// progress) applies to EVERY tool regardless of cacheability — that's about
// wasted reasoning, not side-effect safety. Duplicate-call caching applies
// ONLY when the caller explicitly marks a call cacheable — see
// lib/agents/llm-runtime.ts, which derives that flag from
// ToolDefinition.executionSemantics + .cacheable with a hard clamp, never
// from this module. This class has no opinion on what's safe to cache; it
// only remembers what it's told.
//
// Scoped to a single run (one LoopDetector per agent run, not shared across
// runs) — this is about a reasoning loop going in circles within one task,
// not cross-task memory.
// ============================================================================

import type { LoopCheckResult } from '../types';

const CYCLE_WINDOW = 6; // how far back to look for an alternating pattern
const MIN_CYCLE_LENGTH = 2;
const MAX_CYCLE_LENGTH = 3;

function callKey(toolSlug: string, input: unknown): string {
  return `${toolSlug}:${JSON.stringify(input)}`;
}

export class LoopDetector {
  private history: string[] = [];
  private resultCache = new Map<string, unknown>();

  /** Call this BEFORE executing a tool, passing whether THIS call is
   * cacheable (the caller decides — see the module doc comment above).
   * If isDuplicate is true, use cachedOutput instead of calling the tool
   * again. If isCyclicLoop is true, do not execute — the caller should
   * change strategy or stop. isDuplicate is only ever true when `cacheable`
   * is true; a non-cacheable call is never served from the result cache,
   * no matter how many times it repeats. */
  checkAndRecord(toolSlug: string, input: unknown, cacheable: boolean): LoopCheckResult {
    const key = callKey(toolSlug, input);

    const isDuplicate = cacheable && this.resultCache.has(key);
    const isCyclicLoop = !isDuplicate && this.detectsCycle([...this.history, key]);

    this.history.push(key);
    if (this.history.length > CYCLE_WINDOW * 2) {
      this.history = this.history.slice(-CYCLE_WINDOW * 2);
    }

    return {
      isDuplicate,
      cachedOutput: isDuplicate ? this.resultCache.get(key) : undefined,
      isCyclicLoop,
    };
  }

  /** Call this after a real (non-cached) execution completes, ONLY when the
   * call was cacheable — the caller should not call this at all for a
   * side_effect/destructive tool, so its result can never enter the cache
   * in the first place. */
  recordResult(toolSlug: string, input: unknown, output: unknown): void {
    this.resultCache.set(callKey(toolSlug, input), output);
  }

  private detectsCycle(sequence: string[]): boolean {
    const window = sequence.slice(-CYCLE_WINDOW);
    for (let cycleLen = MIN_CYCLE_LENGTH; cycleLen <= MAX_CYCLE_LENGTH; cycleLen++) {
      if (window.length < cycleLen * 2) continue;
      const tail = window.slice(-cycleLen * 2);
      const first = tail.slice(0, cycleLen);
      const second = tail.slice(cycleLen);
      if (first.every((v, i) => v === second[i])) {
        return true;
      }
    }
    return false;
  }
}
