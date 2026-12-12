'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function section(n, images) {
  return { id: 's' + n, displayName: 'Cor_1_' + n, images };
}
function fixture(local, remote = []) {
  const fetched = [], reads = [];
  const context = {
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) },
    Stack3D: {
      async loadReferenceImage({ project }, key) {
        reads.push([project.id, key]);
        return { width: 400, height: 200 };
      },
      releaseSection() {}
    },
    ProjectSync: { async ensureLocal(id, options) {
      assert.equal(options.canApplyRemote(), true, 'the IndexedDB commit guard must be synchronous');
      fetched.push(id);
      return remote.find(r => r.project.id === id).project;
    } }
  };
  context.window = context;
  vm.createContext(context);
  for (const name of ['storage.js', 'section-navigation.js', 'section-gallery-data.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', name), 'utf8'), context, { filename: name });
  }
  const gallery = context.SectionGalleryData.create({
    storage: { listProjects: async () => local, getProject: async id => local.find(p => p.id === id) },
    cloud: { listProjects: async () => remote.map(({ project, meta }) => ({
      id: project.id, display_name: project.displayName, meta
    })) }
  });
  return { gallery, fetched, reads };
}

test('gallery matches stain labels across local and cloud sections, never their slot or order', async () => {
  const local = [
    section(1, { IMMUNO: { label: 'TH', blobId: 'a' }, IMMUNO_b: { label: 'GFAP', blobId: 'b' } }),
    section(2, { IMMUNO: { label: 'GFAP', blobId: 'c' }, IMMUNO_other: { label: 'TH', blobId: 'd' } }),
    section(3, { IMMUNO: { label: 'GFAP', blobId: 'e' } })
  ];
  const remote = section(4, { IMMUNO_abc: { label: 'TH', blobId: 'f' }, IMMUNO_xyz: { label: 'Iba1', blobId: 'g' } });
  const meta = { hasImmuno: true, immunoImages: [
    { key: 'IMMUNO_abc', label: 'TH', order: 0, filename: 'file.png' },
    { key: 'IMMUNO_xyz', label: 'Iba1', order: 1, filename: 'slide.png' }
  ] };
  const { gallery, reads, fetched } = fixture(local, [{ project: remote, meta }]);
  const catalog = await gallery.loadCatalog();
  assert.deepEqual(fetched, []);
  assert.deepEqual(Array.from(catalog.sources.filter(s => s.stain), s => s.stain).sort(), ['GFAP', 'Iba1', 'TH']);
  const results = {};
  const result = await gallery.renderThumbnails(catalog, 'immuno:TH', { onThumbnail: item => { results[item.id] = item; } });
  assert.equal(result.loaded, 3);
  assert.deepEqual(reads.sort(), [['s1', 'IMMUNO'], ['s2', 'IMMUNO_other'], ['s4', 'IMMUNO_abc']]);
  assert.equal(results.s3.status, 'missing');
  assert.match(results.s3.notice, /TH.*未登録/);
  assert.match(results.s4.notice, /位置合わせは適用していません/);
});

test('unnamed legacy immunostains retain their own gallery option without borrowing a named image', async () => {
  const { gallery, reads } = fixture([
    section(1, { IMMUNO: { filename: 'scan.tif', blobId: 'a' } }),
    section(2, { IMMUNO: { label: 'TH', blobId: 'b' } })
  ], [{ project: section(3, { IMMUNO: { filename: 'other.tif', blobId: 'c' } }), meta: { hasImmuno: true } }]);
  const catalog = await gallery.loadCatalog();
  assert.equal(catalog.sources.find(s => s.key === 'if:IMMUNO').label, '免疫染色（参照画像）');
  const result = await gallery.renderThumbnails(catalog, 'if:IMMUNO');
  assert.equal(result.loaded, 2);
  assert.deepEqual(reads.sort(), [['s1', 'IMMUNO'], ['s3', 'IMMUNO']]);
});

test('a cloud-only section with an older listing exposes labels from the downloaded bundle', async () => {
  const project = section(1, {
    IMMUNO_a: { label: 'TH', blobId: 'a' }, IMMUNO_b: { label: 'Iba1', blobId: 'b' }
  });
  const { gallery, reads } = fixture([], [{ project, meta: { hasImmuno: true } }]);
  const catalog = await gallery.loadCatalog();
  const result = await gallery.renderThumbnails(catalog, 'if:IMMUNO');
  assert.equal(result.loaded, 0);
  assert.deepEqual(reads, []);
  catalog.sources = result.sources;
  await gallery.renderThumbnails(catalog, 'immuno:Iba1');
  assert.deepEqual(reads, [['s1', 'IMMUNO_b']]);
});

