import type { DatabaseSync } from "node:sqlite";
import type { JsonObject, ReplicationCommand } from "@workspace/contracts";

const chunkBytes = 256 * 1024;
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
type ImageReader = { prepare(sql: string): { get(...parameters: (string | number)[]): Record<string, unknown> | undefined } };

function checkIdentity(workspaceId: string, imageId: string): void {
  if (!workspaceId.trim() || !/^[a-f0-9]{64}$/.test(imageId)) throw new Error("Invalid image identity");
}

export function getImageInfo(db: ImageReader, workspaceId: string, imageId: string): { mime: string; length: number } | null {
  checkIdentity(workspaceId, imageId);
  const row = db.prepare("SELECT mime, byte_length FROM todo_images WHERE workspace_id=? AND image_id=?").get(workspaceId, imageId);
  return row ? { mime: String(row.mime), length: Number(row.byte_length) } : null;
}

export function getImageChunk(db: ImageReader, workspaceId: string, imageId: string, offset: number): Uint8Array | null {
  checkIdentity(workspaceId, imageId);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % chunkBytes !== 0) throw new Error("Invalid image offset");
  const bytes = db.prepare("SELECT bytes FROM todo_image_chunks WHERE workspace_id=? AND image_id=? AND position=?")
    .get(workspaceId, imageId, offset / chunkBytes)?.bytes;
  return bytes instanceof Uint8Array ? bytes : null;
}

export function writeTodoImage(db: DatabaseSync, image: Extract<ReplicationCommand, { method: "image-write" }>): void {
  const { workspaceId, imageId, mime, bytes } = image;
  checkIdentity(workspaceId, imageId);
  if (!imageTypes.has(mime) || !(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > 20_000_000) {
    throw new Error("Invalid image content");
  }
  const existing = db.prepare("SELECT mime, byte_length FROM todo_images WHERE workspace_id=? AND image_id=?").get(workspaceId, imageId);
  if (existing) {
    if (existing.mime !== mime || existing.byte_length !== bytes.length ||
        !readTodoImage(db, workspaceId, imageId)?.bytes.every((byte, index) => byte === bytes[index])) {
      throw new Error("Image identity already exists with different content");
    }
    return;
  }
  db.prepare("INSERT INTO todo_images VALUES (?, ?, ?, ?)").run(workspaceId, imageId, mime, bytes.length);
  const insert = db.prepare("INSERT INTO todo_image_chunks VALUES (?, ?, ?, ?)");
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    insert.run(workspaceId, imageId, offset / chunkBytes, bytes.subarray(offset, offset + chunkBytes));
  }
}

export function readTodoImage(db: ImageReader, workspaceId: string, imageId: string): { mime: string; bytes: Uint8Array } | null {
  checkIdentity(workspaceId, imageId);
  const image = db.prepare("SELECT mime, byte_length FROM todo_images WHERE workspace_id=? AND image_id=?").get(workspaceId, imageId);
  if (!image) return null;
  const bytes = new Uint8Array(Number(image.byte_length));
  const chunk = db.prepare("SELECT bytes FROM todo_image_chunks WHERE workspace_id=? AND image_id=? AND position=?");
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    const value = chunk.get(workspaceId, imageId, offset / chunkBytes)?.bytes;
    if (!(value instanceof Uint8Array) || value.length !== Math.min(chunkBytes, bytes.length - offset)) {
      throw new Error("Incomplete image content");
    }
    bytes.set(value, offset);
  }
  return { mime: String(image.mime), bytes };
}

export function snapshotImageIds(tables: Readonly<Record<string, readonly JsonObject[]>>): Set<string> {
  const ids = new Set<string>();
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if ("imageIds" in value && Array.isArray(value.imageIds)) {
      for (const id of value.imageIds) {
        if (typeof id === "string" && /^[a-f0-9]{64}$/.test(id)) ids.add(id);
      }
    }
    for (const child of Object.values(value)) visit(child);
  }
  const todoSequences = new Set((tables.pending_operations ?? []).filter(row => row.domain_id === "builtin.todo").map(row => row.sequence));
  for (const name of ["pending_operations", "local_records", "replica_progress", "authority_versions", "retained_conflicts", "operation_delivery"]) {
    for (const row of tables[name] ?? []) {
      if (name === "operation_delivery" ? !todoSequences.has(row.sequence) : row.domain_id !== "builtin.todo") continue;
      for (const [key, value] of Object.entries(row)) {
        if (key.endsWith("_json") && typeof value === "string") visit(JSON.parse(value));
      }
    }
  }
  return ids;
}

export function captureImageRows(db: DatabaseSync, workspaceId: string, tables: Record<string, JsonObject[]>): void {
  const ids = snapshotImageIds(tables);
  if (!ids.size) return;
  tables.todo_images = [];
  tables.todo_image_chunks = [];
  const metadata = db.prepare("SELECT * FROM todo_images WHERE workspace_id=? AND image_id=?");
  const chunk = db.prepare("SELECT workspace_id,image_id,position,hex(bytes) AS bytes FROM todo_image_chunks WHERE workspace_id=? AND image_id=? AND position=?");
  for (const id of [...ids].sort()) {
    const row = metadata.get(workspaceId, id) as JsonObject | undefined;
    if (!row) throw new Error("备份缺少待办图片，请先同步。");
    tables.todo_images.push(row);
    for (let offset = 0; offset < Number(row.byte_length); offset += chunkBytes) {
      const value = chunk.get(workspaceId, id, offset / chunkBytes) as JsonObject | undefined;
      if (typeof value?.bytes !== "string" || value.bytes.length !== 2 * Math.min(chunkBytes, Number(row.byte_length) - offset)) {
        throw new Error("备份图片内容不完整。");
      }
      tables.todo_image_chunks.push(value);
    }
  }
}

export function decodeImageChunk(value: unknown): Uint8Array {
  if (typeof value !== "string" || value.length > chunkBytes * 2 || !/^(?:[a-fA-F0-9]{2})+$/.test(value)) {
    throw new Error("备份图片块无效。");
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export function verifyImageRows(db: ImageReader, workspaceId: string, tables: Readonly<Record<string, readonly JsonObject[]>>): void {
  const ids = snapshotImageIds(tables);
  if (ids.size !== (tables.todo_images?.length ?? 0)) throw new Error("备份的待办图片引用不完整。");
  for (const id of ids) {
    if (!readTodoImage(db, workspaceId, id)) throw new Error("备份缺少待办图片。");
  }
}
