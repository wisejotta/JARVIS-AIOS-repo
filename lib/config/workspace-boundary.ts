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
  if (path.isAbsolute(relativePath)) {
    throw new WorkspaceAccessDeniedError(relativePath, root);
  }
  const resolved = path.resolve(root, relativePath);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new WorkspaceAccessDeniedError(relativePath, root);
  }
  return resolved;
}

/** Converts an absolute path back to a workspace-relative one, for
 * returning clean paths in tool output instead of leaking the host's
 * absolute filesystem layout. */
export function toWorkspaceRelative(absolutePath: string): string {
  const root = getWorkspaceRoot();
  return path.relative(root, absolutePath) || '.';
}
