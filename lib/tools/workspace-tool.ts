// ============================================================================
// Workspace Tools
// ============================================================================
// Real filesystem I/O, sandboxed to JARVIS_WORKSPACE_ROOT via
// lib/config/workspace-boundary.ts. Every path a model supplies goes
// through resolveWorkspacePath() before touching node:fs — nothing here
// calls fs with a raw, unvalidated path.
//
// Risk tiers follow the risk model directly:
//   READ            — list/read/search/inspect, never requires approval
//   MEDIUM           — create/update/move/rename, sandboxed but mutating
//   CRITICAL         — delete_file / delete_directory / empty_trash,
//                       always requires approval, no exceptions
//
// Scoped to the 'engineering' agent for now (this is the JARVIS DEV
// capability set) — broaden allowedAgents if/when a dedicated developer
// role is introduced.
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolDefinition, ToolExecutionResult } from '../types';
import { assertWorkspacePath, toWorkspaceRelative, validateWorkspaceName, WorkspaceAccessDeniedError } from '../config/workspace-boundary';

const IGNORED_DIR_NAMES = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo', 'coverage']);
const MAX_READ_BYTES = 200_000; // guard against accidentally reading huge/binary files whole
const PROJECT_MARKERS: { file: string; type: string }[] = [
  { file: 'package.json', type: 'node' },
  { file: 'pyproject.toml', type: 'python' },
  { file: 'requirements.txt', type: 'python' },
  { file: 'Cargo.toml', type: 'rust' },
  { file: 'go.mod', type: 'go' },
  { file: 'pom.xml', type: 'java-maven' },
];

function ok(output: unknown): ToolExecutionResult {
  return { success: true, output, isSimulated: false };
}

async function walk(
  absDir: string,
  maxDepth: number,
  depth = 0
): Promise<{ path: string; type: 'file' | 'directory' }[]> {
  if (depth > maxDepth) return [];
  await assertWorkspacePath(toWorkspaceRelative(absDir));
  const entries = await fs.readdir(absDir, { withFileTypes: true });
  const results: { path: string; type: 'file' | 'directory' }[] = [];
  for (const entry of entries) {
    if (IGNORED_DIR_NAMES.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const abs = path.join(absDir, entry.name);
    const rel = toWorkspaceRelative(abs);
    if (entry.isDirectory()) {
      results.push({ path: rel, type: 'directory' });
      results.push(...(await walk(abs, maxDepth, depth + 1)));
    } else {
      results.push({ path: rel, type: 'file' });
    }
  }
  return results;
}

// ----------------------------------------------------------------------------
// READ tools
// ----------------------------------------------------------------------------

const listDirectoryTool: ToolDefinition = {
  id: 'tool-workspace-list-directory',
  slug: 'workspace.list_directory',
  name: 'List Directory',
  description: 'Lists files and subdirectories at a path within the workspace.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  execute: async (input) => {
    const { path: relPath } = input as { path: string };
    const abs = await assertWorkspacePath(relPath);
    const entries = await fs.readdir(abs, { withFileTypes: true });
    return ok({
      path: relPath,
      entries: entries
        .filter((e: { name: string }) => !IGNORED_DIR_NAMES.has(e.name))
        .map((e: { name: string; isDirectory(): boolean }) => ({
          name: e.name,
          type: e.isDirectory() ? 'directory' : 'file',
        })),
    });
  },
};

const readFileTool: ToolDefinition = {
  id: 'tool-workspace-read-file',
  slug: 'workspace.read_file',
  name: 'Read File',
  description: 'Reads the contents of a text file within the workspace.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  execute: async (input) => {
    const { path: relPath } = input as { path: string };
    const abs = await assertWorkspacePath(relPath);
    const stat = await fs.stat(abs);
    if (!stat.isFile()) throw new Error(`Not a file: ${relPath}`);
    const buffer = await fs.readFile(abs);
    const truncated = buffer.byteLength > MAX_READ_BYTES;
    const content = buffer.subarray(0, MAX_READ_BYTES).toString('utf8');
    return ok({ path: relPath, content, truncated, sizeBytes: stat.size });
  },
};

