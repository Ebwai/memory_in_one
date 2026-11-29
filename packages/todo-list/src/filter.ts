import type { DomainEntry } from "@workspace/contracts";
import type { TodoNode } from "./tree.js";

export type TodoFilterStatus = "all" | "unfinished" | "completed";

function projectKey(node: TodoNode): string {
  return node.projectDomainId ? `plugin:${node.projectDomainId}` : node.projectName ? `name:${node.projectName}` : "none";
}

export function todoProjectFilterOptions(nodes: readonly TodoNode[], domains: readonly DomainEntry[]) {
  const options = new Map<string, string>();
  for (const node of nodes) {
    const key = projectKey(node);
    if (key === "none" || options.has(key)) continue;
    const domain = domains.find(entry => !entry.removed && entry.definition.domainId === node.projectDomainId);
    const name = domain?.displayName ?? domain?.definition.name ?? node.projectName ?? node.projectDomainId ?? "";
    options.set(key, `${name}（${node.projectDomainId ? "插件" : "手填"}）`);
  }
  const labels = [...options.values()];
  return [...options].map(([key, label]): [string, string] => [key,
    key.startsWith("plugin:") && labels.indexOf(label) !== labels.lastIndexOf(label) ? `${label} · ${key.slice(-8)}` : label,
  ]).sort((a, b) => a[1].localeCompare(b[1]));
}

export function filterTodoTree(nodes: readonly TodoNode[], status: TodoFilterStatus, today: string,
  deadline?: { start: string; end: string; field?: "createdAt" | "dueDate" | "completedAt" }, keyword = "", project = ""): TodoNode[] {
  const byId = new Map(nodes.map(node => [node.recordId, node]));
  const included = new Set<string>();
  const start = deadline?.start ? Date.parse(deadline.start) : -Infinity;
  const end = deadline?.end ? Date.parse(deadline.end) + (/T\d{2}:\d{2}$/.test(deadline.end) ? 59999 : 0) : new Date(
    Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)) + 1,
  ).getTime() - 1;
  for (const node of nodes) {
    if (project && projectKey(node) !== project) continue;
    if (keyword.trim() && !(node.text + "\n" + node.notes).toLocaleLowerCase().includes(keyword.trim().toLocaleLowerCase())) continue;
    if (status !== "all" && node.status !== status) continue;
    if (deadline) {
      const field = deadline.field ?? "dueDate";
      const value = node[field];
      if (!value) continue;
      const due = Date.parse(field === "dueDate" ? value + "T23:59" : value);
      if (!(due >= start && due <= end)) continue;
    }
    let ancestor: TodoNode | undefined = node;
    while (ancestor && !included.has(ancestor.recordId)) {
      included.add(ancestor.recordId);
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
  }
  return nodes.filter(node => included.has(node.recordId));
}
