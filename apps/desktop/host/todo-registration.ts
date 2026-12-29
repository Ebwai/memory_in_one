import { createHash } from "node:crypto";
import { canonical, type JsonObject, type SyncRemote } from "@workspace/contracts";
import { DOMAIN_REGISTRY } from "@workspace/core";
import { previousWindowsTodoDefinition, todoDefinition, TODO_DOMAIN } from "@workspace/todo-list";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function withTodoRegistrationCompatibility(remote: SyncRemote): SyncRemote {
  return {
    inspect: () => remote.inspect(),
    pull: (...args) => remote.pull(...args),
    async upload(request) {
      // Always check the original receipt first. Never rewrite an uncertain or accepted operation.
      const result = await remote.upload(request);
      const value = request.value;
      if (result.status !== "rejected" || result.message !== "待办程序声明不兼容。" ||
          request.domainId !== DOMAIN_REGISTRY || request.recordId !== TODO_DOMAIN ||
          request.batch || request.resolution || request.audit || !value ||
          canonical(value.definition) !== canonical(previousWindowsTodoDefinition) ||
          value.fingerprint !== digest(JSON.stringify(value.definition))) return result;

      // Retry only the known identical declaration under a stable, distinct operation ID.
      return remote.upload({
        ...request,
        operationId: "todo-registration-compat-" + digest(request.operationId),
        value: { ...value, definition: todoDefinition as unknown as JsonObject,
          fingerprint: digest(JSON.stringify(todoDefinition)) },
      });
    },
  };
}