const searchFilesTool: ToolDefinition = {
  id: 'tool-workspace-search-files',
  slug: 'workspace.search_files',
  name: 'Search Files',
  description: 'Finds files whose name matches a query, under a given path.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, path: { type: 'string' } },
    required: ['query'],
  },
  execute: async (input) => {
    const { query, path: relPath = '.' } = input as { query: string; path?: string };
    const abs = await assertWorkspacePath(relPath);
    const all = await walk(abs, 12);
    const q = query.toLowerCase();
    const matches = all.filter((e) => e.type === 'file' && path.basename(e.path).toLowerCase().includes(q)).slice(0, 200);
    return ok({ query, matchCount: matches.length, matches });
  },
};

const searchTextTool: ToolDefinition = {
  id: 'tool-workspace-search-text',
  slug: 'workspace.search_text',
  name: 'Search Text',
  description: 'Searches file contents for a query string, under a given path.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: {
    type: 'object',
    properties: { query: { type: 'string' }, path: { type: 'string' }, maxResults: { type: 'number' } },
    required: ['query'],
  },
  execute: async (input) => {
    const { query, path: relPath = '.', maxResults = 100 } = input as {
      query: string;
      path?: string;
      maxResults?: number;
    };
    const abs = await assertWorkspacePath(relPath);
    const all = await walk(abs, 12);
    const results: { file: string; line: number; text: string }[] = [];

    for (const entry of all) {
      if (entry.type !== 'file' || results.length >= maxResults) continue;
      const entryAbs = await assertWorkspacePath(entry.path);
      let stat;
      try {
        stat = await fs.stat(entryAbs);
      } catch {
        continue;
      }
      if (stat.size > MAX_READ_BYTES) continue; // skip large/binary-likely files
      let text: string;
      try {
        text = await fs.readFile(entryAbs, 'utf8');
      } catch {
        continue; // likely binary — skip
      }
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && results.length < maxResults; i++) {
        if (lines[i].toLowerCase().includes(query.toLowerCase())) {
          results.push({ file: entry.path, line: i + 1, text: lines[i].trim().slice(0, 300) });
        }
      }
    }

    return ok({ query, matchCount: results.length, matches: results });
  },
};

const projectTreeTool: ToolDefinition = {
  id: 'tool-workspace-project-tree',
  slug: 'workspace.project_tree',
  name: 'Project Tree',
  description: 'Returns a recursive directory listing (bounded depth) starting at a path.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, maxDepth: { type: 'number' } },
  },
  execute: async (input) => {
    const { path: relPath = '.', maxDepth = 3 } = input as { path?: string; maxDepth?: number };
    const abs = await assertWorkspacePath(relPath);
    const tree = await walk(abs, maxDepth);
    return ok({ path: relPath, maxDepth, entries: tree });
  },
};

const detectProjectTool: ToolDefinition = {
  id: 'tool-workspace-detect-project',
  slug: 'workspace.detect_project',
  name: 'Detect Project',
  description: 'Inspects a path for known project marker files (package.json, pyproject.toml, etc.) and reports the project type.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  execute: async (input) => {
    const { path: relPath = '.' } = input as { path?: string };
    const abs = await assertWorkspacePath(relPath);
    const found: { marker: string; type: string }[] = [];
    let packageJson: unknown;

    for (const marker of PROJECT_MARKERS) {
      const markerAbs = await assertWorkspacePath(path.posix.join(relPath.replace(/\\/g, '/'), marker.file));
      try {
        await fs.access(markerAbs);
        found.push({ marker: marker.file, type: marker.type });
        if (marker.file === 'package.json') {
          try {
            packageJson = JSON.parse(await fs.readFile(markerAbs, 'utf8'));
          } catch {
            // malformed package.json — still report it was found
          }
        }
      } catch {
        // marker not present — fine
      }
    }

    return ok({
      path: relPath,
      detected: found.length > 0,
      markers: found,
      packageJson,
    });
  },
};

