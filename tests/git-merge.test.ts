import test from 'node:test';
import assert from 'node:assert/strict';
import { applySnapshot, attachRepository, gitChanges, planMerge } from '../src/github.ts';
import { createID } from '../src/ids.ts';
import type { GitSnapshot } from '../src/git-types.ts';
import { ensureFolderPath, type Workspace } from '../src/documents.ts';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const base = (): GitSnapshot => ({
  owner: 'demo',
  repo: 'notes',
  branch: 'main',
  headSha: sha(1),
  treeSha: sha(2),
  files: [
    { path: 'a.md', content: 'A1', sha: sha(10), mode: '100644' },
    { path: 'b.md', content: 'B1', sha: sha(11), mode: '100644' },
  ],
  allPaths: ['a.md', 'b.md'],
});
const remote = (): GitSnapshot => ({
  ...base(),
  headSha: sha(3),
  treeSha: sha(4),
  files: [
    { path: 'a.md', content: 'A2', sha: sha(12), mode: '100644' },
    { path: 'b.md', content: 'B2', sha: sha(13), mode: '100644' },
    { path: 'c.md', content: 'C1', sha: sha(14), mode: '100644' },
  ],
  allPaths: ['a.md', 'b.md', 'c.md'],
});
function setup() {
  const workspace: Workspace = {
    folders: [],
    notes: [{ id: 'local', title: '本地', content: '不上传', updatedAt: 1 }],
    activeId: 'local',
  };
  const repository = attachRepository(workspace, base());
  return { workspace, repository };
}
const note = (workspace: Workspace, title: string) =>
  workspace.notes.find((n) => n.title === title)!;

test('独立改动自动合并：远端更新应用，本地修改保留', () => {
  const { workspace, repository } = setup();
  note(workspace, 'a').content = 'A local';
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(
    plan.conflicts.map((c) => [c.path, c.local, c.remote]),
    [['a.md', 'modified', 'modified']],
  );
  assert.deepEqual(plan.adopt, ['b.md', 'c.md']);
  applySnapshot(workspace, repository, remote(), { keepLocal: new Set(['a.md']) });
  assert.equal(note(workspace, 'a').content, 'A local');
  assert.equal(note(workspace, 'b').content, 'B2');
  assert.equal(note(workspace, 'c').content, 'C1');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [['a.md', 'modified']],
  );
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
  workspace.notes = workspace.notes.filter((n) => n.title !== 'a');
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(
    plan.conflicts.map((c) => [c.path, c.local, c.remote]),
    [['a.md', 'deleted', 'modified']],
  );
  applySnapshot(workspace, repository, remote(), { skipCreate: new Set(['a.md']) });
  assert.equal(
    workspace.notes.some((n) => n.title === 'a'),
    false,
  );
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [['a.md', 'deleted']],
  );
});

test('双方新增同一路径算冲突，保留本地后作为修改提交', () => {
  const { workspace, repository } = setup();
  workspace.notes.push({
    id: createID(),
    title: 'c',
    content: 'C local',
    updatedAt: Date.now(),
    folderId: repository.rootFolderId,
  });
  const plan = planMerge(workspace, repository, remote());
  assert.deepEqual(
    plan.conflicts.map((c) => [c.path, c.local, c.remote]),
    [['c.md', 'added', 'added']],
  );
  applySnapshot(workspace, repository, remote(), { keepLocal: new Set(['c.md']) });
  assert.equal(note(workspace, 'c').content, 'C local');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [['c.md', 'modified']],
  );
});

// GitHub clone normally returns unloaded files. Preserve deletions even when the
// unchanged remote entry is hydrated from the previous SHA cache.
function unrelatedRemoteUpdate(): GitSnapshot {
  const snapshot = base();
  return {
    ...snapshot,
    headSha: sha(3),
    treeSha: sha(4),
    files: [
      { ...snapshot.files[0], content: undefined },
      { ...snapshot.files[1], content: 'B2', sha: sha(13) },
    ],
  };
}

test('本地删除、远端仅修改其他文件：删除保留，后续拉取仍不恢复', () => {
  const { workspace, repository } = setup();
  workspace.notes = workspace.notes.filter((n) => n.title !== 'a');
  const snapshot = unrelatedRemoteUpdate();
  const plan = planMerge(workspace, repository, snapshot);
  assert.deepEqual(plan.conflicts, []);
  applySnapshot(workspace, repository, snapshot, { keepLocal: plan.keepLocal });
  assert.equal(
    workspace.notes.some((n) => n.title === 'a'),
    false,
  );
  assert.equal(note(workspace, 'b').content, 'B2');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [['a.md', 'deleted']],
  );
  assert.equal(repository.headSha, snapshot.headSha);
  const next = {
    ...snapshot,
    headSha: sha(5),
    treeSha: sha(6),
    files: [snapshot.files[0], { ...snapshot.files[1], content: 'B3', sha: sha(15) }],
  };
  applySnapshot(workspace, repository, next, {
    keepLocal: planMerge(workspace, repository, next).keepLocal,
  });
  assert.equal(
    workspace.notes.some((n) => n.title === 'a'),
    false,
  );
  assert.equal(note(workspace, 'b').content, 'B3');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [['a.md', 'deleted']],
  );
});

