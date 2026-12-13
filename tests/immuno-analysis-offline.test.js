'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');
const JSZip = require(process.env.ATLAS_TEST_JSZIP || 'jszip');

test('offline workspace preserves ordered immuno ROI geometry and source, leaving legacy projects unchanged', async () => {
  const context = { JSZip, crypto: webcrypto, Blob, TextEncoder, TextDecoder, Uint8Array, Uint32Array, ArrayBuffer, DataView, console };
  context.window = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../lib/offline-workspace.js'), 'utf8'), context);
  const api = context.OfflineWorkspace;
  const bytes = Uint8Array.of(7, 18, 0, 255);
  const source = { sha256: createHash('sha256').update(bytes).digest('hex'), width: 3120, height: 2056 };
  const immunoAnalysis = { version: 1, rois: [
    { id: 'r2', name: '黒質', points: [[240.125, 128], [512, 15.375], [410, 577.25]], source },
    { id: 'r1', name: 'VTA', points: [[12, 20], [44, 10], [43.5, 51], [22, 49]], source },
  ] };
  const projects = [
    { id: 'current', molecules: [], images: { IMMUNO: { blobId: 'overlay' } }, immunoAnalysis },
    { id: 'legacy', molecules: [] },
  ];
  const expected = structuredClone(immunoAnalysis);
  const archive = await api.encode({ projects, folders: [], blobs: [{ id: 'overlay', blob: new Blob([bytes]) }] });
  const { snapshot } = await api.decode(archive);
  assert.deepEqual(structuredClone(snapshot.projects.find(p => p.id === 'current').immunoAnalysis), expected);
  assert.equal(Object.hasOwn(snapshot.projects.find(p => p.id === 'legacy'), 'immunoAnalysis'), false);
});