const getFileMetadataTool: ToolDefinition = {
  id: 'tool-workspace-get-file-metadata',
  slug: 'workspace.get_file_metadata',
  name: 'Get File Metadata',
  description: 'Returns size, type, and timestamps for a file or directory.',
  category: 'workspace',
  risk: 'read',
  allowedAgents: ['engineering'],
  executionSemantics: 'read_only',
  cacheable: true,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  execute: async (input) => {
    const { path: relPath } = input as { path: string };
    const abs = await assertWorkspacePath(relPath);
    const stat = await fs.stat(abs);
    return ok({
      path: relPath,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      sizeBytes: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      createdAt: stat.ctime.toISOString(),
    });
  },
};

// ----------------------------------------------------------------------------
// WRITE tools (MEDIUM risk — sandboxed, not approval-gated by default)
// ----------------------------------------------------------------------------

const createFileTool: ToolDefinition = {
  id: 'tool-workspace-create-file',
  slug: 'workspace.create_file',
  name: 'Create File',
  description: 'Creates a new file with the given content. Fails if the file already exists.',
  category: 'workspace',
  risk: 'medium',
  allowedAgents: ['engineering'],
  executionSemantics: 'side_effect',
  cacheable: false,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  },
  execute: async (input) => {
    const { path: relPath, content } = input as { path: string; content: string };
    const abs = await assertWorkspacePath(relPath, true);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await assertWorkspacePath(relPath, true);
    await fs.writeFile(abs, content, { flag: 'wx' }); // 'wx' = fail if it already exists
    return ok({ path: relPath, bytesWritten: Buffer.byteLength(content) });
  },
};

const updateFileTool: ToolDefinition = {
  id: 'tool-workspace-update-file',
  slug: 'workspace.update_file',
  name: 'Update File',
  description: 'Overwrites an existing file with new content. Fails if the file does not already exist.',
  category: 'workspace',
  risk: 'medium',
  allowedAgents: ['engineering'],
  executionSemantics: 'idempotent',
  cacheable: false,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  },
  execute: async (input) => {
    const { path: relPath, content } = input as { path: string; content: string };
    const abs = await assertWorkspacePath(relPath);
    const stat = await fs.stat(abs).catch(() => undefined);
    if (!stat) throw new Error(`Cannot update — file does not exist: ${relPath}. Use workspace.create_file instead.`);
    await assertWorkspacePath(relPath);
    await fs.writeFile(abs, content);
    return ok({ path: relPath, bytesWritten: Buffer.byteLength(content) });
  },
};

const moveFileTool: ToolDefinition = {
  id: 'tool-workspace-move-file',
  slug: 'workspace.move_file',
  name: 'Move File',
  description: 'Moves a file or directory from one workspace path to another.',
  category: 'workspace',
  risk: 'medium',
  allowedAgents: ['engineering'],
  executionSemantics: 'side_effect',
  cacheable: false,
  inputSchema: {
    type: 'object',
    properties: { from: { type: 'string' }, to: { type: 'string' } },
    required: ['from', 'to'],
  },
  execute: async (input) => {
    const { from, to } = input as { from: string; to: string };
    const absFrom = await assertWorkspacePath(from);
    const absTo = await assertWorkspacePath(to, true);
    const workspaceRoot = await assertWorkspacePath('.');
    if (absFrom === workspaceRoot || absTo === workspaceRoot) throw new WorkspaceAccessDeniedError(from, workspaceRoot);
    const sourceStat = await fs.lstat(absFrom);
    if (sourceStat.isDirectory() && absTo.startsWith(absFrom + path.sep)) throw new WorkspaceAccessDeniedError(to, workspaceRoot);
    await fs.mkdir(path.dirname(absTo), { recursive: true });
    await assertWorkspacePath(from);
    await assertWorkspacePath(to, true);
    await fs.rename(absFrom, absTo);
    return ok({ from, to });
  },
};

