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
