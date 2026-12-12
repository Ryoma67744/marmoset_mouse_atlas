'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture({ configured = true, signedIn = true } = {}) {
  const context = { DOMException }; context.window = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/offline-prepare.js'), 'utf8'), context);
  const local = { id: 'local-only', updatedAt: 'local-revision', roi: { name: 'Local ROI' } };
  const remote = { id: 'remote', display_name: 'Cloud section', updated_at: 'remote-revision', bundle_path: 'bundle.zip', bundle_rev: 2,
    folder_path: ['Study', 'Group'], state: { normalization: { id: 'profile' } } };
  const projects = new Map([[local.id, structuredClone(local)]]);
  const rows = [remote], status = new WeakMap(), calls = [], progress = [];
  const snapshot = () => ({ projects: [...projects.values()].map(p => structuredClone(p)), folders: [{ id: 'empty-folder', parentId: null }], blobs: [] });
  const storage = {
    listProjects: async () => { calls.push('local-list'); return [...projects.values()].map(p => structuredClone(p)); },
    exportWorkspaceSnapshot: async () => { calls.push('snapshot'); return snapshot(); },
  };
  const cloud = {
    configured: () => configured, signedIn: () => signedIn,
    listAllProjects: async () => { calls.push('cloud-list'); return structuredClone(rows); },
  };
  const sync = {
    ensureLocal: async (id, options) => {
      calls.push(['ensure', id]);
      assert.equal(await options.confirmReplace(), false, 'offline export must not authorize discarding local edits');
      assert.equal(options.storage, storage); assert.equal(options.cloud, cloud);
      const row = rows.find(r => r.id === id);
      const p = { id, updatedAt: 'cached-' + row.updated_at, normalization: structuredClone(row.state.normalization) };
      projects.set(id, p); status.set(p, { status: 'updated', remoteRow: structuredClone(row) }); return p;
    },
    statusOf: p => status.get(p) || { status: 'unknown', reason: 'Unknown state' },
  };
  const options = { storage, cloud, sync, zip: {}, pendingFolderChanges: () => ({}), onProgress: message => progress.push(message) };
  return { collect: extras => context.OfflinePrepare.collect({ ...options, ...extras }), options, local, remote, projects, rows, status, calls, progress, storage, cloud, sync, snapshot };
}

test('offline export captures all local-only data and empty folders without touching cloud services', async () => {
  const f = fixture({ configured: false });
  f.cloud.listAllProjects = () => { throw new Error('Cloud access forbidden'); };
  const result = await f.collect();
  assert.deepEqual(result.projects, [f.local]);
  assert.deepEqual(result.folders, [{ id: 'empty-folder', parentId: null }]);
  assert.deepEqual(f.calls, ['local-list', 'snapshot']);
});

test('complete export joins the cloud inventory with local-only datasets and keeps saved local edits', async () => {
  for (const freshness of ['current', 'updated', 'local-edits']) {
    const f = fixture();
    const ensure = f.sync.ensureLocal;
    f.sync.ensureLocal = async (id, options) => {
      assert.equal(options.pendingFolderChanges, f.options.pendingFolderChanges);
      const p = await ensure(id, options);
      p.roi = { name: 'Saved local edit' };
      f.status.get(p).status = freshness;
      return p;
    };
    const result = await f.collect();
    assert.deepEqual(result.projects.map(p => p.id).sort(), ['local-only', 'remote']);
    assert.equal(result.projects.find(p => p.id === 'remote').roi.name, 'Saved local edit');
    assert.equal(result.projects.find(p => p.id === 'remote').normalization.id, 'profile');
    assert.deepEqual(f.calls, ['local-list', 'cloud-list', ['ensure', 'remote'], 'cloud-list', 'snapshot']);
    assert.ok(f.progress.length >= 3);
  }
});

test('signed-out or failed cloud inventories never produce a local-only archive labelled complete', async () => {
  const signedOut = fixture({ signedIn: false });
  await assert.rejects(signedOut.collect(), /ログイン/);
  assert.deepEqual(signedOut.calls, ['local-list']);
  for (const result of [null, {}, undefined]) {
    const f = fixture(); f.cloud.listAllProjects = async () => result;
    await assert.rejects(f.collect(), /全データ一覧/);
    assert.equal(f.calls.includes('snapshot'), false);
  }
  const failure = fixture(); failure.cloud.listAllProjects = async () => { throw new Error('Synthetic network failure'); };
  await assert.rejects(failure.collect(), /Synthetic network failure/);
  assert.equal(failure.calls.includes('snapshot'), false);
});

