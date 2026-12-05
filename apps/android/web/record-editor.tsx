import { TodoImages } from "../../../packages/ui/src/TodoImages";
import { file } from "./files";
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { canonical, NOTES_DOMAIN } from '@workspace/contracts';
import { isTodoProjectDomain, TODO_DOMAIN, TODO_IMAGE_LIMIT, todoImageIds, type TodoCommand } from '@workspace/todo-list';
import type { DomainEntry, JsonObject, LocalRecord } from '@workspace/contracts';
const labels:Record<string,string>={title:'标题（选填）',text:'内容',notes:'备注',dueDate:'截止日期',repeatFrequency:'重复规则',repeatTarget:'每周期完成次数',kind:'条目类型',completed:'已完成'};
export type TodoMove = Extract<TodoCommand, { kind: 'move' }>;
export function RecordEditor({row,original,entry,busy,message,save,discard,protect,tools,todoRows,domains,onProject,images}:{
  row: LocalRecord; original: JsonObject; entry: DomainEntry; busy: boolean; message: string;
  save: (value: JsonObject, move?: TodoMove) => Promise<boolean>; discard: () => Promise<boolean>;
  images?: { read(id: string, retry?: boolean): Promise<{ mime: string; bytes: Uint8Array } | null>;
    write(mime: string, bytes: Uint8Array): Promise<string> };
  domains?: readonly DomainEntry[]; onProject?: (id: string) => void;
  protect?: (value: JsonObject) => Promise<void>; tools?: ReactNode; todoRows?: readonly LocalRecord[];
}) {
  const [value,setValue]=useState<JsonObject>({...row.payload});
  const [confirmClose,setConfirmClose]=useState(false);
  const [move,setMove] = useState<TodoMove>();
  const [working,setWorking]=useState(false);
  const [loadingImages, setLoadingImages] = useState(false);
  const [imageMessage, setImageMessage] = useState("");
  const readImage = useCallback((id: string, retry?: boolean) => images?.read(id, retry) ?? Promise.resolve(null), [images?.read]);
  async function pickImages(camera: boolean) {
    if (!images || disabled) return;
    const next = [...todoImageIds(value.imageIds)];
    setLoadingImages(true); setImageMessage("");
    try {
      const selected = JSON.parse(await file(camera ? "camera" : "photos")) as { ticket: string; mime: string }[];
      let failed = 0, skipped = 0;
      for (const image of selected) {
        if (next.length >= TODO_IMAGE_LIMIT) { skipped++; continue; }
        try {
          const chunks: Uint8Array[] = [];
          let length = 0;
          while (true) {
            const result = JSON.parse(window.AndroidPlatform.imageChunk(image.ticket));
            if (!result.ok) throw new Error(result.message);
            if (!result.value) break;
            const chunk = Uint8Array.from(atob(result.value), byte => byte.charCodeAt(0));
            chunks.push(chunk); length += chunk.length;
            await new Promise(resolve => setTimeout(resolve, 0));
          }
          const bytes = new Uint8Array(length);
          let offset = 0;
          for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
          const id = await images.write(image.mime, bytes);
          if (!next.includes(id)) next.push(id);
        } catch { failed++; }
      }
      if (next.length !== todoImageIds(value.imageIds).length) change({ ...value, imageIds: next });
      setImageMessage([failed ? failed + " 张图片无法添加，请检查格式和大小。" : "", skipped ? "已达 9 张上限，跳过 " + skipped + " 张。" : ""].filter(Boolean).join(" "));
    } catch (error) {
      if (error instanceof Error && error.message !== "已取消。") setImageMessage(error.message);
    } finally { setLoadingImages(false); }
  }
  const draft = useRef(Promise.resolve());
  const active = useRef(false);
  const card = useRef<HTMLElement>(null);
  const warning = useRef<HTMLElement>(null);
  useEffect(() => {
    const background = document.getElementById('root');
    const focus = document.activeElement;
    if (background) background.inert = true;
    card.current?.focus();
    return () => {
      if (background) background.inert = false;
      if (focus instanceof HTMLElement) focus.focus();
    };
  }, []);
  useEffect(() => {
    if (confirmClose) warning.current?.focus();
    else if (warning.current === null && card.current && !card.current.contains(document.activeElement)) card.current.focus();
  }, [confirmClose]);
  const dirty = !!move || canonical(value) !== canonical(original);
  const disabled = busy || working || loadingImages;
  function change(next: JsonObject) {
    setValue(next);
    if (protect) draft.current = draft.current.then(() => protect(next));
  }
  async function finish(action: () => Promise<boolean>) {
    if (disabled || active.current) return;
    active.current = true;
    setWorking(true);
    try {
      await draft.current;
      if (!(await action())) setConfirmClose(false);
    } finally {
      active.current = false;
      setWorking(false);
    }
  }
  useEffect(() => {
    function close() {
      const picker = card.current?.querySelector<HTMLDialogElement>("dialog[open]");
      if (picker) { picker.close(); picker.closest("details")?.removeAttribute("open"); return; }
      if (disabled || active.current) return;
      if (confirmClose) setConfirmClose(false);
      else if (dirty) setConfirmClose(true);
      else void finish(discard);
    }
    window.addEventListener('android:back', close);
    return () => window.removeEventListener('android:back', close);
  });
  const todo=row.domainId===TODO_DOMAIN;
  const newTodo = todo && row.localSequence === 0 && !!images;
  const projects = domains?.filter(item => !item.removed && isTodoProjectDomain(item.definition.domainId)) ?? [];
  const options = projects.filter(item => item.enabled && item.programAvailable);
  const linked = projects.find(item => item.definition.domainId === value.projectDomainId);
  const projectLabel = linked ? linked.displayName ?? linked.definition.name : String(value.projectName ?? "");
  function changeProject(name: string, id?: string) {
    const next = { ...value };
    delete next.projectDomainId;
    delete next.projectName;
    if (name) next.projectName = name;
    if (id) next.projectDomainId = id;
    change(next);
  }
  const properties=entry.definition.schema.properties as Record<string,any>;
  const keys=row.domainId === NOTES_DOMAIN ? ['title','text'] : newTodo ? ['text','notes'] : todo?['text','notes','dueDate','repeatFrequency','repeatTarget']:Object.keys(properties).filter(k=>!row.domainId.startsWith('preset.')||!['createdAt','completedAt'].includes(k));
  return createPortal(<div className="modal record-overlay">
    <section ref={card} tabIndex={-1} className="record-card" role="dialog" aria-modal="true" aria-label="编辑详情" aria-hidden={confirmClose || undefined} inert={confirmClose || undefined}>
      <div className="record-toolbar"><h2>{newTodo ? "新建待办" : "编辑详情"}</h2>
        <button type="button" aria-label="关闭详情" disabled={disabled} onClick={() => dirty ? setConfirmClose(true) : void finish(discard)}>–</button>
        <button type="button" aria-label="保存修改" disabled={disabled} onClick={() => void finish(() => save(value, move))}>√</button>
      </div>
      {message && <p role="status" className="status">{message}</p>}
      {keys.map(key=>{
    const property=properties[key]??{},label=row.domainId === NOTES_DOMAIN && key === 'text' ? '正文（必填）' : labels[key]??key;
    if (key === 'title') return <label key={key}>{label}<input value={String(value[key] ?? '')} disabled={disabled} onChange={event => change({...value,title:event.target.value})} /></label>;
    if(key==='repeatFrequency')return <label key={key}>{label}<select value={String(value[key]??'')} disabled={disabled} onChange={e=>change({...value,[key]:e.target.value})}><option value="">不重复</option><option value="day">每天</option><option value="week">每周</option><option value="month">每月</option></select></label>;
    if(key==='repeatTarget'&&!value.repeatFrequency)return null;
    if(property.enum)return <label key={key}>{label}<select value={String(value[key]??property.enum[0])} disabled={disabled} onChange={e=>change({...value,[key]:property.enum.find((item:unknown)=>String(item)===e.target.value)})}>{property.enum.map((option:string)=><option key={option} value={option}>{option==='task'?'待办':option==='idea'?'想法':option}</option>)}</select></label>;
    if(property.type==='boolean')return <label key={key}>{label}<input type="checkbox" checked={value[key]===true} disabled={disabled} onChange={e=>change({...value,[key]:e.target.checked})}/></label>;
    if(property.type==='number'||key==='repeatTarget')return <label key={key}>{label}<input type="number" value={Number(value[key]??1)} disabled={disabled} onChange={e=>change({...value,[key]:Number(e.target.value)})}/></label>;
    if(key==='dueDate')return <label key={key}>{label}<input type="date" value={String(value[key]??'')} disabled={disabled} onChange={e=>change({...value,[key]:e.target.value})}/></label>;
    return <div key={key}><label>{label}<textarea required={row.domainId === NOTES_DOMAIN && key === "text"} value={String(value[key]??'')} disabled={disabled} onChange={e=>change({...value,[key]:e.target.value})}/></label>
      {key === "notes" && todo && images && <><TodoImages ids={todoImageIds(value.imageIds)} limit={TODO_IMAGE_LIMIT} disabled={disabled}
          read={readImage} openSources={row.localSequence === 0} pick={camera => void pickImages(camera)}
          onChange={imageIds => change({ ...value, imageIds })} />
        {(loadingImages || imageMessage) && <p role="status">{loadingImages ? "正在读取图片" : imageMessage}</p>}</>}</div>;
      })}
      {todo && !newTodo && domains && <fieldset disabled={disabled}>
        <legend>关联项目</legend>
        {linked?.enabled && linked.programAvailable && onProject ? <button type="button" disabled={dirty} onClick={() => onProject(linked.definition.domainId)}>{projectLabel}</button> : value.projectDomainId && <p>{projectLabel}（项目不可用）</p>}
        <label>手动输入项目名称<input value={value.projectDomainId ? "" : projectLabel} onChange={event => changeProject(event.target.value)} /></label>
        <label>选择项目插件<select value={options.some(item => item.definition.domainId === value.projectDomainId) ? String(value.projectDomainId) : ""} onChange={event => {
          const item = options.find(option => option.definition.domainId === event.target.value);
          changeProject(item ? item.displayName ?? item.definition.name : "", item?.definition.domainId);
        }}><option value="">不关联插件</option>{options.map(item => <option key={item.definition.domainId} value={item.definition.domainId}>{item.displayName ?? item.definition.name}</option>)}</select></label>
        <button type="button" onClick={() => changeProject("")}>清空关联</button>
      </fieldset>}
      {todoRows && !newTodo && <>
        <details className="prerequisite-picker" onToggle={event => {
          const details = event.currentTarget;
          const dialog = details.querySelector("dialog");
          if (details.open && dialog && !dialog.open) dialog.showModal();
          else if (!details.open && dialog?.open) dialog.close();
        }}><summary>前置关联 · {String(todoRows.find(candidate => candidate.recordId === value.prerequisiteId)?.payload?.text ?? '无')}</summary>
          <dialog className="prerequisite-options" onCancel={event => { event.currentTarget.closest("details")?.removeAttribute("open"); }}><button type="button" onClick={event => { event.currentTarget.closest("dialog")?.close(); event.currentTarget.closest("details")?.removeAttribute("open"); }}>关闭</button>
            <label>选择任务<select size={6} value={String(value.prerequisiteId ?? '')} disabled={disabled} onChange={event => {
          const next = { ...value };
          if (event.target.value) next.prerequisiteId = event.target.value;
          else delete next.prerequisiteId;
          change(next);
        }}>
          <option value="">无</option>
          {typeof value.prerequisiteId === 'string' && !todoRows.some(candidate => candidate.recordId === value.prerequisiteId) &&
            <option value={value.prerequisiteId}>前置任务已删除</option>}
          {todoRows.filter(candidate => candidate.recordId !== row.recordId).map(candidate =>
            <option key={candidate.recordId} value={candidate.recordId}>{String(candidate.payload?.text ?? candidate.recordId)}</option>)}
        </select></label></dialog></details>
        <details>
          <summary>调整层级与顺序</summary>
          <label>目标任务<select disabled={disabled} value={move ? move.targetId ?? '' : 'unchanged'} onChange={event => {
            setMove(event.target.value === 'unchanged' ? undefined : { kind: 'move', targetId: event.target.value || null, position: move?.position ?? 'inside' });
          }}>
            <option value="unchanged">保持当前位置</option>
            <option value="">移到顶层末尾</option>
            {todoRows.filter(candidate => candidate.recordId !== row.recordId).map(candidate =>
              <option key={candidate.recordId} value={candidate.recordId}>{String(candidate.payload?.text ?? candidate.recordId)}</option>)}
          </select></label>
          {move?.targetId && <label>位置<select disabled={disabled} value={move.position} onChange={event => setMove({ ...move, position: event.target.value as TodoMove['position'] })}>
            <option value="inside">作为子待办</option><option value="before">放在目标之前</option><option value="after">放在目标之后</option>
          </select></label>}
        </details>
      </>}
      {!dirty && !disabled && tools}
    </section>
    {confirmClose && <div className="modal close-confirmation">
      <section ref={warning} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby="unsaved-title">
        <h2 id="unsaved-title">当前修改未保存</h2>
        <button disabled={disabled} onClick={() => void finish(discard)}>直接退出</button>
        <button className="primary" disabled={disabled} onClick={() => void finish(() => save(value, move))}>保存并退出</button>
      </section>
    </div>}
  </div>, document.body);
}
