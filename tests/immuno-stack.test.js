'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function api(decode = raw => ({ width: 2, height: 1, values: new Uint8Array(raw) }), requests) {
  // Use the real stack metadata and native file binding. TIFF codec tests live separately.
  const ctx = { crypto: webcrypto, AbortController, SectionDisplay: {}, ImmunoQuant: { decode } };
  ctx.window = ctx;
  for (const file of ['stack3d', 'immuno-native', 'immuno-stack']) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib/' + file + '.js'), 'utf8'), ctx);
  }
  if (requests) {
    const native = ctx.ImmunoNative;
    ctx.ImmunoNative = { ...native, load(...args) {
      requests.push([args[0].id, !!args[3]?.rgb]);
      return native.load(...args);
    } };
  }
  return ctx.ImmunoStack;
}

function section(n, source = n) {
  const images = { IMMUNO: { label: 'Overlay' }, HE_Stain: {} };
  ['TH', 'TPH2', 'Hoechst'].forEach((label, i) => {
    const id = 'CH' + (i + 1);
    images['IMMUNO_' + id] = { label, filename: source + '_' + id + '.tif', blobId: source + ':' + (i + 1) };
  });
  return { id: 'id-' + n, displayName: 'Mouse_tissue_1set_' + n, plane: 'coronal', sliceId: String(n),
    atlas: { seriesId: 'mouse_tissue_1set', sectionNumber: n, species: 'mouse', coordinateMode: 'pixel' },
    images, stack3d: { rotationDeg: 90, offsetXPx: 999 }, rotation: { all: 180 }, roi: {} };
}
function read(key) {
  return { blob: new Blob([Uint8Array.from(key.split(':').map(Number))]) };
}

test('only unambiguous registered mouse coronal acquisitions are selected, with native slice numbers', () => {
  const { candidates } = api(), noAtlasNumber = section(8), invalid = section(12);
  delete noAtlasNumber.atlas.sectionNumber;
  noAtlasNumber.sliceId = '008';
  invalid.atlas.sectionNumber = 1.25;
  const malformed = section(20); malformed.atlas.sectionNumber = [20];
  const sag = section(9), mismatch = section(13), other = section(14), wrongSpecies = section(15);
  sag.plane = 'sagittal'; mismatch.sliceId = '26'; other.atlas.seriesId = 'different'; wrongSpecies.atlas.species = 'marmoset';
  const badLabel = section(16), wrongGroup = section(17), overlay = section(18);
  badLabel.images.IMMUNO_CH3.label = 'TH';
  wrongGroup.images.IMMUNO_CH2.filename = 'other_CH2.tif';
  overlay.images = { IMMUNO: { label: 'Overlay' } };
  const result = candidates([section(28), sag, mismatch, other, wrongSpecies, invalid, malformed, section(25),
    section(26), section(27), noAtlasNumber, badLabel, wrongGroup, overlay, section(19), section(19, 130)]);
  assert.deepEqual(Array.from(result, x => x.n), [8, 25, 28]);
  assert.deepEqual(Array.from(result.errors, x => x.n).sort(), [16, 17, 19]);
});

test('all three channels use raw means, true zeros and native area on clipped edge blocks', () => {
  const { reduce, count } = api(), width = 33, height = 35, source = { width, height }, frames = {};
  frames.G = { width, height, values: Uint8Array.from({length: width * height}, (_, i) => i % 251) };
  frames.R = { width, height, values: new Uint8Array(width * height).fill(255) };
  frames.B = { width, height, values: new Uint8Array(width * height) };
  frames.B.values[0] = 1;
  const slice = reduce({ frames, source });
  assert.deepEqual([slice.w, slice.h, slice.step, slice.width, slice.height], [2, 2, 32, 33, 35]);
  assert.deepEqual([0, 1, 2, 3].map(i => count(slice, i)), [1024, 32, 96, 3]);
  assert.deepEqual([-1, 0.5, 4].map(i => count(slice, i)), [0, 0, 0]);
  assert.equal(slice.source, source);
  assert.equal(slice.frames, undefined);
  for (const c of ['G', 'R', 'B']) {
    const cells = [[], [], [], []];
    frames[c].values.forEach((v, i) => cells[Number(i % width >= 32) + 2 * Number(i >= 32 * width)].push(v));
    const expected = cells.map(cell => Math.fround(cell.reduce((a,b) => a + b) / cell.length));
    assert.deepEqual(Array.from(slice.values[c]), expected);
  }
  assert.deepEqual(Array.from(slice.values.B), [1/1024, 0, 0, 0]);
  assert.deepEqual(Array.from(reduce({ frames, source }, 1).values.G), Array.from(frames.G.values));
  assert.deepEqual(Array.from(reduce({ frames, source }, 100).values.R), [255]);
});

