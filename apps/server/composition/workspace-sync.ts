import { isPresetDomain, isProjectDomain, matchesPreset, validatePresetRecord } from "@workspace/contracts";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SqliteLocalStore, SqliteWorkspaceAuthority } from "@workspace/adapters";
import { AuthorityService, DOMAIN_REGISTRY } from "@workspace/core";
import { parseExtension, validateExtensionRecord } from "@workspace/extension-sdk";
import { previousWindowsTodoDefinition, todoConflictPolicy, todoDefinition, TODO_DOMAIN, todoImageIds, validateTodoConflict, validateTodoImage, validateTodoTree } from "@workspace/todo-list";
import { canonical } from "@workspace/contracts";
import type { ContentValue, DomainHandler, DomainRegistration, JsonObject, UploadRequest } from "@workspace/contracts";

import { isCompatibleDomainUpgrade } from "@workspace/contracts";
export class WorkspaceSync {
  constructor(private readonly directory: string) {}
  async image(method: "image-info" | "image-put" | "image-chunk", input: JsonObject): Promise<unknown> {
    const identity = await new SqliteWorkspaceAuthority(this.directory).inspect();
    const id = input?.id;
    if (!identity || input.workspaceId !== identity.workspaceId || input.authorityId !== identity.authorityId ||
        typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new Error("空间或图片身份不匹配。");
    const store = await SqliteLocalStore.open({ databasePath: join(this.directory, "workspace.sqlite") });
    try {
      if (method === "image-info") return await store.todoImageInfo(identity.workspaceId, id) ?? {};
      if (method === "image-chunk") {
        const bytes = await store.todoImageChunk(identity.workspaceId, id, Number(input.offset));
        return bytes ? { bytes: Buffer.from(bytes).toString("base64") } : {};
      }
      if (typeof input.mime !== "string" || typeof input.bytes !== "string" || input.bytes.length > 26_666_668) throw new Error("图片材料无效。");
      const bytes = Buffer.from(input.bytes, "base64");
      validateTodoImage(input.mime, bytes);
      if (createHash("sha256").update(bytes).digest("hex") !== id) throw new Error("图片校验失败。");
      await store.writeTodoImage(identity.workspaceId, id, input.mime, bytes);
      return { saved: true };
    } finally { await store.close(); }
  }
  async handler(store: SqliteLocalStore, workspaceId: string, domainId: string): Promise<DomainHandler> {
    if (domainId === DOMAIN_REGISTRY) {
      const validate = (value: ContentValue, base: ContentValue) => {
        if (!value || typeof value.enabled !== "boolean" || typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint) ||
            Object.keys(value).some((key) => !["definition", "fingerprint", "enabled", "displayName", "removed"].includes(key))) throw new Error("领域登记格式无效。");
        const id = (value.definition as JsonObject)?.domainId;
        if ((value.displayName !== undefined || value.removed !== undefined) && (typeof id !== "string" || !isProjectDomain(id))) throw new Error("仅项目实例支持名称和整体删除。");
        if (value.displayName !== undefined && (typeof value.displayName !== "string" || !value.displayName.trim() || value.displayName.length > 100)) throw new Error("项目名称无效。");
        if (value.removed !== undefined && typeof value.removed !== "boolean" || value.removed === true && value.enabled !== false || base?.removed === true) throw new Error("已删除项目不能恢复或继续变更。");
        if (typeof id === "string" && isPresetDomain(id) && !matchesPreset(value.definition as unknown as import("@workspace/contracts").ExtensionDefinition)) throw new Error("预设模板声明不匹配。");
        if (value.fingerprint !== createHash("sha256").update(JSON.stringify(value.definition)).digest("hex")) throw new Error("领域程序指纹与声明不一致。");
        if ((value.definition as JsonObject)?.domainId === TODO_DOMAIN) {
          if (canonical(value.definition) !== canonical(todoDefinition) && canonical(value.definition) !== canonical(previousWindowsTodoDefinition) && !isCompatibleDomainUpgrade(value.definition as unknown as import("@workspace/contracts").ExtensionDefinition, todoDefinition)) throw new Error("待办程序声明不兼容。");
        } else parseExtension(JSON.stringify(value.definition));
        if (base && (canonical(value.definition) !== canonical(base.definition) || value.fingerprint !== base.fingerprint) && !isCompatibleDomainUpgrade(base.definition as unknown as import("@workspace/contracts").ExtensionDefinition, value.definition as unknown as import("@workspace/contracts").ExtensionDefinition)) throw new Error("不能通过同步覆盖已有领域程序或版本。");
      };
      return { validate, guards: [], policy: { attributes: { enabled: ["enabled", "removed"], name: ["displayName"], program: ["definition", "fingerprint"] }, validate } };
    }
    const registration = await store.authorityRead({ workspaceId, domainId: DOMAIN_REGISTRY, recordId: domainId });
    const value = registration?.value as unknown as DomainRegistration | null;
    if (!registration || value?.removed || !value?.enabled || value.definition.domainId !== domainId) throw new Error("统一位置的领域未登记或已停用，本机成果保留。");
    if (domainId === TODO_DOMAIN) return { policy: todoConflictPolicy, guards: [registration], validate: validateTodoConflict, validateCollection: validateTodoTree };
    if (isPresetDomain(domainId) && !matchesPreset(value.definition)) throw new Error("预设模板声明不匹配。");
    if (!isPresetDomain(domainId) && !await store.mcp<boolean>({ method: "host-get", workspaceId, domainId })) throw new Error("服务器缺少该领域兼容程序，原数据保留。");
    const definition = parseExtension(JSON.stringify(value.definition));
    return { guards: [registration], validate: (payload, base, creating) => {
      if (!definition.actions.includes(payload === null ? "delete" : creating ? "create" : "update")) throw new Error("领域未声明此动作。");
      if (payload !== null) {
        validateExtensionRecord(definition, payload);
        if (isPresetDomain(domainId)) validatePresetRecord(domainId, payload);
      }
      if (base === null && !creating && payload !== null) throw new Error("自定义领域不支持此恢复结果。");
    } };
  }
  async execute(method: "upload" | "pull", raw: unknown): Promise<unknown> {
    const identity = await new SqliteWorkspaceAuthority(this.directory).inspect();
    if (!identity) throw new Error("工作空间尚未初始化。");
    const input = raw as JsonObject;
    if (!input || input.workspaceId !== identity.workspaceId || input.authorityId !== identity.authorityId) throw new Error("空间或权威身份不匹配。");
    const store = await SqliteLocalStore.open({ databasePath: join(this.directory, "workspace.sqlite") });
    try {
      if (method === "pull") {
        if (!Number.isSafeInteger(input.cursor) || Number(input.cursor) < 0) throw new Error("进度游标无效。");
        const page = await store.authorityPull(identity.workspaceId, Number(input.cursor));
        if (input.atomicProtocol !== 1 && page.versions.some(v=>v.related?.length)) throw new Error("客户端尚不支持整棵树的进度，请升级后重新获取。");
        return page;
      }
      const { audit: _untrustedAudit, imageProtocol, ...clean } = raw as UploadRequest & { imageProtocol?: number };
      const request: UploadRequest = clean;
      if (request.domainId === TODO_DOMAIN) {
        for (const entry of [request, ...(request.batch ?? [])]) {
          const current = await store.authorityRead({ workspaceId: identity.workspaceId, domainId: TODO_DOMAIN, recordId: entry.recordId });
          const ids = todoImageIds(entry.value?.imageIds);
          if (imageProtocol !== 1 && (ids.length || todoImageIds(current?.value?.imageIds).length)) {
            return { status: "rejected", reason: "invalid-input", message: "请升级客户端后再修改含图待办。" };
          }
          for (const id of ids) if (!await store.todoImageInfo(identity.workspaceId, id)) {
            return { status: "rejected", reason: "invalid-input", message: "统一位置尚未收到待办图片。" };
          }
        }
      }
      if (request.domainId === DOMAIN_REGISTRY && request.value && (request.value.definition as JsonObject)?.domainId !== request.recordId) throw new Error("领域登记身份不一致。");
      return await new AuthorityService(identity, store, (domainId) => this.handler(store, identity.workspaceId, domainId)).upload(request);
    } finally { await store.close(); }
  }
}
