'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const JSZip = require(process.env.ATLAS_TEST_JSZIP || 'jszip');

function fixture() {
  const c = { console, JSZip, Float32Array, Uint8Array, Blob };
  c.window = c;
  vm.createContext(c);
  for (const name of ['storage.js', 'msi.js', 'zipio.js', 'cloud.js', 'project-sync.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', name), 'utf8'), c, { filename: name });
  }
  const project = {
    id: 'section', displayName: 'section', grid: { W: 1, H: 1 },
    molecules: [{ key: 'MSI_DA', name: 'DA', blobId: 'raster' }],
    images: {
      HE_Stain: { filename: 'scan.tif', blobId: 'he' },
      IMMUNO: { filename: 'scan.tif', blobId: 'a', label: 'TH', order: 2 },
      IMMUNO_b: { filename: 'SCAN.TIF', blobId: 'b', label: 'GFAP', order: 0 },
      IMMUNO_c: { filename: 'scan.tif', blobId: 'c', label: 'TH', order: 1 }
    }
  };
  const blobs = new Map(), commits = [];
  for (const image of Object.values(project.images)) {
    blobs.set(image.blobId, { blob: new Uint8Array(Buffer.from('original:' + image.blobId)), mime: 'image/tiff' });
  }
  const storage = {
    uid: () => 'restored',
    getProject: async () => null,
    getValueRaster: async () => new Float32Array([3]),
    putValueRaster: async () => 'restored-raster',
    getBlob: async id => blobs.get(id),
    putBlob: async rec => { const id = 'restored-' + blobs.size; blobs.set(id, rec); return id; },
    commitImportedProject: async p => { commits.push(p); return p; }
  };
  return { c, project, storage, blobs, commits };
}

test('a wrapped restoration ZIP preserves separate same-name references, original labels and manual order', async () => {
  const { c, project, storage, blobs } = fixture();
  const archive = await c.ZipIO.exportProject(project, { storage }, { strict: true });
  const zip = await JSZip.loadAsync(await archive.arrayBuffer());
  const manifest = JSON.parse(await zip.file('section.json').async('string'));
  const paths = Object.values(manifest.images).map(im => im.path.toLowerCase());
  assert.equal(paths.filter(name => name.startsWith('immuno/')).length, 3);
  assert.equal(new Set(paths).size, 4);
  const wrapped = new JSZip();
  for (const file of Object.values(zip.files)) {
    if (!file.dir) wrapped.file('outer/dataset/' + file.name, await file.async('uint8array'));
  }
  const { project: restored } = await c.ZipIO.importZip(await wrapped.generateAsync({ type: 'arraybuffer' }), { storage });
  for (const [key, src] of Object.entries(project.images)) {
    const image = restored.images[key];
    assert.equal(image.filename, src.filename);
    assert.equal(image.label, src.label);
    assert.equal(image.order, src.order);
    assert.equal(await blobs.get(image.blobId).blob.text(), 'original:' + src.blobId);
  }
});

test('cloud summary and bundle agree after deleting the first image, including on a fresh download', async () => {
  const { c, project, storage, blobs } = fixture();
  delete project.images.IMMUNO;
  const meta = c.Cloud.metaOf(project);
  assert.equal(meta.hasImmuno, true);
  assert.deepEqual(Array.from(meta.immunoImages, im => im.label), ['GFAP', 'TH']);
  assert.deepEqual(Array.from(meta.immunoImages, im => im.key), ['IMMUNO_b', 'IMMUNO_c']);
  assert.ok(meta.immunoImages.every(im => !('blobId' in im)));
  assert.equal(c.Cloud.metaOf({ images: { HE_Stain: {} } }).hasImmuno, false);
  const bytes = await (await c.ZipIO.exportProject(project, { storage })).arrayBuffer();
  const row = { id: project.id, display_name: project.displayName, meta, state: {}, updated_at: '2026-12-01T00:00:00Z',
    bundle_path: 'section/bundle-2.zip', bundle_rev: 2 };
  const cloud = { ...c.Cloud, configured: () => true, signedIn: () => true, getProject: async () => row,
    downloadBundle: async () => bytes };
  const restored = await c.ProjectSync.ensureLocal(project.id, { storage, cloud, zip: c.ZipIO });
  assert.deepEqual(c.Cloud.metaOf(restored).immunoImages, meta.immunoImages);
  assert.equal(await blobs.get(restored.images.IMMUNO_c.blobId).blob.text(), 'original:c');
  assert.equal(restored.cloudRev, 2);
});

