import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { build } from 'esbuild';

test('Android SQLite bridge preserves binary bytes and transaction rollback', { timeout: 30_000 }, async () => {
  const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8' }).trim();
  const pid = adb('shell', 'pidof', 'com.workspace.mobile');
  const port = adb('forward', 'tcp:0', 'localabstract:webview_devtools_remote_' + pid);
  let socket;
  try {
    const [target] = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
    const bundle = await build({
      entryPoints: ['apps/android/web/sqlite-platform.ts'],
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'WorkspaceSqlite',
    });
    const expression = bundle.outputFiles[0].text + `
      (() => {
        const db = new WorkspaceSqlite.DatabaseSync('test-sqlite-blob');
        db.exec('DROP TABLE IF EXISTS fixture; CREATE TABLE fixture (id INTEGER PRIMARY KEY, bytes BLOB)');
        try {
          const bytes = Uint8Array.from({ length: 256 * 1024 }, (_, index) => index % 256);
          const insert = db.prepare('INSERT INTO fixture VALUES (?, ?)');
          insert.run(1, bytes);
          insert.run(2, new Uint8Array());
          db.exec('BEGIN IMMEDIATE');
          insert.run(3, bytes);
          db.exec('ROLLBACK');
          const rows = db.prepare('SELECT id, bytes, typeof(bytes) AS storage FROM fixture ORDER BY id').all();
          return rows.length === 2 && rows.every(row => row.storage === 'blob')
            && rows[0].bytes instanceof Uint8Array && rows[0].bytes.length === bytes.length
            && rows[0].bytes.every((byte, index) => byte === bytes[index])
            && rows[1].bytes instanceof Uint8Array && rows[1].bytes.length === 0;
        } finally {
          db.exec('DROP TABLE fixture');
        }
      })()
    `;
    socket = new WebSocket(target.webSocketDebuggerUrl);
    const reply = await new Promise((resolve, reject) => {
      socket.addEventListener('error', reject, { once: true });
      socket.addEventListener('open', () => socket.send(JSON.stringify({
        id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true },
      })), { once: true });
      socket.addEventListener('message', event => resolve(JSON.parse(event.data)), { once: true });
    });
    assert.equal(reply.result?.result?.value, true, reply.result?.exceptionDetails?.exception?.description ?? JSON.stringify(reply));
  } finally {
    socket?.close();
    adb('forward', '--remove', 'tcp:' + port);
  }
});