const renameFileTool: ToolDefinition = {
  id: 'tool-workspace-rename-file',
  slug: 'workspace.rename_file',
  name: 'Rename File',
  description: 'Renames a file or directory in place (same parent directory).',
  category: 'workspace',
  risk: 'medium',
  allowedAgents: ['engineering'],
  executionSemantics: 'side_effect',
  cacheable: false,
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' }, newName: { type: 'string' } },
    required: ['path', 'newName'],
  },
  execute: async (input) => {
    const { path: relPath, newName } = input as { path: string; newName: string };
    validateWorkspaceName(newName);
    const absFrom = await assertWorkspacePath(relPath);
    const workspaceRoot = await assertWorkspacePath('.');
    if (absFrom === workspaceRoot) throw new WorkspaceAccessDeniedError(relPath, workspaceRoot);
    const parentRel = path.posix.dirname(relPath.replace(/\\/g, '/'));
    const destinationRel = path.posix.join(parentRel, newName);
    const absTo = await assertWorkspacePath(destinationRel, true);
    await assertWorkspacePath(relPath);
    await fs.rename(absFrom, absTo);
    return ok({ from: relPath, to: toWorkspaceRelative(absTo) });
  },
};

// ----------------------------------------------------------------------------
// DESTRUCTIVE tools (CRITICAL — always requires approval, no exceptions)
// ----------------------------------------------------------------------------

const deleteFileTool: ToolDefinition = {
  id: 'tool-workspace-delete-file',
  slug: 'workspace.delete_file',
  name: 'Delete File',
  description: 'Permanently deletes a single file.',
  category: 'workspace',
  risk: 'critical',
  allowedAgents: ['engineering'],
  executionSemantics: 'destructive',
  cacheable: false,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  execute: async (input) => {
    const { path: relPath } = input as { path: string };
    const abs = await assertWorkspacePath(relPath);
    if (abs === await assertWorkspacePath('.')) throw new WorkspaceAccessDeniedError(relPath, abs);
    await fs.unlink(abs);
    return ok({ path: relPath, deleted: true });
  },
};

const deleteDirectoryTool: ToolDefinition = {
  id: 'tool-workspace-delete-directory',
  slug: 'workspace.delete_directory',
  name: 'Delete Directory',
  description: 'Permanently deletes a directory and everything inside it.',
  category: 'workspace',
  risk: 'critical',
  allowedAgents: ['engineering'],
  executionSemantics: 'destructive',
  cacheable: false,
  inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  execute: async (input) => {
    const { path: relPath } = input as { path: string };
    const abs = await assertWorkspacePath(relPath);
    if (abs === await assertWorkspacePath('.')) throw new WorkspaceAccessDeniedError(relPath, abs);
    await fs.rm(abs, { recursive: true, force: false });
    return ok({ path: relPath, deleted: true });
  },
};

const emptyTrashTool: ToolDefinition = {
  id: 'tool-workspace-empty-trash',
  slug: 'workspace.empty_trash',
  name: 'Empty Trash',
  description: 'Permanently clears everything in the workspace Temp/ directory.',
  category: 'workspace',
  risk: 'critical',
  allowedAgents: ['engineering'],
  executionSemantics: 'destructive',
  cacheable: false,
  inputSchema: { type: 'object', properties: {} },
  execute: async () => {
    const tempAbs = await assertWorkspacePath('Temp');
    const entries = await fs.readdir(tempAbs).catch(() => [] as string[]);
    for (const entry of entries) {
      const rel = path.posix.join('Temp', entry);
      const abs = await assertWorkspacePath(rel);
      await assertWorkspacePath(rel);
      await fs.rm(abs, { recursive: true, force: true });
    }
    return ok({ clearedCount: entries.length });
  },
};

export const WORKSPACE_TOOLS: ToolDefinition[] = [
  listDirectoryTool,
  readFileTool,
  searchFilesTool,
  searchTextTool,
  projectTreeTool,
  detectProjectTool,
  getFileMetadataTool,
  createFileTool,
  updateFileTool,
  moveFileTool,
  renameFileTool,
  deleteFileTool,
  deleteDirectoryTool,
  emptyTrashTool,
];
