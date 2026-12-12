'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const JSZip = require(process.env.ATLAS_TEST_JSZIP || 'jszip');

const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const labels = ['TH', 'TPH2', 'Hoechst'];
const clone = value => structuredClone(value);
const unpack = async blob => JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });

async function fixture(count = 1) {
  const c = {
    JSZip, console, crypto: crypto.webcrypto, Blob, File, TextDecoder, TextEncoder, AbortController, DOMException,
    Uint8Array, Uint8ClampedArray, Uint32Array, Float32Array, ArrayBuffer, DataView, structuredClone,
    UTIF: {
      decode() { return [{}]; },
      decodeImage(buffer, ifd) { ifd.width = 2; ifd.height = 2; },
      toRGBA8(ifd) { return new Uint8Array(ifd.width * ifd.height * 4); },
    },
  };
  c.window = c;
  vm.createContext(c);
  for (const name of ['storage', 'msi', 'zipio', 'cloud', 'project-sync', 'offline-workspace', 'immuno-batch']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../lib', name + '.js'), 'utf8'), c, { filename: name + '.js' });
  }
  const rows = new Map(), bundles = new Map(), images = new Map(), patches = [], uploads = [];
  const input = { format: 'atlas-immuno-channels', version: 1, labels: [...labels], groups: [], targets: [] };
  for (let n = 0; n < count; n++) {
    const id = 'pj_' + (n + 7), name = 'Mouse_tissue_1set_' + String(n + 7).padStart(2, '0');
    const project = {
      id, displayName: name, grid: { W: 1, H: 1 }, sliceId: String(n + 7),
      molecules: [{ key: 'MSI_DA', name: 'DA', blobId: 'raster' }],
      images: {
        HE_Stain: { filename: 'section.tif', blobId: 'he' },
        IMMUNO: { filename: 'merged.tif', blobId: 'overlay' },
      },
      alignment: { HE_Stain: { tx: 3, ty: 4 } }, stack3d: { z: n }, notes: { text: 'saved notes' },
    };
    const overlay = Buffer.from('unique-overlay-' + n);
    const storage = {
      getValueRaster: async () => new Float32Array([n + 0.25]),
      getBlob: async key => ({ blob: new Uint8Array(key === 'overlay' ? overlay : Buffer.from('he-' + n)), mime: 'image/tiff' }),
    };
    const bundle = await c.ZipIO.exportProject(project, { storage }, { strict: true });
    const meta = c.Cloud.metaOf(project);
    delete meta.immunoImages; // legacy list rows show only hasImmuno
    const row = {
      id, display_name: name, folder_path: ['Mouse', 'tissue_1set'], meta, bundle_rev: 4,
      bundle_path: id + '/bundle-4.zip', updated_at: '2026-12-11T00:00:00.000Z',
      state: { ...c.Cloud.stateOf(project), notes: { text: 'newer than ZIP' } },
    };
    rows.set(id, clone(row));
    bundles.set(row.bundle_path, bundle);
    const source = 'Black_2/' + (18 - n);
    const channels = labels.map((label, index) => {
      const path = source + '_CH' + (index + 1) + '.tif';
      const bytes = Buffer.from('synthetic-TIFF-' + label + '-' + n);
      images.set(path, bytes);
      return { path, sha256: sha(bytes) };
    });
    input.targets.push({ id, name });
    input.groups.push({ source, overlay: sha(overlay), width: 2, height: 2, channels });
  }

  async function file() {
    const zip = new JSZip();
    zip.file('immuno.json', JSON.stringify(input));
    for (const [name, bytes] of images) zip.file(name, bytes, { createFolders: false });
    return new File([await zip.generateAsync({ type: 'uint8array', compression: 'STORE' })], 'channels.zip', { type: 'application/zip' });
  }

  c.ProjectStorage.getProject = async () => null;
  Object.assign(c.Cloud, {
    configured: () => true, signedIn: () => true,
    listAllProjects: async () => clone([...rows.values()]),
    getProject: async id => clone(rows.get(id)),
    downloadBundle: async path => {
      assert.ok(bundles.has(path), 'download must refer to an existing archive');
      return bundles.get(path);
    },
    uploadBundle: async (path, blob) => {
      assert.ok(!bundles.has(path), 'an existing archive may never be overwritten');
      uploads.push(path);
      bundles.set(path, blob);
    },
    patchRowIfUnchanged: async (id, patch, stamp) => {
      const row = rows.get(id);
      if (row.updated_at !== stamp) return null;
      assert.deepEqual(Object.keys(patch).sort(), ['bundle_path', 'bundle_rev', 'meta']);
      assert.ok(bundles.has(patch.bundle_path));
      patches.push(id);
      Object.assign(row, clone(patch), { updated_at: '2026-12-12T00:00:00.000Z' });
      return clone(row);
    },
    removeBundle: async path => {
      assert.ok(![...rows.values()].some(row => row.bundle_path === path), 'never remove a live archive');
      bundles.delete(path);
    },
  });
  const options = { pendingFolderChanges: () => ({}), onProgress() {} };
  const preview = async extra => c.ImmunoBatch.preview(await file(), { ...options, ...extra });
  const apply = (plan, pilot = true) => c.ImmunoBatch.apply(plan, { ...options, pilot });
  return { c, rows, bundles, images, input, patches, uploads, preview, apply };
}

