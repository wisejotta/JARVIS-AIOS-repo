// ============================================================================
// Task Classifier
// ============================================================================
// "Don't invoke the full Commander -> Controller -> Agent -> peer-review
// machinery for 'What files are in this folder?'" This classifier runs
// BEFORE any reasoning happens, and it is deliberately not itself an LLM
// call — using a model to decide whether you need a model would defeat the
// entire point. It's pattern/heuristic-based, cheap, and conservative: when
// genuinely unsure, it classifies UP (more machinery), never down, because
// under-provisioning a real task is worse than over-provisioning a simple one.
//
// This is a starting heuristic set, not a claim of perfect classification —
// the fast-path matcher (lib/economy/fast-path.ts) only ever fires on an
// unambiguous deterministic match regardless of what this returns, so a
// classification of TRIVIAL/LOOKUP that isn't backed by a real fast-path
// match still safely falls through to the normal pipeline.
// ============================================================================

import type { TaskClassification, TaskComplexity, ReasoningLevel } from '../types';
import { DEFAULT_BUDGETS } from './execution-budget';

const LOOKUP_PATTERNS = [
  /^(what|list|show|find|search|read|get|check)\b/i,
  /\bfiles? (are|is) in\b/i,
  /\bcontents? of\b/i,
];

const SIMPLE_ACTION_PATTERNS = [
  /^(create|update|write|move|rename|schedule|send)\b/i,
];

const DESTRUCTIVE_PATTERNS = [/^(delete|remove|destroy|drop|empty)\b/i];

const MULTI_STEP_SIGNALS = [
  /\band then\b/i,
  /\bafter that\b/i,
  /\bqualify\b/i,
  /\boutreach\b/i,
  /\bcampaign\b/i,
  /\breview\b.*\band\b/i,
];

const COMPLEX_ENGINEERING_SIGNALS = [
  /\bimplement\b/i,
  /\brefactor\b/i,
  /\bfix\b.*\b(bug|issue|error)\b/i,
  /\badd\b.*\b(feature|endpoint|authentication|auth)\b/i,
  /\bdeploy\b/i,
  /\btest(s|ing)?\b.*\b(pass|suite|coverage)\b/i,
  /\bpull request\b|\bPR\b/,
];

const complexityToReasoningLevel: Record<TaskComplexity, ReasoningLevel> = {
  trivial: 'L0',
  lookup: 'L1',
  simple_action: 'L1',
  multi_step: 'L2',
  complex_engineering: 'L3',
};

export function classifyTask(instruction: string): TaskClassification {
  const text = instruction.trim();

  if (!text) {
    return build('trivial', 'Empty instruction — nothing to reason about.');
  }

  // Destructive intent always earns at least simple_action-level machinery
  // (approval gating lives downstream, but classification shouldn't
  // under-provision something that's about to hit a CRITICAL-risk tool).
  if (DESTRUCTIVE_PATTERNS.some((p) => p.test(text))) {
    return build('simple_action', 'Destructive verb detected — routed through the normal tool/approval path, not fast-pathed.');
  }

  if (COMPLEX_ENGINEERING_SIGNALS.some((p) => p.test(text))) {
    return build('complex_engineering', 'Engineering-change language detected (implement/fix/deploy/test/PR).');
  }

  if (MULTI_STEP_SIGNALS.some((p) => p.test(text))) {
    return build('multi_step', 'Multiple coordinated steps implied (campaign/qualify/outreach/sequencing language).');
  }

  if (SIMPLE_ACTION_PATTERNS.some((p) => p.test(text))) {
    return build('simple_action', 'Single deterministic action verb (create/update/move/rename/schedule/send).');
  }

  if (LOOKUP_PATTERNS.some((p) => p.test(text))) {
    // Short lookups can be trivial; longer/compound ones get LOOKUP's
    // slightly larger budget rather than TRIVIAL's essentially-zero one.
    const wordCount = text.split(/\s+/).length;
    return wordCount <= 8
      ? build('trivial', 'Short, direct information request — answerable without a model call if a deterministic tool matches.')
      : build('lookup', 'Information request — one retrieval, then answer.');
  }

  // Default: unclear intent gets multi_step, not trivial — classify up
  // when uncertain, per the module doc comment above.
  return build('multi_step', 'No confident pattern match — defaulting to a short plan rather than assuming it\u2019s simple.');
}

function build(complexity: TaskComplexity, rationale: string): TaskClassification {
  const reasoningLevel = complexityToReasoningLevel[complexity];
  return {
    complexity,
    reasoningLevel,
    rationale,
    suggestedBudget: DEFAULT_BUDGETS[reasoningLevel],
  };
}
