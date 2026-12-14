'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const JSZip = require('jszip');
const { tables, workbook, csvZip, download } = require('../comparison/roi-export.js');

const when = new Date('2026-01-02T03:04:05.678Z');
function example() {
  return {
    title: '試験', subtitle: '別標本', msi: 'Cor_2_2', st: 'T503', projectId: 'test', reference: true,
    genes: ['HTR2A', 'A, "quoted"', 'missing'], molecules: ['5-HT', 'D4-5-HT'],
    evaluation: { profile: { id: 'p', revision: 7, qc: { minD4: 0 } }, fingerprint: 'abc' },
    settings: { metric: 'ratio', layer: 'layers' },
    columns: [{
      label: '試験範囲', layer: 'L1', group: 'V1', roiId: 'id1', roiName: '=2+3', polygons: ['範囲, 1', '2'],
      area: 'V1', bins: 5, geometry: 6,
      stats: {
        '5-HT': { n: 4, median: 0, mean: -1.25, q1: -2.5, q3: 1, correctedMean: null, correctedN: 2,
          coverage: .5, reasonCodes: ['LOW'], warnings: '警告', correctedReason: '保存条件未満', reasonCounts: { LOW: 2 },
          method: 'test', unit: 'ratio', profileId: 'p', profileRevision: 7, positiveD4Mean: 0.125, positiveD4N: 3 },
        'D4-5-HT': { n: 5, median: 4, correctedN: 0, correctedMean: null, correctedReason: 'QC' },
      },
      expression: {
        HTR2A: { mean: 0, detected: 0, n: 5, pct: 0 },
        'A, "quoted"': { mean: 1.2345678901234, detected: 1, n: 4, pct: 25 },
        missing: { mean: null, detected: null, n: null, pct: null, reason: '未収録' },
      },
    }, {
      label: '試験範囲', layer: 'L2', group: 'V1', reason: '登録ROIなし', bins: 0,
      expression: {}, stats: null,
    }],
  };
}
function setup(t) {
  const previous = { XLSX: globalThis.XLSX, JSZip: globalThis.JSZip, RoiCharts: globalThis.RoiCharts };
  Object.assign(globalThis, { XLSX, JSZip });
  t.after(() => Object.assign(globalThis, previous));
}

test('ROI workbook joins separate scopes to MSI and ST without flattening missing rows to zero', t => {
  setup(t);
  const report = example();
  const snapshot = tables(report, when);
  report.columns[0].stats['5-HT'].median = 100;
  const book = XLSX.read(workbook(snapshot), { type: 'array' });
  const read = name => XLSX.utils.sheet_to_json(book.Sheets[name], { defval: null });
  assert.deepEqual(book.SheetNames, ['説明', '対応表', 'MSI', 'ST', '品質確認', '条件', '遺伝子']);
  const ids = new Set(book.SheetNames.flatMap(name => read(name).map(row => row.comparison_id)));
  assert.equal(ids.size, 1);
  assert.ok([...ids][0].includes('Cor_2_2'));
  for (const sheet of Object.values(book.Sheets)) assert.ok(sheet['!autofilter']);
  assert.equal(read('対応表')[0].pair_type, '近傍参照');
  assert.deepEqual(JSON.parse(read('対応表')[0].st_polygons), ['範囲, 1', '2']);
  assert.equal(book.Sheets['対応表'].F2.t, 's');
  assert.equal(book.Sheets['対応表'].F2.v, '=2+3');
  assert.equal(book.Sheets['対応表'].F2.f, undefined);
  const msi = read('MSI');
  assert.equal(msi.length, 4);
  assert.equal(msi[0].raw_median_au, 0);
  assert.equal(msi[0].raw_iqr_au, 3.5);
  assert.equal(msi[0].positive_d4_mean, .125);
  assert.equal(msi[0].positive_d4_excluded, 1);
  assert.equal(msi[0].corrected_mean, null);
  assert.equal(msi[0].corrected_reason, '保存条件未満');
  assert.equal(msi[1].positive_d4_mean, null);
  assert.equal(msi[2].raw_reason, '登録ROIなし');
  assert.notEqual(msi[0].scope_id, msi[2].scope_id);
  const st = read('ST');
  assert.equal(st.length, 6);
  assert.equal(st[0].mean_cp10k, 0);
  assert.equal(st[0].detection_pct, 0);
  assert.equal(st[1].eligible_bins, 4);
  assert.equal(st[1].mean_cp10k, 1.2345678901234);
  assert.equal(st[2].mean_cp10k, null);
  assert.equal(st[2].reason, '未収録');
  assert.equal(st[3].scope_id, msi[2].scope_id);
  const qc = read('品質確認');
  assert.equal(qc[0].coverage_pct, 50);
  assert.equal(qc[0].missing_raw_pixels, 2);
  assert.equal(qc[0].profile_revision, 7);
  assert.equal(qc[0].reason_counts, '{"LOW":2}');
  assert.equal(qc[3].coverage_pct, 80);
  assert.equal(qc[3].excluded, 1);
  assert.deepEqual(read('遺伝子').map(row => row.gene), report.genes);
});

