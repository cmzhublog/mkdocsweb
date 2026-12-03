import { api } from './api';
import { changeReview } from './git-diff-view';
import { imageReference } from './images';
import type { Workspace } from './documents';
import {
  applySnapshot,
  attachRepository,
  GitHubClient,
  GitDocumentLoader,
  gitChanges,
  parseCloneUrl,
  planMerge,
  repositoryFiles,
  repositoryPath,
  type MergePlan,
} from './github';
import type { GitChange, GitRepository } from './git-types';

const esc = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function createGitPanel(
  workspace: Workspace,
  hooks: {
    changed: (noteId?: string, folderId?: string, refreshEditors?: boolean) => void;
    notify: (message: string) => void;
    sync: () => Promise<boolean>;
  },
) {
  const dialog = document.createElement('dialog');
  dialog.className = 'git-dialog';
  document.body.append(dialog);
  const tokens = new Map<string, string>();
  const tokenKey = (r: { owner: string; repo: string }) =>
    `${r.owner.toLowerCase()}/${r.repo.toLowerCase()}`;
  const loader = new GitDocumentLoader(
    workspace,
    (repository) => new GitHubClient(tokens.get(tokenKey(repository)) ?? ''),
  );
  let selectedId = '';
  let busy = false;
  let reviewed: GitChange[] | null = null;
  const repo = () => workspace.repositories?.find((r) => r.id === selectedId);
  const field = (id: string) => dialog.querySelector<HTMLInputElement>(`#${id}`)!;
  const status = (message: string, error = false) => {
    const el = dialog.querySelector<HTMLElement>('#git-status')!;
    el.textContent = message;
    el.classList.toggle('git-error', error);
  };
  function rememberToken(repository: { owner: string; repo: string }) {
    const value = field('git-token').value.trim();
    if (value) tokens.set(tokenKey(repository), value);
  }
  async function syncLatest() {
    const current = repo();
    if (current) rememberToken(current);
    if (await hooks.sync()) status('已同步其他页面的最新数据。');
  }
  function tokenFor(repository: { owner: string; repo: string }) {
    const key = tokenKey(repository);
    const token = field('git-token').value.trim() || tokens.get(key) || '';
    if (token) tokens.set(key, token);
    return token;
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    dialog
      .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
        'input, button, select',
      )
      .forEach((el) => (el.disabled = true));
    try {
      await action();
    } catch (error) {
      status(error instanceof Error ? error.message : '操作失败，请稍后重试。', true);
    } finally {
      busy = false;
      dialog
        .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
          'input, button, select',
        )
        .forEach((el) => (el.disabled = false));
      const push = dialog.querySelector<HTMLButtonElement>('#git-push');
      if (push) push.disabled = !reviewed?.length;
    }
  }
  function renderPreview(repository: GitRepository, changes: GitChange[]) {
    const list = dialog.querySelector<HTMLElement>('#git-changes')!;
    list.replaceChildren(
      changeReview(repository, changes, (sha) =>
        new GitHubClient(tokenFor(repository)).readFile(repository, sha),
      ),
    );
    dialog.querySelector<HTMLButtonElement>('#git-push')!.disabled = !changes.length;
  }
  function askMerge(plan: MergePlan): Promise<Map<string, 'local' | 'remote'> | null> {
    const kind = (value: string) =>
      value === 'added' ? '新增' : value === 'deleted' ? '删除' : '修改';
    return new Promise((resolve) => {
      const mergeDialog = document.createElement('dialog');
      mergeDialog.className = 'git-merge-dialog';
      mergeDialog.innerHTML = `<form method="dialog">
        <h2>合并远端更新</h2>
        <p class="git-help">以下文件在本地和远端都被修改。默认保留本地；选择“使用远端”会用远端内容覆盖本页。</p>
        <div class="git-merge-list">${plan.conflicts.map((conflict) => `<label class="git-merge-row"><span class="git-merge-path">${esc(conflict.path)}</span><span class="git-merge-kinds">本地${kind(conflict.local)} · 远端${kind(conflict.remote)}</span><select data-merge="${esc(conflict.path)}"><option value="local">保留本地</option><option value="remote">使用远端</option></select></label>`).join('')}</div>
        <div class="dialog-actions"><button value="cancel">取消</button><button value="confirm" class="primary">应用合并</button></div>
      </form>`;
      document.body.append(mergeDialog);
      mergeDialog.addEventListener('close', () => {
        let result: Map<string, 'local' | 'remote'> | null = null;
        if (mergeDialog.returnValue === 'confirm') {
          result = new Map();
          mergeDialog
            .querySelectorAll<HTMLSelectElement>('select[data-merge]')
            .forEach((select) =>
              result!.set(select.dataset.merge!, select.value === 'remote' ? 'remote' : 'local'),
            );
        }
        mergeDialog.remove();
        resolve(result);
      });
      mergeDialog.showModal();
    });
  }
  function render() {
    reviewed = null;
    const repository = repo();
    dialog.innerHTML = `<form method="dialog"><div class="git-heading"><h2>GitHub 仓库</h2><button value="cancel" aria-label="关闭 GitHub 面板" class="git-close">×</button></div>
      <label class="git-label">当前仓库<select id="git-selected"><option value="">导入新仓库…</option>${(workspace.repositories ?? []).map((r) => `<option value="${esc(r.id)}" ${r.id === selectedId ? 'selected' : ''}>${esc(`${r.owner}/${r.repo} · ${r.branch}`)}</option>`).join('')}</select></label>
      ${repository ? `<div class="git-repository-info"><strong>${esc(repository.owner)}/${esc(repository.repo)}</strong><span>分支 ${esc(repository.branch)}</span></div>` : `<label class="git-label">Clone 地址<input id="git-url" placeholder="https://github.com/用户名/文档仓库.git" autocomplete="off" /></label><label class="git-label">分支（留空使用默认分支）<input id="git-branch" placeholder="例如 main" autocomplete="off" /></label>`}
      <label class="git-label">GitHub 访问令牌 <span>公开仓库导入可留空；私有仓库和 push 需要填写</span><input id="git-token" type="password" placeholder="留空使用当前账号已加密保存的令牌" autocomplete="off" spellcheck="false" /></label>
      <p class="git-help">令牌通过 ${location.protocol === 'https:' ? 'HTTPS' : 'HTTP'} 发送至后端，以 AES-256-GCM 加密保存，仅供当前账号访问 GitHub，不包含在文档备份中。填写后执行导入、拉取或 push 即保存；留空沿用已保存令牌。请授予目标仓库 Contents 读写权限。</p>
      ${repository ? `<div class="git-actions"><button type="button" id="git-pull">拉取最新</button><button type="button" id="git-review">检查更改</button><button type="button" id="git-forget">删除已存令牌</button></div><div id="git-changes" aria-label="待提交更改"></div><label class="git-label">提交说明<input id="git-message" value="更新 Markdown 文档" maxlength="500" /></label><p class="git-help">仅提交该仓库文件夹内的文档。重命名或移动文件会改变仓库路径，删除也会同步；其他类型文件保持不变。</p><button type="button" id="git-push" class="primary" disabled>提交并 push</button>` : '<button type="button" id="git-clone" class="primary">导入仓库</button>'}
      <p id="git-status" role="status" aria-live="polite"></p></form>`;
    dialog.querySelector<HTMLSelectElement>('#git-selected')!.onchange = (event) => {
      selectedId = (event.target as HTMLSelectElement).value;
      render();
    };
    if (!repository) {
      dialog.querySelector<HTMLButtonElement>('#git-clone')!.onclick = () =>
        run(async () => {
          const parsed = parseCloneUrl(field('git-url').value);
          status('正在读取仓库目录…');
          const snapshot = await new GitHubClient(tokenFor(parsed)).clone(
            field('git-url').value,
            field('git-branch').value,
          );
          if (
            workspace.repositories?.some(
              (r) =>
                r.owner.toLowerCase() === snapshot.owner.toLowerCase() &&
                r.repo.toLowerCase() === snapshot.repo.toLowerCase() &&
                r.branch === snapshot.branch,
            )
          )
            throw new Error('该仓库分支已经导入，请切换到已有连接进行拉取。');
          const connected = attachRepository(workspace, snapshot);
          selectedId = connected.id;
          hooks.changed(undefined, connected.rootFolderId);
          render();
          dialog.close();
          hooks.notify(`已载入 ${snapshot.files.length} 份文档的目录，点击文件时读取内容。`);
        });
    } else {
      dialog.querySelector<HTMLButtonElement>('#git-forget')!.onclick = () =>
        run(async () => {
          await api('/git/credential', 'DELETE', {
            repository: `${repository.owner}/${repository.repo}`,
          });
          tokens.delete(tokenKey(repository));
          field('git-token').value = '';
          status('当前账号为此仓库保存的令牌已删除。');
        });
      dialog.querySelector<HTMLButtonElement>('#git-review')!.onclick = () =>
        run(async () => {
          await syncLatest();
          const target = repo();
          if (!target) return;
          reviewed = gitChanges(workspace, target);
          renderPreview(target, reviewed);
          status(
            reviewed.length
              ? `共 ${reviewed.length} 项更改。可展开查看内容，确认后提交。`
              : '文档与导入时的版本一致。',
          );
        });
      dialog.querySelector<HTMLButtonElement>('#git-pull')!.onclick = () =>
        run(async () => {
          await syncLatest();
          const repository = repo();
          if (!repository) return;
          const client = new GitHubClient(tokenFor(repository));
          const localChanges = gitChanges(workspace, repository);
          status(localChanges.length ? '正在拉取，并与本地改动合并…' : '正在拉取最新版本…');
          const snapshot = await client.clone(
            `https://github.com/${repository.owner}/${repository.repo}.git`,
            repository.branch,
          );
          if (!localChanges.length) {
            if (gitChanges(workspace, repository).length)
              throw new Error('拉取期间文档发生了变化，本地内容未被覆盖。');
            applySnapshot(workspace, repository, snapshot);
            hooks.changed(undefined, repository.rootFolderId, true);
            render();
            status('已更新目录；已打开且未变更的文档继续使用缓存。');
            return;
          }
          const plan = planMerge(workspace, repository, snapshot);
          if (plan.conflicts.some((conflict) => conflict.binary))
            throw new Error('本地与远端同时修改了图片文件，暂不支持合并，请先提交或手动处理。');
          let choices = new Map<string, 'local' | 'remote'>();
          if (plan.conflicts.length) {
            const answer = await askMerge(plan);
            if (!answer) {
              status('已取消合并，本地内容未改变。');
              return;
            }
            choices = answer;
          }
          for (const conflict of plan.conflicts) {
            if (choices.get(conflict.path) !== 'remote') continue;
            const file = snapshot.files.find((item) => item.path === conflict.path);
            if (file && file.content === undefined) {
              try {
                file.content = await client.readFile(repository, file.sha);
              } catch {
                /* keep lazy loading on open */
              }
            }
          }
          const keepLocal = new Set(plan.keepLocal);
          const skipCreate = new Set<string>();
          for (const conflict of plan.conflicts) {
            if (choices.get(conflict.path) !== 'local') continue;
            if (conflict.local === 'deleted') skipCreate.add(conflict.path);
            else keepLocal.add(conflict.path);
          }
          applySnapshot(workspace, repository, snapshot, { keepLocal, skipCreate });
          hooks.changed(undefined, repository.rootFolderId, true);
          render();
          status(
            `已合并：应用远端 ${plan.adopt.length} 项，保留本地 ${keepLocal.size} 项${plan.conflicts.length ? `，处理冲突 ${plan.conflicts.length} 项` : ''}。请检查更改后提交。`,
          );
        });
      dialog.querySelector<HTMLButtonElement>('#git-push')!.onclick = () =>
        run(async () => {
          await syncLatest();
          const repository = repo();
          if (!repository) return;
          const changes = gitChanges(workspace, repository);
          if (JSON.stringify(changes) !== JSON.stringify(reviewed))
            throw new Error('更改清单发生了变化，请重新检查更改。');
          const outgoing = repositoryFiles(workspace, repository);
          status('正在检查远端版本并提交文档…');
          const result = await new GitHubClient(tokenFor(repository)).push(
            repository,
            changes,
            field('git-message').value,
          );
          const oldPaths = new Set(
            [...repository.files, ...(repository.imageFiles ?? [])].map((f) => f.path),
          );
          repository.files = outgoing
            .filter((f) => /\.(md|markdown|txt)$/i.test(f.path))
            .map((f) => ({ ...f, sha: f.sha ?? '' }));
          repository.imageFiles = outgoing
            .filter((f) => !/\.(md|markdown|txt)$/i.test(f.path))
            .map(({ base64: _base64, ...f }) => ({
              ...f,
              sha: result.blobs?.[f.path] ?? f.sha ?? '',
            }));
          for (const asset of workspace.images ?? []) {
            const note = workspace.notes.find((n) => n.id === asset.noteId);
            if (!note) continue;
            const path = repositoryPath(workspace, repository, note);
            if (path === null) continue;
            const imagePath =
              (path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '') +
              imageReference(asset);
            const baseline = repository.imageFiles.find((f) => f.path === imagePath);
            if (baseline?.sha)
              asset.remote = { repositoryId: repository.id, path: imagePath, sha: baseline.sha };
          }
          repository.allPaths = [
            ...repository.allPaths.filter((path) => !oldPaths.has(path)),
            ...outgoing.map((f) => f.path),
          ];
          repository.headSha = result.headSha;
          repository.treeSha = result.treeSha;
          for (const note of workspace.notes) {
            if (note.remote?.repositoryId !== repository.id) continue;
            const path = repositoryPath(workspace, repository, note);
            if (path !== null) note.remote.path = path;
          }
          hooks.changed();
          render();
          status(`已 push 到 ${repository.branch}，提交 ${result.headSha.slice(0, 7)}。`);
          hooks.notify('文档已提交并 push 到 GitHub。');
        });
    }
  }
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    const password = dialog.querySelector<HTMLInputElement>('#git-token');
    const selected = repo();
    if (password?.value.trim() && selected) tokens.set(tokenKey(selected), password.value.trim());
    if (password) password.value = '';
  });
  return {
    loadNote(noteId: string) {
      return loader.load(noteId);
    },
    async open(folderId: string | null, noteId: string) {
      const note = workspace.notes.find((n) => n.id === noteId);
      const findRepository = (id: string | null | undefined): GitRepository | undefined => {
        const seen = new Set<string>();
        while (id && !seen.has(id)) {
          seen.add(id);
          const connected = workspace.repositories?.find((r) => r.rootFolderId === id);
          if (connected) return connected;
          id = workspace.folders.find((f) => f.id === id)?.parentId;
        }
      };
      const selected = findRepository(folderId) ?? findRepository(note?.folderId);
      selectedId = selected?.id ?? workspace.repositories?.[0]?.id ?? '';
      render();
      dialog.showModal();
      try {
        if (await hooks.sync()) {
          reviewed = null;
          render();
          status('已同步其他页面的最新数据。');
        }
      } catch (error) {
        status(error instanceof Error ? error.message : '同步最新数据失败。', true);
      }
    },
  };
}
