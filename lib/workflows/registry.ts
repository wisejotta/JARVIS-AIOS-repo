// ============================================================================
// Workflow Registry
// ============================================================================
// Pure bookkeeping, same shape as CapabilityRegistry/ContextRegistry: holds
// WorkflowDefinitions, no execution logic. CapabilityMatcher (optionally)
// reads this to decide whether a 'workflow' candidate is available;
// lib/workflows/runner.ts is the only thing that ever executes one.
// ============================================================================

import type { WorkflowDefinition } from './types';

export class WorkflowRegistry {
  private definitions = new Map<string, WorkflowDefinition>();

  register(def: WorkflowDefinition): void {
    if (this.definitions.has(def.id)) {
      throw new Error(`Workflow already registered: ${def.id}`);
    }
    this.definitions.set(def.id, def);
  }

  get(id: string): WorkflowDefinition | undefined {
    return this.definitions.get(id);
  }

  list(): WorkflowDefinition[] {
    return [...this.definitions.values()];
  }
}
