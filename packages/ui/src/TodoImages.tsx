import { useEffect, useRef, useState } from "react";

type Image = { mime: string; bytes: Uint8Array };

function ImageView({ id, read, alt, onOpen }: {
  id: string; read(id: string, retry?: boolean): Promise<Image | null>; alt: string; onOpen?(): void;
}) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => {
    let cancelled = false, resource = "";
    setUrl(""); setError("");
    void reader.current(id, attempt > 0).then(image => {
      if (cancelled) return;
      if (!image) { setError("等待图片"); return; }
      resource = URL.createObjectURL(new Blob([Uint8Array.from(image.bytes)], { type: image.mime }));
      setUrl(resource);
    }, () => { if (!cancelled) setError("图片读取失败"); });
    return () => { cancelled = true; if (resource) URL.revokeObjectURL(resource); };
  }, [id, attempt]);
  if (error) return <span>{error} <button type="button" onClick={() => setAttempt(attempt + 1)}>重试</button></span>;
  if (!url) return <span>正在读取图片</span>;
  const image = <img src={url} alt={alt} onError={() => setError("图片无法预览")} />;
  return onOpen ? <button className="todo-image-open" type="button" aria-label={`放大${alt}`} onClick={onOpen}>{image}</button> : image;
}

export function TodoImages({ ids, limit, disabled, read, add, pick, openSources, onChange }: {
  ids: readonly string[]; limit: number; disabled?: boolean; read(id: string, retry?: boolean): Promise<Image | null>;
  add?(files: readonly File[]): Promise<void>; pick?(camera: boolean): void; openSources?: boolean; onChange(ids: string[]): void;
}) {
  const preview = useRef<HTMLDialogElement>(null);
  const sources = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const start = useRef<number | null>(null);
  const pinch = useRef<number | null>(null);
  const [selected, setSelected] = useState(0);
  const [removed, setRemoved] = useState<{ id: string; index: number }>();
  const [zoom, setZoom] = useState(false);
  useEffect(() => {
    if (openSources && !sources.current?.open) sources.current?.showModal();
  }, [openSources]);
  function select(index: number) { setSelected(Math.max(0, Math.min(ids.length - 1, index))); setZoom(false); }
  function remove(index: number) {
    const id = ids[index];
    if (disabled || !id) return;
    setRemoved({ id, index });
    onChange(ids.filter((_, position) => position !== index));
  }
  return <section className="todo-images" aria-label="待办图片">
    <p>图片 {ids.length}/{limit}</p>
    {pick ? <><button type="button" disabled={disabled || ids.length >= limit} onClick={() => sources.current?.showModal()}>＋ 添加图片</button>
      <dialog ref={sources} className="todo-image-sources" aria-label="添加图片">
        <button type="button" onClick={() => { sources.current?.close(); pick(false); }}>从相册选择</button>
        <button type="button" onClick={() => { sources.current?.close(); pick(true); }}>拍照</button>
        <button type="button" onClick={() => sources.current?.close()}>取消</button>
      </dialog></> : <><button type="button" disabled={disabled || ids.length >= limit} onClick={() => fileInput.current?.click()}>＋ 添加图片</button>
      <input ref={fileInput} type="file" hidden tabIndex={-1} multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
      disabled={disabled || ids.length >= limit} onChange={event => {
        const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) void add?.(files);
      }} /></>}
    {ids.length ? <div className="todo-image-grid">{ids.map((id, index) => <div className="todo-image-tile" key={id}>
      <ImageView id={id} read={read} alt={`第 ${index + 1} 张图片`} onOpen={() => { select(index); preview.current?.showModal(); }} />
      <button className="todo-image-remove" type="button" aria-label={`移除第 ${index + 1} 张图片`}
        disabled={disabled} onClick={() => remove(index)}><span className="todo-image-cross" aria-hidden="true" /></button>
    </div>)}</div> : null}
    {removed && !disabled && <p role="status">已从草稿移除 <button type="button" disabled={ids.length >= limit} onClick={() => {
      const next = [...ids]; if (!next.includes(removed.id)) next.splice(removed.index, 0, removed.id);
      onChange(next); setRemoved(undefined);
    }}>撤销</button></p>}
    <dialog ref={preview} className="todo-image-preview" onKeyDown={event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        preview.current?.close();
      }
      if (event.key === "ArrowLeft") select(selected - 1);
      if (event.key === "ArrowRight") select(selected + 1);
    }}>
      <header><span>第 {selected + 1} 张，共 {ids.length} 张</span>
        <button type="button" onClick={() => preview.current?.close()}>关闭预览</button></header>
      {ids[selected] && <div className={zoom ? "zoomed" : undefined} onTouchStart={event => {
        if (event.touches.length === 2) {
          const [a, b] = [event.touches[0]!, event.touches[1]!];
          pinch.current = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
          start.current = null;
        }
        else start.current = event.touches[0]?.clientX ?? null;
      }} onTouchMove={event => {
        if (event.touches.length !== 2 || pinch.current === null) return;
        const [a, b] = [event.touches[0]!, event.touches[1]!];
        const change = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) - pinch.current;
        if (Math.abs(change) > 24) setZoom(change > 0);
      }} onTouchEnd={event => {
        pinch.current = null;
        const origin = start.current, touch = event.changedTouches[0]; start.current = null;
        if (origin !== null && touch && Math.abs(origin - touch.clientX) > 45) select(selected + (origin > touch.clientX ? 1 : -1));
      }}>
        <ImageView id={ids[selected]!} read={read} alt={`第 ${selected + 1} 张图片`} />
      </div>}
      <button type="button" disabled={selected <= 0} onClick={() => select(selected - 1)}>上一张</button>
      <button type="button" disabled={selected >= ids.length - 1} onClick={() => select(selected + 1)}>下一张</button>
      <button type="button" onClick={() => setZoom(!zoom)}>{zoom ? "缩小" : "放大"}</button>
    </dialog>
  </section>;
}
