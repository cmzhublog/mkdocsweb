import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
const pageErrors = new WeakMap<Page, string[]>();
const source = (page: Page) =>
  page.locator('.active-editor').getByRole('textbox', { name: '当前段落 Markdown 源码' });
const body = (page: Page) =>
  page.locator('.active-editor .toastui-editor-ww-container [contenteditable="true"]');
async function saved(page: Page) {
  return (await (await page.request.get('/__fixture/workspace')).json()).workspace;
}
async function note(page: Page, id = 'a') {
  return (await saved(page)).notes.find((n: { id: string }) => n.id === id).content as string;
}
async function sourcePainted(page: Page) {
  await expect
    .poll(() =>
      source(page).evaluate((el: HTMLTextAreaElement) => {
        const r = el.getBoundingClientRect();
        return (
          document.elementFromPoint(
            r.left + Math.min(30, r.width / 2),
            r.top + Math.min(12, r.height / 2),
          ) === el
        );
      }),
    )
    .toBe(true);
}
async function activate(page: Page) {
  await body(page).getByText('加粗内容', { exact: true }).click();
  await expect(source(page)).toBeVisible();
  await sourcePainted(page);
}
async function leave(page: Page) {
  await page.locator('#doc-title').click();
  await expect(source(page)).toBeHidden();
}
test.beforeEach(async ({ context, page }) => {
  const errors: string[] = [];
  pageErrors.set(page, errors);
  page.on('pageerror', (error) => errors.push(error.message));
  await context.addCookies([
    { name: 'editor_fixture', value: randomUUID(), url: 'http://127.0.0.1:5197' },
  ]);
  page.on('dialog', (dialog) => dialog.accept());
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === 'http://127.0.0.1:5197'
      ? route.continue()
      : route.abort(),
  );
  await page.goto('/?app=mkdocsme');
  await expect(page.locator('#doc-title')).toHaveValue('回归文档 A');
  await expect(body(page)).toBeVisible();
});
test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
  expect(JSON.stringify(await saved(page))).not.toMatch(/[\uE000\uE001]/);
});
test('编辑、切换文档、刷新：HTTP 保存确认后内容和格式仍存在', async ({ page }) => {
  await activate(page);
  await source(page).fill('开始 **修改后的内容** 结束。');
  await expect.poll(() => note(page)).toContain('**修改后的内容**');
  await page.getByRole('treeitem', { name: '回归文档 B', exact: true }).click();
  await expect(body(page)).toContainText('文档 B 独立正文。');
  await page.getByRole('treeitem', { name: '回归文档 A', exact: true }).click();
  await expect(body(page).locator('strong')).toHaveText('修改后的内容');
  await page.reload();
  await expect(page.locator('#doc-title')).toHaveValue('回归文档 A');
  await expect(body(page).locator('strong')).toHaveText('修改后的内容');
  expect(await note(page, 'b')).toContain('文档 B 独立正文。');
  expect(await note(page)).toContain('第一段保持不变。');
  expect(await note(page)).toContain('最后一段保持不变。');
});
test('源码中间按 Enter 在光标处拆分，不跳到段尾', async ({ page }) => {
  await activate(page);
  await source(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await source(page).press('Enter');
  await leave(page);
  await expect.poll(() => note(page)).toContain('开始\n\n');
  expect(await note(page)).toContain('**加粗内容** 结束。');
});
test('源码输入的撤销/重做与保存内容一致', async ({ page }) => {
  await activate(page);
  await source(page).press('End');
  await source(page).pressSequentially('追加文字');
  await expect.poll(() => note(page)).toContain('追加文字');
  await source(page).press('ControlOrMeta+z');
  await expect(source(page)).not.toHaveValue(/追加文字/);
  await expect.poll(() => note(page)).not.toContain('追加文字');
  await source(page).press('ControlOrMeta+Shift+z');
  await expect.poll(() => note(page)).toContain('追加文字');
});
test('真实渲染区撤销不会被旧源码层覆盖', async ({ page }) => {
  await activate(page);
  await source(page).fill('开始 **事务撤销** 结束。');
  await leave(page);
  await body(page).getByText('第一段保持不变。', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(body(page).locator('strong')).toHaveText('加粗内容');
  await expect.poll(() => note(page)).not.toContain('事务撤销');
});
test('中文组合输入中不抢焦点、不提交半成品，结束后保存最终文字', async ({ page }) => {
  await activate(page);
  const original = await source(page).inputValue();
  // Deterministic composition protocol coverage; OS input-method candidates are outside browser automation.
  await source(page).evaluate((el: HTMLTextAreaElement, initial) => {
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    el.value = initial + 'zhong';
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: 'zhong',
        isComposing: true,
      }),
    );
  }, original);
  await expect(source(page)).toBeFocused();
  expect(await note(page)).not.toContain('zhong');
  await source(page).press('Enter');
  await expect(source(page)).toBeFocused();
  await source(page).evaluate((el: HTMLTextAreaElement, initial) => {
    el.value = initial + '中文输入完成';
    el.setSelectionRange(el.value.length, el.value.length);
    el.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: '中文输入完成',
        isComposing: true,
      }),
    );
    el.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '中文输入完成' }),
    );
    el.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '中文输入完成' }),
    );
  }, original);
  await expect.poll(() => note(page)).toContain('中文输入完成');
  expect(await note(page)).not.toContain('zhong');
  await page.reload();
  await expect(body(page)).toContainText('中文输入完成');
});