test('reordering duplicate scans or losing one image never redirects the gallery to another scan', async () => {
  const { gallery, reads } = fixture([
    section(1, {
      IMMUNO: { label: 'TH', order: 1, filename: 'scan.png', blobId: 'a' },
      IMMUNO_b: { label: 'TH', order: 0, filename: 'scan.png', blobId: 'b' }
    }),
    section(2, { IMMUNO_c: { label: 'TH (2)', blobId: 'c' } }),
    section(3, { IMMUNO: { label: 'TH', blobId: 'd' }, IMMUNO_e: { label: 'TH (2)' } }),
    section(4, { IMMUNO: { label: 'TH', blobId: 'f' } })
  ]);
  const catalog = await gallery.loadCatalog(), statuses = {};
  assert.deepEqual(Array.from(catalog.sources.filter(s => s.stain), s => s.stain), ['TH (2)', 'TH']);
  const result = await gallery.renderThumbnails(catalog, 'immuno:TH (2)', {
    onThumbnail: item => { statuses[item.id] = item.status; }
  });
  assert.equal(result.loaded, 2);
  assert.deepEqual(statuses, { s1: 'ready', s2: 'ready', s3: 'unavailable', s4: 'missing' });
  assert.deepEqual(reads.sort(), [['s1', 'IMMUNO_b'], ['s2', 'IMMUNO_c']]);
});

// Exercise the production ZIP and ProjectSync adapters. All I/O is local to
// the test, with no persistent storage and no network.
function temporaryGallery() {
  const JSZip = require(process.env.ATLAS_TEST_JSZIP || 'jszip');
  const downloads = [], reads = [], locals = [], values = [], pending = {};
  const context = { JSZip, Blob, DOMException, console,
    document: { createElement: () => ({ getContext: () => ({ drawImage() {} }) }) },
    Stack3D: {
      async loadReferenceImage({ project, _storage }, key) {
        const rec = await _storage.getBlob(project.images[key].blobId);
        reads.push([project.id, key, await rec.blob.text(), project.folderId]);
        return { width: 1024, height: 512 };
      },
      geometry: p => p.grid, scenePlacement: () => ({ angleDeg: 0 }),
      orientCanvas: () => ({}), releaseSection() {}
    },
    SectionDisplay: { paintChannel(v) { values.push([...v]); return {}; } }
  };
  context.window = context;
  vm.createContext(context);
  for (const name of ['storage', 'cloud', 'project-sync', 'zipio', 'msi', 'display-range', 'normalization',
    'section-navigation', 'section-gallery-data']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', name + '.js'), 'utf8'), context);
  }
  const row = n => ({
    id: 's' + n, display_name: 'Cor_1_' + n, updated_at: 'rev2', bundle_rev: 2,
    bundle_path: 's' + n + '/latest.zip', folder_path: ['samples'], state: {},
    meta: { molecules: ['DA'], hasImmuno: true, immunoImages: [
      { key: 'IMMUNO', label: 'Overlay', order: 0 }, { key: 'IMMUNO_CH1', label: 'TH', order: 1 }
    ] }
  });
  const rows = [row(1)];
  const cloud = { ...context.Cloud, configured: () => true, signedIn: () => true,
    listProjects: async () => structuredClone(rows),
    getProject: async id => structuredClone(rows.find(r => r.id === id)),
    downloadBundle: async path => {
      downloads.push(path);
      const r = rows.find(r => r.bundle_path === path), zip = new JSZip();
      const images = {};
      for (const im of r.meta.immunoImages) {
        const file = 'Immuno/' + im.key + '.tif';
        images[im.key] = { ...im, path: file, filename: im.key + '.tif' };
        zip.file(file, 'binary-' + im.label);
      }
      zip.file('values.csv', 'x,y,DA\n1,1,9\n2,1,41');
      zip.file('section.json', JSON.stringify({ format: 'marmoset_atlas_v1', version: 1, images,
        grid: { W: 2, H: 1 }, data: { path: 'values.csv' }, molecules: [{ key: 'DA', name: 'DA' }] }));
      return zip.generateAsync({ type: 'arraybuffer' });
    }
  };
  const storage = {
    uid: context.ProjectStorage.uid, putValueRaster: context.ProjectStorage.putValueRaster,
    getValueRaster: context.ProjectStorage.getValueRaster,
    listProjects: async () => structuredClone(locals),
    listFolders: async () => [{ id: 'local-folder', name: 'samples' }],
    getProject: async id => structuredClone(locals.find(p => p.id === id)),
    getBlob: async () => ({ blob: new Blob(['local']) }),
    putBlob() { throw new Error('unexpected persistent write'); },
    commitImportedProject() { throw new Error('unexpected persistent commit'); }
  };
  const gallery = context.SectionGalleryData.create({ storage, cloud, pendingFolderChanges: () => pending });
  const old = { ...section(1, { IMMUNO: { blobId: 'old' } }), cloudRev: 1, cloudUpdatedAt: 'rev1',
    cloudBundlePath: 's1/old.zip', updatedAt: 'local1', cloudStateHash: cloud.hashSyncState({}) };
  return { gallery, old, cloud, row, rows, locals, downloads, reads, values, pending };
}