test('本地重命名、远端更新其他文件：保留新名称和文档 ID，不恢复旧文件', () => {
  const { workspace, repository } = setup();
  const renamed = note(workspace, 'a');
  renamed.title = 'renamed';
  const snapshot = unrelatedRemoteUpdate();
  applySnapshot(workspace, repository, snapshot, {
    keepLocal: planMerge(workspace, repository, snapshot).keepLocal,
  });
  assert.equal(
    workspace.notes.some((n) => n.title === 'a'),
    false,
  );
  assert.equal(note(workspace, 'renamed').id, renamed.id);
  assert.equal(note(workspace, 'renamed').content, 'A1');
  assert.equal(note(workspace, 'b').content, 'B2');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [
      ['a.md', 'deleted'],
      ['renamed.md', 'added'],
    ],
  );
});

test('本地移动嵌套目录、远端更新其他文件：不重建原目录和文件', () => {
  const workspace: Workspace = { folders: [], notes: [], activeId: '' };
  const snapshot = base();
  const initial: GitSnapshot = {
    ...snapshot,
    files: [
      { ...snapshot.files[0], path: 'guide/a.md' },
      { ...snapshot.files[0], path: 'guide/sub/c.md', content: 'C1', sha: sha(16) },
      snapshot.files[1],
    ],
    allPaths: ['guide/a.md', 'guide/sub/c.md', 'b.md'],
  };
  const repository = attachRepository(workspace, initial);
  const guide = workspace.folders.find((f) => f.name === 'guide')!;
  const ids = [note(workspace, 'a').id, note(workspace, 'c').id];
  guide.parentId = ensureFolderPath(workspace, ['archive'], repository.rootFolderId);
  const next: GitSnapshot = {
    ...initial,
    headSha: sha(3),
    treeSha: sha(4),
    files: initial.files.map((f) =>
      f.path === 'b.md' ? { ...f, content: 'B2', sha: sha(13) } : { ...f, content: undefined },
    ),
  };
  const plan = planMerge(workspace, repository, next);
  assert.deepEqual(plan.conflicts, []);
  applySnapshot(workspace, repository, next, { keepLocal: plan.keepLocal });
  assert.deepEqual(
    workspace.notes
      .filter((n) => n.title === 'a' || n.title === 'c')
      .map((n) => n.id)
      .sort(),
    ids.sort(),
  );
  assert.equal(workspace.folders.filter((f) => f.name === 'guide').length, 1);
  assert.equal(note(workspace, 'b').content, 'B2');
  assert.deepEqual(
    gitChanges(workspace, repository).map((c) => [c.path, c.kind]),
    [
      ['archive/guide/a.md', 'added'],
      ['archive/guide/sub/c.md', 'added'],
      ['guide/a.md', 'deleted'],
      ['guide/sub/c.md', 'deleted'],
    ],
  );
});

test('本地删除与远端修改冲突，明确选远端时仍可恢复文档', () => {
  const { workspace, repository } = setup();
  workspace.notes = workspace.notes.filter((n) => n.title !== 'a');
  const snapshot = remote();
  const plan = planMerge(workspace, repository, snapshot);
  assert.equal(
    plan.conflicts.some((c) => c.path === 'a.md' && c.local === 'deleted'),
    true,
  );
  applySnapshot(workspace, repository, snapshot, { keepLocal: plan.keepLocal });
  assert.equal(note(workspace, 'a').content, 'A2');
  assert.deepEqual(gitChanges(workspace, repository), []);
});

test('双方都删除同一文件时，合并后不产生多余删除或重建', () => {
  const { workspace, repository } = setup();
  workspace.notes = workspace.notes.filter((n) => n.title !== 'a');
  const snapshot = unrelatedRemoteUpdate();
  snapshot.files = snapshot.files.filter((f) => f.path !== 'a.md');
  snapshot.allPaths = ['b.md'];
  const plan = planMerge(workspace, repository, snapshot);
  assert.deepEqual(plan.conflicts, []);
  applySnapshot(workspace, repository, snapshot, { keepLocal: plan.keepLocal });
  assert.equal(
    workspace.notes.some((n) => n.title === 'a'),
    false,
  );
  assert.deepEqual(gitChanges(workspace, repository), []);
});