test('初次载入的文档不是可撤销的用户输入', async ({ page }) => {
  const original = await note(page);
  await body(page).getByText('第一段保持不变。', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(body(page)).toContainText('第一段保持不变。');
  await expect(body(page).locator('strong')).toHaveText('加粗内容');
  expect(await note(page)).toBe(original);
});

test('服务端尚未确认时不显示已保存，确认后刷新恢复', async ({ page }) => {
  await activate(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/workspace', async (route) => {
    if (route.request().method() === 'PUT') await gate;
    await route.continue();
  });
  const request = page.waitForRequest(
    (r) => r.url().endsWith('/api/workspace') && r.method() === 'PUT',
  );
  await source(page).fill('开始 **等待确认** 结束。');
  await request;
  await expect(page.locator('#save-state')).not.toContainText('已保存');
  expect(await note(page)).not.toContain('等待确认');
  release();
  await expect(page.locator('#save-state')).toContainText('已保存');
  await page.reload();
  await expect(body(page).locator('strong')).toHaveText('等待确认');
});

test('光标中间回车也能撤销和重做', async ({ page }) => {
  await activate(page);
  const original = await source(page).inputValue();
  await source(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await source(page).press('Enter');
  await expect(source(page)).toHaveValue(/^开始\n\n/);
  await source(page).press('ControlOrMeta+z');
  await expect(source(page)).toHaveValue(original);
  await source(page).press('ControlOrMeta+Shift+z');
  await expect(source(page)).toHaveValue(/^开始\n\n/);
  await expect.poll(() => note(page)).toContain('开始\n\n');
});

test('源码末尾回车保留原段落，并在下一段继续输入', async ({ page }) => {
  await activate(page);
  await source(page).evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await source(page).press('Enter');
  await expect(source(page)).toBeHidden();
  await page.keyboard.type('New paragraph');
  await expect.poll(() => note(page)).toContain('New paragraph');
  expect(await note(page)).toContain('开始 **加粗内容** 结束。');
});

test('切换整篇源码模式再返回，行内修改和格式不丢失', async ({ page }) => {
  await activate(page);
  await source(page).fill('开始 **模式切换** 结束。');
  await page.locator('#source-toggle').click();
  await expect(page.locator('#source-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.active-editor .toastui-editor-md-container')).toContainText(
    '**模式切换**',
  );
  await page.locator('#source-toggle').click();
  await expect(page.locator('#source-toggle')).toHaveAttribute('aria-pressed', 'false');
  await leave(page);
  await expect(body(page).locator('strong')).toHaveText('模式切换');
  await expect.poll(() => note(page)).toContain('**模式切换**');
});

test('纯文本连续输入空格与标点不会误开源码层或吞字', async ({ page }) => {
  await body(page).getByText('第一段保持不变。', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' New paragraph with spaces.');
  await expect(source(page)).toBeHidden();
  await expect.poll(() => note(page)).toContain('New paragraph with spaces.');
});

test('HTTP 环境没有 randomUUID 时源码编辑仍可用', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }),
  );
  await page.reload();
  await activate(page);
  await source(page).fill('开始 **HTTP 兼容** 结束。');
  await expect.poll(() => note(page)).toContain('**HTTP 兼容**');
});

