import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { _electron } from "playwright-core";

test("Windows pastes a clipboard screenshot into a todo, previews it and saves it", { timeout: 60_000 }, async () => {
  const env = { ...process.env, WORKSPACE_CLIENT_DIRECTORY: mkdtempSync(join(tmpdir(), "todo-paste-")), WORKSPACE_SETUP_HIDDEN: "1" };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ executablePath: createRequire(import.meta.url)("electron"),
    args: ["apps/desktop/dist/host/workspace-main.js"], env });
  try {
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "创建新工作空间", exact: true }).click();
    await page.getByRole("button", { name: "确认创建", exact: true }).click();
    await page.getByRole("button", { name: /返回主页/ }).click();
    await page.getByLabel("任务内容", { exact: true }).fill("粘贴截图");
    await page.getByLabel("任务内容", { exact: true }).press("Enter");
    const row = page.getByRole("button", { name: /^粘贴截图/ });
    await row.click();
    const detail = page.getByTestId("todo-details");
    const picker = page.waitForEvent("filechooser");
    await detail.getByRole("button", { name: "＋ 添加图片", exact: true }).click();
    await (await picker).setFiles([]);
    if (await detail.locator('input[type="file"]').isVisible()) throw new Error("Native file input is visible");
    await detail.locator(".inspector-notes").dblclick();
    const note = detail.getByLabel("任务备注", { exact: true });
    await note.fill("文字备注");
    await app.evaluate(async ({ clipboard, ClipboardItem }, data) => {
      const old = await clipboard.read();
      globalThis.beforeTodoImagePaste = await Promise.all(old.map(async item =>
        new ClipboardItem(Object.fromEntries(await Promise.all(item.types.map(async type => [type, await item.getType(type)]))))));
      await clipboard.write([new ClipboardItem({ "image/png": new Blob([Buffer.from(data, "base64")], { type: "image/png" }) })]);
    }, "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=");
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.paste());
    await detail.getByText("图片 1/9").waitFor();
    await detail.getByRole("button", { name: "保存图片修改" }).click();
    await detail.getByRole("button", { name: "保存图片修改" }).waitFor({ state: "detached", timeout: 6000 })
      .catch(async error => { throw new Error(await detail.innerText(), { cause: error }); });
    await detail.getByRole("button", { name: "关闭详情" }).click();
    await row.click();
    await detail.getByText("图片 1/9").waitFor();
    await detail.getByText("文字备注").waitFor();
    const thumbnail = detail.locator(".todo-image-grid img");
    await thumbnail.click();
    await detail.locator("dialog[open] img").waitFor();
    await page.waitForFunction(() => document.querySelector("dialog[open] img")?.naturalWidth === 2);
    await page.keyboard.press("Escape");
    await thumbnail.hover();
    const remove = detail.getByRole("button", { name: "移除第 1 张图片", exact: true });
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".todo-image-remove")).opacity === "1");
    const geometry = await remove.evaluate(button => {
      const frame = button.getBoundingClientRect();
      const mark = button.querySelector(".todo-image-cross").getBoundingClientRect();
      const image = button.closest(".todo-image-tile").querySelector("img").getBoundingClientRect();
      return {
        top: frame.top - image.top,
        right: image.right - frame.right,
        centerX: mark.left + mark.width / 2 - frame.left - frame.width / 2,
        centerY: mark.top + mark.height / 2 - frame.top - frame.height / 2,
      };
    });
    assert.deepEqual(geometry, { top: 4, right: 4, centerX: 0, centerY: 0 });
    await remove.click();
    await detail.getByText("图片 0/9").waitFor();
    await detail.getByRole("button", { name: "撤销", exact: true }).click();
    await thumbnail.hover();
    await remove.click();
    await detail.getByRole("button", { name: "保存图片修改" }).click();
    await detail.getByRole("button", { name: "保存图片修改" }).waitFor({ state: "detached" });
    await detail.getByRole("button", { name: "关闭详情" }).click();
    await row.click();
    await detail.getByText("图片 0/9").waitFor();
  } finally {
    await app.evaluate(async ({ clipboard }) => {
      if (globalThis.beforeTodoImagePaste?.length) await clipboard.write(globalThis.beforeTodoImagePaste);
      else if (globalThis.beforeTodoImagePaste) clipboard.clear();
    }).catch(() => undefined);
    await app.close();
  }
});
