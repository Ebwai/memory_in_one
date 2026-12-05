import type { JsonObject, LocalRecord, PendingOperation, RetainedConflict, SyncRemote, WorkspaceIdentity } from "@workspace/contracts";

export interface TodoImageData { mime: string; bytes: Uint8Array }
export interface TodoImageStore {
  todoImageInfo(workspaceId: string, id: string): Promise<{ mime: string; length: number } | null>;
  readTodoImage(workspaceId: string, id: string): Promise<TodoImageData | null>;
  writeTodoImage(workspaceId: string, id: string, mime: string, bytes: Uint8Array): Promise<void>;
}
export interface TodoImageRemote {
  putImage(identity: WorkspaceIdentity, id: string, image: TodoImageData): Promise<void>;
  getImage(identity: WorkspaceIdentity, id: string): Promise<TodoImageData | null>;
}

export function encodeImageBytes(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
  }
  return btoa(parts.join(""));
}

export function decodeImageBytes(data: string): Uint8Array {
  return Uint8Array.from(atob(data), byte => byte.charCodeAt(0));
}

function imageIds(value: JsonObject | null): string[] {
  return Array.isArray(value?.imageIds) ? value.imageIds.filter((id): id is string => typeof id === "string") : [];
}

export async function refreshTodoImageCache(pictures: TodoImageRemote, local: TodoImageStore & {
  listRecords(scope: { workspaceId: string; domainId: string }): Promise<readonly LocalRecord[]>;
  listPending(scope: { workspaceId: string; domainId: string }): Promise<readonly PendingOperation[]>;
  listConflicts(scope: { workspaceId: string; domainId: string }): Promise<readonly RetainedConflict[]>;
}, identity: WorkspaceIdentity): Promise<string[]> {
  const workspaceId = identity.workspaceId;
  const scope = { workspaceId, domainId: "builtin.todo" };
  const [rows, operations, conflicts] = await Promise.all([local.listRecords(scope), local.listPending(scope), local.listConflicts(scope)]);
  const values = [...rows.map(row => row.payload), ...operations.map(op => op.payloadJson ? JSON.parse(op.payloadJson) as JsonObject : null),
    ...conflicts.flatMap(conflict => [conflict.comparison.remote?.value ?? null, ...(conflict.remoteHistory ?? []).map(entry => entry.value)])];
  let failures = 0;
  for (const id of new Set(values.flatMap(imageIds))) {
    try {
      if (await local.todoImageInfo(workspaceId, id)) continue;
      const image = await pictures.getImage(identity, id);
      if (!image) { failures++; continue; }
      await local.writeTodoImage(workspaceId, id, image.mime, image.bytes);
    } catch { failures++; }
  }
  return failures ? [`${failures} 张待办图片尚未下载，将在下次同步时重试。`] : [];
}

export function syncTodoImages(remote: SyncRemote, pictures: TodoImageRemote, local: TodoImageStore, identity: WorkspaceIdentity): SyncRemote {
  return {
    inspect: () => remote.inspect(),
    upload: async request => {
      if (request.domainId === "builtin.todo") {
        const values = [request.value, ...(request.batch ?? []).map(entry => entry.value)];
        for (const id of new Set(values.flatMap(imageIds))) {
          const image = await local.readTodoImage(identity.workspaceId, id);
          if (image) await pictures.putImage(identity, id, image);
        }
      }
      return remote.upload(request);
    },
    pull: async (workspaceId, authorityId, cursor) => {
      const page = await remote.pull(workspaceId, authorityId, cursor);
      const todos = page.versions.filter(version => version.domainId === "builtin.todo");
      for (const id of new Set(todos.flatMap(version => [version, ...(version.related ?? [])].flatMap(entry => imageIds(entry.value))))) {
        try {
          if (await local.todoImageInfo(workspaceId, id)) continue;
          const image = await pictures.getImage(identity, id);
          if (image) await local.writeTodoImage(workspaceId, id, image.mime, image.bytes);
        } catch {
          // Import the task and retry its unavailable image from the replica later.
        }
      }
      return page;
    },
  };
}