test('点击首行标题进入源码时文字仍可见且可以编辑保存', async ({ page }) => {
  await page.getByRole('treeitem', { name: '标题回归', exact: true }).click();
  await body(page)
    .getByRole('heading', {
      name: '02_gitlab支持git 协议，不支持https 协议或未开放http 端口',
      exact: true,
    })
    .click();
  await expect(source(page)).toBeVisible();
  expect((await source(page).inputValue()).replaceAll('\\', '')).toBe(
    '# 02_gitlab支持git 协议，不支持https 协议或未开放http 端口',
  );
  await sourcePainted(page);
  await source(page).click();
  await source(page).evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await source(page).pressSequentially(' 修改');
  await leave(page);
  await expect(
    body(page).getByRole('heading', {
      name: '02_gitlab支持git 协议，不支持https 协议或未开放http 端口 修改',
      exact: true,
    }),
  ).toBeVisible();
  await expect.poll(() => note(page, 'c')).toContain('修改');
  expect(await note(page, 'c')).toContain('标题后的正文不变。');
});

for (const [level, name] of [
  [2, '二级标题'],
  [3, '三级标题'],
  [4, '四级标题'],
  [5, '五级标题'],
  [6, '六级标题'],
] as const) {
  test(`${level} 级标题滚动后进入源码仍可见并保持字号`, async ({ page }) => {
    await page.getByRole('treeitem', { name: '标题回归', exact: true }).click();
    const heading = body(page).getByRole('heading', { level, name, exact: true });
    const font = await heading.evaluate((el) => getComputedStyle(el).fontSize);
    await heading.click();
    await sourcePainted(page);
    await expect(source(page)).toHaveCSS('font-size', font);
    await expect(source(page)).toHaveValue('#'.repeat(level) + ' ' + name);
    await source(page).click();
    await source(page).fill('#'.repeat(level) + ' ' + name + '修改');
    await leave(page);
    await expect(
      body(page).getByRole('heading', { level, name: name + '修改', exact: true }),
    ).toBeVisible();
    await expect.poll(() => note(page, 'c')).toContain(name + '修改');
  });
}

const clipboardTable =
  '| 组件 | 职责 | 数据保存位置 |\n| --- | --- | --- |\n| Kubernetes | 运行应用 | etcd |\n| Vector Agent | 读取本节点日志 | data_dir |';
async function pasteText(page: Page, text: string, html = '') {
  await body(page).evaluate(
    (el, { text, html }) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      if (html) data.setData('text/html', html);
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }),
      );
    },
    { text, html },
  );
}
async function activeContent(page: Page) {
  const w = await saved(page);
  return w.notes.find((n: { id: string }) => n.id === w.activeId).content as string;
}
test.describe('Markdown 表格粘贴', () => {
  test.beforeEach(async ({ page }) => {
    await page.locator('#new-note').click();
    await expect(page.locator('#doc-title')).toHaveValue('未命名文档');
    await body(page).click();
  });
  for (const spaced of [false, true])
    test(`${spaced ? '行间带空行' : '标准'} Markdown 粘贴后直接渲染表格并可刷新恢复`, async ({
      page,
    }) => {
      await pasteText(page, spaced ? clipboardTable.replaceAll('\n', '\n\n') : clipboardTable);
      await expect(body(page).getByRole('table')).toBeVisible();
      await expect(body(page).getByRole('row')).toHaveCount(3);
      await expect(body(page).getByRole('cell', { name: 'etcd', exact: true })).toBeVisible();
      await expect(source(page)).toBeHidden();
      await expect.poll(() => activeContent(page)).toContain('Kubernetes');
      await expect(page.locator('#save-state')).toContainText('已保存');
      await page.reload();
      await expect(body(page).getByRole('table')).toBeVisible();
      await expect(body(page).getByRole('row')).toHaveCount(3);
    });
});

