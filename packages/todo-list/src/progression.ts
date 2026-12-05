import type { JsonObject } from "@workspace/contracts";
import { isCalendarDate } from "./review.js";
import { todoImageIds } from "./images.js";

import { currentTodo, repeatPeriod } from "./repetition.js";
import type { RepeatFrequency } from "./repetition.js";
export function isTodoProjectDomain(id: string): boolean {
  return /^preset\.project\.[a-z0-9-]{1,80}$/.test(id);
}

export type TodoCommand = { readonly kind: "project"; readonly name: string; readonly domainId?: string }
  | { readonly kind: "notes"; readonly notes: string }
  | { readonly kind: "images"; readonly imageIds: readonly string[]; readonly notes?: string }
  | { readonly kind: "repeat"; readonly frequency: RepeatFrequency | null; readonly target: number; readonly timezone: string }
  | { readonly kind: "text"; readonly text: string } | { readonly kind: "date"; readonly dueDate: string | null }
  | { readonly kind: "prerequisite"; readonly recordId: string | null }
  | { readonly kind: "complete"; readonly completed: boolean }
  | { readonly kind: "move"; readonly targetId: string | null; readonly position: "before" | "inside" | "after" }
  | { readonly kind: "delete"; readonly confirmed: true; readonly subtreeBasis?: string };
export function prepareTodoMutation(payload: JsonObject, raw: unknown, at: string): { kind: "put"; payload: JsonObject } | { kind: "delete" } {
  const command = raw as TodoCommand;
  if (!command || typeof command !== "object") throw new Error("无效的待办修改操作。");
  payload = currentTodo(payload, at);
  if (command.kind === "project") {
    if (typeof command.name !== "string" || (command.domainId !== undefined &&
        (typeof command.domainId !== "string" || !isTodoProjectDomain(command.domainId) || !command.name.trim()))) {
      throw new Error("关联项目无效。");
    }
    const next = { ...payload };
    delete next.projectName;
    delete next.projectDomainId;
    if (command.name.trim()) next.projectName = command.name.trim();
    if (command.domainId) next.projectDomainId = command.domainId;
    return { kind: "put", payload: next };
  }
  if (command.kind === "notes") {
    if (typeof command.notes !== "string") throw new Error("备注必须是文本。");
    return { kind: "put", payload: { ...payload, notes: command.notes } };
  }
  if (command.kind === "images") {
    if (command.notes !== undefined && typeof command.notes !== "string") throw new Error("备注必须是文本。");
    return { kind: "put", payload: { ...payload, imageIds: todoImageIds(command.imageIds),
      ...(command.notes === undefined ? {} : { notes: command.notes }) } };
  }
  if (command.kind === "repeat") {
    const next = { ...payload };
    if (command.frequency === null) {
      for (const key of ["repeatFrequency", "repeatTarget", "repeatCount", "repeatPeriod", "repeatTimezone", "repeatLastAt"]) delete next[key];
    } else {
      if (!["day", "week", "month"].includes(command.frequency) || !Number.isSafeInteger(command.target) || command.target < 1 || command.target > 1000 || typeof command.timezone !== "string") throw new Error("请设置有效周期和 1–1000 的整数次数。");
      if (payload.repeatFrequency === command.frequency && payload.repeatTarget === command.target && payload.repeatTimezone === command.timezone) return { kind: "put", payload };
      Object.assign(next, { repeatFrequency: command.frequency, repeatTarget: command.target, repeatTimezone: command.timezone,
        repeatLastAt: at, repeatPeriod: repeatPeriod(at, command.frequency, command.timezone), repeatCount: 0, completed: false });
      delete next.completedAt;
    }
    return { kind: "put", payload: next };
  }
  if (command.kind === "text") {
    if (typeof command.text !== "string" || !command.text.trim()) throw new Error("请填写任务内容，不能保存纯空白。");
    return { kind: "put", payload: { ...payload, text: command.text } };
  }
  if (command.kind === "date") {
    if (command.dueDate !== null && !isCalendarDate(command.dueDate)) throw new Error("请输入有效的日历日期，或清除为未设置。");
    const next = { ...payload };
    if (command.dueDate === null) delete next.dueDate;
    else next.dueDate = command.dueDate;
    return { kind: "put", payload: next };
  }
  if (command.kind === "prerequisite") {
    const next = { ...payload };
    if (command.recordId === null) delete next.prerequisiteId;
    else if (typeof command.recordId === "string" && command.recordId) next.prerequisiteId = command.recordId;
    else throw new Error("前置任务身份无效。");
    return { kind: "put", payload: next };
  }
  if (command.kind === "complete") {
    if (typeof command.completed !== "boolean" || !Number.isFinite(Date.parse(at))) throw new Error("完成状态或完成时间无效。");
    if (typeof payload.completed !== "boolean") throw new Error("当前完成状态无法识别，请先核对任务。");
    if (payload.repeatFrequency) {
      const count = command.completed ? Math.min(Number(payload.repeatTarget), Number(payload.repeatCount) + 1) : 0;
      const next: JsonObject = { ...payload, repeatLastAt: at, repeatCount: count, completed: count === payload.repeatTarget };
      if (next.completed) next.completedAt = payload.completedAt ?? at;
      else delete next.completedAt;
      return { kind: "put", payload: next };
    }
    if (payload.completed === command.completed) return { kind: "put", payload: { ...payload } };
    const next: JsonObject = { ...payload, completed: command.completed };
    if (command.completed) next.completedAt = at;
    else delete next.completedAt;
    return { kind: "put", payload: next };
  }
  if (command.kind === "delete") {
    if (command.confirmed !== true) throw new Error("请先明确确认删除此任务。");
    return { kind: "delete" };
  }
  throw new Error("不支持的待办修改操作。");
}
