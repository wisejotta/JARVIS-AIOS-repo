// ============================================================================
// Capability Classifier
// ============================================================================
// Maps free-text instructions to required capability ids from the v1
// taxonomy (lib/capabilities/seed.ts) — the missing piece between
// "Objective.rawCommand" and "Objective.requiredCapabilities" that
// docs/CAPABILITY_REGISTRY_V1.md flagged as real, separate, unimplemented
// work. This is a conservative, regex/keyword heuristic, deliberately in
// the same spirit as lib/economy/task-classifier.ts's classifyTask — not
// an LLM call, not general NLU, and NOT a claim of correct decomposition
// for arbitrary requests.
//
// The two classifiers optimize in OPPOSITE directions on purpose, because
// a false positive costs something different in each:
//   - classifyTask: under-provisioning a real task is worse than
//     over-provisioning a simple one -> classify UP when unsure.
//   - classifyCapabilities: a false-positive capability match could
//     wrongly suggest a requirement the request never actually had ->
//     classify NARROW when unsure (return fewer ids, or none, rather than
//     guess). See lib/orchestration/commander.ts for the consequence of
//     this asymmetry: caller-EXPLICIT Objective.requiredCapabilities can
//     hard-block an objective on total gap; capabilities inferred by this
//     module NEVER hard-block, precisely because they're a heuristic
//     guess, not an asserted requirement. Getting that distinction wrong
//     would let a misfiring regex silently refuse someone's real work.
// ============================================================================

interface CapabilityPattern {
  capabilityId: string;
  /** Every pattern in this list must independently be enough evidence on
   * its own to infer the capability -- callers should be able to trust
   * that ANY single match here is a strong-enough real-world signal, not
   * that all of them need to match together. */
  patterns: RegExp[];
}

// Deliberately references the SAME 10 ids seed.ts registers -- if you add a
// capability there, consider whether it belongs here too, and vice versa;
// scripts/verify-capability-classifier.ts asserts every id below actually
// exists in CAPABILITY_DEFINITIONS so the two can't silently drift apart.
const CAPABILITY_PATTERNS: CapabilityPattern[] = [
  {
    capabilityId: 'research.web_search',
    patterns: [/\bresearch\b/i, /\blook up\b/i, /\bsearch the web\b/i, /\bfind information (on|about)\b/i],
  },
  {
    capabilityId: 'communications.email.send',
    patterns: [/\bsend\b.*\bemail\b/i, /\bemail\b.*\bto\b/i],
  },
  {
    capabilityId: 'communications.messaging.send',
    patterns: [/\bsend\b.*\b(whatsapp|text message|sms)\b/i],
  },
  {
    capabilityId: 'communications.meeting.schedule',
    patterns: [/\bschedule\b.*\bmeeting\b/i, /\bbook\b.*\bmeeting\b/i, /\bset up\b.*\b(call|meeting)\b/i],
  },
  {
    capabilityId: 'crm.lead.create',
    patterns: [/\b(create|add|log)\b.*\blead\b/i],
  },
  {
    capabilityId: 'engineering.issue.create',
    patterns: [/\b(file|create|open)\b.*\bissue\b/i, /\bgithub issue\b/i],
  },
  {
    // Checked before workspace.write/delete below so a request that's
    // purely a read ("list the files in src/") doesn't also fire a write
    // or delete match from an unrelated word elsewhere in the sentence.
    capabilityId: 'engineering.workspace.read',
    patterns: [
      /\b(list|show)\b.*\b(files?|directory|directories|folder)\b/i,
      /\bread\b.*\bfile\b/i,
      /\bsearch\b.*\b(codebase|repo|repository|workspace)\b/i,
      /\bwhat('?s| is)\b.*\bin\b.*\b(folder|directory)\b/i,
    ],
  },
  {
    capabilityId: 'engineering.workspace.delete',
    patterns: [/\b(delete|remove)\b.*\b(file|directory|folder)\b/i, /\bempty\b.*\btrash\b/i],
  },
  {
    capabilityId: 'engineering.workspace.write',
    patterns: [/\b(create|write|update|save)\b.*\bfile\b/i, /\b(move|rename)\b.*\b(file|folder|directory)\b/i],
  },
  {
    capabilityId: 'engineering.deploy',
    patterns: [/\bdeploy\b.*\b(production|prod|live)\b/i, /\bship\b.*\bto\b.*\bproduction\b/i],
  },
];

/**
 * Returns every capability id whose pattern set matches `instruction`, in
 * CAPABILITY_PATTERNS order (stable, not a confidence ranking — there is
 * no ranking at v1). Empty array means "no confident signal", which is the
 * common case and is expected: most instructions don't need any capability
 * from this small taxonomy, and returning [] is the conservative, correct
 * answer, not a failure of the classifier.
 */
export function classifyCapabilities(instruction: string): string[] {
  const text = instruction.trim();
  if (!text) return [];

  const matched: string[] = [];
  for (const { capabilityId, patterns } of CAPABILITY_PATTERNS) {
    if (patterns.some((p) => p.test(text))) {
      matched.push(capabilityId);
    }
  }
  return matched;
}