test('旧版已保存的转义管道段落打开时恢复表格', async ({ page }) => {
  await page.getByRole('treeitem', { name: '旧版粘贴表格', exact: true }).click();
  await expect(body(page).getByRole('table')).toBeVisible();
  await expect(body(page).getByRole('cell', { name: 'data_dir', exact: true })).toBeVisible();
});

test('Markdown 表格粘贴可以一次撤销，其他文档保持不变', async ({ page }) => {
  const original = await note(page);
  await page.locator('#new-note').click();
  await body(page).click();
  await pasteText(page, clipboardTable);
  await expect(body(page).getByRole('table')).toBeVisible();
  await body(page).press('ControlOrMeta+z');
  await expect(body(page).getByRole('table')).toHaveCount(0);
  expect(await note(page)).toBe(original);
});

test('剪贴板已有 HTML 表格时保留原生富文本内容', async ({ page }) => {
  await page.locator('#new-note').click();
  await body(page).click();
  await pasteText(
    page,
    clipboardTable,
    '<table><thead><tr><th>HTML列</th></tr></thead><tbody><tr><td>HTML保留</td></tr></tbody></table>',
  );
  await leave(page);
  await expect(body(page).getByRole('cell', { name: 'HTML保留', exact: true })).toBeVisible();
  await expect(body(page)).not.toContainText('Kubernetes');
});

test('代码块中粘贴 Markdown 表格保持代码原文', async ({ page }) => {
  await page.getByRole('treeitem', { name: '代码粘贴保护', exact: true }).click();
  await body(page).locator('pre').click();
  await pasteText(page, clipboardTable);
  await expect(body(page).getByRole('table')).toHaveCount(0);
  await expect(body(page).locator('pre')).toContainText('| 组件 | 职责 | 数据保存位置 |');
  await expect.poll(() => note(page, 'e')).toContain('```text');
});

