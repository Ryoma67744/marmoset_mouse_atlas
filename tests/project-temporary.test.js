'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const JSZip = require(process.env.ATLAS_TEST_JSZIP || 'jszip');

// In browsers JSZip delegates Blob reads to FileReader. Node has no FileReader.
class BrowserZip extends JSZip {
  static async loadAsync(file, ...args) {
    return JSZip.loadAsync(file instanceof Blob ? await file.arrayBuffer() : file, ...args);
  }
}

async function fixture() {
  const c = { JSZip: BrowserZip, console, Blob, Uint8Array, Uint32Array, Float32Array,
    DataView, ArrayBuffer, TextEncoder, TextDecoder, Map, Set, structuredClone, DOMException, AbortController };
  c.window = c;
  vm.createContext(c);
  for (const name of ['storage', 'msi', 'ingest', 'zipio', 'cloud', 'offline-workspace', 'project-sync']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', name + '.js'), 'utf8'), c, { filename: name + '.js' });
  }
  const values = new Float32Array([1.25, 0, NaN, 35.75]);
  const project = {
    id: 'section_7', displayName: 'old', sliceId: '7', grid: { W: 2, H: 2 },
    folderPath: ['Old', 'Folder'], notes: { text: 'outdated' },
    molecules: [{ key: 'MSI_DA', name: 'DA', blobId: 'raster' }],
    images: { HE_Stain: { filename: 'he.tif', blobId: 'he' } },
  };
  for (const [order, label] of ['Overlay', 'TH', 'TPH2', 'Hoechst'].entries()) {
    c.ImmunoImages.append(project, { label, filename: 'image' + order + '.tif', blobId: label }, order ? 'IMMUNO_CH' + order : 'IMMUNO');
  }
  const bundle = await c.ZipIO.exportProject(project, { storage: {
    getValueRaster: async () => values.slice(),
    getBlob: async id => ({ blob: new Uint8Array(Buffer.from('image:' + id)), mime: 'image/tiff' }),
  } }, { strict: true });
  const row = {
    id: project.id, display_name: 'Mouse_tissue_1set_07', folder_path: ['Mouse', 'tissue_1set'],
    bundle_path: project.id + '/bundle-5.zip', bundle_rev: 5, updated_at: 'remote-5',
    meta: structuredClone(c.Cloud.metaOf(project)), state: { notes: { text: 'latest' },
      roi: { roi_names: { r1: 'saved ROI' } }, alignment: { HE_Stain: { tx: 17 } }, stack3d: { z: 2.5 } },
  };
  const calls = { writes: [], rows: 0, downloads: 0, folders: 0 };
  const denied = method => async () => { calls.writes.push(method); throw new Error('Unexpected persistent write: ' + method); };
  const f = { c, row, project, values, calls, bundle, local: null, pending: {}, folders: [
    { id: 'root', name: 'Mouse', parentId: null },
    { id: 'group', name: 'tissue_1set', parentId: 'root' },
  ] };
  const storage = { ...c.ProjectStorage,
    getProject: async id => { assert.equal(id, project.id); return structuredClone(f.local); },
    listFolders: async () => { calls.folders++; return structuredClone(f.folders); },
  };
  for (const name of ['saveProject', 'patchProjectFields', 'saveProjectIfUnchanged', 'commitImportedProject',
    'putBlob', 'deleteBlob', 'deleteUnreferencedBlobs', 'saveFolder', 'ensureFolderPath']) storage[name] = denied(name);
  const cloud = { ...c.Cloud, configured: () => true, signedIn: () => true,
    getProject: async id => { calls.rows++; assert.equal(id, project.id); return structuredClone(f.row); },
    downloadBundle: async name => {
      calls.downloads++;
      assert.equal(name, row.bundle_path);
      if (f.duringDownload) f.duringDownload();
      return f.bundle;
    },
  };
  for (const name of ['patchRowIfUnchanged', 'patchRow', 'insertRowIfAbsent', 'uploadBundle', 'removeBundle']) cloud[name] = denied(name);
  const options = { storage, cloud, zip: c.ZipIO, expectedRow: structuredClone(row), pendingFolderChanges: () => f.pending };
  f.open = async extra => c.ProjectSync.openTemporary(project.id, { ...options, ...extra });
  f.cleanLocal = () => ({ ...structuredClone(project), ...structuredClone(row.state),
    folderId: 'group', displayName: row.display_name, updatedAt: 'local-1', cloudUpdatedAt: row.updated_at,
    cloudBundlePath: row.bundle_path, cloudRev: row.bundle_rev, cloudDisplayName: row.display_name,
    cloudStateHash: cloud.hashSyncState(row.state), cloudPending: false });
  return f;
}