test('read-only preview matches by SHA, pilot writes three, remaining writes one, repeat adds nothing', async () => {
  const f = await fixture(4);
  f.input.groups.reverse();
  const original = clone(f.rows);
  const plan = await f.preview();
  assert.equal(plan.rows.length, 4);
  assert.ok(plan.rows.every(row => row.status === 'ready'), JSON.stringify(plan.rows));
  assert.equal(f.uploads.length, 0);
  assert.deepEqual(f.rows, original);
  await f.apply(plan);
  assert.equal(plan.rows.filter(row => row.status === 'done').length, 3);
  assert.equal(f.patches.length, 3);
  await f.apply(plan, false);
  assert.equal(plan.rows.filter(row => row.status === 'done').length, 4);
  assert.equal(f.patches.length, 4);
  assert.equal(f.uploads.length, 4);
  for (const [id, before] of original) {
    const after = f.rows.get(id);
    assert.equal(after.bundle_rev, before.bundle_rev + 1);
    assert.deepEqual(after.state, before.state);
    assert.deepEqual(after.folder_path, before.folder_path);
    assert.deepEqual(after.meta.immunoImages.map(im => im.label), ['Overlay', ...labels]);
    const oldZip = await unpack(f.bundles.get(before.bundle_path));
    const zip = await unpack(f.bundles.get(after.bundle_path));
    const manifestPath = before.display_name + '.json';
    const manifest = JSON.parse(await zip.file(manifestPath).async('string'));
    for (const item of Object.values(oldZip.files)) {
      if (!item.dir && item.name !== manifestPath) {
        assert.deepEqual(await zip.file(item.name).async('nodebuffer'), await item.async('nodebuffer'), item.name);
      }
    }
    const overlay = await zip.file(manifest.images.IMMUNO.path).async('nodebuffer');
    const group = f.input.groups.find(g => g.overlay === sha(overlay));
    assert.equal(plan.rows.find(r => r.id === id).source, group.source);
    assert.equal(manifest.images.IMMUNO.label, 'Overlay');
    for (const [i, label] of labels.entries()) {
      const im = Object.values(manifest.images).find(v => v.label === label);
      assert.deepEqual(await zip.file(im.path).async('nodebuffer'), f.images.get(group.channels[i].path));
    }
  }
  const repeat = await f.preview();
  assert.ok(repeat.rows.every(row => row.status === 'done'));
  assert.equal(f.uploads.length, 4);
  assert.equal(f.patches.length, 4);
});

test('an unrelated overlay hash holds the section despite an identical original filename', async () => {
  const f = await fixture(2);
  f.input.groups[0].overlay = sha('different');
  const plan = await f.preview();
  assert.equal(plan.rows.find(row => row.id === 'pj_7').status, 'hold');
  await f.apply(plan);
  assert.deepEqual(f.patches, ['pj_8']);
  assert.equal(f.rows.get('pj_7').bundle_rev, 4);
});

test('a channel with changed bytes and a valid ZIP CRC cannot be published', async () => {
  const f = await fixture();
  f.images.set(f.input.groups[0].channels[1].path, Buffer.from('modified'));
  const plan = await f.preview();
  assert.equal(plan.rows[0].status, 'hold');
  assert.match(plan.rows[0].reason, /SHA|ハッシュ|一致|検証/i);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.patches.length, 0);
});

