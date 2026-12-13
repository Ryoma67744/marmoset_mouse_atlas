'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const reads = [], images = {};
  for (const [i,label] of ['TH','TPH2','Hoechst'].entries())
    images['IMMUNO_' + i] = { label, filename: 'A_CH' + (i + 1) + '.tif', blobId: 'image' + i };
  const project = { id:'p', displayName:'Mouse_tissue_1set_25', plane:'coronal', sliceId:'25', images,
    atlas:{seriesId:'mouse_tissue_1set', sectionNumber:25, species:'mouse'}, updatedAt:1,
    roi:{roi_items:{area:[{poly_msi:[[0,0],[3,0],[3,2],[0,2]]}]}},
    grid:{W:3,H:2}, molecules:[{name:'DA',blobId:'a'}, {name:'NE',blobId:'b'}],
    valueDisplay:{mode:'normalized'}, otsu:{applied:true} };
  const slice = { id:'p', n:25, source:{sha256:'sha'},
    analysis:{regions:[{roi:{name:'separate IF ROI'}, stats:{}}]} };
  const storage = {
    async getProject(id) { reads.push(id); return structuredClone(project); },
    async getValueRaster(id) { reads.push(id); return new Float32Array([0,1,2,3,4,NaN]); }
  };
  const ctx = { ProjectStorage:storage, SectionDisplay:{} };
  ctx.window = ctx;
  for (const name of ['lib/msi','lib/stack3d','lib/immuno-native','lib/immuno-stack','stack3d/immuno-comparison'])
    vm.runInNewContext(fs.readFileSync(require.resolve('../' + name + '.js'),'utf8'),ctx);
  const args = {slice,item:{n:25,project:structuredClone(project)}};
  return {ctx, project, reads, storage, args, prepare:ctx.ImmunoComparison.prepare};
}

test('MSI comparison reads only the selected uncorrected molecule and uses independent ROI coordinates', async () => {
  const { project, args, reads, prepare } = fixture(), before = structuredClone(args);
  const { measure } = await prepare(args);
  assert.deepEqual(reads, ['p']);
  assert.deepEqual({ ...await measure(0,1) }, { count:5, missing:1, mean:2 });
  assert.deepEqual(reads, ['p','b']);
  assert.deepEqual(args,before);
  assert.deepEqual(project,before.item.project);
});

test('MSI comparison rejects held, missing or changed acquisitions and mismatched pixel grids', async () => {
  for (const n of [26,27]) {
    const { args, reads, prepare } = fixture();
    args.slice.n = args.item.n = args.item.project.atlas.sectionNumber = n;
    args.item.project.displayName = 'Mouse_tissue_1set_' + n;
    args.item.project.sliceId = String(n);
    await assert.rejects(prepare(args),/切片/);
    assert.deepEqual(reads,[]);
  }
  const { project, args, reads, prepare } = fixture();
  args.slice.analysis.regions.length = 0;
  await assert.rejects(prepare(args),/免染ROI/);
  assert.deepEqual(reads,[]);
  args.slice.analysis.regions.push({});
  project.updatedAt++;
  await assert.rejects(prepare(args),/切片/);
  project.updatedAt--;
  project.molecules[0].grid = { W:2,H:3 };
  await assert.rejects((await prepare(args)).measure(0,0),/座標/);
  assert.deepEqual(reads,['p','p']);
});

test('temporary MSI comparison verifies the acquired TIFF digest and honors abort', async () => {
  const { project, args, ctx, reads, storage, prepare } = fixture();
  const c = new AbortController();
  args.signal = c.signal;
  args.item.project.__cloudOnly = true;
  args.openTemporary = async (stub, signal) => {
    assert.equal(stub,args.item.project);
    assert.equal(signal,c.signal);
    return { project,storage };
  };
  let sha256 = 'other';
  ctx.ImmunoNative = { ...ctx.ImmunoNative, load:async () => ({source:{sha256}}) };
  await assert.rejects(prepare(args),/原画像/);
  sha256 = 'sha';
  const { measure } = await prepare(args);
  assert.equal((await measure(0,0)).mean,2);
  c.abort();
  await assert.rejects(measure(0,1),{name:'AbortError'});
  await assert.rejects(prepare(args),{name:'AbortError'});
  assert.deepEqual(reads,['a']);
});