test('temporary native import restores authoritative cloud folders, MSI and all four stains without saving', async () => {
  const f = await fixture();
  const before = structuredClone(f.row);
  const { project, storage, row, folderPath, blobs } = await f.open();
  assert.equal(project.id, before.id);
  assert.equal(project.displayName, before.display_name);
  assert.equal(project.folderId, 'group');
  assert.deepEqual(Array.from(folderPath), ['Mouse', 'tissue_1set']);
  assert.equal(f.c.ProjectSync.statusOf(project).status, 'temporary');
  assert.equal(project.notes.text, 'latest');
  assert.equal(project.roi.roi_names.r1, 'saved ROI');
  assert.equal(project.alignment.HE_Stain.tx, 17);
  assert.equal(project.stack3d.z, 2.5);
  assert.deepEqual(structuredClone(row), before);
  assert.equal(project.molecules[0].name, 'DA');
  assert.deepEqual(await storage.getValueRaster(project.molecules[0].blobId), f.values);
  assert.deepEqual(Array.from(f.c.ImmunoImages.entries(project), item => item.label), ['Overlay', 'TH', 'TPH2', 'Hoechst']);
  for (const [key, im] of Object.entries(project.images)) {
    const rec = await storage.getBlob(im.blobId);
    assert.equal(rec.mime, 'image/tiff');
    assert.equal(await rec.blob.text(), 'image:' + f.project.images[key].blobId);
  }
  const refs = Array.from(f.c.ProjectStorage.collectBlobIds(project)).sort();
  assert.equal(refs.length, 6);
  assert.deepEqual(Array.from(blobs, record => record.id).sort(), refs);
  assert.equal(storage.putBlob, undefined, 'temporary storage exposes read methods only');
  assert.ok(f.calls.rows >= 2, 'check current cloud row again after download');
  assert.equal(f.calls.downloads, 1);
  assert.deepEqual(f.calls.writes, []);
  assert.equal(f.local, null);
  assert.deepEqual(f.row, before);
});

