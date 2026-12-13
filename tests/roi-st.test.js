'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const root = path.resolve(__dirname, '../comparison');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const unpack = file => JSON.parse(read(file).split('=').slice(1).join('=').trim().replace(/;$/, ''));
const bootstrap = JSON.parse(zlib.gunzipSync(Buffer.from(read('bootstrap.js').split('"')[1], 'base64')));
const byId = Object.fromEntries(bootstrap.sections.map(s => [s.id, s]));
const getLocal = async url => {
  const { pathname, origin } = new URL(url);
  assert.equal(origin, 'https://atlas.test');
  assert.ok(pathname.startsWith('/comparison/data/'));
  return new Response(fs.readFileSync(path.join(root, '..', pathname)));
};
global.location = { href: 'https://atlas.test/comparison/index.html' };
global.fetch = getLocal;
const layers = require('../comparison/layer-data.js');
const reader = require('../comparison/st-data.js');
const roi = require('../comparison/roi-st.js');
const scope = (s, area = '', layer = '', custom = false) => ({
  area, layer, custom, indices: roi.indices(s, area, layer)
});
const noAPI = () => assert.fail('Never fetch a display API value to compute a quantitative ROI');
const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' vs ' + b);

test('intersection uses native indexes once, excludes mixed layers, and keeps unassigned regions distinct', () => {
  const s = byId.T503;
  const v1 = roi.indices(s, 'V1', 'L4'), v2 = roi.indices(s, 'V2', 'L4');
  assert.equal(v1.length, 545);
  assert.equal(v2.length, 310);
  assert.deepEqual(roi.indices(s, 'V1', 'L4', [v2[0], v1[4], v1[0], v1[0]]), [v1[0], v1[4]]);
  assert.deepEqual(roi.indices(s, '', 'L4', []), []);
  assert.throws(() => roi.indices(s, '', '', [0, -1]));
  assert.equal(roi.indices(byId.T462, '', 'L2-Allo').length, 358);
  assert.equal(roi.indices(byId.T512, 'None', '').length, 328);
});

test('T503 raw vectors agree with published L4 and reproduce ROI intersections and measured zeros', async () => {
  const s = byId.T503, st = await reader.createCortical(s, bootstrap.catalogs.T503,
    unpack('data/t503/manifest.js'));
  await roi.version(s);
  assert.equal(roi.canQuantify(s, 'HTR1B'), true);
  assert.equal(roi.canQuantify(s, 'not-in-section'), false);
  const scopes = [scope(s, '', 'L4'), scope(s, 'V1', 'L4'), scope(s, 'V2', 'L4'),
    scope(s, '', 'L4', true), scope(s, 'V1', 'L3', true), { ...scope(s), custom: true, indices: [] }];
  const genes = ['HTR2A', 'HTR1B', 'unmeasured'];
  const results = await roi.compute({ section: s, genes, scopes, fetchGenes: (id, list) => st.fetchGenes(list) });
  for (const [i, n, detected, mean, htr1b] of [
    [0, 1053, 1029, '2.271307', '0.492172'],
    [1, 545, 537, '2.674622', '0.629189'],
    [2, 310, 299, '1.911060', '0.365530']
  ]) {
    const row = results[i].HTR2A;
    assert.equal(row.n, n);
    assert.equal(row.detected, detected);
    assert.equal(row.mean.toFixed(6), mean);
    assert.equal(results[i].HTR1B.mean.toFixed(6), htr1b);
    closeTo(row.pct, 100 * detected / n);
    assert.equal(results[i].unmeasured.mean, null);
  }
  closeTo(results[3].HTR2A.mean, results[0].HTR2A.mean);
  assert.equal(results[4].HTR2A.n, 893);
  assert.equal(results[5].HTR2A.n, null);
  const zero = s.genes.HTR2A.indexOf(0);
  const single = await roi.compute({ section: s, genes: ['HTR2A'], scopes: [{ ...scope(s), indices: [zero] }],
    fetchGenes: (id, list) => st.fetchGenes(list) });
  assert.deepEqual(single[0].HTR2A, { n: 1, mean: 0, pct: 0, detected: 0, reason: '' });
});

test('T462 filters by source availability and omits the unavailable subcortical groups', async () => {
  const st = reader.create(unpack('data/t462/manifest.js')), s = st.section;
  const [cortex, thalamus, striatum] = s.sources;
  const gene = cortex.genes.find(g => !thalamus.genes.includes(g) && !striatum.genes.includes(g));
  assert.ok(gene);
  const [all, cd, absent, profile, direct] = await roi.compute({
    section: s, genes: [gene, 'HTR2A'],
    scopes: [scope(s), scope(s, 'Cd'), scope(s, 'Pu'), scope(s, '', 'L3'), scope(s, '', 'L3', true)],
    fetchGenes: (id, list) => st.fetchGenes(list)
  });
  assert.equal(all[gene].n, 8407);
  assert.equal(cd[gene].n, null);
  assert.match(cd[gene].reason, /未収録/);
  assert.equal(cd.HTR2A.n, 283);
  assert.equal(absent.HTR2A.n, null);
  closeTo(profile.HTR2A.mean, direct.HTR2A.mean);
  assert.equal(profile.HTR2A.detected, direct.HTR2A.detected);
});

test('four verified panels match every original cortical group, without API calls or substitution', async () => {
  for (const [id, size] of [['T420', 96], ['T430', 96], ['T479', 97], ['T512', 97]]) {
    const s = byId[id], extra = await roi.panel(s), summary = await layers.loadProfiles(id);
    const genes = Object.keys(s.genes).concat(Object.keys(extra));
    assert.equal(genes.length, size);
    assert.equal(extra.HTR1B.length, s.x.length);
    assert.equal(roi.canQuantify(s, 'HTR1B'), true);
    const other = summary.genes.find(g => !genes.includes(g));
    assert.equal(roi.canQuantify(s, other), false);
    const scopes = summary.groups.map(g => g[0] === 'L' ? scope(s, '', g, true) : scope(s, g, '', true));
    const output = await roi.compute({ section: s, scopes, genes: [...genes, other], fetchGenes: noAPI });
    for (const gene of genes) {
      summary.profile(gene).forEach((expected, i) => {
        const row = output[i][gene];
        closeTo(row.mean, expected.mean);
        assert.equal(row.detected, expected.detected);
        assert.equal(row.n, expected.n);
      });
    }
    assert.equal(output[0][other].mean, null);
    assert.match(output[0][other].reason, /未収録/);
    const [complete] = await roi.compute({ section: s, scopes: [scope(s, '', 'L1')], genes: [other], fetchGenes: noAPI });
    assert.equal(complete[other].n, scopes[0].indices.length);
  }
});

test('coordinate changes invalidate a saved version and cannot reuse native vector ordering', async () => {
  const s = byId.T512, clone = structuredClone(s);
  clone.x[0]++;
  assert.notEqual(await roi.version(s), await roi.version(clone));
  await assert.rejects(roi.panel(clone), /対応/);
});

test('rejects damaged libraries instead of publishing partial or zero results, then permits retry', async () => {
  const s = structuredClone(byId.T503);
  const opts = { section: s, scopes: [scope(s, 'V1', 'L1')], genes: ['HTR2A'], fetchGenes: async () => ({
    HTR2A: { status: 'ready', values: s.genes.HTR2A }
  }) };
  global.fetch = async () => new Response(Buffer.alloc(4 * s.x.length));
  try { await assert.rejects(roi.compute(opts), /対応/); } finally { global.fetch = getLocal; }
  assert.equal((await roi.compute(opts))[0].HTR2A.n, 202);
});
