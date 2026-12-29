import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";

const require = createRequire(import.meta.url);
test("Floating detail keeps its size when editing", { timeout: 120000 }, async () => {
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

    await page.getByRole("button",{name:"悬浮窗口",exact:true}).click();
    await page.waitForSelector("body.floating");
    const input=page.getByLabel("任务内容",{exact:true});
    const text="C++原生 pipeline 中每个节点的限制，包含换行和长路径。\nD:/project/modules/tree/components/longfilename.cpp#L23\nconstexpr size_t kMaxNodes = 64;";
    await input.fill(text);
    await input.press("Enter");
    await page.locator(".todo-open").first().click();
    const panel=page.getByTestId("todo-details");
    const title=page.getByTestId("todo-full-text");
    await title.waitFor();
    const bounds=await panel.boundingBox();
    const height=(await title.boundingBox()).height;
    assert.equal(bounds.y,0);
    assert.equal(bounds.height,await page.evaluate(()=>innerHeight));
    await title.dblclick();
    const edit=panel.getByRole("textbox",{name:"编辑任务内容"});
    await edit.waitFor();
    console.log(bounds,height,await edit.boundingBox());
    assert.deepEqual(await panel.boundingBox(),bounds);
    assert.ok((await edit.boundingBox()).height>=height-2);
    assert.ok(await edit.evaluate(el=>el.scrollHeight<=el.clientHeight+1));
    await edit.fill("短标题");
    assert.deepEqual(await panel.boundingBox(),bounds);
    await edit.press("Escape");
    const toggle=page.getByRole("button",{name:"属性",exact:true});
    assert.equal(await toggle.getAttribute("aria-expanded"),"false");
    assert.equal(await page.locator(".property-row:visible").count(),0);
    await toggle.click();
    for(const label of ["前置关联","重复规则","截止日期"]){
      await panel.locator(".property-row").filter({hasText:label}).click();
      await panel.locator(".prerequisite-options,[data-testid=todo-editor]").waitFor();
      assert.deepEqual(await panel.boundingBox(),bounds);
      await page.keyboard.press("Escape");
      await panel.locator(".prerequisite-options,[data-testid=todo-editor]").waitFor({state:"hidden"});
    }
  } finally {
    await application?.close();
    rmSync(directory,{recursive:true,force:true,maxRetries:3});
  }
});