test('legacy immunostain records survive without a synthetic label or explicit order', async () => {
  const { c, storage, project } = fixture();
  project.images = { IMMUNO: { blobId: 'a', filename: 'old.tif' } };
  const archive = await c.ZipIO.exportProject(project, { storage });
  const { project: restored } = await c.ZipIO.importZip(await archive.arrayBuffer(), { storage });
  assert.equal('label' in restored.images.IMMUNO, false);
  assert.equal('order' in restored.images.IMMUNO, false);
  assert.equal(c.Cloud.metaOf(restored).hasImmuno, true);
});

test('a missing immunostain cannot silently become an identically named HE image', async () => {
  const { c, project, storage, blobs, commits } = fixture();
  const archive = await c.ZipIO.exportProject(project, { storage });
  const zip = await JSZip.loadAsync(await archive.arrayBuffer());
  zip.remove('Immuno/scan.tif');
  const damaged = await zip.generateAsync({ type: 'arraybuffer' });
  await assert.rejects(c.ZipIO.importZip(damaged, { storage }), /免疫染色の原本/);
  assert.equal(commits.length, 0);
  blobs.delete('b');
  await assert.rejects(c.ZipIO.exportProject(project, { storage }), /SCAN.TIF.*原本/);
});

function analysis() {
  const sha256 = require('node:crypto').createHash('sha256').update('original:c').digest('hex');
  return { version: 1, rois: [{ id: 'roi-1', name: '黒質', points: [[3.25, 4], [15, 7], [9, 18.5]],
    source: { sha256, width: 32, height: 24 } }] };
}

test('native IF ROI follows its original fingerprint across label, order and blob ID changes without MSI linkage', async () => {
  const { c, project, storage } = fixture();
  project.roi = { roi_items: { m: [{ poly_msi: [[0, 0], [1, 0], [1, 1]] }] } };
  const before = await c.ZipIO.exportProject(project, { storage });
  const beforeZip = await JSZip.loadAsync(await before.arrayBuffer());
  const legacy = (await c.ZipIO.importZip(await before.arrayBuffer(), { storage })).project;
  assert.equal(Object.hasOwn(legacy, 'immunoAnalysis'), false);
  assert.equal(Object.hasOwn(c.Cloud.stateOf(legacy), 'immunoAnalysis'), false);
  project.immunoAnalysis = analysis();
  c.ImmunoImages.rename(project, 'IMMUNO_c', '核染色');
  c.ImmunoImages.move(project, 'IMMUNO_c', -1);
  const archive = await c.ZipIO.exportProject(project, { storage }, { strict: true });
  const zip = await JSZip.loadAsync(await archive.arrayBuffer());
  assert.equal(await zip.file('Data/section.csv').async('string'), await beforeZip.file('Data/section.csv').async('string'));
  const { project: restored } = await c.ZipIO.importZip(await archive.arrayBuffer(), { storage });
  assert.notEqual(restored.images.IMMUNO_c.blobId, project.images.IMMUNO_c.blobId);
  assert.equal(restored.images.IMMUNO_c.label, '核染色');
  assert.equal(restored.images.IMMUNO_c.order, 0);
  assert.deepEqual(structuredClone(restored.immunoAnalysis), analysis());
  assert.deepEqual(structuredClone(restored.roi), project.roi);
  assert.deepEqual(structuredClone(restored.world_coords), {});
  assert.equal(Object.hasOwn(c.Cloud.metaOf(project), 'immunoAnalysis'), false);
});

test('the latest cloud state supersedes IF geometry embedded in older bundles, including deletion', async () => {
  const { c, project, storage } = fixture();
  project.immunoAnalysis = analysis();
  const bytes = await (await c.ZipIO.exportProject(project, { storage })).arrayBuffer();
  for (const state of [{ immunoAnalysis: { version: 1, rois: [] } }, {}]) {
    const { project: restored } = await c.ZipIO.importZip(bytes, { storage, state,
      cloudMetadata: { cloudUpdatedAt: 'newer' } });
    assert.equal(Object.hasOwn(restored, 'immunoAnalysis'), Object.hasOwn(state, 'immunoAnalysis'));
    assert.deepEqual(structuredClone(restored.immunoAnalysis), state.immunoAnalysis);
  }
});