test('temporary folders are looked up afresh without creating absent paths or picking ambiguous names', async () => {
  const f = await fixture();
  f.folders.pop();
  const first = await f.open();
  assert.equal(first.project.folderId, null);
  assert.deepEqual(Array.from(first.folderPath), f.row.folder_path);
  f.folders.push({ id: 'new', name: 'tissue_1set', parentId: 'root' });
  const second = await f.open();
  assert.equal(second.project.folderId, 'new');
  assert.equal(first.project.folderId, null);
  assert.equal(await second.storage.getBlob(first.project.images.IMMUNO.blobId), undefined);
  f.folders.push({ id: 'duplicate', name: 'tissue_1set', parentId: 'root' });
  await assert.rejects(f.open(), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.deepEqual(f.calls.writes, []);
});

test('temporary import rechecks the folder identity after download even if its path did not change', async () => {
  const f = await fixture();
  f.duringDownload = () => { f.folders[1].id = 'new-folder-with-original-name'; };
  await assert.rejects(f.open(), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.ok(f.calls.folders >= 2);
  assert.equal(f.calls.downloads, 1);
  assert.deepEqual(f.calls.writes, []);
});

test('temporary import refuses a stale listing and a changed or deleted cloud bundle during download', async () => {
  const stale = await fixture();
  stale.row.updated_at = 'newer';
  await assert.rejects(stale.open(), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.equal(stale.calls.downloads, 0);
  assert.deepEqual(stale.calls.writes, []);
  for (const change of [
    f => { f.row.state.notes.text = 'other editor'; },
    f => { f.row.bundle_path = 'section_7/another.zip'; },
    f => { f.row.bundle_rev++; },
    f => { f.row.meta.hasImmuno = false; },
    f => { f.row.folder_path = ['Mouse', 'other group']; },
    f => { f.row = null; },
  ]) {
    const f = await fixture();
    f.duringDownload = () => change(f);
    await assert.rejects(f.open(), { code: 'PROJECT_SYNC_CONFLICT' });
    assert.equal(f.calls.downloads, 1);
    assert.deepEqual(f.calls.writes, []);
  }
});

test('temporary import leaves unsaved scientific state, raw data, names and pending folder edits intact', async () => {
  for (const change of [
    f => { f.local.roi.roi_names.r1 = 'local ROI'; },
    f => { f.local.cloudPending = true; },
    f => { f.local.displayName = 'local name'; },
    f => { f.pending[f.project.id] = true; },
  ]) {
    const f = await fixture();
    f.local = f.cleanLocal();
    change(f);
    const before = structuredClone(f.local);
    await assert.rejects(f.open(), { code: 'PROJECT_SYNC_CONFLICT' });
    assert.deepEqual(f.local, before);
    assert.deepEqual(f.calls.writes, []);
  }
});

test('temporary import does not race a new local copy or replace an existing one', async () => {
  const local = await fixture();
  local.local = local.cleanLocal();
  await assert.rejects(local.open({ requireAbsent: true }), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.equal(local.calls.downloads, 0);
  assert.deepEqual(local.calls.writes, []);
  for (const edit of [
    f => { f.local = f.cleanLocal(); },
    f => { f.pending[f.project.id] = true; },
  ]) {
    const f = await fixture();
    f.duringDownload = () => edit(f);
    await assert.rejects(f.open({ requireAbsent: true }), { code: 'PROJECT_SYNC_CONFLICT' });
    assert.equal(f.calls.downloads, 1);
    assert.deepEqual(f.calls.writes, []);
  }
});

test('temporary import refuses newly opened drafts and user cancellation without touching persistent storage', async () => {
  const blocked = await fixture();
  await assert.rejects(blocked.open({ canApplyRemote: async () => false }), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.deepEqual(blocked.calls.writes, []);
  for (const before of [true, false]) {
    const f = await fixture(), controller = new AbortController();
    if (before) controller.abort();
    else f.duringDownload = () => controller.abort();
    await assert.rejects(f.open({ signal: controller.signal }), { name: 'AbortError' });
    assert.equal(f.calls.downloads, before ? 0 : 1);
    assert.deepEqual(f.calls.writes, []);
  }
});

test('temporary import verifies ZIP CRC even for images whose names are unchanged', async () => {
  const f = await fixture();
  const bytes = Buffer.from(await f.bundle.arrayBuffer());
  const marker = bytes.indexOf(Buffer.from('image:TH'));
  assert.ok(marker > 0);
  bytes[marker] ^= 1;
  f.bundle = new Blob([bytes]);
  await assert.rejects(f.open(), /CRC/);
  assert.deepEqual(f.calls.writes, []);
});

test('temporary import rejects legacy ROI bundles, future native formats and lossy native imports', async () => {
  for (const kind of ['legacy', 'future', 'missingHE', 'shortCSV']) {
    const f = await fixture();
    const zip = kind === 'legacy' ? new JSZip() : await BrowserZip.loadAsync(f.bundle);
    if (kind === 'legacy') {
      zip.file('atlas.json', JSON.stringify({ format: 'roi_bundle_v1', txt_series: { MSI_DA: { src: 'data.csv' } } }));
      zip.file('data.csv', 'x,y,v\n1,1,3\n');
    } else if (kind === 'future') {
      const doc = JSON.parse(await zip.file('old.json').async('string'));
      doc.version = 2;
      zip.file('old.json', JSON.stringify(doc));
    } else if (kind === 'missingHE') {
      zip.remove('HE/he.tif');
    } else {
      zip.file('Data/old.csv', 'x,y,DA\n1,1\n');
    }
    f.bundle = await zip.generateAsync({ type: 'blob' });
    await assert.rejects(f.open(), kind === 'missingHE' || kind === 'shortCSV' ? /欠損/ : /ZIP|形式|バージョン/, kind);
    assert.deepEqual(f.calls.writes, []);
  }
});
