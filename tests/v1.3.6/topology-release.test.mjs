import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright-core';

test('packaged topology renders colored branches and device icons under the production CSP', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'topology-release-'));
  const env = { ...process.env, WORKSPACE_CLIENT_DIRECTORY: directory, WORKSPACE_SETUP_HIDDEN: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  try {
    app = await _electron.launch({
      executablePath: resolve(process.env.WORKSPACE_TOPOLOGY_TEST_EXECUTABLE ?? '.build/release/user_application/windows/user_windows_v1.3.6/workspace-windows-v1.3.6/工作空间.exe'),
      env,
    });
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('workspace:topology');
      const seenAt = new Date().toISOString();
      ipcMain.handle('workspace:topology', () => [
        { id: 'desktop', name: 'DESKTOP-TEST', online: true, seenAt },
        { id: 'mobile', name: 'Android', online: false, seenAt },
      ]);
    });
    const page = await app.firstWindow();
    await page.getByRole('button', { name: '创建新工作空间', exact: true }).click();
    await page.getByRole('button', { name: '确认创建', exact: true }).click();
    const diagram = page.getByRole('region', { name: '设备连接图' });
    const online = diagram.locator('[data-online="true"]');
    const offline = diagram.locator('[data-online="false"]');
    await online.waitFor();
    await offline.waitFor();
    assert.equal(await diagram.locator('.topology-devices').evaluate(node => getComputedStyle(node).display), 'grid');
    assert.equal(await online.locator('[data-kind="computer"]').evaluate(node => getComputedStyle(node).width), '35px');
    assert.equal(await offline.locator('[data-kind="phone"]').evaluate(node => getComputedStyle(node).width), '19px');
    const branchColor = node => getComputedStyle(node, '::after').borderLeftColor;
    assert.equal(await online.evaluate(branchColor), 'rgb(22, 118, 68)');
    assert.equal(await offline.evaluate(branchColor), 'rgb(180, 35, 24)');
    const server = await diagram.locator('[data-kind="server"]').boundingBox();
    const desktop = await online.boundingBox();
    const phone = await offline.boundingBox();
    assert.ok(desktop.y > server.y && phone.y === desktop.y && phone.x !== desktop.x);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
