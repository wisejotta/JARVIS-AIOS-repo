// ============================================================================
// Workspace Boundary
// ============================================================================
// JARVIS never gets unrestricted filesystem access. Every workspace tool
// call resolves its path through here first. Anything that would land
// outside JARVIS_WORKSPACE_ROOT — via absolute paths, "..", symlinked
// escapes, whatever — is rejected before any fs call happens.
//
//   JARVIS_WORKSPACE_ROOT/
//     Projects/
//       <each connected project>
//     Knowledge/
//     Documents/
//     Archives/
//     Temp/
//
// Additional roots outside this tree are only ever added by explicit human
// configuration (a new JARVIS_WORKSPACE_ROOT, or a future multi-root
// allowlist) — never by an agent requesting one.
// ============================================================================

import path from 'node:path';
import fs from 'node:fs/promises';

interface RootIdentity { realPath: string; dev: number; ino: number; }
const rootIdentities = new Map<string, RootIdentity>();

export class WorkspaceAccessDeniedError extends Error {
  constructor(requestedPath: string, root: string) {
    super(`Access denied: "${requestedPath}" resolves outside the JARVIS workspace root (${root}).`);
    this.name = 'WorkspaceAccessDeniedError';
  }
}

export function getWorkspaceRoot(): string {
  const root = process.env.JARVIS_WORKSPACE_ROOT;
  if (!root) {
    throw new Error(
      'JARVIS_WORKSPACE_ROOT is not set — refusing to guess a filesystem root. ' +
        'Set it to an explicit directory (e.g. /home/jarvis/workspace) before using workspace tools.'
    );
  }
  return path.resolve(root);
}

/**
 * Resolves a relative (workspace-scoped) path to an absolute path, and
 * throws WorkspaceAccessDeniedError if the result escapes the root. This is
 * the ONLY function workspace tools should use to turn a model-supplied
 * path into something passed to node:fs — never path.resolve/join directly
 * on user/model input.
 */
export function resolveWorkspacePath(relativePath: string): string {
  const root = getWorkspaceRoot();
  // Reject absolute paths outright — a relative path is the only honest
  // way to stay inside the workspace; an absolute path is already trying
  // to point somewhere else.
  if (typeof relativePath !== 'string' || relativePath.includes('\0') || path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath) || /^[\\/]{2}/.test(relativePath)) {
    throw new WorkspaceAccessDeniedError(relativePath, root);
  }
  const segments = relativePath.split(/[\\/]/);
  if (segments.some((segment) => segment === '..' || segment.includes(':'))) {
    throw new WorkspaceAccessDeniedError(relativePath, root);
  }
  const normalized = segments.filter((segment) => segment && segment !== '.').join(path.sep);
  const resolved = path.resolve(root, normalized);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new WorkspaceAccessDeniedError(relativePath, root);
  }
  return resolved;
}

/** Validate real filesystem ancestry, rejecting symlinks at every existing
 * path component. `allowMissing` is for create/move destinations; their
 * existing parent chain is still fully checked. */
export async function assertWorkspacePath(relativePath: string, allowMissing = false): Promise<string> {
  const requested = resolveWorkspacePath(relativePath);
  const configuredRoot = getWorkspaceRoot();
  let rootStat;
  try {
    rootStat = await fs.lstat(configuredRoot);
  } catch {
    throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);

  const realRoot = await fs.realpath(configuredRoot);
  const canonicalConfiguredRoot = path.resolve(configuredRoot);
  const canonicalRealRoot = path.resolve(realRoot);
  const rootsMatch = process.platform === 'win32'
    ? canonicalConfiguredRoot.toLowerCase() === canonicalRealRoot.toLowerCase()
    : canonicalConfiguredRoot === canonicalRealRoot;
  if (!rootsMatch) throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
  const rootAfterResolve = await fs.lstat(configuredRoot);
  if (rootAfterResolve.isSymbolicLink() || rootAfterResolve.dev !== rootStat.dev || rootAfterResolve.ino !== rootStat.ino) {
    throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
  }
  const rootIdentity = { realPath: realRoot, dev: Number(rootStat.dev), ino: Number(rootStat.ino) };
  const previous = rootIdentities.get(configuredRoot);
  if (previous && (previous.realPath !== rootIdentity.realPath || previous.dev !== rootIdentity.dev || previous.ino !== rootIdentity.ino)) {
    throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
  }
  rootIdentities.set(configuredRoot, rootIdentity);

  const relative = path.relative(configuredRoot, requested);
  let cursor = realRoot;
  const parts = relative ? relative.split(path.sep) : [];
  for (let index = 0; index < parts.length; index++) {
    cursor = path.join(cursor, parts[index]);
    let stat;
    try {
      stat = await fs.lstat(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !allowMissing) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' && allowMissing) return requested;
        throw error;
      }
      return requested;
    }
    if (stat.isSymbolicLink()) throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
    const real = await fs.realpath(cursor);
    const afterResolve = await fs.lstat(cursor);
    if (afterResolve.isSymbolicLink() || afterResolve.dev !== stat.dev || afterResolve.ino !== stat.ino) {
      throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
    }
    const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
    if (real !== realRoot && !real.startsWith(prefix)) throw new WorkspaceAccessDeniedError(relativePath, configuredRoot);
  }
  return requested;
}

/** Validate a single path segment supplied as a filename (for rename). */
export function validateWorkspaceName(name: string): void {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes(':') || name.includes('\0')) {
    throw new WorkspaceAccessDeniedError(name, getWorkspaceRoot());
  }
}

/** Converts an absolute path back to a workspace-relative one, for
 * returning clean paths in tool output instead of leaking the host's
 * absolute filesystem layout. */
export function toWorkspaceRelative(absolutePath: string): string {
  const root = getWorkspaceRoot();
  return path.relative(root, absolutePath) || '.';
}