test('IF edits participate in guarded state-only cloud writes and cannot overwrite a replaced bundle', async () => {
  const { c, project, storage } = fixture();
  const row = { id: project.id, display_name: project.displayName, updated_at: 'v1',
    bundle_path: 'section/1.zip', bundle_rev: 1, state: {}, meta: c.Cloud.metaOf(project) };
  const options = { storage, cloud: { ...c.Cloud, configured: () => true, signedIn: () => true,
    getProject: async () => structuredClone(row), patchRowIfUnchanged: async (id, patch, rev) => {
      assert.equal(id, project.id);
      assert.equal(rev, row.updated_at);
      assert.deepEqual(Object.keys(patch).sort(), ['meta', 'state']);
      Object.assign(row, structuredClone(patch), { updated_at: 'v2' });
      return structuredClone(row);
    } } };
  Object.assign(project, { updatedAt: 'local1', cloudUpdatedAt: row.updated_at,
    cloudStateHash: c.Cloud.hashSyncState(row.state), cloudRev: row.bundle_rev,
    cloudBundlePath: row.bundle_path, immunoAnalysis: analysis() });
  storage.getProject = async () => structuredClone(project);
  storage.patchProjectFields = async (id, fields, { expectedUpdatedAt }) => {
    assert.equal(expectedUpdatedAt, project.updatedAt);
    Object.assign(project, fields, { updatedAt: 'local2' });
    return structuredClone(project);
  };
  const pending = c.ProjectSync.localStatus(project, { ...options, remoteRow: row });
  assert.deepEqual(Array.from(pending.changedFields), ['immunoAnalysis']);
  assert.match(pending.reason, /免染ROI/);
  await c.ProjectSync.saveState(structuredClone(project), options);
  assert.deepEqual(row.state, { immunoAnalysis: analysis() });
  assert.equal(project.cloudStateHash, c.Cloud.hashSyncState(row.state));
  const fresh = { images: structuredClone(project.images) };
  c.Cloud.replaceState(fresh, row.state);
  assert.deepEqual(fresh.immunoAnalysis, analysis());
  Object.assign(row, { bundle_rev: 2, bundle_path: 'section/2.zip' });
  project.immunoAnalysis.rois = [];
  await assert.rejects(c.ProjectSync.saveState(structuredClone(project), options), { code: 'PROJECT_SYNC_CONFLICT' });
  assert.deepEqual(row.state, { immunoAnalysis: analysis() });
});

test('local IF edits pin the revision and geometry before an asynchronous database write', async () => {
  const { c, project } = fixture();
  c.structuredClone = structuredClone;
  const patch = fields => c.ProjectStorage.patchProjectFields(project.id, fields);
  await assert.rejects(patch({ immunoAnalysis: analysis() }), { code: 'LOCAL_CONFLICT' });
  const success = result => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  project.updatedAt = 'v1';
  let writes = 0;
  c.indexedDB = { open: () => success({ transaction() {
    const tx = { abort: () => tx.onabort(), objectStore: () => ({
      get: () => success(structuredClone(project)),
      put: data => { writes++; Object.assign(project, data); queueMicrotask(() => tx.oncomplete()); }
    }) };
    return tx;
  } }) };
  const fields = { immunoAnalysis: analysis() }, options = { expectedUpdatedAt: project.updatedAt };
  const pending = c.ProjectStorage.patchProjectFields(project.id, fields, options);
  project.images.IMMUNO_c.blobId = 'replacement';
  project.updatedAt = options.expectedUpdatedAt = 'v2';
  await assert.rejects(pending, { code: 'LOCAL_CONFLICT' });
  assert.equal(writes, 0);
  const draft = { immunoAnalysis: { version: 1, rois: [] } };
  const next = c.ProjectStorage.patchProjectFields(project.id, draft, { expectedUpdatedAt: 'v2' });
  draft.immunoAnalysis.rois.push(analysis().rois[0]);
  await next;
  assert.equal(writes, 1);
  assert.deepEqual(project.immunoAnalysis, { version: 1, rois: [] });
});
