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
    ProjectSync: { async ensureLocal(id) {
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