test('remote gallery reads the chosen channel from memory and skips absent channels without a ZIP download', async () => {
  const f = temporaryGallery();
  f.rows.push(f.row(2));
  f.rows[1].meta.immunoImages[1].label = 'TPH2';
  const catalog = await f.gallery.loadCatalog(), cards = {};
  const render = () => f.gallery.renderThumbnails(catalog, 'immuno:TH', { onThumbnail: item => { cards[item.id] = item; } });
  assert.equal((await render()).loaded, 1);
  assert.equal(cards.s1.canvas.width, 240);
  assert.equal(cards.s2.status, 'missing');
  assert.deepEqual(f.reads, [['s1', 'IMMUNO_CH1', 'binary-TH', 'local-folder']]);
  assert.equal((await render()).loaded, 1);
  assert.deepEqual(f.downloads, ['s1/latest.zip']);
  f.rows[0].bundle_rev++;
  assert.equal((await render()).loaded, 0);
  assert.equal(cards.s1.status, 'error', 'obsolete thumbnails must not be reused');
  assert.deepEqual(f.locals, []);
});

test('remote MSI thumbnails read rasters from the transient store', async () => {
  const f = temporaryGallery();
  const result = await f.gallery.renderThumbnails(await f.gallery.loadCatalog(), 'msi:DA');
  assert.equal(result.loaded, 1);
  assert.deepEqual(f.values, [[9, 41]]);
  assert.deepEqual(f.locals, []);
});

test('fresh remote labels stay visible behind stale local images without displacing drafts or pending edits', async () => {
  const f = temporaryGallery();
  f.locals.push(structuredClone(f.old));
  const catalog = await f.gallery.loadCatalog();
  assert.ok(catalog.sources.some(s => s.key === 'immuno:TH'));
  assert.equal((await f.gallery.renderThumbnails(catalog, 'immuno:TH')).loaded, 1);
  assert.deepEqual(f.locals, [f.old]);
  const draft = await f.gallery.loadCatalog({ currentProject: f.old });
  assert.equal((await f.gallery.renderThumbnails(draft, 'immuno:TH')).loaded, 0);
  for (const changes of [{ cloudPending: true }, { notes: { general: 'new note' } }, { displayName: 'Cor_1_1 (new)' }]) {
    f.locals[0] = { ...f.old, ...changes };
    assert.equal((await f.gallery.renderThumbnails(catalog, 'immuno:TH')).loaded, 0);
  }
  f.locals[0] = f.old;
  f.pending.s1 = true;
  assert.equal((await f.gallery.renderThumbnails(catalog, 'immuno:TH')).loaded, 0);
  assert.equal(f.reads.length, 1);
  assert.equal(f.downloads.length, 1);
});

test('temporary downloads reject mid-flight edits instead of falling back to persistent import', async () => {
  const f = temporaryGallery(), cards = [];
  const download = f.cloud.downloadBundle;
  f.cloud.downloadBundle = async path => { f.locals.push({ ...f.old, cloudPending: true }); return download(path); };
  const result = await f.gallery.renderThumbnails(await f.gallery.loadCatalog(), 'immuno:TH', { onThumbnail: item => cards.push(item) });
  assert.equal(result.loaded, 0);
  assert.equal(cards[0].status, 'error');
  assert.match(cards[0].notice, /手元の変更/);
  assert.equal(f.reads.length, 0);
  assert.equal(f.locals[0].cloudPending, true);
});
