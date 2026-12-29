import { RecordMarkdown } from "./record-markdown.js";
import { TodoImages } from "@workspace/ui";
import { TODO_IMAGE_LIMIT, TODO_IMAGE_MAX_BYTES, todoImageIds, todoSubtree, todoSubtreeBasis } from "@workspace/todo-list";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { DomainEntry, LocalRecord } from "@workspace/contracts";
import type { DomainViewHandle } from "./domain-view.js";
import type { ProgressResult, useTodoProgress } from "./use-todo-progress.js";
import { isTodoProjectDomain, prepareTodoMutation, projectTodo } from "@workspace/todo-list";

export const TodoDetails = forwardRef<DomainViewHandle, {
  domains: readonly DomainEntry[]; onProject(domain: DomainEntry): void;
  initialDelete?: boolean; records: readonly LocalRecord[]; canComplete: boolean; conflicted?: boolean; snapshot: LocalRecord; today: string; onClose(): void; onMissing(recordId: string): void; progress: ReturnType<typeof useTodoProgress>;
}>(function TodoDetails({ domains, onProject, initialDelete, snapshot, today, onClose, onMissing, progress, conflicted, records, canComplete }, ref) {
  const [record, setRecord] = useState(snapshot);
  const [phase, setPhase] = useState<"loading" | "ready" | "missing" | "error">(progress.locked(snapshot.recordId) ? "ready" : "loading");
  const [message, setMessage] = useState("");
  const [imageDraft, setImageDraft] = useState<string[]>();
  const [imageBusy, setImageBusy] = useState(false);
  const imageIds = imageDraft ?? todoImageIds(record.payload?.imageIds);
  const readImage = useCallback(async (imageId: string, retry?: boolean) => {
    if (retry) await window.workspaceSetup.sync("now");
    const result = await window.workspaceSetup.domains({ action: "todo-image-read", workspaceId: snapshot.workspaceId, imageId });
    if (!result.ok) throw new Error(result.message);
    return result.image ?? null;
  }, [snapshot.workspaceId]);
  async function addImages(files: readonly File[]) {
    if (locked || imageBusy) return;
    setImageBusy(true);
    const next = [...imageIds];
    let failures = 0, skipped = 0;
    try {
      for (const file of files) {
        if (next.length >= TODO_IMAGE_LIMIT) { skipped++; continue; }
        try {
          if (file.size > TODO_IMAGE_MAX_BYTES) throw new Error("图片超过 20 MB。");
          const decoded = await createImageBitmap(file, { resizeWidth: 32, resizeHeight: 32 });
          decoded.close();
          const result = await window.workspaceSetup.domains({ action: "todo-image-write", workspaceId: snapshot.workspaceId, mime: file.type,
            bytes: new Uint8Array(await file.arrayBuffer()) });
          if (!result.ok || !result.imageId) throw new Error("无法读取图片。");
          if (!next.includes(result.imageId)) next.push(result.imageId);
        } catch { failures++; }
      }
      if (active.current) {
        if (next.length !== imageIds.length) setImageDraft(next);
        setMessage([failures ? `${failures} 张图片无法添加，请检查格式和大小。` : "", skipped ? `已达 9 张上限，跳过 ${skipped} 张。` : ""].filter(Boolean).join(" "));
      }
    } finally { if (active.current) setImageBusy(false); }
  }
  async function saveImages(): Promise<boolean> {
    if (!imageDraft) return true;
    if (imageBusy || conflicted) return false;
    const textSave = savingEditor.current;
    if (textSave ? !await textSave : editor && editor.kind !== "notes" && !await saveEditor()) return false;
    await editorQueue.current;
    if (progress.locked(snapshot.recordId)) return false;
    const latest = await window.workspaceSetup.domains({ action: "todo-detail", recordId: snapshot.recordId });
    if (!latest.ok || !latest.record) return false;
    if (JSON.stringify(todoImageIds(latest.record.payload?.imageIds)) !== JSON.stringify(todoImageIds(record.payload?.imageIds))) {
      setMessage("待办图片已在其他设备修改，请先核对。"); return false;
    }
    if (editor?.kind === "notes" && editor.base.localSequence !== latest.record.localSequence &&
        latest.record.payload?.notes !== editor.value && latest.record.payload?.notes !== editor.base.payload?.notes) {
      setMessage("待办备注已在其他设备修改，请先核对。"); return false;
    }
    const result = await progress.mutate(latest.record, { kind: "images", imageIds: imageDraft,
      ...(editor?.kind === "notes" ? { notes: editor.value } : {}) });
    accept(result);
    if (result.saved) setImageDraft(undefined);
    return result.saved;
  }
  const [editor, setEditor] = useState<{ kind: "text" | "date" | "notes" | "repeat" | "project"; base: LocalRecord; value: string } | null>(() => {
    const pending = progress.pending(snapshot.recordId);
    if (pending?.command.kind === "text") return { kind: "text", base: pending.record, value: pending.command.text };
    if (pending?.command.kind === "date") return { kind: "date", base: pending.record, value: pending.command.dueDate ?? "" };
    if (pending?.command.kind === "notes") return { kind: "notes", base: pending.record, value: pending.command.notes };
    if (pending?.command.kind === "project") return { kind: "project", base: pending.record, value: JSON.stringify(pending.command) };
    if (pending?.command.kind === "repeat") return { kind: "repeat", base: pending.record, value: JSON.stringify(pending.command) };
    return null;
  });
  const [deleting, setDeleting] = useState<LocalRecord | null>(() => { const pending = progress.pending(snapshot.recordId); return initialDelete ? snapshot : pending?.command.kind === "delete" ? pending.record : null; });
  const [deleteScope, setDeleteScope] = useState<{basis:string;count:number} | null>(() => initialDelete ? { basis: todoSubtreeBasis(records, snapshot.recordId), count: todoSubtree(records, snapshot.recordId).length - 1 } : null);
  const editing = useRef(false);
  editing.current = !!editor || !!deleting || !!imageDraft || imageBusy;
  const close = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [propertiesOpen, setPropertiesOpen] = useState(
    () => editor?.kind === "project" || editor?.kind === "date" || editor?.kind === "repeat"
  );
  const prerequisiteTrigger = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState<string | null>(null);
  const dateField = useRef<HTMLInputElement>(null);
  const active = useRef(true);
  const reading = useRef(false);
  const startingEditor = useRef(false);
  const locked = progress.locked(snapshot.recordId) || !!conflicted || !!record.pendingConfirmation;
  const editorQueue = useRef(Promise.resolve(true));
  const editorEpoch = useRef(0);
  const savingEditor = useRef<Promise<boolean> | null>(null);
  const state = progress.states.get(snapshot.recordId);
  async function requestClose() { if (progress.states.get(snapshot.recordId)?.phase === "saving") return; if (progress.states.get(snapshot.recordId)?.phase === "uncertain") { onClose(); return; } if (imageBusy || (imageDraft ? !await saveImages() : editor && !await saveEditor())) return; await editorQueue.current; await window.workspaceSetup.domains({ action: "editor-clear", recordId: snapshot.recordId }); setDeleting(null); onClose(); }
  async function refresh() {
    if (reading.current || editing.current || progress.locked(snapshot.recordId)) return;
    reading.current = true;
    try {
      const result = await window.workspaceSetup.domains({ action: "todo-detail", recordId: snapshot.recordId });
      if (!active.current || editing.current || startingEditor.current) return;
      if (!result.ok) { setPhase("error"); setMessage("无法读取最新本机信息，以下保留此前可确认内容。" + result.message); }
      else if (result.record === null) { setPhase("missing"); onMissing(snapshot.recordId); }
      else if (result.record?.recordId === snapshot.recordId) {
        setRecord(result.record); setPhase("ready"); setMessage("");
        if (result.draft?.baseSequence === result.record.localSequence && result.draft.value.imageIds !== undefined) {
          const images = todoImageIds(result.draft.value.imageIds);
          if (JSON.stringify(images) !== JSON.stringify(todoImageIds(result.record.payload?.imageIds))) setImageDraft(images);
        }
      }
      else { setPhase("error"); setMessage("读取信息不完整，以下保留此前可确认内容。"); }
    } catch { if (active.current) { setPhase("error"); setMessage("无法读取最新本机信息，以下保留此前可确认内容。"); } }
    finally { reading.current = false; }
  }
  function accept(result: ProgressResult) {
    if (!active.current) return;
    if (result.record === null) { setPhase("missing"); onMissing(snapshot.recordId); }
    else if (result.record) { setRecord(result.record); setPhase("ready"); }
    if (result.saved) {
      if (imageDraft && result.record?.payload && JSON.stringify(todoImageIds(result.record.payload.imageIds)) === JSON.stringify(imageDraft)) setImageDraft(undefined);
      setEditor(null); setDeleting(null); setMessage("");
    }
  }
  async function beginEditor(kind: "text" | "date" | "notes" | "repeat" | "project") {
    if (conflicted || deleting || startingEditor.current || editor?.kind === kind) return;
    setSearch(null);
    startingEditor.current = true;
    try {
      if (savingEditor.current) { if (!await savingEditor.current) return; }
      else if (editor && !await saveEditor()) return;
      if (!active.current || progress.locked(snapshot.recordId)) return;
      const latest = await window.workspaceSetup.domains({action:"todo-detail",recordId:record.recordId});
      if (!latest.ok || !latest.record) { setMessage(latest.message ?? "无法读取任务，请重试。"); return; }
      const base = latest.record;
      if (base.pendingConfirmation) { setMessage("原同步结果待核对，请先立即同步。"); return; }
      const result = await window.workspaceSetup.domains({ action: "editor-save", recordId: base.recordId, baseSequence: base.localSequence,
        operationId: crypto.randomUUID(), draft: base.payload ?? {} });
      if (!result.ok) { setMessage(result.message); return; }
      setRecord(base); setPhase("ready");
      setEditor({ kind, base, value: kind === "project" ? JSON.stringify({ name: base.payload?.projectName ?? "", domainId: base.payload?.projectDomainId }) : kind === "repeat" ? JSON.stringify({ frequency: base.payload?.repeatFrequency ?? null, target: base.payload?.repeatTarget ?? 1, timezone: base.payload?.repeatTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone }) : String(base.payload?.[kind === "date" ? "dueDate" : kind] ?? "") }); setMessage("");
    } catch { setMessage("暂时无法保护编辑内容，请保留原任务后重试。"); }
    finally { startingEditor.current = false; }
  }
  useEffect(() => {
    if (!editor && !imageDraft) return;
    const base = editor?.base ?? record;
    const value = { ...base.payload };
    if (imageDraft) value.imageIds = imageDraft;
    if (editor?.kind === "notes") value.notes = editor.value;
    else if (editor?.kind === "repeat" || editor?.kind === "project") {
      try { const mutation = prepareTodoMutation(value, { ...JSON.parse(editor.value), kind: editor.kind }, new Date().toISOString()); if (mutation.kind === "put") { for (const key of Object.keys(value)) delete value[key]; Object.assign(value, mutation.payload); } } catch { /* Keep draft even while a number is being edited. */ }
    }
    else if (editor?.kind === "text") value.text = editor.value;
    else if (editor?.kind === "date") {
      if (editor.value) value.dueDate = editor.value;
      else delete value.dueDate;
    }
    editorQueue.current = editorQueue.current.then(async () => {
      try {
        const result = await window.workspaceSetup.domains({ action: "editor-save", recordId: snapshot.recordId, baseSequence: base.localSequence,
          operationId: crypto.randomUUID(), draft: value });
        if (!result.ok && active.current) setMessage("编辑保护暂不能确认，当前输入保留。" + result.message);
        return result.ok;
      } catch { if (active.current) setMessage("编辑保护暂不能确认，当前输入保留。"); return false; }
    });
  }, [editor, imageDraft, record]);
  function saveEditor(): Promise<boolean> {
    if (savingEditor.current) return savingEditor.current;
    const saving = commitEditor(); savingEditor.current = saving;
    void saving.finally(() => { if (savingEditor.current === saving) savingEditor.current = null; });
    return saving;
  }
  async function commitEditor(): Promise<boolean> {
    const epoch = editorEpoch.current;
    await editorQueue.current;
    if (epoch !== editorEpoch.current) return false;
    if (state?.phase === "uncertain") {
      const result = await progress.retry(snapshot.recordId); accept(result); return result.saved;
    }
    if (!editor) return !progress.locked(snapshot.recordId);
    if (editor.kind === "date" && dateField.current && !dateField.current.validity.valid) { setMessage("请输入有效的日历日期，或明确清除为未设置。"); return false; }
    const command = editor.kind === "project" ? { ...JSON.parse(editor.value), kind: "project" as const } : editor.kind === "repeat" ? { ...JSON.parse(editor.value), kind: "repeat" as const } : editor.kind === "notes" ? { kind: "notes" as const, notes: editor.value } : editor.kind === "text" ? { kind: "text" as const, text: editor.value } : { kind: "date" as const, dueDate: editor.value || null };
    try { prepareTodoMutation(editor.base.payload ?? {}, command, new Date().toISOString()); }
    catch (error) { setMessage(error instanceof Error ? error.message : "修改内容无效。"); return false; }
    const result = await progress.mutate(editor.base, command); accept(result); return result.saved;
  }
  useImperativeHandle(ref, () => ({
    dirty: !!editor || !!imageDraft || imageBusy || progress.locked(snapshot.recordId),
    save: () => imageDraft ? saveImages() : saveEditor(),
    discard: async () => { if (progress.locked(snapshot.recordId)) return false; await editorQueue.current; const result = await window.workspaceSetup.domains({ action: "editor-clear", recordId: snapshot.recordId }); if (!result.ok) return false; setEditor(null); setDeleting(null); setImageDraft(undefined); return true; },
  }));
  useEffect(() => {
    active.current = true; close.current?.focus(); void refresh();
    const resume = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("workspace:replica-updated", resume); window.addEventListener("focus", resume); document.addEventListener("visibilitychange", resume);
    return () => { active.current = false; window.removeEventListener("workspace:replica-updated", resume); window.removeEventListener("focus", resume); document.removeEventListener("visibilitychange", resume); };
  }, [snapshot.recordId]);
  function cancelEditor() { if (progress.locked(snapshot.recordId)) return; ++editorEpoch.current; setEditor(null); setMessage(""); void editorQueue.current.then(() => window.workspaceSetup.domains({ action: "editor-clear", recordId: snapshot.recordId })); }
  function fieldEditor() { if (!editor) return null; return (<div data-testid="todo-editor" data-field={editor.kind} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !(editor.kind === "notes" && imageDraft)) void saveEditor(); }} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); cancelEditor(); } if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement) && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229 && editor?.kind !== "repeat" && editor?.kind !== "project") { event.preventDefault(); void saveEditor(); } }}>

        {editor.kind === "project" ? <><label>手动输入项目名称<input autoFocus disabled={locked} value={JSON.parse(editor.value).domainId ? "" : JSON.parse(editor.value).name} onChange={event => setEditor({ ...editor, value: JSON.stringify({ name: event.target.value }) })} /></label><label>选择项目插件<select disabled={locked} value={projectOptions.some(item => item.definition.domainId === JSON.parse(editor.value).domainId) ? JSON.parse(editor.value).domainId : ""} onChange={event => { const item = projectOptions.find(option => option.definition.domainId === event.target.value); setEditor({ ...editor, value: JSON.stringify(item ? { domainId: item.definition.domainId, name: item.displayName ?? item.definition.name } : { name: "" }) }); }}><option value="">不关联插件</option>{projectOptions.map(item => <option key={item.definition.domainId} value={item.definition.domainId}>{item.displayName ?? item.definition.name}</option>)}</select></label><button disabled={locked} onClick={() => setEditor({ ...editor, value: JSON.stringify({ name: "" }) })}>清空关联</button><button disabled={locked} onClick={() => void saveEditor()}>保存关联</button></> : editor.kind === "repeat" ? (() => { const config = JSON.parse(editor.value); const update = (patch: object) => setEditor({...editor,value:JSON.stringify({...config,...patch})}); return <><label>重复规则<select autoFocus aria-label="刷新周期" disabled={locked} value={config.frequency ?? ""} onChange={e=>update({frequency:e.target.value || null})}><option value="">不重复</option><option value="day">每天零点</option><option value="week">每周一零点</option><option value="month">每月一日零点</option></select></label>{config.frequency && <><label>每周期次数<input aria-label="每周期次数" type="number" min={1} max={1000} step={1} disabled={locked || !config.frequency} value={config.target} onChange={e=>update({target:Number(e.target.value)})}/></label><p>调整重复设置后，本周期进度归零。按 {config.timezone} 时间刷新。</p></>}</>; })() : editor.kind === "notes" ? <textarea rows={1} aria-label="任务备注" autoFocus value={editor.value} readOnly={locked} onChange={e=>setEditor({...editor,value:e.target.value})}/> : editor.kind === "text" ? <textarea rows={1} aria-label="编辑任务内容" autoFocus value={editor.value} readOnly={locked} onChange={(event) => setEditor({ ...editor, value: event.target.value })} />

          : <><label>截止日期<input ref={dateField} type="date" aria-label="截止日期选择" autoFocus value={editor.value} disabled={locked} onChange={(event) => setEditor({ ...editor, value: event.target.value })} /></label><button disabled={locked} onClick={() => setEditor({ ...editor, value: "" })}>清除日期</button></>}


        {(editor.kind === "date" || editor.kind === "repeat") && <div className="property-edit-actions">
          <button type="button" disabled={locked} onClick={cancelEditor}>取消</button>
          <button type="button" disabled={locked} onClick={() => void saveEditor()}>保存</button>
        </div>}
      </div>); }
  const projects = domains.filter(item => !item.removed && isTodoProjectDomain(item.definition.domainId));
  const projectOptions = projects.filter(item => item.enabled && item.programAvailable);
  const linkedProject = projects.find(item => item.definition.domainId === record.payload?.projectDomainId);
  const projectName = linkedProject ? linkedProject.displayName ?? linkedProject.definition.name : String(record.payload?.projectName ?? "");
  const display = projectTodo(record, today);
  const projectAvailable = linkedProject?.enabled && linkedProject.programAvailable;
  const prerequisiteName = record.payload?.prerequisiteId
    ? String(records.find(item => !item.deleted && item.recordId === record.payload?.prerequisiteId)?.payload?.text ?? "前置任务已删除")
    : "无";
  const query = (search ?? "").trim().toLocaleLowerCase();
  const candidates = search === null ? [] : records.filter(item => !item.deleted && item.recordId !== record.recordId &&
    String(item.payload?.text ?? item.recordId).toLocaleLowerCase().includes(query));
  function closePrerequisite() {
    setSearch(null);
    requestAnimationFrame(() => prerequisiteTrigger.current?.focus({ preventScroll: true }));
  }
  async function choosePrerequisite(id: string | null) {
    if (id !== (record.payload?.prerequisiteId ?? null)) {
      const result = await progress.mutate(record, { kind: "prerequisite", recordId: id });
      accept(result);
      if (!result.saved) return;
    }
    closePrerequisite();
  }
  return <div className="todo-detail-backdrop"><div className="inspector-date">{new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", weekday: "short" }).format(new Date())}<span aria-hidden="true">✣</span></div><section ref={panel} role="dialog" aria-modal="true" aria-labelledby="todo-detail-title" className="todo-detail" data-testid="todo-details" onKeyDown={(event) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      if (search !== null) { event.preventDefault(); closePrerequisite(); }
      else void requestClose();
    }
    if (event.key === "Tab") {
      const fields = event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),input:not(:disabled):not([hidden]),textarea:not(:disabled),select:not(:disabled),[tabindex='0']");
      const visible = Array.from(fields).filter(field => field.getClientRects().length);
      const first = visible[0]; const last = visible[visible.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }}>
    <header><h2 id="todo-detail-title">待办详情</h2>
      <span className="inspector-status">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" shapeRendering="crispEdges">
          <path fill="currentColor" fillRule="evenodd" d={display?.status === "completed"
            ? "M1 1h14v14H1zM3 7h2v2h2V7h2V5h2V3h2v4h-2v2H9v2H7v2H5v-2H3z"
            : "M2 1h12v2h-1v3h-2v2h-1v1h1v1h2v3h1v2H2v-2h1v-3h2V9h1V8H5V6H3V3H2zM5 3v2h6V3zm0 10h6v-2H9v-1H7v1H5z"} />
        </svg>
        {display?.status === "completed" ? "已完成" : display?.status === "unfinished" ? "进行中" : "待核对"}
      </span>
      <button ref={close} className="detail-back" aria-label="关闭详情" title="返回待办列表" onMouseDown={e => e.preventDefault()} disabled={state?.phase === "saving"} onClick={() => void requestClose()}>
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" shapeRendering="crispEdges">
          <path fill="currentColor" d="M8 3h3v2H9v2H7v2h11v2H7v2h2v2h2v2H8v-2H6v-2H4v-2H2V9h2V7h2V5h2z" />
        </svg>
      </button></header>
    {conflicted && <p role="alert">检测到新进度，当前编辑已保留为冲突材料。请关闭详情，从待处理冲突入口继续整理。</p>}
    {record.pendingConfirmation && <p role="alert">原同步结果待核对，请先立即同步；当前输入保留。</p>}

    {phase === "missing" ? <p role="alert">这条任务已不存在，请返回列表。</p> : display && <>
      {phase === "error" && <p role="alert">{message}</p>}
      <p className="scope-note">当前显示本机保存成果；接续情况见同步状态。</p>
      {editor?.kind === "text" ? fieldEditor() : <div className="todo-full-text direct-edit" tabIndex={0} role="button" aria-description="单击编辑任务内容" data-testid="todo-full-text" onClick={() => void beginEditor("text")} onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); void beginEditor("text"); }
      }}><RecordMarkdown text={display.text} /></div>}
      <button type="button" className="properties-toggle" aria-expanded={propertiesOpen} aria-controls="todo-properties"
        onMouseDown={event => event.preventDefault()}
        onClick={async () => {
          if (propertiesOpen && editor && ["project", "date", "repeat"].includes(editor.kind) && !await saveEditor()) return;
          setSearch(null);
          setPropertiesOpen(!propertiesOpen);
        }}>
        <span className="folder-arrow" aria-hidden="true" />属性
      </button>
      <div id="todo-properties" hidden={!propertiesOpen}>
      <div className="inspector-field task-property">
        {editor?.kind === "project" ? <><h3>关联项目</h3>{fieldEditor()}</> : <>
          <button type="button" className="property-row" aria-label="设置关联项目" disabled={locked || !!deleting || phase !== "ready"} onClick={() => void beginEditor("project")}>
            <strong>关联项目</strong>
            <span title={projectName}>{projectName || "未关联"}{record.payload?.projectDomainId && !projectAvailable && "（不可用）"}</span>
          </button>
          {linkedProject && projectAvailable && <button type="button" className="project-link" onClick={() => onProject(linkedProject)}>打开项目 ↗</button>}
        </>}
      </div>
      <div className="inspector-field task-property">
        <button type="button" className="property-row" ref={prerequisiteTrigger} aria-expanded={search !== null} disabled={locked || !!deleting || phase !== "ready" || imageBusy || !!imageDraft}
          onClick={async () => {
            if (search !== null) { closePrerequisite(); return; }
            if (savingEditor.current ? !await savingEditor.current : editor && !await saveEditor()) return;
            setSearch("");
          }}>
          <strong>前置关联</strong><span title={prerequisiteName}><RecordMarkdown text={prerequisiteName} compact /></span>
        </button>
        {search !== null && <div className="prerequisite-options" role="group" aria-label="前置关联">
          <input autoFocus type="search" aria-label="搜索前置任务" placeholder="搜索待办内容" value={search} onChange={event => setSearch(event.target.value)} />
          <div className="picker-list">
            <button type="button" disabled={locked} aria-pressed={!record.payload?.prerequisiteId} onClick={() => void choosePrerequisite(null)}>无前置任务</button>
            {candidates.map(candidate => <button key={candidate.recordId} type="button" disabled={locked}
              aria-pressed={candidate.recordId === record.payload?.prerequisiteId} onClick={() => void choosePrerequisite(candidate.recordId)}>
              <RecordMarkdown text={String(candidate.payload?.text ?? candidate.recordId)} compact />
            </button>)}
            {!candidates.length && <p>{query ? "没有匹配的任务" : "暂无其他任务"}</p>}
          </div>
          {state?.phase === "saving" && <p role="status">{state.message}</p>}
          <button className="collapse-picker" type="button" onClick={closePrerequisite}>收起</button>
        </div>}
      </div>
      <div className="inspector-field task-property">
        {editor?.kind === "date" ? fieldEditor() :
          <button type="button" className="property-row direct-edit" disabled={locked || !!deleting || phase !== "ready"} onClick={() => void beginEditor("date")}>
            <strong>截止日期</strong>
            <span title={display.dueDate ?? undefined} className={display.dateLabel?.startsWith("已逾期") ? "late" : undefined}>{display.dueState === "unset" ? "未设置" : display.dueState === "invalid" ? "无法识别" : display.dateLabel?.startsWith("已逾期") ? display.dateLabel : display.dueDate === today ? "今天 · " + display.dueDate : display.dueDate}</span>
          </button>}
      </div>
      <div className="inspector-field task-property">
        {editor?.kind === "repeat" ? fieldEditor() :
          <button type="button" className="property-row direct-edit" disabled={locked || !!deleting || phase !== "ready"} onClick={() => void beginEditor("repeat")}>
            <strong>重复规则</strong>
            <span>{display.repeatFrequency ? ({ day: "每日", week: "每周", month: "每月" } as Record<string,string>)[display.repeatFrequency] + " · " + display.repeatCount + "/" + display.repeatTarget : "不重复"}</span>
          </button>}
      </div>
      </div>
      {display.warning && <p role="alert">{display.warning}</p>}
      <div className="inspector-field task-notes" onPaste={event => {
        const images = Array.from(event.clipboardData.items).filter(item => item.kind === "file" && item.type.startsWith("image/"))
          .map(item => item.getAsFile()).filter((file): file is File => file !== null);
        if (images.length && !locked && !imageBusy) { event.preventDefault(); void addImages(images); }
      }}><h3>备注</h3>{editor?.kind === "notes" ? fieldEditor() : <button type="button" className="inspector-value inspector-notes direct-edit" disabled={locked || !!deleting} onClick={() => void beginEditor("notes")}>{display.notes ? <RecordMarkdown text={display.notes} /> : "添加备注…"}</button>}</div>
      <TodoImages ids={imageIds} limit={TODO_IMAGE_LIMIT} disabled={locked || imageBusy}
        read={readImage} add={addImages} onChange={setImageDraft} />
      {imageBusy && <p role="status">正在读取图片</p>}
      {imageDraft && <div><button type="button" disabled={locked || imageBusy} onClick={() => void saveImages()}>保存图片修改</button>
        <button type="button" disabled={locked || imageBusy} onClick={() => {
          setImageDraft(undefined);
          if (!editor) editorQueue.current = editorQueue.current.then(async () =>
            (await window.workspaceSetup.domains({ action: "editor-clear", recordId: snapshot.recordId })).ok);
        }}>取消图片修改</button></div>}
      {!canComplete && display.status === "unfinished" && <p>请先完成所有子待办</p>}
      {search === null && !editor && !deleting && !imageDraft && !imageBusy && <div className="todo-actions">
        <button disabled={locked || phase !== "ready" || display.status === "unknown" || (display.status !== "completed" && !canComplete)} title={!canComplete ? "请先完成所有子待办" : undefined} onClick={() => void progress.mutate(record, { kind: "complete", completed: display.status !== "completed" }).then(accept)}>{display.status === "completed" ? "恢复未完成" : display.repeatFrequency ? "完成一次" : "标记完成"}</button>
        <button disabled={locked || phase !== "ready"} onClick={() => {setDeleteScope({basis:todoSubtreeBasis(records,record.recordId),count:todoSubtree(records,record.recordId).length-1});setDeleting(record);}}>删除任务</button>
      </div>}
      {deleting && <div role="group" aria-label="确认删除待办" data-testid="todo-delete-confirm">
        <p className="delete-summary">{String(deleting.payload?.text ?? "").slice(0, 200)}{String(deleting.payload?.text ?? "").length > 200 ? "…" : ""}</p>
        <p>{deleteScope && deleteScope.count>0 ? "确认删除此父事项及其全部 "+deleteScope.count+" 条子待办（包含所有层级及已完成事项）？" : "确认删除这条任务？"}删除后没有回收站或撤销删除入口。</p>
        <button disabled={locked} onClick={() => void progress.mutate(deleting, { kind: "delete", confirmed: true, ...(deleteScope ? {subtreeBasis:deleteScope.basis} : {}) }).then((result) => { accept(result); if (active.current && (result.saved || result.record === null)) onClose(); })}>确认删除任务</button>
        <button autoFocus disabled={locked} onClick={() => setDeleting(null)}>取消删除</button>
      </div>}
    </>}
    {message && phase !== "error" && <p role="alert">{message}</p>}
    {state && (state.phase === "failed" || state.phase === "uncertain") && <p role="status" data-testid="todo-progress-status">{state.message}</p>}
    {state?.phase === "uncertain" && <button onClick={() => void progress.retry(snapshot.recordId).then((result) => { accept(result); if (result.saved && result.record === null) onClose(); })}>核对原任务操作</button>}

  </section></div>;
});