test('CSV archive quotes names, neutralizes formula strings and preserves negative numbers, UTF-8 and precision', async t => {
  setup(t);
  const report = example();
  report.columns[1].label = '  @cmd';
  report.genes.push('＋test', '-3');
  const archive = await JSZip.loadAsync(await csvZip(tables(report, when)), { checkCRC32: true });
  assert.equal(Object.keys(archive.files).length, 7);
  async function csv(name) {
    const raw = await archive.file(name + '.csv').async('nodebuffer');
    assert.deepEqual([...raw.subarray(0, 3)], [239, 187, 191]);
    return raw.toString('utf8');
  }
  assert.ok((await csv('02_scopes')).includes(",'=2+3,"));
  assert.ok((await csv('03_MSI')).includes(',-1.25,'));
  const st = await csv('04_ST');
  assert.ok(st.includes("'  @cmd"));
  assert.ok(st.includes('未収録'));
  assert.ok(st.includes('"A, ""quoted""",1.2345678901234,'));
  assert.ok(st.includes(",'＋test,"));
  assert.ok(st.includes(",'-3,"));
});

test('ST-only and union exports preserve filters, automatic provenance, and NA with a nonzero bin count', async t => {
  setup(t);
  const report = example();
  const key = 'anatomy-v1/T503/V2/L2';
  const groups = [
    { name: 'V1+V2', area: 'V1', areas: ['V1', 'V2'], roiId: 'id1', layer: 'L1', ids: [] },
    { name: 'V2 ST', area: 'V2', layer: 'L2', roiId: null, ids: [], autoKey: key }
  ];
  report.settings.groups = groups;
  Object.assign(report.columns[0], { group: 'V1+V2', areas: groups[0].areas });
  Object.assign(report.columns[1], { group: 'V2 ST', roiId: null, area: 'V2', autoKey: key, bins: 30, reason: '',
    expression: { HTR2A: { mean: null, n: null, reason: 'ST原カウント未検証' } } });
  const snapshot = tables(report, when);
  const book = XLSX.read(workbook(snapshot), { type: 'array' });
  const read = name => XLSX.utils.sheet_to_json(book.Sheets[name], { defval: null });
  const [union, stOnly] = read('対応表');
  assert.deepEqual(JSON.parse(union.st_areas_json), ['V1', 'V2']);
  assert.equal(union.st_area, 'V1 ∪ V2');
  assert.equal(union.st_only, 0);
  assert.equal(stOnly.st_only, 1);
  assert.equal(stOnly.layer, 'L2');
  assert.equal(stOnly.auto_key, key);
  const row = read('ST').find(r => r.scope_id === stOnly.scope_id);
  assert.equal(row.selected_bins, 30);
  assert.equal(row.eligible_bins, null);
  assert.equal(row.mean_cp10k, null);
  assert.match(row.reason, /未検証/);
  assert.match(read('MSI').find(r => r.scope_id === stOnly.scope_id).raw_reason, /STのみ/);
  assert.deepEqual(JSON.parse(read('条件').find(row => row.key === 'groups').value_json), groups);
  const archive = await JSZip.loadAsync(await csvZip(snapshot));
  const scopes = await archive.file('02_scopes.csv').async('string');
  assert.ok(scopes.includes(key) && scopes.includes('V1 ∪ V2'));
});

test('single layers chosen independently for each group retain a shared comparison scale in the export', t => {
  setup(t);
  const scope = { window: {} };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(
    require.resolve('../comparison/roi-charts.js'), 'utf8'), scope);
  globalThis.RoiCharts = scope.window.RoiCharts;
  const report = example();
  report.relative = true;
  report.columns[1].group = 'V2';
  report.series = [{ label: 'HTR2A', values: [3, 6] }];
  const settings = tables(report, when).find(sheet => sheet.name === '条件');
  const factors = settings.data.filter(row => row[0] === 'display_scale').map(row => JSON.parse(row[4]));
  assert.equal(factors.length, 1);
  assert.deepEqual(factors[0].scopes, ['R001', 'R002']);
  assert.equal(factors[0].maximum, 6);
});

