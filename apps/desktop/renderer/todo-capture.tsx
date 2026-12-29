import { RecordMarkdown } from "./record-markdown.js";
import { ConflictPanel } from "./conflict-panel.js";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { DomainEntry, LocalRecord } from "@workspace/contracts";
import { filterTodoTree, todoProjectFilterOptions, groupTodoTree, prepareTodo, todoImageIds } from "@workspace/todo-list";
import type { TodoNode } from "@workspace/todo-list";
import type { DomainResponse } from "../bridge/workspace-contracts.js";
import { useTodoProgress } from "./use-todo-progress.js";
import { TodoDetails } from "./todo-details.js";

import { useLocalDay } from "./use-local-day.js";
import type { DomainViewHandle } from "./domain-view.js";

export const TodoCapture = forwardRef<DomainViewHandle, { domains: readonly DomainEntry[]; onProject(domain: DomainEntry): void; onManagement(): void; compact?: boolean; onToggleMode?(): void }>(function TodoCapture({ domains, onProject, onManagement, compact, onToggleMode }, ref) {
  const [text, setText] = useState("");
  const [records, setRecords] = useState<readonly LocalRecord[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [pinned, setPinned] = useState(true);
  const today = useLocalDay();
  const [selected, setSelected] = useState<LocalRecord | null>(null);
  const [deleteRequested, setDeleteRequested] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [unfinishedExpanded, setUnfinishedExpanded] = useState(true);
  useEffect(() => { setExpanded(false); setUnfinishedExpanded(true); }, [compact]);
  useEffect(() => { const typing = (event: KeyboardEvent) => { if (!compact || selected || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return; const target = event.target as HTMLElement; if (target?.closest("input,textarea,select,[contenteditable=true]")) return; if (event.key.length === 1 || event.key === "Process") input.current?.focus(); }; window.addEventListener("keydown", typing, true); return () => window.removeEventListener("keydown", typing, true); });
  const [timeField, setTimeField] = useState<"" | "createdAt" | "dueDate" | "completedAt">("");
  const [projectFilter, setProjectFilter] = useState("");
  const [keyword, setKeyword] = useState("");
  const [paused, setPaused] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [deadlineStart, setDeadlineStart] = useState("");
  const [deadlineEnd, setDeadlineEnd] = useState("");
  const [filter, setFilter] = useState<"all" | "unfinished" | "completed">("all");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [listError, setListError] = useState("");
  const reading = useRef(false);
  const readGeneration = useRef(0);
  const origin = useRef<HTMLElement | null>(null);
  const details = useRef<DomainViewHandle>(null);
  const conflicts = useRef<DomainViewHandle>(null);
  const [conflictedIds, setConflictedIds] = useState<readonly string[]>([]);
  function acceptProgress(result: DomainResponse) {
    if (!result.ok) return;
    ++readGeneration.current;
    if (result.records) { setRecords(result.records); setLoadState("ready"); setListError(""); }
    else if (result.record !== undefined) {
      const updated = result.record;
      if (updated) setRecords((current) => [...current.filter((record) => record.recordId !== updated.recordId), updated]);
      else void load();
    } else if (result.save?.status === "saved-local") { setListError("保存已确认，最新列表暂无法读取，请重新读取。"); setLoadState("error"); }
  }
  const progress = useTodoProgress(acceptProgress);
  function closeDetails() { setSelected(null); window.requestAnimationFrame(() => { if (origin.current?.isConnected) origin.current.focus({ preventScroll: true }); else input.current?.focus({ preventScroll: true }); }); }
  const input = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const composing = useRef(false);
  const attempt = useRef<{ recordId: string; operationId: string; createdAt: string; text: string } | null>(null);
  async function load() {
    if (reading.current || submitting.current || dragOrigin.current) return;
    reading.current = true;
    const generation = ++readGeneration.current;
    setLoadState("loading");
    try {
      const result = await window.workspaceSetup.domains({ action: "read-domain", domainId: "builtin.todo" });
      if (generation !== readGeneration.current || dragOrigin.current) return;
      if (!result.ok) { setLoadState("error"); setListError("无法读取最新本机列表，保留已有内容。" + result.message); }
      else if (result.records) { setRecords(result.records); setLoadState("ready"); setListError(""); }
      else { setLoadState("error"); setListError("列表信息不完整，保留已有内容。"); }
    } catch { if (generation === readGeneration.current) { setLoadState("error"); setListError("暂时无法读取待办，保留已有内容；最新状态尚未确认。"); } }
    finally { reading.current = false; }
  }
  useEffect(() => { void load(); input.current?.focus(); const updated = () => void load(); window.addEventListener("workspace:replica-updated", updated); return () => window.removeEventListener("workspace:replica-updated", updated); }, []);
  async function discard() { if (submitting.current || uncertain || progress.hasPending() || (conflicts.current && !await conflicts.current.discard()) || (details.current && !await details.current.discard())) return false; setText(""); attempt.current = null; return true; }
  async function save(): Promise<boolean> {
    if (submitting.current) return false;
    if (!text.trim()) { setMessage("请填写任务内容，纯空白不能创建待办。"); input.current?.focus(); return false; }
    submitting.current = true; setBusy(true); setMessage("正在保存到本机…");
    attempt.current ??= { recordId: crypto.randomUUID(), operationId: crypto.randomUUID(), createdAt: new Date().toISOString(), text };
    const original = attempt.current;
    try {
      const result = await window.workspaceSetup.domains({ action: uncertain ? "todo-recover" : "todo-create", domainId: "builtin.todo", ...original });
      if (!result.ok) { setMessage(result.message); return false; }
      if (result.save?.status === "saved-local") {
        setText(""); attempt.current = null; setUncertain(false); setMessage("已保存在本机，待同步。");
        ++readGeneration.current;
        if (result.records) { setRecords(result.records); setLoadState("ready"); setListError(""); }
        else {
          if (result.workspaceId) setRecords((current) => [...current.filter((record) => record.recordId !== original.recordId), {
            workspaceId: result.workspaceId!,  domainId: "builtin.todo", recordId: original.recordId,
            localSequence: result.save!.status === "saved-local" ? result.save!.localSequence : 0,
            deleted: false, payload: prepareTodo(original.text, original.createdAt),
          }]);
          setLoadState("error"); setListError("任务已保存，列表最新信息暂无法读取，保留此前内容。");
        }
        return true;
      }
      setMessage(result.save?.message ?? "保存结果暂不能确认，请核对原操作。");
      setUncertain(result.save?.status !== "not-saved");
      return false;
    } catch { setUncertain(true); setMessage("保存结果暂不能确认，请保留文字并核对原操作。"); return false; }
    finally { submitting.current = false; setBusy(false); input.current?.focus(); }
  }
  useImperativeHandle(ref, () => ({
    get dirty() { return !!text || busy || uncertain || !!conflicts.current?.dirty || !!details.current?.dirty || progress.hasPending(); },
    save: async () => {
      if (conflicts.current?.dirty && !await conflicts.current.save()) return false;
      if (details.current?.dirty && !await details.current.save()) return false;
      if (!await progress.settle()) return false;
      return text ? save() : true;
    },
    discard,
  }));
  const groups = groupTodoTree(records, today);
  const projectFilters = todoProjectFilterOptions([...groups.unfinished, ...groups.completed], domains);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<string | null>(null);
  const dragOrigin = useRef<string | null>(null);
  const [dropHint, setDropHint] = useState<{ id: string | null; position: "before" | "inside" | "after" } | null>(null);
  function finishDrag() { dragOrigin.current = null; setDragged(null); setDropHint(null); void load(); }
  function moveTo(targetId: string | null, position: "before" | "inside" | "after") {
    const id = dragOrigin.current;
    finishDrag();
    const record = records.find(r=>r.recordId===id);
    if (record && !progress.hasPending()) void progress.mutate(record,{kind:"move",targetId,position}).then(result=>{
      if(result.saved && targetId && position==="inside") setCollapsed(previous=>{const next=new Set(previous);next.delete(targetId);return next;});
    });
  }
  const timeRange = timeField && (deadlineStart || deadlineEnd)
    ? { start: deadlineStart, end: deadlineEnd, field: timeField }
    : undefined;
  const timeLabel = timeRange && { createdAt: "创建时间", dueDate: "截止时间", completedAt: "完成时间" }[timeRange.field];
  const clearTime = () => { setTimeField(""); setDeadlineStart(""); setDeadlineEnd(""); };
  const conditions = [
    { key: "keyword", label: keyword.trim(), clear: () => setKeyword("") },
    { key: "project", label: projectFilter === "none" ? "未关联项目" : projectFilter && (projectFilters.find(([key]) => key === projectFilter)?.[1] ?? "项目不可用"), clear: () => setProjectFilter("") },
    { key: "status", label: { all: "", unfinished: "未完成", completed: "已完成" }[filter], clear: () => setFilter("all") },
    { key: "time", label: timeLabel && timeLabel + " · " + (deadlineStart.replace("T", " ") || "最早") + " 至 " + (deadlineEnd.replace("T", " ") || "今天结束"), clear: clearTime },
  ].filter(condition => condition.label);
  const filterEnabled = !paused && conditions.length > 0;
  const invalidRange = timeRange && deadlineStart && deadlineStart > (deadlineEnd || today + "T23:59");
  function resetFilters() {
    setKeyword(""); setProjectFilter(""); setFilter("all"); clearTime(); setPaused(false);
    filterTrigger.current?.focus();
  }
  function visible(nodes: TodoNode[]): TodoNode[] {
    if (filterEnabled) return filterTodoTree(nodes, filter, today,
      timeRange, keyword, projectFilter);
    const hidden = new Set<string>();
    return nodes.filter(node => {
      if (node.parentId && (hidden.has(node.parentId) || collapsed.has(node.parentId))) {
        hidden.add(node.recordId);
        return false;
      }
      return true;
    });
  }
  const unfinishedRows = visible(groups.unfinished);
  const completedRows = visible(groups.completed);
  function row(display: TodoNode) {
    return <li key={display.recordId} data-testid="captured-todo" data-record-id={display.recordId} data-depth={display.depth}
      className={dropHint?.id===display.recordId ? "todo-drop-"+dropHint.position : ""}
      style={{marginLeft:display.depth*20, minWidth:220}}
      onDragOver={event=>{
        if(!dragOrigin.current || dragOrigin.current===display.recordId || progress.hasPending())return;
        event.preventDefault();event.stopPropagation();
        const rect=event.currentTarget.getBoundingClientRect(),fraction=(event.clientY-rect.top)/rect.height;
        setDropHint({id:display.recordId,position:fraction<0.25?"before":fraction>0.75?"after":"inside"});
        event.dataTransfer.dropEffect="move";
      }}
      onDrop={event=>{event.preventDefault();event.stopPropagation();if(!dragOrigin.current)return;const rect=event.currentTarget.getBoundingClientRect(),fraction=(event.clientY-rect.top)/rect.height;moveTo(display.recordId,fraction<0.25?"before":fraction>0.75?"after":"inside");}}>
      <button className="todo-drag-handle" aria-label={"拖动事项："+display.text} title="拖到事项之间排序，拖到中央成为子待办"
        draggable={!progress.hasPending() && !conflictedIds.includes(display.recordId) && !records.find(r=>r.recordId===display.recordId)?.pendingConfirmation}
        onDragStart={event=>{if(progress.hasPending()){event.preventDefault();return;}dragOrigin.current=display.recordId;setDragged(display.recordId);event.dataTransfer.setData("text/plain",display.recordId);event.dataTransfer.effectAllowed="move";}}
        onDragEnd={finishDrag}>⠿</button>
      {!filterEnabled && display.childCount>0 && <button className="todo-tree-toggle" aria-label={(collapsed.has(display.recordId)?"展开":"折叠")+"子待办："+display.text}
        aria-expanded={!collapsed.has(display.recordId)} onClick={()=>setCollapsed(previous=>{const next=new Set(previous);if(next.has(display.recordId))next.delete(display.recordId);else next.add(display.recordId);return next;})}>{collapsed.has(display.recordId)?"▸":"▾"}</button>}
      <input type="checkbox" aria-label={display.status === "completed" ? "已完成任务" : display.status === "unknown" ? "任务状态待核对" : "未完成任务"} checked={display.status === "completed"} title={!display.canComplete && display.status !== "completed" ? "请先完成所有子待办" : undefined} disabled={conflictedIds.includes(display.recordId) || display.status === "unknown" || progress.locked(display.recordId) || (display.status !== "completed" && !display.canComplete)} onChange={() => { const record = records.find((item) => item.recordId === display.recordId); if (record) void progress.mutate(record, { kind: "complete", completed: display.status !== "completed" }); }} />
      <div><button className="todo-open" aria-current={selected?.recordId === display.recordId ? "true" : undefined} disabled={conflictedIds.includes(display.recordId)} onClick={(event) => { const found = records.find((record) => record.recordId === display.recordId); if (found) { origin.current = event.currentTarget; setDeleteRequested(false); setSelected(found); } }}><RecordMarkdown text={display.text} compact /></button>
        {(() => {
          const count = todoImageIds(records.find(record => record.recordId === display.recordId)?.payload?.imageIds).length;
          return count > 0 && <small>图片 {count}</small>;
        })()}
        {display.repeatFrequency && <div role="progressbar" aria-label="本周期完成进度" aria-valuemin={0} aria-valuemax={display.repeatTarget} aria-valuenow={display.repeatCount} title={display.repeatCount + "/" + display.repeatTarget} style={{display:"flex",gap:2,height:4,marginTop:5,width:"100%",minWidth:100}}>{Array.from({length:display.repeatTarget},(_,index)=><span key={index} style={{flex:1,minWidth:0,background:index<display.repeatCount?"#111111":"#e5e5e5",borderRadius:1}} />)}</div>}
        {display.repeatFrequency && <small>{display.repeatCount}/{display.repeatTarget}</small>}
        {display.dateLabel && <span className={display.dateLabel.startsWith("已逾期") ? "todo-date overdue" : "todo-date"}>{display.dateLabel}</span>}
        {display.warning && <p role="alert">{display.warning}</p>}
        {progress.locked(display.recordId) && <p role="status">{progress.states.get(display.recordId)?.message}</p>}
        {progress.states.get(display.recordId)?.phase === "uncertain" && <button onClick={() => void progress.retry(display.recordId)}>核对原任务操作</button>}
        {progress.states.get(display.recordId)?.phase === "failed" && <p role="alert">{progress.states.get(display.recordId)?.message}</p>}</div>
      <button className="todo-row-delete" aria-label={"删除待办：" + display.text} disabled={progress.locked(display.recordId) || conflictedIds.includes(display.recordId)} onClick={() => { const found = records.find(r => r.recordId === display.recordId); if (found) { setDeleteRequested(true); setSelected(found); } }}>×</button>
    </li>;
  }
  return <section className="todo-capture" data-testid="todo-capture">
    <div className="todo-content" inert={!!selected}>
    <div className="capture-masthead"><span className="pixel-index" aria-hidden="true"><svg viewBox="0 0 100 86"><path d="M8 0H42V8H50V78H42V86H8V78H0V8H8ZM12 14V72H38V14ZM68 0H88V72H100V86H58V72H72V18H60V8H68Z" fill="currentColor" fillRule="evenodd"/></svg></span><div><h1>待办事项</h1><p>专注当下，完成真正重要的事。</p></div></div>
    <header className="capture-toolbar"><strong>快速记录</strong><button onClick={onToggleMode}>{compact ? "展开工作台" : "悬浮窗口"}</button><button onClick={() => void window.workspaceSetup.windowAction(pinned ? "unpin" : "pin").then(() => setPinned(!pinned))}>{pinned ? "取消置顶" : "窗口置顶"}</button><button onClick={onManagement}>工作空间管理</button></header>
    <div className="quick-entry"><label htmlFor="todo-text">任务内容</label><textarea id="todo-text" ref={input} value={text} rows={3} readOnly={busy || uncertain} aria-busy={busy}
      placeholder="只需写下要做的事…" onChange={(e) => { setText(e.target.value); attempt.current = null; setMessage(""); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current && e.keyCode !== 229) { e.preventDefault(); void save(); } }} />
    <button className="primary" aria-label={busy ? "正在保存…" : uncertain ? "核对并重试原提交" : "添加待办"} disabled={busy} onClick={() => void save()}>{busy ? "正在保存…" : uncertain ? "核对并重试原提交" : "添加待办"}</button>
    </div><p role="status" data-testid="todo-save-status">{message || "仅本机保存确认后清空文字；接续情况见同步状态。"}</p>
    <p className="scope-note">Enter 添加 · Shift+Enter 换行 · 中文选词不提交</p>
    <ConflictPanel ref={conflicts} onPending={setConflictedIds} />
    <section className="todo-review" aria-label="待办列表">
      <div className="review-heading">
        {filterEnabled ? <h2 className="result-heading" role="status">筛选结果（{unfinishedRows.length + completedRows.length}）</h2> :
          <h2><button aria-label={"未完成 " + (unfinishedExpanded ? "▾" : "▸")} aria-expanded={unfinishedExpanded} onClick={() => setUnfinishedExpanded(v => !v)}>
            <span className="folder-arrow" aria-hidden="true" />未完成 <span className="folder-count">{groups.unfinished.length}</span>
          </button></h2>}
        <div className="filter-controls">
          {conditions.length > 0 && <>
            <button type="button" onClick={() => setPaused(!paused)}>{paused ? "恢复筛选" : "暂停筛选"}</button>
            <button type="button" onClick={resetFilters}>重置</button>
          </>}
          <button type="button" className="filter-trigger" ref={filterTrigger} data-active={filterEnabled} aria-expanded={filterOpen} onClick={() => setFilterOpen(!filterOpen)}>
            筛选{filterEnabled && " · " + conditions.length}<span aria-hidden="true">{filterOpen ? " ▴" : " ▾"}</span>
          </button>
        </div>
      </div>
      {filterOpen ? <fieldset className="task-filters" aria-label="筛选条件" onChange={() => setPaused(false)}
        onKeyDown={event => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation(); setFilterOpen(false); filterTrigger.current?.focus();
          }
        }}>
        <label>关键字<input type="search" autoFocus value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="搜索内容或备注" /></label>
        <label>关联项目<select value={projectFilter} onChange={event => setProjectFilter(event.target.value)}>
          <option value="">全部项目</option><option value="none">未关联</option>
          {projectFilters.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label>完成状态<select value={filter} onChange={event => setFilter(event.target.value as typeof filter)}>
          <option value="all">全部</option><option value="unfinished">未完成</option><option value="completed">已完成</option>
        </select></label>
        <label>时间类型<select value={timeField} onChange={event => event.target.value ? setTimeField(event.target.value as typeof timeField) : clearTime()}>
          <option value="">不限时间</option><option value="dueDate">截止时间</option><option value="createdAt">创建时间</option><option value="completedAt">完成时间</option>
        </select></label>
        {timeField && <div className="filter-range">
          <small>起止时间均留空时，不限制时间。</small>
          <label>起点（默认最早）<input type="datetime-local" step={60} value={deadlineStart} onChange={event => setDeadlineStart(event.target.value)} /></label>
          <label>终点（默认今天结束）<input type="datetime-local" step={60} value={deadlineEnd} onChange={event => setDeadlineEnd(event.target.value)} /></label>
        </div>}
      </fieldset> : filterEnabled && <div className="filter-summary">
        {conditions.map(condition => <button type="button" key={condition.key} title={condition.label} aria-label={"移除条件：" + condition.label}
          onClick={() => { condition.clear(); filterTrigger.current?.focus(); }}><span>{condition.label}</span> ×</button>)}
      </div>}
      <p className="scope-note">本机任务 · 接续情况见同步状态</p>
      <p role="status" data-testid="todo-list-loading" style={{minHeight:18}}>{loadState === "loading" ? "正在读取待办…" : ""}</p>
      <p role="status" data-testid="todo-progress-notice" style={{minHeight:18}}>{progress.notice}</p>
      {listError && <p role="alert" data-testid="todo-list-error">{listError}</p>}
      {!filterEnabled && loadState === "ready" && records.filter((record) => !record.deleted).length === 0 && <p>还没有任务，添加第一条待办吧。</p>}
      <p className="scope-note">拖动 ⠿：条目之间调整优先顺序，条目中央成为子待办。</p>
      <><div className="todo-root-drop" data-dragging={!!dragged} role="region" aria-label="移到顶层"
        onDragOver={event=>{event.preventDefault();setDropHint({id:null,position:"after"});}}
        onDrop={event=>{event.preventDefault();moveTo(null,"after");}}>移到顶层（包含全部子待办）</div>
        <p role="status">{dropHint ? dropHint.id===null ? "释放后移到顶层" : dropHint.position==="inside" ? "释放后成为该事项的子待办" : "释放后调整同级顺序" : "拖向事项或列表间隙"}</p></>
      <div className="todo-review-list" data-testid="todo-review-scroll">
        {filterEnabled ? <>
          {invalidRange ? <p role="alert">起点晚于终点，请调整时间范围。</p> :
            loadState === "ready" && !unfinishedRows.length && !completedRows.length && <p role="status">没有符合条件的待办。</p>}
          <ul className="capture-records" aria-label="筛选结果">{unfinishedRows.map(row)}{completedRows.map(row)}</ul>
        </> : <>
        <ul className="capture-records" data-testid="unfinished-todos" hidden={!unfinishedExpanded}>{unfinishedRows.map(row)}</ul>
        {loadState === "ready" && !unfinishedRows.length && <p>暂无未完成任务</p>}
        <div className="completed-heading"><button className="completed-toggle" aria-label={"已完成（" + groups.completedRoots + "）"} title="数量按顶层目标计算；展开可查看全部子待办" aria-expanded={expanded} aria-controls="completed-todo-list" onClick={() => setExpanded(!expanded)}><span className="folder-arrow" aria-hidden="true" />已完成<span className="folder-count">{groups.completedRoots}</span></button></div>
        <ul id="completed-todo-list" className="capture-records" data-testid="completed-todos" hidden={!expanded}>{completedRows.map(row)}</ul>
        </>}
      </div>
    </section>
    </div>
    {!compact && !selected && <aside className="detail-placeholder"><div className="editorial-date">{new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", weekday: "short" }).format(new Date())}<span className="pixel-decoration" aria-hidden="true">✣</span></div><p className="editorial-motto">把想做的事<br/>变成正在发生的事。</p><div className="empty-detail"><span>↖</span><h2>每一件事，都有着落。</h2><p>选择一条待办，查看备注、<br/>截止日期与重复规则。</p></div></aside>}
    {selected && <TodoDetails domains={domains} onProject={onProject} initialDelete={deleteRequested} records={records} canComplete={[...groups.unfinished,...groups.completed].find(n=>n.recordId===selected.recordId)?.canComplete ?? false} conflicted={conflictedIds.includes(selected.recordId)} ref={details} progress={progress} key={selected.recordId} snapshot={selected} today={today} onClose={closeDetails} onMissing={(recordId) => setRecords((current) => current.filter((record) => record.recordId !== recordId))} />}
  </section>;
});