test('unsafe dimensions, invalid sampling steps and incomplete channels fail closed', () => {
  const { reduce } = api();
  const frame = { width: 2, height: 3, values: new Uint8Array(6) };
  const source = { width: 2, height: 3 }, frames = { G: frame, R: frame, B: frame };
  for (const step of [0, -1, 1.5, NaN, Infinity]) assert.throws(() => reduce({ frames, source }, step), /集計幅/);
  assert.throws(() => reduce({ frames, source: { width: 1e6, height: 1e6 } }), /寸法/);
  assert.throws(() => reduce({ frames, source: { width: 4096, height: 3000 } }, 1), /大きすぎ/);
  delete frames.B;
  assert.throws(() => reduce({ frames, source }), /原寸画素/);
  frames.B = { ...frame, values: new Uint8Array(5) };
  assert.throws(() => reduce({ frames, source }), /原寸画素/);
});

test('loading is ordered and read-only, preserves ordinal gaps, reports failures and never fetches held images', async () => {
  const { candidates, load } = api();
  const projects = [section(27), section(28), section(26), section(24), section(25)];
  const before = structuredClone(projects), calls = [], progress = [];
  let pending = false;
  const result = await load(candidates(projects), {
    read: async id => {
      assert.equal(pending, false); pending = true;
      calls.push(id);
      await Promise.resolve();
      pending = false;
      return id === '24:2' ? null : read(id);
    },
    onProgress({completed, total, n}) { progress.push([completed, total, n]); }
  });
  assert.deepEqual(calls, ['24:1','24:2','25:1','25:2','25:3','28:1','28:2','28:3']);
  assert.deepEqual(progress, [[1,3,24],[2,3,25],[3,3,28]]);
  assert.deepEqual(Array.from(result.slices, x => x.n), [25,28]);
  assert.deepEqual(Array.from(result.errors, x => x.n), [24]);
  const first = result.slices[0];
  assert.equal(first.id, 'id-25');
  assert.deepEqual([first.values.G[0], first.values.R[0], first.values.B[0]], [13,13.5,14]);
  assert.match(first.source.sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(projects, before);
});

test('rechecks supplied records, excludes duplicates by number or by source digest, including the first copy', async () => {
  const { candidates, load } = api();
  const items = candidates([section(11),section(12),section(13),section(14),section(15),section(16),section(17)]);
  items[0].project.atlas.sectionNumber = 26;
  items.push({ n: 26, project: section(26) }, { n: 27, project: section(27) }, { n: 12, project: section(12) });
  const fetched = [];
  const result = await load(items, { read(id) {
    fetched.push(id);
    return read(id.replace(/^1[45]:/, '13:'));
  } });
  assert.deepEqual([...new Set(fetched.map(id => Number(id.split(':')[0])))], [13,14,15,16,17]);
  assert.deepEqual(Array.from(result.slices, r => r.n), [16,17]);
  assert.deepEqual(Array.from(result.errors, e => e.n).sort(), [11,12,13,14,15,26,27]);
});

test('cancelling before, during or after decoding never returns a partial stack', async () => {
  const { candidates, load } = api(), items = candidates([section(8),section(9)]);
  for (const stop of [0,1,3,4,6]) {
    let calls = 0;
    await assert.rejects(load(items, {
      read(id) { calls++; return read(id); },
      cancelled: () => calls >= stop
    }), { name: 'AbortError' });
    assert.equal(calls, stop);
  }
  let done = false;
  await assert.rejects(load(items, { read, onProgress({completed}) { done = completed === 2; },
    cancelled: () => done }), { name: 'AbortError' });
});

test('all 33 sections work in a single load with both gaps left open', async () => {
  const { candidates, load } = api();
  const list = candidates(Array.from({ length: 35 }, (_,j) => section(41 - j)));
  const { slices, errors } = await load(list, { read });
  assert.equal(slices.length, 33);
  assert.equal(errors.length, 0);
  assert.deepEqual(Array.from(slices, s => s.n), Array.from({ length: 33 }, (_,i) => 7 + i + (i >= 19 ? 2 : 0)));
});

function cloudStub(n) {
  const { id, displayName, atlas, plane, sliceId, images } = section(n);
  const refs = Object.fromEntries(Object.entries(images).map(([k, { blobId, ...meta }]) => [k, meta]));
  const meta = { atlas: structuredClone(atlas), plane, sliceId };
  return { id, displayName, atlas, images: refs, __cloudOnly: true,
    __row: { id, display_name: displayName, meta } };
}

test('Master mixes local and temporary cloud images without mutating metadata or reading placeholder IDs', async () => {
  const { masterCandidates, load } = api();
  const cloud = cloudStub(8);
  delete cloud.atlas.sectionNumber;
  const local = section(7), before = structuredClone(cloud);
  const list = masterCandidates([cloud, local]);
  assert.deepEqual(Array.from(list, r => r.n), [7, 8]);
  const persistent = [], temporary = [];
  const signal = new AbortController().signal;
  const { slices, errors } = await load(list, {
    read(id) { persistent.push(id); return read(id); },
    signal,
    async openTemporary(project, givenSignal) {
      assert.equal(project.__row, cloud.__row);
      assert.equal(givenSignal, signal);
      return { project: section(8), storage: { getBlob(id) { temporary.push(id); return read(id); } } };
    }
  });
  assert.equal(errors.length, 0);
  assert.deepEqual(Array.from(slices, r => r.n), [7, 8]);
  assert.deepEqual(persistent, ['7:1', '7:2', '7:3']);
  assert.deepEqual(temporary, ['8:1', '8:2', '8:3']);
  assert.deepEqual(cloud, before);
});

test('Master excludes held, deleted, incomplete, ambiguous and conflicting rows before any request', async () => {
  const { masterCandidates, load } = api();
  const gone = section(8), remote = cloudStub(9), invalid = cloudStub(10), held = cloudStub(11), missing = cloudStub(12);
  gone.__deletedElsewhere = true;
  remote.__row.meta.plane = 'sagittal';
  delete invalid.images.IMMUNO_CH1;
  held.__row.meta.sliceId = '26';
  delete missing.__row;
  const mismatched = cloudStub(14);
  mismatched.__row.state = { atlas: section(27).atlas };
  const list = masterCandidates([gone, remote, invalid, held, missing, cloudStub(26), cloudStub(27),
    section(13), cloudStub(13), mismatched]);
  assert.equal(list.length, 0);
  let requests = 0;
  const result = await load(list, { read() { requests++; }, openTemporary() { requests++; } });
  assert.equal(requests, 0);
  assert.deepEqual(Array.from(result.errors, e => e.n).sort(), [10,13]);
});

test('cloud reads fail closed before fetching pixels for wrong project, changed source or missing storage', async () => {
  const { masterCandidates, load } = api();
  const list = masterCandidates([cloudStub(7)]);
  const wrongId = section(7); wrongId.id = 'elsewhere';
  const wrongSection = section(26); wrongSection.id = 'id-7';
  const wrongLabel = section(7); wrongLabel.images.IMMUNO_CH3.label = 'Other';
  let calls = 0;
  const unexpected = () => { calls++; };
  const options = { read: unexpected };
  for (const project of [wrongId, wrongSection, wrongLabel, section(7, 70), null]) {
    const result = await load(list, { ...options, openTemporary: async () => ({project, storage: { getBlob: unexpected }}) });
    assert.equal(result.slices.length, 0);
    assert.equal(result.errors.length, 1);
  }
  for (const openTemporary of [undefined, () => ({ project: section(7) }), () => { throw new Error('offline'); }]) {
    const result = await load(list, { ...options, openTemporary });
    assert.equal(result.slices.length, 0);
    assert.equal(result.errors.length, 1);
  }
  assert.equal(calls, 0);
});

test('abort during temporary retrieval prevents any pixel read or subsequent request', async () => {
  const { masterCandidates, load } = api();
  const controller = new AbortController();
  let requests = 0, reads = 0;
  await assert.rejects(load(masterCandidates([cloudStub(7), cloudStub(8)]), {
    signal: controller.signal,
    read() { reads++; },
    async openTemporary() {
      requests++; controller.abort();
      return { project: section(7), storage: { getBlob() { reads++; } } };
    }
  }), { name: 'AbortError' });
  assert.equal(requests, 1);
  assert.equal(reads, 0);
});

test('TIFF display reduces native frames by exact area, retains weak pixels and never changes block means', async () => {
  const width = 2049, height = 3;
  const { load, candidates } = api((raw, key) => {
    const values = new Uint8Array(width * height);
    if (key === 'G') values[0] = 1;
    if (key === 'R') {
      values[2] = 255; // crosses the first two destination pixels
      for (let y = 1; y <= height; y++) values[y * width - 1] = 255;
    }
    if (key === 'B') values.fill(201);
    return { width, height, values };
  });
  const list = candidates([section(8)]);
  const normal = await load(list, { read, analyze() { throw Error('not requested'); } });
  assert.equal(normal.native, undefined);
  assert.equal(normal.slices[0].overview, undefined);
  const result = await load(list, { read, tiff:true, analyze:data => data.frames.G.values[0] });
  const [s] = result.slices;
  assert.equal(s.analysis, 1);
  assert.deepEqual(s.values, normal.slices[0].values);
  const { width:w, height:h, frames } = s.overview;
  assert.deepEqual([w,h], [1024,1]);
  assert.deepEqual([frames.G.width,frames.G.height,frames.G.values.length], [w,h,w*h]);
  assert.deepEqual(Array.from(frames.G.values.slice(0,3)), [1,0,0]);
  assert.deepEqual(Array.from(frames.R.values.slice(0,3)), [1,42,0]);
  assert.equal(frames.R.values.at(-1), 127);
  assert.ok(frames.B.values.every(v => v === 201));
  assert.equal((await result.native(s)).frames.R.values[2], 255);
});

test('RGB overviews keep secondary components on every slice without changing analytical values', async () => {
  const { load, candidates } = api((raw, key, { rgb } = {}) => {
    const width = 2049, height = 3, values = new Uint8Array(width * height);
    const frame = { width, height, values };
    if (rgb) {
      frame.rgb = new Uint8Array(3 * values.length);
      if (key === 'B') {
        frame.rgb[3 * 2] = 255;
        frame.rgb[3 * (values.length - 1) + 1] = 255;
      }
      if (key === 'R') frame.rgb[2] = 1;
    }
    return frame;
  });
  const result = await load(candidates([section(7),section(8)]), { read, tiff:true, preferredN:8 });
  assert.equal(result.slices.length, 2);
  for (const s of result.slices) {
    const { G, R, B } = s.overview.frames;
    assert.equal(G.other, undefined);
    assert.equal(R.other.G, undefined);
    assert.equal(R.other.B[0], 1);
    assert.deepEqual(Array.from(B.other.R.slice(0,3)), [1,42,0]);
    assert.equal(B.other.G.at(-1), 42);
    assert.ok(B.values.every(v => v === 0) && s.values.B.every(v => v === 0));
    assert.equal(B.rgb, undefined);
  }
});

test('overview allocation caps 33 RGB triplets at 24 Mi pixels', async () => {
  const { load, candidates } = api(() => ({ width:1, height:1500, values:new Uint8Array(1500) }));
  const list = candidates(Array.from({length:33}, (_,i) => section(50+i)));
  const { slices } = await load(list, { read, tiff:true });
  assert.equal(slices.length, 33);
  for (const {overview} of slices) {
    assert.equal(overview.width, 1);
    assert.equal(overview.height, Math.floor(Math.sqrt(24 * 1024 * 1024 / 33)));
  }
});

test('every TIFF triplet requests RGB, but only the current selection and concurrent reads share a decode', async () => {
  const requests = [], { load, candidates } = api(undefined, requests);
  const list = candidates([section(7),section(8),section(26),section(27)]);
  const result = await load(list, { read, tiff:true, preferredN:8 });
  const [a,b] = result.slices;
  assert.deepEqual(requests, [['id-7',true],['id-8',true]]);
  const selected = await result.native(b);
  assert.equal(selected, await result.native(b));
  assert.notEqual(b.overview.frames.R.values, selected.frames.R.values);
  const [x,y] = await Promise.all([result.native(a),result.native(a)]);
  assert.equal(x, y);
  assert.notEqual(await result.native(b), selected);
  assert.deepEqual(requests.slice(2), [['id-7',true],['id-8',true]]);
  await assert.rejects(result.native({...a,n:26}), /対象切片/);
  result.release();
  await assert.rejects(result.native(a), {name:'AbortError'});
});

test('native reread verifies cloud acquisition, digest and dimensions, and analysis sees the real project', async () => {
  let changed = '', calls = 0;
  const { load, masterCandidates } = api(raw => {
    const transpose = changed === 'size';
    return { width:transpose ? 1 : 2, height:transpose ? 2 : 1, values:new Uint8Array(raw) };
  });
  const list = masterCandidates([section(8), cloudStub(9)]);
  const result = await load(list, { read, tiff:true, preferredN:27,
    analyze: async (data, project) => project.images.IMMUNO_CH2.blobId,
    async openTemporary(project, signal) {
      calls++;
      return { project:section(9, changed === 'name' ? 90 : 9),
        storage:{ getBlob: id => read(changed === 'digest' ? '80:1' : id) } };
    }
  });
  const [a,b] = result.slices;
  assert.equal(b.analysis, '9:2');
  await result.native(a);
  assert.equal(calls, 1);
  for (changed of ['name','digest','size']) await assert.rejects(result.native(b), /一致しません|変更されています/);
  changed = '';
  assert.equal((await result.native(b)).source.sha256, b.source.sha256);
  assert.equal(calls, 5);
});

test('changing the TIFF selection or closing the stack discards pending remote reads', async () => {
  const { load, masterCandidates } = api();
  const control = new AbortController();
  let waiting = false, unblock, pendingSignal;
  const result = await load(masterCandidates([section(8),cloudStub(9),section(10)]), {
    tiff:true, read, signal:control.signal,
    async openTemporary(project, signal) {
      if (waiting) {
        pendingSignal = signal;
        await new Promise(resolve => { unblock = resolve; });
      }
      return { project:section(9), storage:{ getBlob:read } };
    }
  });
  waiting = true;
  const [a,b,c] = result.slices;
  const first = result.native(b);
  await result.native(c);
  assert.equal(pendingSignal.aborted, true);
  unblock();
  await assert.rejects(first, {name:'AbortError'});
  const last = result.native(b);
  control.abort();
  assert.equal(pendingSignal.aborted, true);
  unblock();
  await assert.rejects(last, {name:'AbortError'});
  await assert.rejects(result.native(a), {name:'AbortError'});
});

test('held, failed and duplicate TIFF sources never become selectable', async () => {
  const { load, candidates } = api();
  const list = candidates([section(7),section(8,7),section(9),section(10)]);
  list.push({ project:section(26), n:26 });
  const seen = [];
  const result = await load(list, { tiff:true, read(id) {
    seen.push(id);
    return id === '9:1' ? null : read(id);
  } });
  assert.deepEqual(Array.from(result.slices,s => s.n), [10]);
  assert.deepEqual(Array.from(result.errors,e => e.n).sort((a,b) => a-b), [7,8,9,26]);
  const before = seen.length;
  for (const item of list) await assert.rejects(result.native(item), /対象切片/);
  await result.native(result.slices[0]);
  assert.equal(seen.length, before);
  assert.ok(!seen.some(id => id.startsWith('26:')));
});

test('local projection validates requested files only, never retaining RGB or replacing the selected TIFF', async () => {
  const reads = [], decodes = [];
  let changed = '';
  const { load, candidates } = api((raw, key, { rgb } = {}) => {
    decodes.push([key, !!rgb]);
    const frame = { width:2, height:1, values:new Uint8Array(raw) };
    if (rgb) frame.rgb = new Uint8Array(6);
    if (changed === 'size') { frame.width = 1; frame.height = 2; }
    return frame;
  });
  const stack = await load(candidates([section(25), section(28)]), {
    tiff:true, read(id) {
      reads.push(id);
      return read(changed === 'file' ? '11:3' : id);
    }
  });
  const [a, b] = stack.slices, current = await stack.native(a);
  reads.length = decodes.length = 0;
  const cached = await stack.readLocal(a, ['R']);
  assert.equal(cached.frames.R.values, current.frames.R.values);
  assert.equal(cached.frames.R.rgb, undefined);
  assert.deepEqual(Object.keys(cached.frames), ['R']);
  const result = await stack.readLocal(b, ['R','B']);
  assert.deepEqual([result.width, result.height], [2,1]);
  assert.deepEqual(Object.keys(result.frames), ['R','B']);
  assert.deepEqual([...result.frames.R.values], [28,2]);
  assert.deepEqual([...result.frames.B.values], [28,3]);
  assert.equal(result.frames.B.rgb, undefined);
  assert.equal(await stack.native(a), current);
  await assert.rejects(stack.readLocal(b, ['U']), /染色/);
  await assert.rejects(stack.readLocal({ ...b, n:26 }, ['R']), /対象切片/);
  assert.deepEqual(reads, ['28:2','28:3']);
  assert.deepEqual(decodes, [['R',false],['B',false]]);
  changed = 'file';
  await assert.rejects(stack.readLocal(b, ['B']), /変更/);
  assert.equal(decodes.length, 2); // Stop before decoding any changed TIFF.
  changed = 'size';
  await assert.rejects(stack.readLocal(b, ['B']), /寸法/);
  stack.release();
  await assert.rejects(stack.readLocal(a, ['B']), { name:'AbortError' });
});

test('local and selected reads cancel independently, with no stale result on close or supersession', async () => {
  const { load, masterCandidates } = api(), pending = [];
  let waiting = false;
  const stack = await load(masterCandidates([section(8), cloudStub(9), cloudStub(10)]), {
    tiff:true, read,
    async openTemporary(project, signal) {
      if (waiting) await new Promise(resolve => pending.push({ signal, resolve }));
      return { project:section(project.atlas.sectionNumber), storage:{ getBlob:read } };
    }
  });
  waiting = true;
  const [a,b,c] = stack.slices;
  const selection = stack.native(b), controller = new AbortController();
  const transient = stack.readLocal(c, ['R'], controller.signal);
  controller.abort();
  assert.equal(pending[0].signal.aborted, false);
  assert.equal(pending[1].signal.aborted, true);
  pending[0].resolve(); pending[1].resolve();
  await assert.rejects(transient, { name:'AbortError' });
  assert.equal((await selection).source.sha256, b.source.sha256);
  const first = stack.readLocal(c, ['G']);
  const next = stack.readLocal(a, ['G']);
  assert.equal(pending[2].signal.aborted, true);
  pending[2].resolve();
  await assert.rejects(first, { name:'AbortError' });
  assert.deepEqual([...(await next).frames.G.values], [8,1]);
  const last = stack.readLocal(c, ['R']);
  stack.release();
  assert.equal(pending[3].signal.aborted, true);
  pending[3].resolve();
  await assert.rejects(last, { name:'AbortError' });
});
