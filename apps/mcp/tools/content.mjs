import { filterTodoTree, groupTodoTree, localCalendarDate, TODO_IMAGE_MAX_BYTES, validateTodoImage } from '@workspace/todo-list';
import { open, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { NOTES_DOMAIN, noteTitle } from '@workspace/contracts';

export function contentTools(info) {
  const tools = [];
  const string = { type: 'string' };
  if (info.todoImages && info.domains.includes('builtin.todo')) {
    for (const [action, description] of [
      ['add', '向待办追加图片。提供 MCP 所在电脑上的绝对 filePath 或标准 Base64 data，并指定 mimeType。单张上限 20 MB。'],
      ['get', '查看待办关联图片。imageId 可通过 todo_query 的 imageIds 获取。'],
      ['remove', '解除待办与图片的关联。'],
    ]) {
      const readOnly = action === 'get';
      if (!info.grant.actions.includes(readOnly ? 'read' : 'update')) continue;
      const properties = { workspaceId: string, recordId: string, ...(action === 'add' ? { filePath: string, data: string, mimeType: string } : { imageId: string }),
        ...(readOnly ? {} : { operationId: string, revision: { type: 'integer', minimum: 1 } }) };
      tools.push({ name: 'todo_image_' + action, description, inputSchema: { type: 'object', properties,
        required: Object.keys(properties).filter(key => !['workspaceId', 'filePath', 'data'].includes(key)), additionalProperties: false },
        annotations: { readOnlyHint: readOnly, destructiveHint: action === 'remove', idempotentHint: true } });
    }
  }
  for (const [prefix, domain] of [['todo', 'builtin.todo'], ['note', NOTES_DOMAIN]]) {
    if (!info.domains.includes(domain)) continue;
    for (const action of ['create', 'update', 'delete', 'query']) {
      if (!info.grant.actions.includes(action === 'query' ? 'read' : action)) continue;
      const properties = { workspaceId: { ...string, description: '工作空间 ID；多空间时必须明确选择。' } };
      const required = [];
      if (action === 'query') {
        Object.assign(properties, {
          recordId: string, keyword: string, fields: { type: 'array', items: string },
          status: { type: 'string', enum: ['all', 'unfinished', 'completed'] },
          timeField: { type: 'string', enum: ['createdAt', 'dueDate', 'completedAt'] },
          start: string, end: string,
        });
        if (prefix === 'todo' && info.todoProject) properties.projectDomainId = { ...string, description: '按项目插件 ID 筛选，匹配子项时保留祖先。' };
      } else {
        properties.operationId = { ...string, pattern: '^[a-zA-Z0-9_-]{1,100}$' };
        required.push('operationId');
        if (action !== 'create') {
          Object.assign(properties, { recordId: string, revision: { type: 'integer', minimum: 1 } });
          required.push('recordId', 'revision');
        }
        if (prefix === 'note' && action !== 'delete') {
          Object.assign(properties, { title: string, text: string });
          if (action === 'create') required.push('text');
        } else if (prefix === 'todo' && action !== 'delete') {
          Object.assign(properties, { text: string, notes: string, prerequisiteId: { type: ['string', 'null'] }, dueDate: { type: ['string', 'null'] }, completed: { type: 'boolean', description: '普通任务切换完成状态；周期任务 true 按现有规则完成一次，达到 target 后才为已完成。' }, frequency: { type: ['string', 'null'], enum: ['day', 'week', 'month', null] }, target: { type: 'integer', minimum: 1, maximum: 1000 }, timezone: string });
          if (info.todoProject) properties.project = { description: '手填名称、选择项目插件，或用 null 清空。', oneOf: [
            { type: 'object', properties: { name: { ...string, minLength: 1 } }, required: ['name'], additionalProperties: false },
            { type: 'object', properties: { domainId: { ...string, pattern: '^preset[.]project[.][a-z0-9-]{1,80}$' } }, required: ['domainId'], additionalProperties: false },
            { type: 'null' },
          ] };
          if (action === 'create') required.push('text');
          else { properties.mode = { type: 'string', description: 'text 对应 text，notes 对应 notes，prerequisite 对应 prerequisiteId，date 对应 dueDate，repeat 对应 frequency/target/timezone，completion 对应 completed，all 支持组合。' + (info.todoProject ? ' project 模式对应 project。' : '') , enum: ['text', 'notes', 'prerequisite', 'date', 'repeat', 'completion', ...(info.todoProject ? ['project'] : []), 'all'] }; required.push('mode'); }
        }
      }
      if (prefix === 'note' && action === 'query') {
        delete properties.status;
        properties.timeField = { type: 'string', enum: ['createdAt'] };
      }
      tools.push({ name: prefix + '_' + action, description: `${prefix === 'todo' ? '待办' : '随记'}${action}。查询始终返回 recordId 和 revision，fields 可指定返回属性；操作重试保留 operationId。${prefix === 'todo' ? '查询复用层级筛选，命中子项保留祖先。' : '随记正文必填，标题可选。'}`, inputSchema: { type: 'object', properties, required, additionalProperties: false }, annotations: { readOnlyHint: action === 'query', destructiveHint: action === 'delete', idempotentHint: true } });
    }
  }
  return tools;
}

export async function executeContent(remote, name, input) {
  if (name === 'todo_image_add') {
    const { filePath, data, ...parameters } = input;
    if ((typeof filePath === 'string') === (typeof data === 'string')) throw new Error('请选择一个图片来源。');
    if (typeof filePath !== 'string') return remote('image-add', { ...parameters, data });
    if (!isAbsolute(filePath) || !(await stat(filePath)).isFile()) throw new Error('请提供本机图片文件的绝对路径。');
    const file = await open(filePath, 'r');
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size < 1 || info.size > TODO_IMAGE_MAX_BYTES) throw new Error('图片为空或超过 20 MB。');
      const bytes = Buffer.alloc(info.size + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== info.size) throw new Error('图片文件读取期间发生变化，请重试。');
      const image = bytes.subarray(0, bytesRead);
      validateTodoImage(parameters.mimeType, image);
      return await remote('image-add', { ...parameters, data: image.toString('base64') });
    } finally { await file.close(); }
  }
  if (name.startsWith('todo_image_')) return remote(name.replace('todo_image_', 'image-'), input);
  const [prefix, action] = name.split('_');
  const domainId = prefix === 'todo' ? 'builtin.todo' : NOTES_DOMAIN;
  if (prefix === 'todo' && (input.project !== undefined || input.mode === 'project' || input.projectDomainId !== undefined || (Array.isArray(input.fields) && input.fields.includes('project')))) {
    if (!(await remote('tools')).todoProject) throw new Error('当前工作空间的服务端不支持关联项目。');
    if (input.projectDomainId !== undefined && (typeof input.projectDomainId !== 'string' || !/^preset[.]project[.][a-z0-9-]{1,80}$/.test(input.projectDomainId))) throw new Error('请提供有效项目插件 ID。');
  }
  if (action === 'query') {
    if ((input.start || input.end) && !input.timeField) throw new Error('设置时间范围时请选择 timeField。');
    if (input.start && !Number.isFinite(Date.parse(input.start)) || input.end && !Number.isFinite(Date.parse(input.end))) throw new Error('时间范围无效。');
    const result = await remote(prefix === 'todo' ? 'list' : input.recordId ? 'get' : 'list', { domainId, ...(input.recordId && prefix !== 'todo' ? { recordId: input.recordId } : {}) });
    if (result.status && !['ok', 'found', 'available'].includes(result.status) && !result.records && !result.record) return result;
    let records = result.records ?? (result.record ? [result.record] : []);
    if (prefix === 'todo') {
      const rows = records.map(record => ({ ...record, payload: record.effectiveValue ?? record.value, localSequence: record.revision, deleted: record.value === null }));
      const today = localCalendarDate(new Date());
      const groups = groupTodoTree(rows, today);
      const ids = new Set(filterTodoTree([...groups.unfinished, ...groups.completed], input.status ?? 'all', today, input.timeField ? { field: input.timeField, start: input.start ?? '', end: input.end ?? '' } : undefined, input.keyword ?? '', input.projectDomainId ? `plugin:${input.projectDomainId}` : '').map(row => row.recordId));
      if (input.recordId) {
        const matched = ids.has(input.recordId);
        ids.clear();
        const byId = new Map([...groups.unfinished, ...groups.completed].map(row => [row.recordId, row]));
        let cursor = matched ? byId.get(input.recordId) : undefined;
        while (cursor && !ids.has(cursor.recordId)) {
          ids.add(cursor.recordId);
          cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
        }
      }
      records = records.filter(record => ids.has(record.recordId));
    } else {
      records = records.filter(record => !input.keyword || (noteTitle(record.value) + '\n' + record.value?.text).toLocaleLowerCase().includes(input.keyword.toLocaleLowerCase()));
      if (input.timeField && input.timeField !== 'createdAt') throw new Error('随记仅支持创建时间筛选。');
      if (input.timeField) records = records.filter(record => {
        const time = Date.parse(record.value?.createdAt);
        return time >= (input.start ? Date.parse(input.start) : -Infinity) && time <= (input.end ? Date.parse(input.end) + 59999 : Date.now());
      });
    }
    return { status: 'ok', records: records.map(record => {
      const value = { ...(record.effectiveValue ?? record.value), ...(Object.hasOwn(record, 'project') ? { project: record.project } : {}) };
      if (!input.fields) return { recordId: record.recordId, revision: record.revision, ...value };
      return { recordId: record.recordId, revision: record.revision, ...Object.fromEntries(input.fields.filter(field => field in (value ?? {})).map(field => [field, value[field]])) };
    }) };
  }
  return remote('write', { ...input, domainId, action });
}
