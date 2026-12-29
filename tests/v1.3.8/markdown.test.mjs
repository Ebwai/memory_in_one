import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";

const require = createRequire(import.meta.url);
test("Markdown and desktop pixel UI", { timeout: 120000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), "workspace-progress-window-"));
  const env = { ...process.env, WORKSPACE_CLIENT_DIRECTORY: directory, WORKSPACE_SETUP_HIDDEN: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  let application;
  const launch = () => _electron.launch({ executablePath: process.env.TEST_DESKTOP_EXE || require("electron"), args: process.env.TEST_DESKTOP_EXE ? [] : ["apps/desktop/dist/host/workspace-main.js"], env });
  try {
    application = await launch();
    const page = await application.firstWindow();
    page.setDefaultTimeout(15000);
    await page.getByRole("button", { name: "创建新工作空间", exact: true }).click();
    await page.getByRole("button", { name: "确认创建", exact: true }).click();
    await page.getByRole("button",{name:"返回主页",exact:false}).click();
    const input = page.getByLabel("任务内容", { exact: true });

    const raw = "# 设计评审\n\n**确认细节**，保留 \x60code\x60。\n\n- 检查书签\n- 复核图标\n\n|任务|进度|\n|---|---|\n|设计|完成|\n\n![示例](https://example.org/image.png)";
    for (const text of ["整理 **测试** 结果", raw]) {
      await input.fill(text); await input.press("Enter");
      await page.locator(".todo-open").filter({hasText:text === raw ? "设计评审" : "整理"}).waitFor();
    }
    assert.ok(await page.locator(".plugin-nav .pixel-icon").count()>=2);
    await page.locator(".todo-open").filter({hasText:"设计评审"}).click();
    const title=page.getByTestId("todo-full-text");
    await title.locator("strong").waitFor();
    assert.equal(await title.locator("li").count(),2);
    assert.equal(await title.locator("td").count(),2);
    assert.equal(await title.locator("img").count(),0);
    const toggle=page.getByRole("button",{name:"属性",exact:true});
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    assert.equal(await page.locator(".property-row:visible").count(),0);
    assert.equal(await page.locator(".detail-back svg").count(), 1);
    await page.screenshot({path:"tests/v1.3.8/collapsed.png"});
    await toggle.click();
    const prop=page.locator(".property-row").filter({hasText:"前置关联"});
    await prop.click();
    const size=el=>el.evaluate(n=>getComputedStyle(n).fontSize);
    assert.equal(await size(title),"14px");
    assert.equal(await size(prop.locator("strong")),"13px");
    assert.equal(await size(page.locator(".picker-list button").last()),"12px");
    await page.screenshot({path:"tests/v1.3.8/markdown.png"});
    await page.keyboard.press("Escape");
    await title.click();
    assert.equal(await page.getByRole("textbox",{name:"编辑任务内容"}).inputValue(),raw);
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:"关闭详情"}).click();
    const nav = page.locator(".plugin-nav");
    await nav.getByRole("button",{name:"随记",exact:true}).click();
    await page.getByLabel("随记内容",{exact:true}).fill(raw);
    await page.getByRole("button",{name:"保存领域内容",exact:true}).click();
    await page.locator(".domain-record-content").first().waitFor();
    await page.screenshot({path:"tests/v1.3.8/notes.png"});
    await page.locator(".domain-record-content").first().click();
    await page.locator(".note-preview table").waitFor();
    await page.getByRole("button",{name:"编辑原文"}).click();
    assert.equal(await page.getByLabel("随记正文",{exact:true}).inputValue(),raw);
    await page.getByRole("button",{name:"关闭",exact:true}).click();
    await nav.getByRole("button",{name:"待办",exact:true}).click();
    await page.getByRole("button",{name:"悬浮窗口",exact:true}).click();
    await page.waitForSelector("body.floating");
    await page.locator(".review-heading h2 button").click();
    await page.screenshot({path:"tests/v1.3.8/bookmarks.png"});
    await page.locator('[data-testid="domain-manager"] > select:visible').first().selectOption("preset.notes");
    const heading=page.getByLabel("随记标题（选填）",{exact:true});
    await heading.fill("阅读笔记");
    await heading.press("Enter");
    const body=page.getByLabel("随记内容",{exact:true});
    assert.ok(await body.evaluate(el=>el===document.activeElement));
    await body.fill("一条新的随记");
    await body.press("Control+Enter");
    await page.locator(".domain-record-content").getByText("阅读笔记",{exact:true}).or(page.locator(".domain-record-content").filter({hasText:"阅读笔记"})).first().waitFor();
    await page.screenshot({path:"tests/v1.3.8/notes-floating.png"});
  } finally {
    await application?.close();
    rmSync(directory,{recursive:true,force:true,maxRetries:3});
  }
});
