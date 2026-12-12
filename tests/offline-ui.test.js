'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { start } = require('../offline/server.cjs');

async function fixture(fetch, offline = true) {
  const messages = [], restored = [], elements = {};
  const document = {
    getElementById(id) {
      return elements[id] ||= {
        classList: { add() {}, remove() {}, toggle() {} }, style: {},
        set textContent(value) { messages.push(value); },
        addEventListener(event, fn) { this[event] = fn; },
      };
    },
  };
  const context = {
    fetch, document, Response, TransformStream, DOMException, AbortController,
    ATLAS_OFFLINE: { enabled: offline, workspaceId: 'workspace' },
    OfflineWorkspace: {
      LIMITS: { archive: 10 },
      async decode(blob, { onProgress }) {
        onProgress({ phase: 'decode', completed: 1, total: 1 });
        return { manifest: { workspaceId: 'workspace' }, snapshot: { blobs: [{ blob }] } };
      },
    },
    ProjectStorage: {
      async hasWorkspaceRestore() { return !!restored.length; },
      async estimate() { return { quota: 20, usage: 0 }; },
      async restoreWorkspaceSnapshot(snapshot) { restored.push(snapshot.blobs[0].blob); },
    },
  };
  context.window = context;
  vm.runInNewContext(await fs.readFile(path.join(__dirname, '../lib/offline-ui.js'), 'utf8'), context);
  const { bootstrap } = context.OfflineUI.init({ setBusy() {} });
  return { bootstrap, messages, restored, elements };
}

test('initial offline restore reads multi-chunk data, reports progress and skips later downloads', async () => {
  let requests = 0;
  const ui = await fixture(async () => {
    requests++;
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Uint8Array.of(1, 2));
        controller.enqueue(Uint8Array.of(3, 4));
        controller.close();
      },
    }), { headers: { 'Content-Length': '4' } });
  });
  await ui.bootstrap();
  await ui.bootstrap();
  assert.equal(requests, 1);
  assert.equal(ui.restored.length, 1);
  assert.deepEqual([...new Uint8Array(await ui.restored[0].arrayBuffer())], [1, 2, 3, 4]);
  assert.ok(ui.messages.some(message => message.includes('MiB')));
  assert.ok(ui.messages.some(message => message.includes('1 / 1')));
});

test('restore rejects oversized headers, oversized streams and truncated workspaces before storage', async () => {
  let cancelled = false;
  for (const response of [
    new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'Content-Length': '11' } }),
    new Response(new Uint8Array(11)),
    new Response(new Uint8Array(11), { headers: { 'Content-Length': '5' } }),
    new Response(new Uint8Array(4), { headers: { 'Content-Length': '5' } }),
  ]) {
    const ui = await fixture(async () => response);
    await assert.rejects(ui.bootstrap(), /上限|最後まで/);
    assert.equal(ui.restored.length, 0);
  }
  assert.equal(cancelled, true);
});

test('cancelling an export stops the template stream while it is waiting for more bytes', { timeout: 5000 }, async () => {
  let ready, cancelled = false;
  const fetching = new Promise(resolve => { ready = resolve; });
  const ui = await fixture(async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.of(1)); },
    pull() { ready(); },
    cancel() { cancelled = true; },
  })), false);
  const saving = ui.elements['offline-export'].click();
  await fetching;
  await new Promise(resolve => setImmediate(resolve));
  ui.elements['offline-cancel'].click();
  await saving;
  assert.equal(cancelled, true);
  assert.match(ui.messages.at(-1), /キャンセルしました/);
});

test('launcher streams a sparse workspace over 2 GiB, handles HEAD and recovers after a client abort', { timeout: 15000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'atlas-stream-'));
  const file = path.join(root, 'app/data/workspace.zip');
  const size = 2 ** 31 + 1234;
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await fs.rm(root, { recursive: true, force: true });
  });
  for (const dir of ['app/lib', 'app/data', 'offline']) await fs.mkdir(path.join(root, dir), { recursive: true });
  await fs.writeFile(path.join(root, 'app/lib/offline-config.js'),
    'window.ATLAS_OFFLINE = {"enabled":true,"workspaceId":"large","workspaceArchive":"data/workspace.zip"};');
  await fs.writeFile(path.join(root, 'offline/package-files.json'),
    '{"format":"marmoset-atlas-package-files","version":1,"files":[]}');
  await fs.writeFile(file, 'PK');
  await fs.truncate(file, size);
  const result = await start(root);
  server = result.server;
  const url = 'http://127.0.0.1:' + result.port + '/data/workspace.zip';
  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers.get('Content-Length')), size);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.equal(Number(response.headers.get('Content-Length')), size);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(Buffer.from(first.value).subarray(0, 2).toString(), 'PK');
  await reader.cancel();
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
});
