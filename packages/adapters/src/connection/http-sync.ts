import type { PullPage, SyncRemote, UploadRequest, UploadResult, WorkspaceIdentity } from "@workspace/contracts";
import { HttpWorkspaceLocation, workspaceServiceUrl } from "../workspace/http-location.js";
import { decodeImageBytes, encodeImageBytes, type TodoImageData, type TodoImageRemote } from "./todo-image-sync.js";

export class HttpSyncRemote implements SyncRemote, TodoImageRemote {
  private readonly base: URL;
  constructor(url: string, private readonly token: string, private readonly device?: { id: string; name: string }) { this.base = workspaceServiceUrl(url); }
  inspect(): Promise<WorkspaceIdentity | null> { return new HttpWorkspaceLocation(this.base.href, this.token).inspect(); }
  private async request(path: string, input: unknown): Promise<unknown> {
    const response = await fetch(new URL(path, this.base), { method: "POST", redirect: "error", signal: AbortSignal.timeout(path.startsWith("v1/sync/image") ? 60000 : 5000),
      headers: { authorization: "Bearer " + this.token, "content-type": "application/json" }, body: JSON.stringify(input) });
    if (response.status === 401 || response.status === 403) throw new Error("接入凭据无效或权限不足；本机内容保留，尚未同步。");
    if (!response.ok) throw new Error("统一位置未返回完整结果，请核对原操作；本机内容保留。");
    const text = await response.text();
    if (text.length > 16 * 1024 * 1024) throw new Error("同步响应过大，未推进本机进度。");
    return JSON.parse(text) as unknown;
  }
  async upload(request: UploadRequest): Promise<UploadResult> {
    if (request.batch !== undefined) {
      const capability = await this.request("v1/sync/capabilities", {}) as { atomicProtocol?: number };
      if (capability.atomicProtocol !== 1) throw new Error("统一位置尚不支持整体操作，请升级服务后接续；本机成果保留。");
    }
    const result = await this.request("v1/sync/upload", { ...request, imageProtocol: 1 }) as UploadResult;
    if (!["accepted", "conflict", "rejected"].includes(result?.status)) throw new Error("无法核对统一位置回执。");
    if (result.status !== "rejected" && (!result.version || result.version.workspaceId !== request.workspaceId || result.version.domainId !== request.domainId || ![request.recordId,...(request.batch??[]).map(r=>r.recordId)].includes(result.version.recordId) || !Number.isSafeInteger(result.version.revision) || result.version.revision < 1)) throw new Error("回执身份不匹配，原操作保留。");
    if (result.status === "accepted" && (result.version.revision <= request.baseRevision || !Array.isArray(result.version.changed))) throw new Error("确认进度回执无效，原操作保留。");
    if (result.status === "rejected" && typeof result.message !== "string") throw new Error("拒绝结果不完整，原操作保留。");
    return result;
  }
  async topology(workspace: WorkspaceIdentity): Promise<{ id: string; name: string; seenAt: string; online: boolean }[]> {
    return await this.request("v1/sync/topology", workspace) as { id: string; name: string; seenAt: string; online: boolean }[];
  }
  async putImage(identity: WorkspaceIdentity, id: string, image: TodoImageData): Promise<void> {
    const scope = { workspaceId: identity.workspaceId, authorityId: identity.authorityId, id };
    const existing = await this.request("v1/sync/image-info", scope) as { length?: number };
    if (existing.length === image.bytes.length) return;
    await this.request("v1/sync/image-put", { ...scope, mime: image.mime, bytes: encodeImageBytes(image.bytes) });
  }
  async getImage(identity: WorkspaceIdentity, id: string): Promise<TodoImageData | null> {
    const scope = { workspaceId: identity.workspaceId, authorityId: identity.authorityId, id };
    const image = await this.request("v1/sync/image-info", scope) as { mime?: string; length?: number };
    if (typeof image.mime !== "string" || !Number.isSafeInteger(image.length) || image.length! < 1 || image.length! > 20_000_000) return null;
    const bytes = new Uint8Array(image.length!);
    for (let offset = 0; offset < bytes.length; offset += 262144) {
      const result = await this.request("v1/sync/image-chunk", { ...scope, offset }) as { bytes?: string };
      if (typeof result.bytes !== "string") throw new Error("图片下载未完成，请重试。");
      const chunk = decodeImageBytes(result.bytes);
      if (chunk.length !== Math.min(262144, bytes.length - offset)) throw new Error("图片下载不完整，请重试。");
      bytes.set(chunk, offset);
    }
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("") !== id) {
      throw new Error("图片下载校验失败，请重试。");
    }
    return { mime: image.mime, bytes };
  }
  async pull(workspaceId: string, authorityId: string, cursor: number): Promise<PullPage> {
    const result = await this.request("v1/sync/pull", { workspaceId, authorityId, cursor, atomicProtocol: 1, imageProtocol: 1, device: this.device }) as PullPage;
    if (!Array.isArray(result?.versions) || !Number.isSafeInteger(result.cursor) || result.cursor < cursor || typeof result.more !== "boolean") throw new Error("进度响应不完整，游标保留。");
    let prior = cursor;
    for (const version of result.versions) {
      if (version.workspaceId !== workspaceId || typeof version.domainId !== "string" || typeof version.recordId !== "string" ||
          !Number.isSafeInteger(version.revision) || version.revision <= prior || !Array.isArray(version.changed) ||
          (version.value !== null && (!version.value || typeof version.value !== "object" || Array.isArray(version.value)))) throw new Error("进度响应身份或顺序无效，游标保留。");
      prior = version.revision;
    }
    if (prior !== result.cursor || (result.more && !result.versions.length)) throw new Error("进度分页不完整，游标保留。");
    return result;
  }
}
