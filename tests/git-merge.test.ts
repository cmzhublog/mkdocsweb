import test from 'node:test';
import assert from 'node:assert/strict';
import { applySnapshot, attachRepository, gitChanges, planMerge } from '../src/github.ts';
import { createID } from '../src/ids.ts';
import type { GitSnapshot } from '../src/git-types.ts';
import type { Workspace } from '../src/documents.ts';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const base = (): GitSnapshot => ({ owner: 'demo', repo: 'notes', branch: 'main', headSha: sha(1), treeSha: sha(2), files: [
  { path: 'a.md', content: 'A1', sha: sha(10), mode: '100644' },
  { path: 'b.md', content: 'B1', sha: sha(11), mode: '100644' },
], allPaths: ['a.md', 'b.md'] });
const remote = (): GitSnapshot => ({ ...base(), headSha: sha(3), treeSha: sha(4), files: [
  { path: 'a.md', content: 'A2', sha: sha(12), mode: '100644' },
  { path: 'b.md', content: 'B2', sha: sha(13), mode: '100644' },
  { path: 'c.md', content: 'C1', sha: sha(14), mode: '100644' },
], allPaths: ['a.md', 'b.md', 'c.md'] });
function setup() {
  const workspace: Workspace = { folders: [], notes: [{ id: 'local', title: '本地', content: '不上传', updatedAt: 1 }], activeId: 'local' };
  const repository = attachRepository(workspace, base());
  return { workspace, repository };
}
const note = (workspace: Workspace, title: string) => workspace.notes.find(n => n.title === title)!;

test('独立改动自动合并：远端更新应用，本地修改保留', () => {
  const { workspace, repository } = setup();
  note(workspace, 'a').content = 'A local';
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(plan.conflicts.map(c => [c.path, c.local, c.remote]), [['a.md', 'modified', 'modified']]);
  assert.deepEqual(plan.adopt, ['b.md', 'c.md']);
  applySnapshot(workspace, repository, remote(), { keepLocal: new Set(['a.md']) });
  assert.equal(note(workspace, 'a').content, 'A local');
  assert.equal(note(workspace, 'b').content, 'B2');
  assert.equal(note(workspace, 'c').content, 'C1');
  assert.deepEqual(gitChanges(workspace, repository).map(c => [c.path, c.kind]), [['a.md', 'modified']]);
});

test('冲突选择远端时使用远端内容，工作区回到干净状态', () => {
  const { workspace, repository } = setup();
  note(workspace, 'a').content = 'A local';
  applySnapshot(workspace, repository, remote());
  assert.equal(note(workspace, 'a').content, 'A2');
  assert.deepEqual(gitChanges(workspace, repository), []);
  assert.equal(repository.headSha, sha(3));
});

test('本地删除与远端修改冲突，保留本地删除时不重建文档', () => {
  const { workspace, repository } = setup();
  workspace.notes = workspace.notes.filter(n => n.title !== 'a');
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(plan.conflicts.map(c => [c.path, c.local, c.remote]), [['a.md', 'deleted', 'modified']]);
  applySnapshot(workspace, repository, remote(), { skipCreate: new Set(['a.md']) });
  assert.equal(workspace.notes.some(n => n.title === 'a'), false);
  assert.deepEqual(gitChanges(workspace, repository).map(c => [c.path, c.kind]), [['a.md', 'deleted']]);
});

test('双方新增同一路径算冲突，保留本地后作为修改提交', () => {
  const { workspace, repository } = setup();
  workspace.notes.push({ id: createID(), title: 'c', content: 'C local', updatedAt: Date.now(), folderId: repository.rootFolderId });
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(plan.conflicts.map(c => [c.path, c.local, c.remote]), [['c.md', 'added', 'added']]);
  applySnapshot(workspace, repository, remote(), { keepLocal: new Set(['c.md']) });
  assert.equal(note(workspace, 'c').content, 'C local');
  assert.deepEqual(gitChanges(workspace, repository).map(c => [c.path, c.kind]), [['c.md', 'modified']]);
});
