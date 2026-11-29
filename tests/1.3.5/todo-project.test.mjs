import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";
const require = createRequire(import.meta.url);

test("todo links only to project templates and opens the selected plugin", { timeout: 120000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "preset-plugins-ui-"));
  const env = { ...process.env, WORKSPACE_CLIENT_DIRECTORY: directory, WORKSPACE_SETUP_HIDDEN: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  async function launch() { app = await _electron.launch({ executablePath: require("electron"), args: ["apps/desktop/dist/host/workspace-main.js"], env }); return app.firstWindow(); }
  try {
    let page = await launch();
    await page.getByRole("button", { name: "创建新工作空间", exact: true }).click();
    await page.getByRole("button", { name: "确认创建", exact: true }).click();
    await page.getByRole("button",{name:"返回主页",exact:false}).click();
    await page.getByRole("button", { name: "工作空间", exact: true }).click();
    const notes = () => page.getByTestId("domain-preset.notes");
    await notes().waitFor();
    await page.getByText("＋ 新增插件", { exact: true }).click();
    await page.getByRole("button", { name: "按模板新建插件", exact: true }).click();
    for (let i = 0; i < 2; i++) {
      await page.getByLabel("项目名称", { exact: true }).fill("装修项目");
      await page.getByRole("button", { name: "创建项目插件", exact: true }).click();
      await page.getByLabel("项目名称", { exact: true }).filter({ visible: true }).waitFor();
      await page.waitForFunction(n => document.querySelectorAll('[data-testid^="domain-preset.project."]').length === n, i + 1);
    }
    const projects = () => page.locator('[data-testid^="domain-preset.project."]');
    const projectId = (await projects().first().getAttribute('data-testid')).slice('domain-'.length);
    await page.getByTestId('domain-builtin.todo').getByRole('button', { name: '进入领域', exact: true }).click();
    const input = page.getByLabel('任务内容', { exact: true });
    await input.fill('关联测试待办');
    await input.press('Enter');
    await page.getByTestId('captured-todo').getByRole('button', { name: '关联测试待办', exact: true }).click();
    const details = page.getByTestId('todo-details');
    await details.getByRole('button', { name: '设置关联项目' }).click();
    const picker = details.getByLabel('选择项目插件');
    await picker.waitFor();
    assert.equal(await picker.locator('option').count(), 3);
    await details.getByLabel('手动输入项目名称').fill('手输项目');
    await details.getByRole('button', { name: '保存关联' }).click();
    await details.getByText('手输项目', { exact: true }).waitFor();
    assert.equal(await details.getByRole('button', { name: '手输项目' }).count(), 0);
    await details.getByRole('button', { name: '设置关联项目' }).click();
    await picker.selectOption(projectId);
    await details.getByRole('button', { name: '保存关联' }).click();
    await details.getByRole('button', { name: '装修项目', exact: true }).click();
    await page.locator('.plugin-nav [aria-current="page"]').getByText('装修项目', { exact: false }).waitFor();
    await page.getByRole('button', { name: '返回领域目录', exact: true }).click();
  } finally { if (app) await app.close(); rmSync(directory, { recursive: true, force: true }); }
});