test('anatomical reference and verified source metadata apply to the matching project only', t => {
  setup(t);
  const previous = globalThis.MsiStPairs;
  t.after(() => { globalThis.MsiStPairs = previous; });
  const report = { ...example(), reference: false, st: 'T451', msi: 'Cor_12_4' };
  const pair = { section: report.msi, projectId: report.projectId, autoAreas: ['Cd', 'Pu'], adoption: 'anatomical_reference' };
  globalThis.MsiStPairs = { getPairForSt: id => id === report.st ? pair : null };
  report.evaluation.st_sources = { sources: [{ id: 'Thalamus', sha256: 'hash', verifiedBy: 'RDS RNA/counts' }] };
  const book = XLSX.read(workbook(tables(report, when)), { type: 'array' });
  const read = name => XLSX.utils.sheet_to_json(book.Sheets[name], { defval: null });
  const settings = read('条件');
  const get = key => JSON.parse(settings.find(row => row.key === key).value_json);
  assert.equal(read('対応表')[0].pair_type, '解剖学的参照');
  assert.equal(get('adoption'), pair.adoption);
  assert.deepEqual(get('auto_areas'), pair.autoAreas);
  assert.deepEqual(get('st_sources'), report.evaluation.st_sources);
  assert.equal(read('品質確認')[3].status, 'partial');
  const altered = tables({ ...report, projectId: 'another' }, when);
  assert.ok(!altered.find(s => s.name === '条件').data.some(r => r[1] === 'auto_areas'));
});

test('shared ST exports retain the selected MSI project’s review status, rationale and excluded coordinates', async t => {
  setup(t);
  const previous = globalThis.MsiStPairs;
  t.after(() => { globalThis.MsiStPairs = previous; });
  const pairs = [
    { section:'Cor_8_4', projectId:'a', adoption:'conditional', reviewNote:'視床に限定。', suggestedAreas:['Tha'], autoAreas:[] },
    { section:'Cor_8_2', projectId:'b', adoption:'deferred', reviewNote:'断面を再確認。', suggestedAreas:[], autoAreas:[] }
  ];
  globalThis.MsiStPairs = { getPairForSt: (id, project) => id === 'T471' && pairs.find(p=>p.projectId===project) };
  for (const [index,pair] of pairs.entries()) {
    const label = ['条件付き','保留'][index];
    const report = { ...example(), st:'T471', msi:pair.section, projectId:pair.projectId, reference:false };
    report.evaluation.quarantined_coordinates = 2;
    const snapshot = tables(report, when);
    const book = XLSX.read(workbook(snapshot), { type:'array' });
    const read = name => XLSX.utils.sheet_to_json(book.Sheets[name], { defval:null });
    const get = key => JSON.parse(read('条件').find(r=>r.key===key).value_json);
    assert.equal(read('対応表')[0].pair_type,label);
    assert.equal(read('品質確認')[3].status,'partial');
    assert.equal(get('adoption'),pair.adoption);
    assert.deepEqual(get('suggested_areas'),pair.suggestedAreas);
    assert.deepEqual(get('auto_areas'),[]);
    assert.equal(get('review_note'),pair.reviewNote);
    assert.equal(get('quarantined_coordinates'),2);
    const archive = await JSZip.loadAsync(await csvZip(snapshot));
    assert.ok((await archive.file('01_guide.csv').async('string')).includes(pair.reviewNote));
    assert.ok((await archive.file('02_scopes.csv').async('string')).includes(label));
    assert.ok((await archive.file('06_settings.csv').async('string')).includes(pair.adoption));
  }
});

test('settings can be reconstructed across Excel limits and ratios appear only on request', t => {
  setup(t);
  const report = example();
  report.settings = { metric: 'median', polygonData: 'x'.repeat(13998) + '🌐' + '"'.repeat(26000) };
  report.relative = true;
  report.series = [{ label: 'HTR2A', values: [0, 1] }];
  globalThis.RoiCharts = { scales: () => [{ label: 'HTR2A', maximum: 1, indices: [0, 1], relative: true }] };
  const book = XLSX.read(workbook(tables(report, when)), { type: 'array' });
  const settings = XLSX.utils.sheet_to_json(book.Sheets['条件']);
  const pieces = settings.filter(row => row.key === 'polygonData');
  assert.ok(pieces.length >= 3 && pieces.every(row => row.parts === pieces.length && row.value_json.length < 32767));
  assert.equal(JSON.parse(pieces.map(row => JSON.parse(row.value_json)).join('')), report.settings.polygonData);
  assert.deepEqual(JSON.parse(settings.find(row => row.source === 'display_scale').value_json).scopes, ['R001', 'R002']);
  assert.ok(!('positive_d4_mean' in XLSX.utils.sheet_to_json(book.Sheets.MSI)[0]));
});

test('invalid or empty report and private numeric payloads are rejected before creating downloads', async () => {
  assert.throws(() => tables({ ...example(), columns: [] }), /比較結果/);
  assert.throws(() => tables({ ...example(), evaluation: { private: new Float64Array(2) } }), /数値配列/);
  await assert.rejects(download(example(), 'other'), /Excel/);
});