test('complete export refuses the ordinary potentially truncated cloud list API', async () => {
  const f = fixture(); delete f.cloud.listAllProjects;
  f.cloud.listProjects = () => { throw new Error('Must not fall back to an unverified inventory'); };
  await assert.rejects(f.collect(), /全データの一覧を取得する機能がありません/);
  assert.equal(f.calls.includes('snapshot'), false);
});

test('failed fetches and unresolved sync states abort the full export instead of skipping affected datasets', async () => {
  const failure = fixture(); failure.sync.ensureLocal = async () => { throw new Error('Synthetic incomplete download'); };
  await assert.rejects(failure.collect(), /Synthetic incomplete download/);
  assert.equal(failure.calls.includes('snapshot'), false);
  for (const freshness of ['offline', 'conflict', 'pending', 'missing-remote', 'local-only', 'unknown']) {
    const f = fixture(), ensure = f.sync.ensureLocal;
    f.sync.ensureLocal = async (...args) => { const p = await ensure(...args); f.status.get(p).status = freshness; return p; };
    await assert.rejects(f.collect(), /Cloud section/);
    assert.equal(f.calls.includes('snapshot'), false);
  }
});

test('a cloud project changing during fetch or a changing final inventory cannot produce a mixed archive', async () => {
  const mismatched = fixture(), ensure = mismatched.sync.ensureLocal;
  mismatched.sync.ensureLocal = async (...args) => {
    const p = await ensure(...args); mismatched.status.get(p).remoteRow.state.normalization.id = 'newer-profile'; return p;
  };
  await assert.rejects(mismatched.collect(), /クラウドの内容が変更/);
  assert.equal(mismatched.calls.includes('snapshot'), false);
  for (const mutate of [rows => rows.pop(), rows => rows.push({ ...rows[0], id: 'new-section' }), rows => { rows[0].updated_at = 'later'; },
    rows => { rows[0].bundle_path = 'new-bundle.zip'; }, rows => { rows[0].bundle_rev++; }, rows => { rows[0].state.normalization.id = 'new-profile'; }]) {
    const f = fixture(); let count = 0;
    f.cloud.listAllProjects = async () => { const rows = structuredClone(f.rows); if (++count === 2) mutate(rows); return rows; };
    await assert.rejects(f.collect(), /クラウドの一覧が変更/);
    assert.equal(f.calls.includes('snapshot'), false);
  }
});

test('local dataset deletion or checked-cloud revision changes before the final snapshot abort export', async () => {
  for (const mutate of [projects => projects.delete('local-only'), projects => projects.delete('remote'),
    projects => { projects.get('remote').updatedAt = 'concurrent-edit'; }]) {
    const f = fixture();
    f.storage.exportWorkspaceSnapshot = async () => { mutate(f.projects); return f.snapshot(); };
    await assert.rejects(f.collect(), /削除|別の画面でデータが変更/);
  }
  const localEdit = fixture();
  localEdit.storage.exportWorkspaceSnapshot = async () => {
    localEdit.projects.get('local-only').updatedAt = 'saved-before-snapshot';
    return localEdit.snapshot();
  };
  const result = await localEdit.collect();
  assert.equal(result.projects.find(p => p.id === 'local-only').updatedAt, 'saved-before-snapshot');
});

