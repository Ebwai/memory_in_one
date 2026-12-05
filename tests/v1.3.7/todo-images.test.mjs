import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { startWorkspaceServer } from "../../apps/server/dist/transport/server.js";
import { DomainRegistry, SyncEngine } from "../../packages/core/dist/index.js";
import { FileExtensionPrograms, HttpSyncRemote, SqliteLocalStore, recoverArchive, syncTodoImages } from "../../packages/adapters/dist/index.js";
import { prepareTodo, TODO_DOMAIN, todoConflictPolicy, todoDefinition } from "../../packages/todo-list/dist/index.js";
import { catalog } from "../../apps/mcp/tools/catalog.mjs";
import { executeContent } from "../../apps/mcp/tools/content.mjs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

test("offline image survives restart, synchronizes and restores with its original todo", { timeout: 45_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "todo-images-"));
  const token = randomUUID() + randomUUID();
  const serverPath = join(root, "server");
  const server = await startWorkspaceServer({ directory: serverPath, token });
  const desktopPath = join(root, "desktop.sqlite");
  let desktop = await SqliteLocalStore.open({ databasePath: desktopPath });
  const other = await SqliteLocalStore.open({ databasePath: join(root, "other.sqlite") });
  try {
    const response = await fetch(server.url + "/v1/initialize", {
      method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ name: "图片同步", creationId: randomUUID() }),
    });
    const identity = (await response.json()).workspace;
    const authorityPath = join(serverPath, "workspace.sqlite");
    const previous = new DatabaseSync(authorityPath);
    try {
      previous.exec("DROP TABLE todo_image_chunks; DROP TABLE todo_images; PRAGMA user_version = 5");
    } finally { previous.close(); }
    const remote = new HttpSyncRemote(server.url, token);
    assert.deepEqual(await remote.inspect(), identity);
    const registry = new DomainRegistry(identity.workspaceId, desktop, new FileExtensionPrograms(join(root, "programs")));
    await registry.register(todoDefinition, "register");
    await registry.setEnabled(TODO_DOMAIN, true, "enable");
    const original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII=", "base64");
    const bytes = Uint8Array.from(original);
    const imageId = createHash("sha256").update(bytes).digest("hex");
    const scope = { workspaceId: identity.workspaceId, domainId: TODO_DOMAIN, recordId: "offline-picture" };
    const payload = { ...prepareTodo("带图片的离线待办", new Date().toISOString()), imageIds: [imageId] };
    await assert.rejects(desktop.commit({ ...scope, operationId: "missing-picture", kind: "put", payloadJson: JSON.stringify(payload) }));
    await desktop.writeTodoImage(identity.workspaceId, imageId, "image/png", bytes);
    await desktop.commit({ ...scope, operationId: "offline-save", kind: "put", payloadJson: JSON.stringify(payload) });
    await desktop.close();
    desktop = await SqliteLocalStore.open({ databasePath: desktopPath });
    assert.deepEqual((await desktop.readTodoImage(identity.workspaceId, imageId)).bytes, bytes);
    const policy = domain => domain === TODO_DOMAIN ? todoConflictPolicy : {
      attributes: { enabled: ["enabled", "removed"], program: ["definition", "fingerprint"] },
      validate: () => undefined,
    };
    for (const client of [desktop, other]) {
      const engine = new SyncEngine(identity, client, syncTodoImages(remote, remote, client, identity), policy);
      assert.deepEqual(await engine.run(), []);
      assert.deepEqual((await client.readRecord(scope)).payload.imageIds, [imageId]);
      assert.deepEqual((await client.readTodoImage(identity.workspaceId, imageId)).bytes, bytes);
    }
    assert.equal(await other.readTodoImage("other-space", imageId), null);
    async function mcp(method, body, credential = token) {
      const result = await fetch(server.url + "/v1/mcp/" + method, {
        method: "POST", headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return result.json();
    }
    const { credential } = await mcp("grant-create", { name: "图片验收", domains: [TODO_DOMAIN], actions: ["read", "create", "update"] });
    const { credential: reader } = await mcp("grant-create", { name: "图片只读", domains: [TODO_DOMAIN], actions: ["read"] });
    const names = info => catalog(info).filter(tool => tool.name.startsWith("todo_image_")).map(tool => tool.name);
    assert.deepEqual(names(await mcp("tools", {}, credential)), ["todo_image_add", "todo_image_get", "todo_image_remove"]);
    assert.deepEqual(names(await mcp("tools", {}, reader)), ["todo_image_get"]);
    const { version: task } = await mcp("write", { domainId: TODO_DOMAIN, action: "create", operationId: "new-task", text: "Agent 添加图片" }, credential);
    const add = { recordId: task.recordId, revision: task.revision, operationId: "add-image", data: original.toString("base64"), mimeType: "image/png" };
    assert.equal((await mcp("image-add", add, reader)).status, "rejected");
    const added = await mcp("image-add", add, credential);
    assert.equal(added.status, "accepted");
    assert.deepEqual(added.version.value.imageIds, [imageId]);
    const filePath = join(root, "fixture.png");
    await writeFile(filePath, original);
    const { data, ...references } = add;
    assert.deepEqual(await executeContent((method, body) => mcp(method, body, credential),
      "todo_image_add", { ...references, filePath }), added);
    const selected = { recordId: task.recordId, imageId };
    assert.equal((await mcp("image-get", selected, reader)).data, add.data);
    const client = new Client({ name: "todo-image-test", version: "1.0.0" });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath,
        args: ["apps/mcp/protocol/main.mjs"], env: { WORKSPACE_MCP_URL: server.url, WORKSPACE_MCP_TOKEN: reader, NODE_NO_WARNINGS: "1" } }));
      const result = await client.callTool({ name: "todo_image_get", arguments: selected });
      assert.deepEqual(result.content, [{ type: "image", mimeType: "image/png", data: add.data }]);
    } finally { await client.close(); }
    assert.equal((await mcp("image-remove", { ...selected, operationId: "stale-remove", revision: task.revision }, credential)).status, "rejected");
    const removed = await mcp("image-remove", { ...selected, operationId: "remove-image", revision: added.version.revision }, credential);
    assert.deepEqual(removed.version.value.imageIds, []);
    assert.equal((await mcp("image-get", selected, reader)).status, "rejected");
    assert.equal((await mcp("image-get", { recordId: scope.recordId, imageId }, reader)).data, add.data);
    const authority = await SqliteLocalStore.open({ databasePath: authorityPath });
    try {
      const current = await authority.authorityRead(scope);
      const old = await fetch(server.url + "/v1/sync/upload", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ ...scope, authorityId: identity.authorityId, operationId: "old-edit", baseRevision: current.revision,
          value: { ...prepareTodo("旧端改字", current.value.createdAt) } }),
      });
      assert.equal((await old.json()).status, "rejected");
      assert.deepEqual((await authority.authorityRead(scope)).value.imageIds, [imageId]);
      const snapshot = await authority.snapshot(identity.workspaceId, "authority");
      const restore = join(root, "restored");
      await recoverArchive({ workspace: identity, location: server.url, snapshot }, restore, true);
      const restored = await SqliteLocalStore.open({ databasePath: join(restore, "workspace.sqlite") });
      try {
        assert.deepEqual((await restored.authorityRead(scope)).value.imageIds, [imageId]);
        assert.deepEqual((await restored.readTodoImage(identity.workspaceId, imageId)).bytes, bytes);
      } finally { await restored.close(); }
    } finally { await authority.close(); }
  } finally {
    await desktop.close(); await other.close(); await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
