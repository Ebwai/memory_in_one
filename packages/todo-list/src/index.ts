export { filterTodoTree, todoProjectFilterOptions } from "./filter.js";
export type { TodoFilterStatus } from "./filter.js";
export { todoConflictPolicy, validateTodoConflict } from "./conflicts.js";
import type { ExtensionDefinition, JsonObject } from "@workspace/contracts";
export { groupTodos, isCalendarDate, localCalendarDate, projectTodo } from "./review.js";
export type { TodoDisplay } from "./review.js";
export { prepareTodoMutation } from "./progression.js";
export { groupTodoTree, prepareTodoTree, todoSubtree, todoSubtreeBasis, validateTodoTree } from "./tree.js";
export type { TodoNode, TodoValue } from "./tree.js";
export type { TodoCommand } from "./progression.js";
export { currentTodo, currentTodoRows, repeatPeriod } from "./repetition.js";
export type { RepeatFrequency } from "./repetition.js";
export { isTodoProjectDomain } from "./progression.js";
export { TODO_IMAGE_ID, TODO_IMAGE_LIMIT, TODO_IMAGE_MAX_BYTES, TODO_IMAGE_TYPES, todoImageIds, validateTodoImage } from "./images.js";
export const TODO_DOMAIN = "builtin.todo";
export const todoDefinition: ExtensionDefinition = {
  format: 1, domainId: TODO_DOMAIN, name: "待办", version: "1.3.7", hostApi: 1, dataVersion: 1, access: "own-domain",
  schema: { $schema: "https://json-schema.org/draft/2020-12/schema", type: "object", additionalProperties: false,
    properties: { imageIds: { type: "array", maxItems: 9, uniqueItems: true, items: { type: "string", pattern: "^[a-f0-9]{64}$" } }, text: { type: "string" }, createdAt: { type: "string" }, completed: { type: "boolean" }, notes: { type: "string" }, projectName: { type: "string" }, projectDomainId: { type: "string" }, prerequisiteId: { type: "string" }, dueDate: { type: "string" }, completedAt: { type: "string" }, parentId: { type: "string" }, order: { type: "number" }, repeatFrequency: { type: "string" }, repeatTarget: { type: "number" }, repeatCount: { type: "number" }, repeatPeriod: { type: "string" }, repeatTimezone: { type: "string" }, repeatLastAt: { type: "string" } }, required: ["text", "createdAt", "completed"] },
  view: { titleField: "text", fields: ["text"] }, actions: ["create"],
};
// The first Windows 1.3.8 build advanced only the declaration version, not its schema.
export const previousWindowsTodoDefinition: ExtensionDefinition = { ...todoDefinition, version: "1.3.8" };
export function prepareTodo(text: unknown, createdAt: string): JsonObject {
  if (typeof text !== "string" || !text.trim()) throw new Error("请填写任务内容，纯空白不能创建待办。");
  // A paste is one task. Preserve text verbatim; never infer dates or completion markers.
  return { text, createdAt, completed: false };
}
