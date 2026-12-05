import { WorkspacePortability } from "./workspace-portability.js";
import { isPresetDomain } from "@workspace/contracts";
import { currentTodoRows, isTodoProjectDomain, prepareTodo, prepareTodoMutation, prepareTodoTree, todoSubtreeBasis, TODO_DOMAIN } from "@workspace/todo-list";
import { parseExtension, validateExtensionRecord } from "@workspace/extension-sdk";
import { canonical, type McpPrepared, type ContentValue, type DomainRegistration, type UploadRequest } from "@workspace/contracts";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { SqliteLocalStore, SqliteWorkspaceAuthority } from "@workspace/adapters";
import { DOMAIN_REGISTRY, McpAccess, McpQueries, McpOperations, AuthorityService, describeExportScope, prepareDomainRegistration, prepareDomainEnabled } from "@workspace/core";
import { type JsonObject, type McpGrant } from "@workspace/contracts";
import { WorkspaceSync } from "./workspace-sync.js";
import { TODO_IMAGE_ID, TODO_IMAGE_MAX_BYTES, todoImageIds, validateTodoImage } from "@workspace/todo-list";

export class WorkspaceMcp {
  constructor(private readonly directory: string) {}
  async execute(owner: boolean, secret: string, method: string, input: JsonObject): Promise<unknown> {
    const identity = await new SqliteWorkspaceAuthority(this.directory).inspect();
    if (!identity) throw new Error("工作空间尚未初始化。");
    const store = await SqliteLocalStore.open({ databasePath: join(this.directory, "workspace.sqlite") });
    try {
      const access = new McpAccess(identity.workspaceId, store, () => new Date().toISOString());
      if (owner) {
        if (method === "confirmation" || method === "owner-confirmation") {
          const prepared = await store.mcp<McpPrepared | null>({ method: "prepared", workspaceId: identity.workspaceId, operationId: String(input.operationId) });
          if (!prepared || prepared.confirmation !== "pending") throw new Error("原操作不存在或不再等待确认。");
          if (method === "confirmation") return { workspace: identity, source: prepared.request.audit?.sourceName, object: prepared.request.audit?.summary, domainId: prepared.request.domainId, recordId: prepared.request.recordId, revision: prepared.request.baseRevision };
          if (typeof input.accepted !== "boolean") throw new Error("请选择具体确认或取消。");
          return await store.mcp({ method: "confirm", workspaceId: identity.workspaceId, operationId: prepared.request.operationId, challenge: prepared.challenge!, accepted: input.accepted });
        }
        if (method === "migration-status" || method === "migration-stop" || method === "migration-activate") return await store.authorityControl(identity.workspaceId, identity.authorityId, method === "migration-status" ? "status" : method === "migration-stop" ? "stop" : "activate", input.isolated === true);
        if (method === "export-snapshot") return { workspace: identity, location: "统一位置", snapshot: await store.snapshot(identity.workspaceId, "authority") };
        if (method === "export-scope") return describeExportScope(identity, "authority", "统一位置", await store.exportInventory(identity.workspaceId, "authority"), new Date().toISOString());
        if (method === "grants") return await store.mcp({ method: "grant-list", workspaceId: identity.workspaceId });
        if (method === "calls") {
          const calls = await store.mcp<unknown[]>({ method: "call-list", workspaceId: identity.workspaceId });
          const grants = await store.mcp<McpGrant[]>({ method: "grant-list", workspaceId: identity.workspaceId });
          return [...calls, ...await new WorkspacePortability(this.directory).history(grants)];
        }
        if (method === "grant-create") {
          const domains = input.domains;
          if (!Array.isArray(domains) || !domains.every(d => typeof d === "string")) throw new Error("请选择领域。");
          const registrations = await store.authorityList(identity.workspaceId, DOMAIN_REGISTRY);
          if (domains.some(d => d !== "*" && !registrations.some(r => r.recordId === d)) && !(Array.isArray(input.actions) && input.actions.includes("register"))) throw new Error("授权领域尚未登记。");
          if (input.actions !== undefined && (!Array.isArray(input.actions) || !input.actions.every(a => typeof a === "string"))) throw new Error("授权动作无效。");
          const credential = randomBytes(32).toString("base64url");
          const grant = await access.create(randomUUID(), String(input.name ?? ""), domains as string[], input.actions as string[] | undefined, createHash("sha256").update(credential).digest("hex"));
          return { grant, credential, workspace: identity };
        }
        if (method === "grant-revoke") return await access.revoke(String(input.id ?? ""));
        if (method === "directory") return (await store.authorityList(identity.workspaceId, DOMAIN_REGISTRY)).filter(r => !r.value?.removed);
        throw new Error("所有者管理动作不可用。");
      }
      const grant: McpGrant = await access.authenticate(createHash("sha256").update(secret).digest("hex"));
      const portability = new WorkspacePortability(this.directory);
      if (["workspace-backup", "workspace-restore", "workspace-migration"].includes(method)) return await portability.execute(grant, identity, method, input, store, () => access.authenticate(createHash("sha256").update(secret).digest("hex")));
      const available = (domainId: string) => {
        if (domainId === DOMAIN_REGISTRY) throw new Error("内部登记不属于内容查询。");
        return new WorkspaceSync(this.directory).handler(store, identity.workspaceId, domainId);
      };
      const imageOperation = ["image-add", "image-get", "image-remove"].includes(method);
      if (imageOperation) {
        if (input.workspaceId !== undefined && input.workspaceId !== identity.workspaceId) throw new Error("工作空间不匹配。");
        access.require(grant, TODO_DOMAIN, method === "image-get" ? "read" : "update");
        await available(TODO_DOMAIN);
        const recordId = input.recordId;
        if (typeof recordId !== "string" || !recordId) throw new Error("请提供待办 ID。");
        let imageId = input.imageId;
        if (method === "image-add") {
          if (typeof input.mimeType !== "string" || typeof input.data !== "string" ||
              input.data.length > Math.ceil(TODO_IMAGE_MAX_BYTES / 3) * 4) throw new Error("图片材料无效或超过 20 MB。");
          if (typeof input.operationId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.operationId) ||
              !Number.isSafeInteger(input.revision) || Number(input.revision) < 1) throw new Error("请提供原版本和调用身份。");
          const bytes = Buffer.from(input.data, "base64");
          if (bytes.toString("base64") !== input.data) throw new Error("请提供标准 Base64 图片数据。");
          validateTodoImage(input.mimeType, bytes);
          imageId = createHash("sha256").update(bytes).digest("hex");
          await store.writeTodoImage(identity.workspaceId, imageId, input.mimeType, bytes);
        }
        if (typeof imageId !== "string" || !TODO_IMAGE_ID.test(imageId)) throw new Error("无效的图片 ID。");
        if (method === "image-get") {
          const record = await store.authorityRead({workspaceId: identity.workspaceId, domainId: TODO_DOMAIN, recordId});
          if (!todoImageIds(record?.value?.imageIds).includes(imageId)) throw new Error("当前待办没有关联此图片。");
          const image = await store.readTodoImage(identity.workspaceId, imageId);
          if (!image) throw new Error("图片暂不可用。");
          return { status: "ok", recordId, imageId, mimeType: image.mime, data: Buffer.from(image.bytes).toString("base64") };
        }
        input = { domainId: TODO_DOMAIN, action: "update", mode: method, imageId, recordId,
          revision: input.revision ?? null, operationId: input.operationId ?? null };
        method = "write";
      }
      if (method === "directory") {
        if (!grant.actions.includes("directory")) throw new Error("未授予领域管理查询。");
        const records = await store.authorityList(identity.workspaceId, DOMAIN_REGISTRY);
        return await Promise.all(records.filter(r => !r.value?.removed && (grant.domains.includes("*") || grant.domains.includes(r.recordId))).map(async r => ({ ...r, programAvailable: r.recordId === TODO_DOMAIN || isPresetDomain(r.recordId) || await store.mcp<boolean>({ method: "host-get", workspaceId: identity.workspaceId, domainId: r.recordId }), programTarget: "server" })));
      }
      if (method === "program") {
        const domainId = String(input.domainId), action = String(input.action);
        access.require(grant, domainId, action);
        if (!["install", "remove"].includes(action) || input.target !== "server") return { status: "unavailable", message: "此通道仅管理服务器程序，不能操作其他客户端。", target: "server" };
        if (domainId === TODO_DOMAIN || isPresetDomain(domainId)) throw new Error("内置程序不能单独安装或移除。");
        if (typeof input.operationId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.operationId)) throw new Error("缺少原调用身份。");
        const registration = await store.authorityRead({ workspaceId: identity.workspaceId, domainId: DOMAIN_REGISTRY, recordId: domainId });
        if (!registration?.value) throw new Error("领域未登记。");
        if (action === "install") {
          const definition = parseExtension(JSON.stringify(input.definition));
          if (canonical(definition) !== canonical((registration.value as unknown as DomainRegistration).definition)) throw new Error("补齐材料与原领域不兼容。");
        }
        return await store.mcp({ method: "host-set", workspaceId: identity.workspaceId, domainId, available: action === "install",
          audit: { workspaceId: identity.workspaceId, operationId: grant.id + ":" + input.operationId, sourceId: grant.id, sourceName: grant.name, domainId, action, recordId: domainId,
            summary: action + " · " + domainId + "（仅服务器）", time: new Date().toISOString(), confirmed: false, status: "succeeded", result: { status: "accepted", target: "server", available: action === "install" } } });
      }
      if (method === "write") return await new McpOperations(identity.workspaceId, access, store,
        new AuthorityService(identity, store, id => id === DOMAIN_REGISTRY ? new WorkspaceSync(this.directory).handler(store, identity.workspaceId, id) : available(id)),
        async (raw, audit): Promise<UploadRequest> => {
          const domainId = String(raw.domainId), action = String(raw.action);
          if (["register", "enable", "disable"].includes(action)) {
            const scope = { workspaceId: identity.workspaceId, domainId: DOMAIN_REGISTRY, recordId: domainId };
            const current = await store.authorityRead(scope);
            const old = current?.value as unknown as DomainRegistration | null;
            let value: DomainRegistration;
            if (action === "register") {
              const definition = parseExtension(JSON.stringify(raw.definition));
              if (definition.domainId !== domainId) throw new Error("程序与授权领域身份不匹配。");
              value = prepareDomainRegistration(old, definition, createHash("sha256").update(JSON.stringify(definition)).digest("hex"));
            } else {
              if (!old || Number(raw.revision) !== current?.revision) throw new Error("领域进度已变化，请重新查询。");
              value = prepareDomainEnabled(old, action === "enable", isPresetDomain(domainId) || await store.mcp<boolean>({ method: "host-get", workspaceId: identity.workspaceId, domainId }));
            }
            return { ...scope, authorityId: identity.authorityId, operationId: audit.operationId, baseRevision: current?.revision ?? 0,
              value: value as unknown as JsonObject, changed: action === "register" ? ["program", "enabled"] : ["enabled"], resolution: false, audit: { ...audit, recordId: domainId, summary: action + " · " + domainId + "（工作空间）" } };
          }
          const recordId = action === "create" ? randomUUID() : String(raw.recordId ?? "");
          const current = action === "create" ? null : await store.authorityRead({ workspaceId: identity.workspaceId, domainId, recordId });
          if (action !== "create" && !current?.value) throw new Error("原内容不存在或已删除。");
          if (action !== "create" && (!Number.isSafeInteger(raw.revision) || Number(raw.revision) <= 0)) throw new Error("请提供读取到的原进度。");
          const base = action === "create" ? null : await store.authorityRead({ workspaceId: identity.workspaceId, domainId, recordId }, Number(raw.revision));
          if (action !== "create" && !base?.value) throw new Error("原读取依据不存在。");
          const handler = await available(domainId);
          let value: ContentValue;
          let batch: UploadRequest[] | undefined;
          if (domainId === TODO_DOMAIN) {
            if (action === "update" && (raw.mode === "image-add" || raw.mode === "image-remove")) {
              if (!imageOperation) throw new Error("请使用专用待办图片工具。");
              if (current?.revision !== base?.revision) throw new Error("事项进度已变化，请重新查询。");
              const id = raw.imageId;
              if (typeof id !== "string" || !TODO_IMAGE_ID.test(id)) throw new Error("无效的图片 ID。");
              const ids = todoImageIds(base?.value?.imageIds);
              if (raw.mode === "image-add" && !await store.todoImageInfo(identity.workspaceId, id)) throw new Error("图片尚未保存。");
              value = { ...base!.value!, imageIds: todoImageIds(raw.mode === "image-add" ? [...new Set([...ids, id])] : ids.filter(item => item !== id)) };
            } else if (action === "create" || action === "update" && raw.mode !== undefined) {
              const modes: Record<string, string[]> = { text: ["text"], notes: ["notes"], project: ["project"], prerequisite: ["prerequisiteId"], date: ["dueDate"], repeat: ["frequency", "target", "timezone"], completion: ["completed"], all: ["text", "notes", "project", "prerequisiteId", "dueDate", "frequency", "target", "timezone", "completed"] };
              if (raw.dueDate !== undefined) access.require(grant, domainId, "date");
              if (raw.completed === true || action === "update" && raw.completed === false) access.require(grant, domainId, raw.completed ? "complete" : "restore");
              const mode = action === "create" ? "all" : String(raw.mode);
              const fields = modes[mode];
              if (!fields || !fields.some(field => raw[field] !== undefined)) throw new Error("请选择属性 mode 并提供对应的属性值。");
              if (modes.all!.some(field => raw[field] !== undefined && !fields.includes(field))) throw new Error("属性与 mode 不匹配。");
              const versions = await store.authorityList(identity.workspaceId, domainId);
              if (current && current.revision !== base?.revision) throw new Error("事项进度已变化，请重新查询。");
              const original = versions.map(v => ({workspaceId:v.workspaceId,domainId:v.domainId,recordId:v.recordId,localSequence:v.revision,deleted:v.value===null,payload:v.value}));
              let rows = action === "create" ? [...original, {workspaceId:identity.workspaceId,domainId,recordId,localSequence:0,deleted:false,payload:prepareTodo(raw.text,audit.time)}] : original;
              const commands: import("@workspace/todo-list").TodoCommand[] = [];
              if (action !== "create" && raw.text !== undefined) commands.push({kind:"text",text:raw.text as string});
              if (raw.project !== undefined) {
                const project = raw.project;
                if (project === null) commands.push({ kind: "project", name: "" });
                else {
                  if (typeof project !== "object" || Array.isArray(project) || Object.keys(project).length !== 1) throw new Error("关联项目须提供 name 或 domainId。");
                  if (typeof project.name === "string" && project.name.trim()) commands.push({ kind: "project", name: project.name });
                  else if (typeof project.domainId === "string" && isTodoProjectDomain(project.domainId)) {
                    access.require(grant, project.domainId, "read");
                    const registration = await store.authorityRead({ workspaceId: identity.workspaceId, domainId: DOMAIN_REGISTRY, recordId: project.domainId });
                    const target = registration?.value as unknown as DomainRegistration | undefined;
                    if (!target?.enabled || target.removed) throw new Error("该项目插件当前不可用。");
                    commands.push({ kind: "project", domainId: project.domainId, name: target.displayName ?? target.definition.name });
                  } else throw new Error("关联项目须提供非空名称或有效项目插件 ID。");
                }
              }
              if (raw.notes !== undefined) commands.push({kind:"notes",notes:raw.notes as string});
              if (raw.dueDate !== undefined) commands.push({kind:"date",dueDate:raw.dueDate as string|null});
              if (raw.frequency !== undefined) commands.push({kind:"repeat",frequency:raw.frequency as "day"|"week"|"month"|null,target:Number(raw.target ?? 1),timezone:String(raw.timezone ?? "UTC")});
              else if (raw.target !== undefined || raw.timezone !== undefined) throw new Error("修改重复规则时需要 frequency。");
              if (raw.prerequisiteId !== undefined) commands.push({kind:"prerequisite",recordId:raw.prerequisiteId as string|null});
              if (raw.completed !== undefined) commands.push({kind:"complete",completed:raw.completed as boolean});
              for (const command of commands) {
                const changes = prepareTodoTree(rows,recordId,command,audit.time);
                rows = rows.map(row => { const change = changes.find(change => change.recordId === row.recordId); return change ? {...row,payload:change.value,deleted:change.value===null} : row; });
              }
              value = rows.find(row => row.recordId === recordId)!.payload;
              batch = rows.filter(row => row.recordId !== recordId && canonical(row.payload) !== canonical(original.find(old => old.recordId === row.recordId)?.payload)).map(row => ({
                ...identity,domainId,recordId:row.recordId,operationId:audit.operationId+"~"+row.recordId,baseRevision:versions.find(v=>v.recordId===row.recordId)!.revision,value:row.payload,
                changed:Object.entries(handler.policy?.attributes??{}).filter(([,keys])=>keys.some(key=>canonical(original.find(old=>old.recordId===row.recordId)?.payload?.[key])!==canonical(row.payload?.[key]))).map(([key])=>key),resolution:false,
              }));
              if (!batch.length) batch = undefined;
            }
            else if (action === "update" && raw.project !== undefined) throw new Error("更新关联项目时请使用 project 或 all 模式。");
            else if (action === "create") value = prepareTodo(raw.text, audit.time);
            else {
              const command = action === "update" ? (raw.notes !== undefined ? { kind: "notes", notes: raw.notes } : raw.frequency !== undefined ? { kind: "repeat", frequency: raw.frequency, target: raw.target, timezone: raw.timezone } : { kind: "text", text: raw.text }) : action === "date" ? { kind: "date", dueDate: raw.dueDate } :
                action === "complete" || action === "restore" ? { kind: "complete", completed: action === "complete" } : action === "delete" ? { kind: "delete", confirmed: true } : null;
              if (!command) throw new Error("待办未提供此动作。");
              if ((action==="update" || action==="date") && !base!.value!.repeatFrequency && command.kind !== "repeat") {
                const mutation = prepareTodoMutation(base!.value!,command as import("@workspace/todo-list").TodoCommand,audit.time);
                value = mutation.kind==="delete" ? null : mutation.payload;
              } else {
              const versions = await store.authorityList(identity.workspaceId,domainId);
              if (current?.revision !== base?.revision) throw new Error("原事项进度已变化，请重新查询后操作。");
              const rows = versions.map(v=>({workspaceId:v.workspaceId,domainId:v.domainId,recordId:v.recordId,localSequence:v.revision,deleted:v.value===null,payload:v.value}));
              const prepared = prepareTodoTree(rows,recordId,command.kind==="delete" ? {...command,subtreeBasis:todoSubtreeBasis(rows,recordId)} as import("@workspace/todo-list").TodoCommand : command as import("@workspace/todo-list").TodoCommand,audit.time);
              value = prepared[0]!.value;
              batch = prepared.slice(1).map(item=>({...identity,domainId,recordId:item.recordId,operationId:audit.operationId+"~"+item.recordId,baseRevision:versions.find(v=>v.recordId===item.recordId)!.revision,value:item.value,
                changed:Object.entries(handler.policy?.attributes??{}).filter(([,keys])=>keys.some(k=>canonical(versions.find(v=>v.recordId===item.recordId)?.value?.[k])!==canonical(item.value?.[k]))).map(([key])=>key),resolution:false}));
              if(action==="delete" && prepared.length>1) audit={...audit,summary:"删除父事项及全部 "+(prepared.length-1)+" 条子待办 · "+String(current?.value?.text??recordId).slice(0,200)};
              }
            }
          } else {
            const registration = await store.authorityRead({ workspaceId: identity.workspaceId, domainId: DOMAIN_REGISTRY, recordId: domainId });
            const definition = parseExtension(JSON.stringify((registration!.value as unknown as DomainRegistration).definition));
            if (!["create", "update", "delete"].includes(action) || !definition.actions.includes(action as "create")) throw new Error("领域未声明此动作。");
            if (domainId === "preset.notes" && action !== "delete" && raw.payload === undefined) {
              if (action === "update" && raw.text === undefined && raw.title === undefined) throw new Error("请提供需要修改的标题或正文。");
              const note: JsonObject = action === "create" ? { createdAt: audit.time } : { ...base!.value! };
              for (const field of ["text", "title"]) if (raw[field] !== undefined) note[field] = raw[field]!;
              value = note;
            } else value = action === "delete" ? null : raw.payload as JsonObject;
            if (value !== null) validateExtensionRecord(definition, value);
          }
          handler.validate(value, base?.value ?? null, current === null);
          const changed = Object.entries(handler.policy?.attributes ?? {}).filter(([, keys]) => keys.some(k => canonical(base?.value?.[k]) !== canonical(value?.[k]))).map(([a]) => a);
          return { workspaceId: identity.workspaceId, authorityId: identity.authorityId, domainId, recordId, operationId: audit.operationId,
            baseRevision: base?.revision ?? 0, value, changed, resolution: false, ...(batch ? {batch} : {}),
            audit: { ...audit, recordId, summary: batch?.length && action==="delete" ? audit.summary : action + " · " + String(current?.value?.text ?? current?.value?.title ?? raw.text ?? recordId).slice(0, 256), status: action === "delete" ? "pending-confirmation" : "unconfirmed" } };
        }, () => new Date().toISOString()).write(grant, input);
      if (method === "respond-confirmation") {
        const prepared = await store.mcp<McpPrepared | null>({ method: "prepared", workspaceId: identity.workspaceId, operationId: String(input.operationId) });
        if (!prepared || prepared.request.audit?.sourceId !== grant.id || typeof input.accepted !== "boolean") throw new Error("确认对象或来源无效。");
        return await store.mcp({ method: "confirm", workspaceId: identity.workspaceId, operationId: String(input.operationId), challenge: String(input.challenge), accepted: input.accepted });
      }
      if (method === "list" || method === "get") {
        const result = await new McpQueries(identity.workspaceId, access, store, available).read(grant, String(input.domainId ?? ""), method === "get" ? String(input.recordId ?? "") : undefined);
        if (input.domainId !== TODO_DOMAIN) return result;
        const versions = await store.authorityList(identity.workspaceId, TODO_DOMAIN);
        const effective = currentTodoRows(versions.map(v=>({workspaceId:v.workspaceId,domainId:v.domainId,recordId:v.recordId,localSequence:v.revision,deleted:v.value===null,payload:v.value})),new Date().toISOString());
        const projects = new Map((await store.authorityList(identity.workspaceId, DOMAIN_REGISTRY))
          .filter(row => isTodoProjectDomain(row.recordId) && (grant.domains.includes("*") || grant.domains.includes(row.recordId)) && !row.value?.removed)
          .map(row => [row.recordId, row.value as unknown as DomainRegistration]));
        const project = (version: import("@workspace/contracts").AuthorityVersion) => {
          const effectiveValue = effective.find(row => row.recordId === version.recordId)?.payload ?? null;
          const { projectDomainId, projectName } = effectiveValue ?? {};
          const target = typeof projectDomainId === "string" ? projects.get(projectDomainId) : undefined;
          const association = typeof projectDomainId === "string"
            ? { domainId: projectDomainId, name: target?.displayName ?? target?.definition.name ?? projectName, available: !!target?.enabled }
            : typeof projectName === "string" ? { name: projectName } : null;
          return { ...version, effectiveValue, project: association };
        };
        return {...result, ...(result.record ? {record:project(result.record)} : {}), ...(result.records ? {records:result.records.map(project)} : {})};
      }
      if (method === "status") {
        const call = await store.mcp<import("@workspace/contracts").McpCall | null>({ method: "call-read", workspaceId: identity.workspaceId, operationId: String(input.operationId ?? "").startsWith(grant.id + ":") ? String(input.operationId) : grant.id + ":" + String(input.operationId ?? "") });
        if (call && call.sourceId !== grant.id) throw new Error("不能读取其他来源调用。");
        return call ?? await portability.status(grant, input.operationId) ?? { status: "not-found" };
      }
      if (method === "tools") {
        const domains: string[] = [];
        for (const id of (grant.domains.includes("*") ? (await store.authorityList(identity.workspaceId, DOMAIN_REGISTRY)).filter(r => !r.value?.removed).map(r => r.recordId) : grant.domains)) { try { await available(id); domains.push(id); } catch {} }
        const capabilities: Record<string, readonly string[]> = {};
        for (const id of domains) {
          const r = await store.authorityRead({ workspaceId: identity.workspaceId, domainId: DOMAIN_REGISTRY, recordId: id });
          capabilities[id] = id === TODO_DOMAIN ? ["create", "update", "date", "complete", "restore", "delete"] : (r?.value as unknown as DomainRegistration).definition.actions;
        }
        return { contentProtocol: 2, todoProject: true, todoImages: true, workspace: identity, grant: { name: grant.name, actions: grant.actions }, authorizedDomains: grant.domains, domains, capabilities };
      }
      throw new Error("工具不可用。");
    } finally { await store.close(); }
  }
}
