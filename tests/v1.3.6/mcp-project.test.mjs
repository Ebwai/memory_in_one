import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contentTools, executeContent } from '../../apps/mcp/tools/content.mjs';

const info = { domains: ['builtin.todo'], grant: { actions: ['read', 'create', 'update'] } };

test('MCP publishes project arguments only when the backend supports them', () => {
  const schema = (tools, name) => tools.find(tool => tool.name === name).inputSchema.properties;
  const legacy = contentTools(info);
  const current = contentTools({ ...info, todoProject: true });
  assert.equal(schema(legacy, 'todo_create').project, undefined);
  assert.equal(schema(legacy, 'todo_update').mode.enum.includes('project'), false);
  assert.equal(schema(current, 'todo_create').project.oneOf.length, 3);
  assert.equal(schema(current, 'todo_update').mode.enum.includes('project'), true);
  assert.ok(schema(current, 'todo_query').projectDomainId);
});

test('MCP checks the selected backend before sending project updates', async () => {
  const input = { mode: 'project', project: null, recordId: 'task', revision: 1, operationId: 'clear-project' };
  const calls = [];
  const remote = async (method, payload) => {
    calls.push([method, payload]);
    return method === 'tools' ? { todoProject: true } : { status: 'accepted' };
  };
  assert.deepEqual(await executeContent(remote, 'todo_update', input), { status: 'accepted' });
  assert.deepEqual(calls, [['tools', undefined], ['write', { ...input, domainId: 'builtin.todo', action: 'update' }]]);
  await assert.rejects(executeContent(async method => {
    assert.equal(method, 'tools');
    return {};
  }, 'todo_update', input), /不支持关联项目/);
});