test('cancellation before or during preparation prevents a completed export result', async () => {
  const already = fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(already.collect({ signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(already.calls, []);
  for (const phase of ['cloud-list', 'ensure', 'snapshot']) {
    const f = fixture(), controller = new AbortController();
    if (phase === 'cloud-list') { const read = f.cloud.listAllProjects; f.cloud.listAllProjects = async () => { const rows = await read(); controller.abort(); return rows; }; }
    if (phase === 'ensure') { const read = f.sync.ensureLocal; f.sync.ensureLocal = async (...args) => { const p = await read(...args); controller.abort(); return p; }; }
    if (phase === 'snapshot') { const read = f.storage.exportWorkspaceSnapshot; f.storage.exportWorkspaceSnapshot = async () => { const snapshot = await read(); controller.abort(); return snapshot; }; }
    await assert.rejects(f.collect({ signal: controller.signal }), { name: 'AbortError' });
  }
});

async function uncachedFixture() {
  const c = {
    DOMException, Blob, TextEncoder, TextDecoder, Float32Array, Uint8Array, Uint32Array, ArrayBuffer, DataView,
    crypto: require('node:crypto').webcrypto, JSZip: require(process.env.ATLAS_TEST_JSZIP || 'jszip'), console,
  };
  c.window = c;
  vm.createContext(c);
  for (const name of ['storage', 'msi', 'zipio', 'normalization-scope', 'cloud', 'project-sync', 'offline-workspace', 'offline-prepare']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib/' + name + '.js'), 'utf8'), c, { filename: name + '.js' });
  }
  const archive = await c.ZipIO.exportProject({
    id: 'source', displayName: 'Section', grid: { W: 1, H: 1 }, notes: { text: 'old' },
    molecules: [{ key: 'MSI_DA', name: 'DA', blobId: 'raster' }],
    images: { IMMUNO: { filename: 'ch1.tif', blobId: 'image', label: 'TH' } },
  }, { storage: {
    getValueRaster: async () => new Float32Array([0.125]),
    getBlob: async () => ({ blob: new Uint8Array([1, 2, 3]), mime: 'image/tiff' }),
  } }, { strict: true });
  const row = {
    id: 'one', display_name: 'One', updated_at: 'rev1', bundle_path: 'one/bundle-1.zip', bundle_rev: 1,
    folder_path: ['Study', 'Group', 'A'], state: { notes: { text: 'new' },
      normalizationBinding: { groupId: 'grp', folderPath: ['Study', 'Group'], memberId: 'one' } },
  };
  const projects = [{ id: 'local', displayName: 'Local', folderId: 'empty', updatedAt: 'local1', molecules: [] }];
  const folders = [{ id: 'root', parentId: null, name: 'Study' }, { id: 'empty', parentId: null, name: 'Offline' }];
  const rows = [row], calls = [], temporary = [];
  const noWrite = async () => {
    calls.push('write');
    throw new DOMException('No more disk space', 'QuotaExceededError');
  };
  const storage = {
    ...c.ProjectStorage, putBlob: noWrite, commitImportedProject: noWrite, putFolder: noWrite,
    listProjects: async () => structuredClone(projects), listFolders: async () => structuredClone(folders),
    getProject: async id => structuredClone(projects.find(p => p.id === id)),
    exportWorkspaceSnapshot: async () => ({ projects: structuredClone(projects), folders: structuredClone(folders), blobs: [] }),
  };
  const cloud = {
    ...c.Cloud, configured: () => true, signedIn: () => true,
    listAllProjects: async () => structuredClone(rows),
    getProject: async id => structuredClone(rows.find(r => r.id === id)),
    downloadBundle: async path => { calls.push(path); return archive.arrayBuffer(); },
  };
  const sync = {
    ...c.ProjectSync,
    async openTemporary(id, options) {
      assert.equal(options.requireAbsent, true);
      assert.equal(options.expectedRow.id, id);
      const result = await c.ProjectSync.openTemporary(id, options);
      temporary.push(result);
      return result;
    },
  };
  const collect = extra => c.OfflinePrepare.collect({ storage, cloud, sync, zip: c.ZipIO, ...extra });
  return { c, collect, storage, cloud, sync, projects, folders, rows, row, calls, temporary };
}

test('an uncached cloud section bypasses a full IndexedDB, reuses Blob handles and restores in an offline workspace', async () => {
  const f = await uncachedFixture();
  f.rows.push({ ...structuredClone(f.row), id: 'two', bundle_path: 'two/bundle-1.zip',
    state: { normalizationBinding: { ...f.row.state.normalizationBinding, memberId: 'two' } } });
  const snapshot = await f.collect();
  assert.deepEqual(f.calls, ['one/bundle-1.zip', 'two/bundle-1.zip']);
  assert.equal(f.projects.length, 1);
  assert.equal(f.folders.length, 2);
  assert.equal(snapshot.projects.length, 3);
  assert.equal(snapshot.blobs.length, 4);
  assert.equal(snapshot.blobs[0].blob, f.temporary[0].blobs[0].blob);
  assert.equal(snapshot.folders.length, 4);
  const group = snapshot.folders.find(r => r.name === 'Group');
  assert.equal(group.normalizationGroupId, 'grp');
  assert.equal(group.parentId, 'root');
  const leaf = snapshot.folders.find(r => r.name === 'A');
  assert.equal(leaf.parentId, group.id);
  for (const p of snapshot.projects.slice(1)) {
    assert.equal(p.folderId, leaf.id);
    assert.equal(Object.keys(p).some(k => /^cloud[A-Z]|^__/.test(k)), false);
  }
  const blob = await f.c.OfflineWorkspace.encode(snapshot, { workspaceId: 'imported' });
  const restored = (await f.c.OfflineWorkspace.decode(blob)).snapshot;
  const p = restored.projects.find(v => v.id === 'one');
  assert.equal(p.notes.text, 'new');
  assert.equal(p.normalizationBinding.groupId, 'grp');
  assert.equal(p.images.IMMUNO.label, 'TH');
  const source = id => restored.blobs.find(b => b.id === id).blob;
  assert.deepEqual([...new Uint8Array(await source(p.images.IMMUNO.blobId).arrayBuffer())], [1, 2, 3]);
  assert.equal(new Float32Array(await source(p.molecules[0].blobId).arrayBuffer())[0], 0.125);
});

test('cached cloud sections use normal synchronization and are never retried as temporary data', async () => {
  const f = await uncachedFixture();
  const cached = { id: 'cached', updatedAt: 'local2', molecules: [], notes: { text: 'local edit' } };
  const remote = { ...structuredClone(f.row), id: cached.id, bundle_path: 'cached/bundle.zip' };
  f.rows.push(remote); f.projects.push(cached);
  f.sync.ensureLocal = async (id, options) => {
    assert.equal(id, 'cached');
    assert.equal(await options.confirmReplace(), false);
    return cached;
  };
  f.sync.statusOf = p => ({ status: 'local-edits', remoteRow: remote });
  assert.equal((await f.collect()).projects.find(p => p.id === 'cached').notes.text, 'local edit');
  assert.deepEqual(f.calls, [f.row.bundle_path]);
  f.sync.ensureLocal = async () => { throw new DOMException('local data cannot be replaced', 'QuotaExceededError'); };
  await assert.rejects(f.collect(), { name: 'QuotaExceededError' });
  assert.deepEqual(f.calls, [f.row.bundle_path]);
});

test('temporary import reuses a matching folder and rejects normalization conflicts or ambiguous destinations', async () => {
  for (const scenario of ['match', 'wrong-group', 'other-folder', 'wrong-path', 'ambiguous']) {
    const f = await uncachedFixture();
    f.row.folder_path = ['Study', 'Group'];
    const group = { id: 'group', name: 'Group', parentId: 'root', normalizationGroupId: 'grp' };
    f.folders.push(group);
    if (scenario === 'wrong-group') group.normalizationGroupId = 'other';
    if (scenario === 'other-folder') f.folders.push({ ...group, name: 'Other', id: 'other' });
    if (scenario === 'wrong-path') f.row.state.normalizationBinding.folderPath[1] = 'Other';
    if (scenario === 'ambiguous') f.folders.push({ ...group, id: 'other' });
    const before = structuredClone(f.folders);
    if (scenario === 'match') {
      const snapshot = await f.collect();
      assert.equal(snapshot.projects.find(p => p.id === 'one').folderId, 'group');
      assert.equal(snapshot.folders.length, 3);
    } else {
      await assert.rejects(f.collect(), /補正グループ|同名のフォルダー/);
    }
    assert.deepEqual(f.folders, before);
  }
});

test('temporary downloads stop on a concurrent edit, local import, folder change, pending move or stale cloud list', async () => {
  for (const scenario of ['edit', 'import', 'folder', 'pending', 'updated', 'abort']) {
    const f = await uncachedFixture(), controller = new AbortController(), pending = {};
    const fetch = f.sync.openTemporary;
    f.sync.openTemporary = async (...args) => {
      const data = await fetch(...args);
      if (scenario === 'edit') f.projects[0].updatedAt = 'edited';
      if (scenario === 'import') f.projects.push({ id: f.row.id, updatedAt: 'concurrent' });
      if (scenario === 'folder') f.folders[0].name = 'Changed';
      if (scenario === 'pending') pending[f.row.id] = true;
      if (scenario === 'updated') f.row.updated_at = 'rev2';
      if (scenario === 'abort') controller.abort();
      return data;
    };
    await assert.rejects(f.collect({ pendingFolderChanges: () => pending, signal: controller.signal }),
      scenario === 'abort' ? { name: 'AbortError' } : /変更|同期/);
    assert.deepEqual(f.calls, [f.row.bundle_path]);
  }
});

test('temporary records never silently lose or reuse a binary reference', async () => {
  for (const scenario of ['duplicate', 'missing', 'oversize']) {
    const f = await uncachedFixture();
    const fetch = f.sync.openTemporary;
    f.sync.openTemporary = async (...args) => {
      const data = await fetch(...args);
      if (scenario === 'duplicate') data.blobs.push(data.blobs[0]);
      if (scenario === 'missing') data.blobs.pop();
      if (scenario === 'oversize') data.blobs[0].blob = { size: f.c.OfflineWorkspace.LIMITS.entry + 1 };
      return data;
    };
    await assert.rejects(f.collect(), /重複|不足|サイズ/);
  }
});
