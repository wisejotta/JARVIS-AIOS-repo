// ============================================================================
// Context Registry
// ============================================================================
// One resolver function per context key. Deliberately mirrors
// CapabilityRegistry's shape (register/has/list, plus the actual
// resolution logic) rather than introducing a different pattern for what
// is conceptually the same kind of thing: a small, explicit, inspectable
// catalog rather than a big dynamic lookup.
// ============================================================================

import type { ContextBundle, ContextResolutionOutcome, ContextResolutionParams, ContextResolver } from './types';

export class ContextRegistry {
  private resolvers = new Map<string, ContextResolver>();

  registerResolver(key: string, resolver: ContextResolver): void {
    if (this.resolvers.has(key)) {
      throw new Error(`Context resolver already registered: ${key}`);
    }
    this.resolvers.set(key, resolver);
  }

  hasResolver(key: string): boolean {
    return this.resolvers.has(key);
  }

  listKeys(): string[] {
    return [...this.resolvers.keys()];
  }

  /** Resolves one key. A key with no registered resolver is unavailable —
   * not an error, and not silently treated as optional; the caller
   * decides what that means (lib/capabilities/gap-detector.ts turns it
   * into a 'missing_context' gap). */
  async resolve(key: string, params: ContextResolutionParams): Promise<ContextResolutionOutcome> {
    const resolver = this.resolvers.get(key);
    if (!resolver) {
      return { available: false, reason: `No context provider is registered for "${key}".` };
    }
    try {
      return await resolver(params);
    } catch (err) {
      return { available: false, reason: `Context provider for "${key}" threw: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  async resolveMany(keys: string[], params: ContextResolutionParams): Promise<ContextBundle> {
    const resolved: Record<string, unknown> = {};
    const missing: ContextBundle['missing'] = [];
    for (const key of keys) {
      const outcome = await this.resolve(key, params);
      if (outcome.available) resolved[key] = outcome.value;
      else missing.push({ key, reason: outcome.reason });
    }
    return { resolved, missing };
  }
}
