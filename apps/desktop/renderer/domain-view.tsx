import { hasMarkdown, RecordMarkdown } from "./record-markdown.js";
import { NOTES_DOMAIN, noteTitle, isProjectDomain, isPresetDomain } from "@workspace/contracts";
import { ConflictPanel } from "./conflict-panel.js";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { DomainEntry, JsonObject, LocalRecord } from "@workspace/contracts";

export interface DomainViewHandle { dirty: boolean; save(): Promise<boolean>; discard(): boolean | Promise<boolean> }
export const DomainView = forwardRef<DomainViewHandle, { domain: DomainEntry }>(function DomainView({ domain }, ref) {
  const notes = domain.definition.domainId === NOTES_DOMAIN;
  const [preview, setPreview] = useState(false);
  const noteDialog = useRef<HTMLDialogElement>(null);
  const preset = isPresetDomain(domain.definition.domainId);
  const project = isProjectDomain(domain.definition.domainId);
  const checklist = domain.definition.domainId.startsWith("preset.checklist.");
  const [kind, setKind] = useState<"idea" | "task">(checklist ? "task" : "idea");
  const conflicts = useRef<DomainViewHandle>(null);
  const [conflictedIds, setConflictedIds] = useState<readonly string[]>([]);
  const editorQueue = useRef(Promise.resolve());
  const [records, setRecords] = useState<readonly LocalRecord[]>([]);
  const [payload, setPayload] = useState<JsonObject>({});
  const [baseSequence, setBaseSequence] = useState<number | null>(null);
  const [recordId, setRecordId] = useState<string>(crypto.randomUUID());
  const [operationId, setOperationId] = useState<string>(crypto.randomUUID());
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [message, setMessage] = useState("");
  const [deleting, setDeleting] = useState<{ recordId: string; operationId: string } | null>(null);
  async function beginRecordEdit(record: LocalRecord) {
    if (busy || dirty || conflictedIds.includes(record.recordId)) return;
    setBusy(true);
    try {
      const result = await window.workspaceSetup.domains({action:"editor-save",domainId:domain.definition.domainId,recordId:record.recordId,baseSequence:record.localSequence,operationId:crypto.randomUUID(),draft:record.payload ?? {}});
      if (!result.ok) { setMessage(result.message); return; }
      if (notes) setPreview(hasMarkdown(String(record.payload?.text ?? "")) || hasMarkdown(String(record.payload?.title ?? "")));
      setPayload(record.payload ?? {}); setRecordId(record.recordId); setBaseSequence(record.localSequence); setOperationId(crypto.randomUUID()); setDirty(true); setMessage("");
    } catch { setMessage("暂时无法保护编辑内容，请重试。"); }
    finally { setBusy(false); }
  }
  async function load() {
    try {
      const result = await window.workspaceSetup.domains({ action: "read-domain", domainId: domain.definition.domainId });
      if (!result.ok) { setMessage(result.message); return; }
      if (result.records) setRecords(result.records);
    } catch { setMessage("读取领域失败，保留已显示内容。"); }
  }
  useEffect(() => { void load(); const updated = () => void load(); window.addEventListener("workspace:replica-updated", updated); return () => window.removeEventListener("workspace:replica-updated", updated); }, []);
  async function discard() { if (busy || uncertain || (conflicts.current && !await conflicts.current.discard())) return false;
    await editorQueue.current;
    const cleared = await window.workspaceSetup.domains({ action: "editor-clear", domainId: domain.definition.domainId, recordId });
    if (!cleared.ok) return false; setPayload({}); setDirty(false); setBaseSequence(null); setRecordId(crypto.randomUUID()); setOperationId(crypto.randomUUID()); return true; }
  async function save(): Promise<boolean> {
    if (conflicts.current?.dirty && !await conflicts.current.save()) return false;
    if (!dirty) return true;
    await editorQueue.current;
    setBusy(true);
    try {
      const result = await window.workspaceSetup.domains({ action: "save-record", domainId: domain.definition.domainId, recordId, operationId, payload, ...(baseSequence === null ? {} : { baseSequence }) });
      if (!result.ok) { setMessage(result.message); return false; }
      if (result.records) setRecords(result.records);
      if (result.save?.status !== "saved-local") {
        setUncertain(result.save?.status !== "not-saved");
        setMessage(result.save?.message ?? "保存结果暂不能确认，请沿原操作核对。"); return false;
      }
      setPayload({}); setDirty(false); setBaseSequence(null); setRecordId(crypto.randomUUID()); setOperationId(crypto.randomUUID()); setUncertain(false);
      setMessage("已保存在本机，待同步。"); return true;
    } catch { setUncertain(true); setMessage("保存结果暂不能确认，请保留当前内容核对原操作。"); return false; }
    finally { setBusy(false); }
  }
  useEffect(() => {
    const record = records.find((entry) => entry.recordId === recordId && !entry.deleted);
    if (!dirty || !record || conflictedIds.includes(recordId)) return;
    editorQueue.current = editorQueue.current.then(async () => {
      try {
        const result = await window.workspaceSetup.domains({ action: "editor-save", domainId: domain.definition.domainId, recordId,
          baseSequence: record.localSequence, operationId: crypto.randomUUID(), draft: payload });
        if (!result.ok) setMessage("编辑保护暂不能确认，当前输入保留。" + result.message);
      } catch { setMessage("编辑保护暂不能确认，当前输入保留。"); }
    });
  }, [payload, dirty, recordId]);
  useEffect(() => {
    const dialog = noteDialog.current;
    if (baseSequence === null) setPreview(false);
    if (notes && baseSequence !== null && dialog && !dialog.open) dialog.showModal();
    else if (baseSequence === null && dialog?.open) dialog.close();
  }, [notes, baseSequence]);
  useImperativeHandle(ref, () => ({ get dirty() { return dirty || busy || uncertain || !!conflicts.current?.dirty; }, save, discard }));
  return <section className="card" data-testid="domain-view" data-notes={notes} data-project-task={project && kind === "task"}><h2>{domain.displayName ?? domain.definition.name}</h2>
    {!notes && <p>当前展示本机成果，接续情况见同步状态。</p>}
    {project && !checklist && <div role="group" aria-label="项目内容"><button disabled={busy || dirty} aria-pressed={kind === "idea"} onClick={() => setKind("idea")}>项目想法</button><button disabled={busy || dirty} aria-pressed={kind === "task"} onClick={() => setKind("task")}>项目待办</button></div>}
    <div hidden={baseSequence !== null} onKeyDown={event => {
      if (!notes || event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        if (!busy && dirty && String(payload.text ?? "").trim()) void save();
      } else if (event.target instanceof HTMLInputElement) {
        event.preventDefault();
        event.currentTarget.querySelector("textarea")?.focus();
      }
    }} className={notes ? "note-sheet" : project && kind === "task" ? "project-entry" : undefined}>
    {notes && <label><input placeholder="标题（选填）" aria-label="随记标题（选填）" value={String(payload.title ?? "")} disabled={busy || uncertain} onChange={event => {
      setPayload({ ...payload, title: event.target.value, createdAt: payload.createdAt ?? new Date().toISOString() }); setDirty(true); setOperationId(crypto.randomUUID());
    }} /></label>}
    {preset && <label>{project ? kind === "idea" ? "想法内容" : "待办内容" : null}<textarea required={notes} onKeyDown={e => { if (project && kind === "task" && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void save(); } }} placeholder={notes ? "写下此刻的想法…" : project && kind === "task" ? "记下一件项目待办…" : undefined} aria-label={project ? kind === "idea" ? "想法内容" : "待办内容" : "随记内容"} value={String(payload.text ?? "")} disabled={busy || uncertain || conflictedIds.includes(recordId)} onChange={e => {
      setPayload({ ...payload, text: e.target.value, createdAt: payload.createdAt ?? new Date().toISOString(), ...(project ? { kind, completed: payload.completed ?? false } : {}) });
      setDirty(true); setOperationId(crypto.randomUUID());
    }} /></label>}
    {(preset ? [] : domain.definition.view.fields).map((field) => {
      const rule = (domain.definition.schema.properties as JsonObject)[field] as JsonObject;
      return <label key={field}>{field}<input aria-label={field} type={rule.type === "boolean" ? "checkbox" : rule.type === "number" ? "number" : "text"}
        value={rule.type === "boolean" ? undefined : String(payload[field] ?? "")} checked={rule.type === "boolean" ? payload[field] === true : undefined} disabled={busy || uncertain || conflictedIds.includes(recordId)}
        onChange={(e) => { setPayload({ ...payload, [field]: rule.type === "boolean" ? e.target.checked : rule.type === "number" ? Number(e.target.value) : e.target.value }); setDirty(true); setOperationId(crypto.randomUUID()); }} /></label>;
    })}
    <button className="domain-save" aria-label={uncertain ? "核对并重试原保存" : "保存领域内容"} disabled={busy || !dirty || notes && !String(payload.text ?? "").trim() || conflictedIds.includes(recordId)} onClick={() => void save()}>{uncertain ? "核对并重试原保存" : notes ? "保存随记" : "保存领域内容"}</button></div>
    {message && <p role="status">{message}</p>}
    {deleting && <div role="group" aria-label="确认删除领域内容"><p>确认删除此条内容？{deleting.recordId}</p><button disabled={busy} onClick={() => {
      setBusy(true);
      void window.workspaceSetup.domains({ action: "delete-record", domainId: domain.definition.domainId, ...deleting }).then((result) => {
        if (!result.ok) setMessage(result.message);
        else { if (result.records) setRecords(result.records); setDeleting(null); setMessage("删除已保存在本机，待同步。"); }
      }).catch(() => setMessage("删除结果暂不能确认，请核对原操作。")).finally(() => setBusy(false));
    }}>确认删除此内容</button><button disabled={busy} onClick={() => setDeleting(null)}>取消删除</button></div>}
    <ConflictPanel ref={conflicts} domain={domain} onPending={setConflictedIds} />
    <ul>{records.filter((record) => !record.deleted && (!project || record.payload?.kind === kind)).sort((a, b) => preset ? (project && kind === "task" ? Number(a.payload?.completed === true) - Number(b.payload?.completed === true) : 0) || String(b.payload?.createdAt ?? "").localeCompare(String(a.payload?.createdAt ?? "")) || a.recordId.localeCompare(b.recordId) : 0).map((record, index, visible) => <li key={record.recordId}>
      {project && kind === "task" && (index === 0 || visible[index - 1]?.payload?.completed !== record.payload?.completed) && <h3>{record.payload?.completed ? "已完成区" : "未完成"}</h3>}
      {project && kind === "task" && <span>{record.payload?.completed ? "已完成" : "未完成"} · </span>}
      <div className="domain-record-content" tabIndex={0} onClick={notes ? () => void beginRecordEdit(record) : undefined} onDoubleClick={notes ? undefined : () => void beginRecordEdit(record)} onKeyDown={e => { if (e.key === "Enter" && baseSequence === null) void beginRecordEdit(record); }}>
      {!notes && recordId === record.recordId && baseSequence !== null ? <div onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !uncertain && !busy) void save(); }} onKeyDown={e => { if (e.key === "Escape") { e.stopPropagation(); void discard(); } if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && preset) { e.preventDefault(); void save(); } }}>
        {preset ? <textarea aria-label="修改内容" autoFocus value={String(payload.text ?? "")} disabled={busy || uncertain} onChange={e => { setPayload({...payload,text:e.target.value}); setOperationId(crypto.randomUUID()); }} /> : domain.definition.view.fields.map(field => <label key={field}>{field}<input aria-label={"修改"+field} value={String(payload[field] ?? "")} disabled={busy || uncertain} onChange={e => { const rule = (domain.definition.schema.properties as JsonObject)[field] as JsonObject; setPayload({...payload,[field]:rule.type === "number" ? Number(e.target.value) : rule.type === "boolean" ? e.target.value === "true" : e.target.value}); setOperationId(crypto.randomUUID()); }}/></label>)}
        {uncertain && <button onClick={() => void save()}>核对并重试原保存</button>}
      </div> : <RecordMarkdown compact={notes} text={notes ? noteTitle(record.payload).trim().split(/\r?\n/)[0]! : String(record.payload?.[domain.definition.view.titleField] ?? "")} />}
      </div>
      {project && kind === "task" && <input type="checkbox" aria-label={record.payload?.completed ? "恢复为未完成" : "完成"} checked={record.payload?.completed === true} disabled={busy || dirty || conflictedIds.includes(record.recordId)} onChange={() => {
        setBusy(true);
        void window.workspaceSetup.domains({ action: "save-record", domainId: domain.definition.domainId, recordId: record.recordId, operationId: crypto.randomUUID(), baseSequence: record.localSequence, payload: { ...record.payload, completed: !record.payload?.completed } }).then(result => {
          if (!result.ok) { setMessage(result.message); return; }
          if (result.records) setRecords(result.records);
          setMessage(result.save?.status === "saved-local" ? "已保存在本机，待同步。" : result.save?.message ?? "操作结果尚待确认。");
        }).catch(() => setMessage("完成状态尚待确认，请刷新核对后继续。")).finally(() => setBusy(false));
      }} />}

      {domain.definition.actions.includes("delete") && <button disabled={busy || dirty || conflictedIds.includes(record.recordId)} onClick={() => setDeleting({ recordId: record.recordId, operationId: crypto.randomUUID() })}>删除</button>}
    </li>)}</ul>
    {notes && <dialog ref={noteDialog} className="note-details" aria-label="随记详情" onCancel={event => { event.preventDefault(); void discard(); }}>
      <h2>随记详情</h2>
      <button type="button" onClick={() => setPreview(!preview)}>{preview ? "编辑原文" : "预览 Markdown"}</button>
      {preview ? <article className="note-preview"><strong><RecordMarkdown compact text={String(payload.title ?? "")} /></strong><div><RecordMarkdown text={String(payload.text ?? "")} /></div></article> : <div className="note-sheet">
      <label><input placeholder="标题（选填）" aria-label="随记详情标题（选填）" value={String(payload.title ?? "")} disabled={busy || uncertain}
        onChange={event => { setPayload({ ...payload, title: event.target.value }); setOperationId(crypto.randomUUID()); }} /></label>
      <label><textarea placeholder="写下此刻的想法…" aria-label="随记正文" required value={String(payload.text ?? "")} disabled={busy || uncertain}
        onChange={event => { setPayload({ ...payload, text: event.target.value }); setOperationId(crypto.randomUUID()); }} /></label>
      </div>}
      {message && <p role="status">{message}</p>}
      <button disabled={busy || !String(payload.text ?? "").trim()} onClick={() => void save()}>保存并关闭</button>
      <button disabled={busy || uncertain} onClick={() => void discard()}>关闭</button>
    </dialog>}
  </section>;
});