test('a newer cloud row after preview is not overwritten', async () => {
  const f = await fixture();
  const plan = await f.preview();
  assert.equal(plan.rows[0].status, 'ready');
  const row = f.rows.get('pj_7');
  row.updated_at = '2026-12-11T18:00:00.000Z';
  row.state.notes.text = 'concurrent edit';
  const edited = clone(row);
  await assert.rejects(f.apply(plan));
  assert.deepEqual(row, edited);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.patches.length, 0);
});

test('a race at conditional publication retains the old archive and the concurrent state', async () => {
  const f = await fixture();
  const plan = await f.preview();
  const row = f.rows.get('pj_7'), oldPath = row.bundle_path;
  const upload = f.c.Cloud.uploadBundle;
  f.c.Cloud.uploadBundle = async (...args) => {
    await upload(...args);
    row.updated_at = '2026-12-11T18:00:00.000Z';
    row.state.notes.text = 'concurrent edit';
  };
  await assert.rejects(f.apply(plan));
  assert.equal(row.state.notes.text, 'concurrent edit');
  assert.equal(row.bundle_path, oldPath);
  assert.ok(f.bundles.has(oldPath));
  assert.equal(f.patches.length, 0);
  assert.equal(f.uploads.length, 1);
});

test('duplicate candidate hashes and crossed channel paths are rejected before any upload', async () => {
  const f = await fixture(2);
  const [a, b] = f.input.groups;
  [a.channels[0], a.channels[1]] = [a.channels[1], a.channels[0]];
  await assert.rejects(f.preview(), /チャンネル/);
  [a.channels[0], a.channels[1]] = [a.channels[1], a.channels[0]];
  b.overlay = a.overlay;
  await assert.rejects(f.preview(), /重複/);
  assert.equal(f.uploads.length, 0);
});

test('a composite already used by two targets is held for both targets', async () => {
  const f = await fixture(2);
  const [a, b] = f.rows.values();
  f.bundles.set(b.bundle_path, f.bundles.get(a.bundle_path));
  const plan = await f.preview();
  assert.equal(plan.rows.length, 2);
  assert.ok(plan.rows.every(row => row.status === 'hold'));
  assert.equal(f.uploads.length, 0);
});

test('unpublished local work, failed TIFF checks and cancellation cannot publish a batch', async () => {
  const f = await fixture();
  f.c.ProjectStorage.getProject = async id => ({ id, cloudPending: true });
  const pending = await f.preview();
  assert.equal(pending.rows[0].status, 'hold');
  f.c.ProjectStorage.getProject = async () => null;
  f.input.groups[0].width = 4;
  const invalid = await f.preview();
  assert.equal(invalid.rows[0].status, 'hold');
  assert.match(invalid.rows[0].reason, /原寸|TIFF/);
  await assert.rejects(f.preview({ signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(f.uploads.length, 0);
});

test('a broken upload fails readback, discards the new object and stops before the next target', async () => {
  const f = await fixture(2);
  const plan = await f.preview();
  const upload = f.c.Cloud.uploadBundle;
  f.c.Cloud.uploadBundle = (p, blob) => upload(p, new Blob([new Uint8Array(blob.size)]));
  await assert.rejects(f.apply(plan), /SHA-256/);
  assert.equal(f.uploads.length, 1);
  assert.equal(f.patches.length, 0);
  assert.ok(!f.bundles.has(f.uploads[0]));
  for (const row of f.rows.values()) assert.ok(f.bundles.has(row.bundle_path));
});

test('a lost success acknowledgement keeps the published archive and re-preview recognizes it', async () => {
  const f = await fixture();
  const plan = await f.preview();
  const save = f.c.Cloud.patchRowIfUnchanged;
  f.c.Cloud.patchRowIfUnchanged = async (...args) => {
    await save(...args);
    throw new Error('acknowledgement lost');
  };
  await assert.rejects(f.apply(plan), /acknowledgement lost/);
  assert.equal(f.patches.length, 1);
  assert.ok(f.bundles.has(f.rows.get('pj_7').bundle_path));
  await assert.rejects(f.apply(plan), /再照合/);
  assert.equal((await f.preview()).rows[0].status, 'done');
  assert.equal(f.uploads.length, 1);
});