test('块快捷键在当前段落上下插行，源码段落也支持且原文保留', async ({ page }) => {
  await body(page).getByText('第一段保持不变。', { exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.type('下方新增段落');
  await expect.poll(() => note(page)).toMatch(/第一段保持不变。\n+下方新增段落/);
  await activate(page);
  await source(page).press('ControlOrMeta+Shift+Enter');
  await page.keyboard.type('上方新增段落');
  await expect.poll(() => note(page)).toMatch(/上方新增段落\n+开始 \*\*加粗内容\*\*/);
  await page.reload();
  await expect(body(page)).toContainText('下方新增段落');
  await expect(body(page).locator('strong')).toHaveText('加粗内容');
});
test('图片保持原生选中，上下方向键可在旁边继续输入', async ({ page }) => {
  await page.getByRole('treeitem', { name: '图片插行回归', exact: true }).click();
  const picture = body(page).getByRole('img', { name: '测试图片', exact: true });
  await expect(picture).toBeVisible();
  await picture.click();
  await expect(source(page)).toBeHidden();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('图片上方');
  await expect.poll(() => note(page, 'f')).toMatch(/^图片上方\n+!\[测试图片\]/);
  await picture.click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('图片下方');
  await expect.poll(() => note(page, 'f')).toMatch(/\n+图片下方/);
  await expect(picture).toBeVisible();
  await page.reload();
  await expect(body(page).getByRole('img', { name: '测试图片', exact: true })).toBeVisible();
  await expect(body(page)).toContainText('图片上方');
  await expect(body(page)).toContainText('图片下方');
});
test('中间留白不插行，文末留白点击复用空行并可续写', async ({ page }) => {
  const original = await note(page);
  const blocks = body(page).locator(':scope > p');
  const count = await blocks.count();
  const first = await blocks.first().boundingBox();
  const second = await blocks.nth(1).boundingBox();
  const root = await body(page).boundingBox();
  if (!first || !second || !root) throw new Error('Missing block layout');
  await page.mouse.click(root.x + 3, (first.y + first.height + second.y) / 2);
  await expect(blocks).toHaveCount(count);
  expect(await note(page)).toBe(original);
  const clickTail = async () => {
    const rect = await blocks.last().boundingBox();
    if (!rect) throw new Error('Missing final block');
    await page.mouse.click(root.x + 3, rect.y + rect.height + 12);
  };
  await clickTail();
  await expect(blocks).toHaveCount(count + 1);
  await clickTail();
  await expect(blocks).toHaveCount(count + 1);
  await page.keyboard.type('文末继续输入');
  await expect.poll(() => note(page)).toMatch(/最后一段保持不变。\n+文末继续输入/);
});
test('文首文末方向键补输入行，普通段落间移动不额外插行', async ({ page }) => {
  const blocks = body(page).locator(':scope > p');
  const count = await blocks.count();
  await blocks.first().click();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('文首续写');
  await expect(blocks).toHaveCount(count + 1);
  await blocks.last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('文末续写');
  await expect(blocks).toHaveCount(count + 2);
  await expect.poll(() => note(page)).toContain('文末续写');
});

test('代码块上下快捷插行不改变代码，插行可撤销', async ({ page }) => {
  await page.getByRole('treeitem', { name: '代码粘贴保护', exact: true }).click();
  const code = body(page).locator('pre');
  await code.click();
  const count = await body(page).locator(':scope > p').count();
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect(body(page).locator(':scope > p')).toHaveCount(count + 1);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(body(page).locator(':scope > p')).toHaveCount(count);
  await code.click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.keyboard.type('代码后续写');
  await expect.poll(() => note(page, 'e')).toContain('代码后续写');
  await expect(code).toHaveText('原始代码');
  await page.reload();
  await expect(body(page).locator('pre')).toHaveText('原始代码');
  await expect(body(page)).toContainText('代码后续写');
});
test('格式段落在文首文末使用方向键续写，不损坏 Markdown', async ({ page }) => {
  await page.getByRole('treeitem', { name: '标题回归', exact: true }).click();
  await body(page).getByRole('heading', { level: 1 }).click();
  await expect(source(page)).toBeVisible();
  await source(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await source(page).press('ArrowUp');
  await page.keyboard.type('标题之前');
  await expect.poll(() => note(page, 'c')).toMatch(/^标题之前\n+# /);
  await expect(body(page).getByRole('heading', { level: 1 })).toContainText('02_gitlab');
});

test.describe('表格行列编辑', () => {
  test.beforeEach(async ({ page }) => {
    await page.getByRole('treeitem', { name: '旧版粘贴表格', exact: true }).click();
    await expect(body(page).getByRole('table')).toBeVisible();
  });
  test('单元格原生编辑，上下加行和左右加列可保存刷新', async ({ page }) => {
    const table = body(page).getByRole('table');
    const tools = page.getByRole('group', { name: '表格编辑', exact: true });
    await table.getByRole('cell', { name: 'Vector', exact: true }).click();
    await expect(source(page)).toBeHidden();
    await expect(tools).toBeVisible();
    await tools.getByRole('button', { name: '下方加行', exact: true }).click();
    await expect(table.getByRole('row')).toHaveCount(3);
    await table.getByRole('cell', { name: 'Vector', exact: true }).click();
    await tools.getByRole('button', { name: '上方加行', exact: true }).click();
    await expect(table.getByRole('row')).toHaveCount(4);
    await table.getByRole('cell', { name: 'Vector', exact: true }).click();
    await tools.getByRole('button', { name: '左侧加列', exact: true }).click();
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    await table.getByRole('cell', { name: 'Vector', exact: true }).click();
    await tools.getByRole('button', { name: '右侧加列', exact: true }).click();
    await expect(table.getByRole('columnheader')).toHaveCount(4);
    await expect(table.getByRole('cell')).toHaveCount(12);
    await table.getByRole('row').last().getByRole('cell').first().click();
    await page.keyboard.type('新增单元格');
    await expect.poll(() => note(page, 'd')).toContain('新增单元格');
    await page.reload();
    await expect(body(page).getByRole('row')).toHaveCount(4);
    await expect(body(page).getByRole('columnheader')).toHaveCount(4);
    await expect(body(page).getByRole('cell', { name: '新增单元格', exact: true })).toBeVisible();
    await expect(body(page).getByRole('cell', { name: 'Vector', exact: true })).toBeVisible();
    await expect(body(page).getByRole('cell', { name: 'data_dir', exact: true })).toBeVisible();
    expect(await note(page)).toContain('第一段保持不变。');
  });
  test('表头下方加行保留表头，行列操作可以逐次撤销和重做', async ({ page }) => {
    const table = body(page).getByRole('table');
    const tools = page.getByRole('group', { name: '表格编辑', exact: true });
    await table.getByRole('columnheader', { name: '组件', exact: true }).click();
    await expect(tools.getByRole('button', { name: '上方加行', exact: true })).toBeDisabled();
    await tools.getByRole('button', { name: '下方加行', exact: true }).click();
    await expect(table.getByRole('row')).toHaveCount(3);
    await expect(table.getByRole('columnheader')).toHaveText(['组件', '职责']);
    await expect(table.getByRole('row').nth(2)).toContainText('Vector');
    await table.getByRole('cell', { name: 'Vector', exact: true }).click();
    await tools.getByRole('button', { name: '右侧加列', exact: true }).click();
    await expect(table.getByRole('columnheader')).toHaveCount(3);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(table.getByRole('columnheader')).toHaveCount(2);
    await expect(table.getByRole('row')).toHaveCount(3);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(table.getByRole('row')).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(table.getByRole('row')).toHaveCount(3);
  });
  test('表格源码仍可修改，切换文档后不误操作旧表格', async ({ page }) => {
    const tools = page.getByRole('group', { name: '表格编辑', exact: true });
    await body(page).getByRole('cell', { name: 'Vector', exact: true }).click();
    await tools.getByRole('button', { name: '表格源码', exact: true }).click();
    await expect(source(page)).toBeVisible();
    await source(page).fill('| 组件 | 职责 |\n| --- | --- |\n| 修改组件 | 修改职责 |');
    await leave(page);
    await expect(body(page).getByRole('cell', { name: '修改组件', exact: true })).toBeVisible();
    await page.getByRole('treeitem', { name: '回归文档 A', exact: true }).click();
    await expect(tools).toBeHidden();
    await expect(body(page).getByRole('table')).toHaveCount(0);
    await page.getByRole('treeitem', { name: '旧版粘贴表格', exact: true }).click();
    await body(page).getByRole('cell', { name: '修改组件', exact: true }).click();
    await tools.getByRole('button', { name: '下方加行', exact: true }).click();
    await expect(body(page).getByRole('row')).toHaveCount(3);
    await expect.poll(() => note(page, 'd')).toContain('修改职责');
  });
});

test('窄屏键盘操作表格控件，单元格格式与邻近正文保持', async ({ page }) => {
  await page.locator('#new-note').click();
  await body(page).click();
  await pasteText(
    page,
    '表格之前。\n\n| 组件 | 职责 |\n| --- | --- |\n| **加粗组件** | 原始职责 |\n\n表格之后。',
  );
  const table = body(page).getByRole('table');
  await expect(table).toBeVisible();
  await page.setViewportSize({ width: 760, height: 800 });
  await table.getByRole('cell', { name: '加粗组件', exact: true }).click();
  const tools = page.getByRole('group', { name: '表格编辑', exact: true });
  const right = tools.getByRole('button', { name: '右侧加列', exact: true });
  await right.focus();
  await right.press('Enter');
  await expect(table.getByRole('columnheader')).toHaveCount(3);
  await expect(table.locator('strong')).toHaveText('加粗组件');
  await expect(body(page)).toContainText('表格之前。');
  await expect(body(page)).toContainText('表格之后。');
  await expect.poll(() => activeContent(page)).toContain('**加粗组件**');
  expect(await activeContent(page)).not.toContain('右侧加列');
  await page.reload();
  await expect(body(page).getByRole('columnheader')).toHaveCount(3);
  await expect(body(page).locator('strong')).toHaveText('加粗组件');
});

test('插入表格按鼠标位置选择列数和行数', async ({ page }) => {
  await page.locator('#new-note').click();
  await body(page).click();
  await page.getByRole('button', { name: '插入表格', exact: true }).click();
  const grid = page.locator('.toastui-editor-popup-add-table .toastui-editor-table-selection');
  await expect(grid).toBeVisible();
  const rect = await grid.boundingBox();
  if (!rect) throw new Error('Missing table picker');
  await page.mouse.move(rect.x + 30, rect.y + 50);
  await expect(page.locator('.toastui-editor-table-description')).toHaveText('2 x 3');
  await page.mouse.click(rect.x + 30, rect.y + 50);
  await expect(body(page).getByRole('columnheader')).toHaveCount(2);
  await expect(body(page).getByRole('row')).toHaveCount(3);
});

for (const [columns, rows] of [
  [1, 2],
  [4, 5],
  [10, 15],
]) {
  test(`精确输入 ${columns} 列 ${rows} 行插入并刷新恢复`, async ({ page }) => {
    await page.locator('#new-note').click();
    await body(page).click();
    await page.getByRole('button', { name: '插入表格', exact: true }).click();
    const picker = page.locator('.table-size-picker');
    await picker.getByRole('spinbutton', { name: '列数', exact: true }).fill(String(columns));
    await picker
      .getByRole('spinbutton', { name: '行数（含表头）', exact: true })
      .fill(String(rows));
    await picker.getByRole('button', { name: '插入', exact: true }).click();
    await expect(picker).toBeHidden();
    const table = body(page).getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveCount(columns);
    await expect(table.getByRole('row')).toHaveCount(rows);
    await table.getByRole('cell').first().click();
    await page.keyboard.type('尺寸回归');
    await expect.poll(() => activeContent(page)).toContain('尺寸回归');
    await page.reload();
    await expect(body(page).getByRole('columnheader')).toHaveCount(columns);
    await expect(body(page).getByRole('row')).toHaveCount(rows);
  });
}
test('表格尺寸拒绝空值和越界，弹窗随窄屏重定位后仍正确选列', async ({ page }) => {
  await page.locator('#new-note').click();
  await body(page).click();
  await page.getByRole('button', { name: '插入表格', exact: true }).click();
  const picker = page.locator('.table-size-picker');
  const columns = picker.getByRole('spinbutton', { name: '列数', exact: true });
  const rows = picker.getByRole('spinbutton', { name: '行数（含表头）', exact: true });
  const insert = picker.getByRole('button', { name: '插入', exact: true });
  for (const value of ['', '0', '11', '2.5']) {
    await columns.fill(value);
    await expect(insert).toBeDisabled();
  }
  await columns.fill('3');
  await rows.fill('1');
  await expect(insert).toBeDisabled();
  await rows.fill('16');
  await expect(insert).toBeDisabled();
  await rows.fill('3');
  await expect(insert).toBeEnabled();
  await page.setViewportSize({ width: 760, height: 700 });
  const cell = picker.locator('[data-columns="4"][data-rows="3"]');
  await cell.hover();
  await expect(picker.locator('.toastui-editor-table-description')).toHaveText('4 x 3');
  await cell.click();
  await expect(body(page).getByRole('columnheader')).toHaveCount(4);
  await expect(body(page).getByRole('row')).toHaveCount(3);
});

test('插入表格按钮有可见图标，默认和窄屏下可打开选择器', async ({ page }) => {
  const button = page.getByRole('button', { name: '插入表格', exact: true });
  await expect(button).toHaveCSS('background-image', /url\(/);
  await expect(button).toHaveCSS('background-position-x', '-283px');
  await button.click();
  await expect(page.locator('.table-size-picker')).toBeVisible();
  await page.locator('#doc-title').click();
  await page.setViewportSize({ width: 760, height: 700 });
  await button.scrollIntoViewIfNeeded();
  await expect(button).toBeInViewport();
  await expect(button).toHaveCSS('background-image', /url\(/);
  await button.click();
  await expect(page.locator('.table-size-picker')).toBeVisible();
});
