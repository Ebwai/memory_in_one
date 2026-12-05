import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

test("Android creates a todo with an image, previews it and removes it", { timeout: 35_000 }, async () => {
  const adb = (...args) => execFileSync("adb", args, { encoding: "utf8" }).trim();
  const port = adb("forward", "tcp:0", "localabstract:webview_devtools_remote_" + adb("shell", "pidof", "com.workspace.mobile"));
  let socket;
  try {
    const [page] = await (await fetch("http://127.0.0.1:" + port + "/json")).json();
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let id = 0;
    function evaluate(expression) {
      return new Promise((resolve, reject) => {
        const requestId = ++id;
        const handler = event => {
          const reply = JSON.parse(event.data);
          if (reply.id !== requestId) return;
          socket.removeEventListener("message", handler);
          if (reply.result?.exceptionDetails) reject(new Error(reply.result.exceptionDetails.exception?.description));
          else resolve(reply.result?.result?.value);
        };
        socket.addEventListener("message", handler);
        socket.send(JSON.stringify({ id: requestId, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
      });
    }
    async function waitFor(expression) {
      for (let attempt = 0; attempt < 30; attempt++) {
        if (await evaluate(expression)) return;
        await delay(250);
      }
      assert.fail("Android UI condition was not met: " + expression);
    }
    const fixture = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=";
    await evaluate(`(async () => {
      const c = __workspaceClient, space = await c.createLocal("图片模拟器验收");
      const imageId = await c.writeTodoImage(space.identity.workspaceId, "image/png", Uint8Array.from(atob(${JSON.stringify(fixture)}), c => c.charCodeAt(0)));
      await c.addTodo("模拟器待办图片", undefined, { id: crypto.randomUUID(), payload: { notes: "图片备注", imageIds: [imageId] } });
      await c.sync();
      location.reload();
    })()`).catch(error => { if (!String(error).includes("context")) throw error; });
    if (await evaluate('Array.from(document.querySelectorAll("button")).some(b => b.textContent.includes("返回主页"))')) {
      await evaluate('Array.from(document.querySelectorAll("button")).find(b => b.textContent.includes("返回主页")).click()');
    }
    await waitFor('Array.from(document.querySelectorAll("button.task")).some(b => b.textContent.includes("模拟器待办图片"))');
    await evaluate('Array.from(document.querySelectorAll("button.task")).find(b => b.textContent.includes("模拟器待办图片")).click()');
    await waitFor('document.querySelector(".todo-image-grid img")?.naturalWidth === 2');
    await evaluate('document.querySelector(".todo-image-grid img").click()');
    await waitFor('document.querySelector(".todo-image-preview[open] img")?.naturalWidth === 2');
    await evaluate('window.dispatchEvent(new Event("android:back"))');
    await waitFor('!document.querySelector(".todo-image-preview[open]")');
    await evaluate('document.querySelector(".todo-image-remove").click()');
    await waitFor('document.querySelector(".todo-images").textContent.includes("图片 0/9")');
    await evaluate('document.querySelector("[aria-label=保存修改]").click()');
    await waitFor('!document.querySelector(".record-card")');
    const ids = await evaluate('__workspaceClient.rows("builtin.todo").then(rows => rows.find(r => r.payload?.text === "模拟器待办图片")?.payload.imageIds)');
    assert.deepEqual(ids, []);
  } finally {
    socket?.close();
    adb("forward", "--remove", "tcp:" + port);
  }
});
