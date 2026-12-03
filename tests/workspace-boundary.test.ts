import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assertWorkspacePath, resolveWorkspacePath } from '../lib/config/workspace-boundary';
import { WORKSPACE_TOOLS } from '../lib/tools/workspace-tool';

const previousRoot = process.env.JARVIS_WORKSPACE_ROOT;
let tempRoot = '';
let workspace = '';
let outside = '';
const toolContext = { organizationId: 'org-test', agentId: 'agent-test', isDemoMode: true };

function workspaceTool(slug: string) {
  const tool = WORKSPACE_TOOLS.find((candidate) => candidate.slug === slug);
  if (!tool) throw new Error(`Missing workspace tool ${slug}`);
  return tool;
}

async function rejectedTool(slug: string, input: unknown) {
  await expect(workspaceTool(slug).execute(input, toolContext)).rejects.toThrow();
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jarvis-workspace-boundary-'));
  workspace = path.join(tempRoot, 'workspace');
  outside = path.join(tempRoot, 'outside');
  await fs.mkdir(workspace);
  await fs.mkdir(outside);
  process.env.JARVIS_WORKSPACE_ROOT = workspace;
});

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true });
  if (previousRoot === undefined) delete process.env.JARVIS_WORKSPACE_ROOT;
  else process.env.JARVIS_WORKSPACE_ROOT = previousRoot;
});

describe('workspace path boundary', () => {
  test.each([
    '../../etc/passwd',
    '..\\..\\Windows\\win.ini',
    'C:\\Windows\\win.ini',
    '\\\\server\\share\\secret.txt',
    '/etc/passwd',
  ])('rejects traversal or absolute path %s', (candidate) => {
    expect(() => resolveWorkspacePath(candidate)).toThrow();
  });

  test('rejects rename names containing traversal or path separators', async () => {
    await fs.writeFile(path.join(workspace, 'inside.txt'), 'safe');
    await rejectedTool('workspace.rename_file', { path: 'inside.txt', newName: '../outside.txt' });
    await rejectedTool('workspace.rename_file', { path: 'inside.txt', newName: 'sub\\outside.txt' });
    expect(await fs.readFile(path.join(workspace, 'inside.txt'), 'utf8')).toBe('safe');
  });

  test('rejects paths through an external directory symlink for reads, moves, and deletes', async () => {
    const secret = path.join(outside, 'secret.txt');
    await fs.writeFile(secret, 'outside');
    const link = path.join(workspace, 'linked');
    try {
      await fs.symlink(outside, link, 'junction');
    } catch (error) {
      if (['EPERM', 'EACCES', 'UNKNOWN'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      throw error;
    }

    await expect(assertWorkspacePath('linked/secret.txt')).rejects.toThrow();
    await rejectedTool('workspace.read_file', { path: 'linked/secret.txt' });
    await fs.writeFile(path.join(workspace, 'source.txt'), 'inside');
    await rejectedTool('workspace.move_file', { from: 'source.txt', to: 'linked/moved.txt' });
    await rejectedTool('workspace.delete_file', { path: 'linked/secret.txt' });
    expect(await fs.readFile(secret, 'utf8')).toBe('outside');
    expect(await fs.readFile(path.join(workspace, 'source.txt'), 'utf8')).toBe('inside');
  });

  test('rejects a workspace root replaced by a symlink', async () => {
    const movedRoot = path.join(tempRoot, 'original-workspace');
    await assertWorkspacePath('.'); // pin the configured root identity
    await fs.rename(workspace, movedRoot);
    try {
      await fs.symlink(outside, workspace, 'junction');
    } catch (error) {
      if (['EPERM', 'EACCES', 'UNKNOWN'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      throw error;
    }
    await expect(assertWorkspacePath('anything.txt', true)).rejects.toThrow();
  });

  test('rejects a symlinked parent during create and search', async () => {
    const link = path.join(workspace, 'linked-parent');
    try {
      await fs.symlink(outside, link, 'junction');
    } catch (error) {
      if (['EPERM', 'EACCES', 'UNKNOWN'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
      throw error;
    }
    await rejectedTool('workspace.create_file', { path: 'linked-parent/new.txt', content: 'blocked' });
    await rejectedTool('workspace.search_text', { query: 'secret', path: 'linked-parent' });
    expect(await fs.readdir(outside)).toEqual([]);
  });
});
