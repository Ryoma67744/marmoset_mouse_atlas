/* Native coordinates only. The viewer's gene vectors are for display.
 * Only explicitly verified source blocks may provide raw counts to RoiST. */
(function (global) {
  'use strict';
  const base = global.document?.currentScript?.src;
  const inFlight = new Map();
  const validHash = value => /^[0-9a-f]{64}$/.test(value);
  function check(ok) {
    if (!ok) throw new Error('STの切片ID・座標・データ版が一致しません。ページを再読み込みしてください。');
  }
  function validate(s, id, ref) {
    check(s?.id === id && s.n === ref.n && Number.isSafeInteger(s.n) && s.n > 0 && s.n <= 40000);
    const column = a => Array.isArray(a) && a.length === s.n;
    for (const a of [s.x, s.y]) check(column(a) && a.every(Number.isFinite));
    check(new Set(s.x.map((x, i) => x + ',' + s.y[i])).size === s.n);
    for (const field of [s.region, s.layer]) {
      check(Array.isArray(field?.categories) && field.categories.every(x => typeof x === 'string') &&
        column(field.values) && field.values.every(i => Number.isInteger(i) && i >= 0 && i < field.categories.length));
    }
    const seen = new Set(), verifiedCounts = Object.create(null);
    let offset = 0;
    check(Array.isArray(s.sources) && s.sources[0]?.id === 'Cortex');
    check(s.genes && Object.keys(s.genes).length === ref.genes.length && new Set(ref.genes).size === ref.genes.length);
    for (const gene of ref.genes) {
      const v = s.genes[gene];
      check(column(v) && v.every(x => x === null || (Number.isFinite(x) && x >= 0)) && v.some(x => x !== null));
    }
    for (const source of s.sources) {
      check(['Cortex','Thalamus','Striatum'].includes(source.id) && !seen.has(source.id));
      seen.add(source.id);
      check(source.offset === offset && Number.isSafeInteger(source.n) && source.n > 0 && offset + source.n <= s.n);
      check(Array.isArray(source.nCounts) && source.nCounts.length === source.n &&
        source.nCounts.every(v => Number.isSafeInteger(v) && v > 0) &&
        source.nCounts.reduce((a, b) => a + b, 0) === source.totalCounts);
      check(Array.isArray(source.binIds) && source.binIds.length === source.n && new Set(source.binIds).size === source.n);
      if (source.rawGenes || source.rawCounts) {
        check(Array.isArray(source.rawGenes) && validHash(source.sha256) && source.rawCounts &&
          new Set(source.rawGenes).size === Object.keys(source.rawCounts).length);
        for (const gene of source.rawGenes) {
          check(ref.genes.includes(gene) && source.rawCounts[gene]?.length === source.n);
          const values = verifiedCounts[gene] ||= Array(s.n).fill(null);
          source.nCounts.forEach((total, i) => {
            const v = source.rawCounts[gene][i];
            if (source.id === 'Cortex') check(v === s.genes[gene][offset + i]);
            check(Number.isSafeInteger(v) && v >= 0 && v <= total);
            values[offset + i] = v;
          });
        }
      }
      offset += source.n;
    }
    check(offset === s.n);
    return {...s, atlasExtra: true, dataSha256: ref.sha256, verifiedCounts,
      bounds: [Math.min(...s.x),Math.max(...s.x),Math.min(...s.y),Math.max(...s.y)]};
  }

  async function read(id) {
    const ref = global.MSI_ST_EXTRA?.[id], pair = global.MsiStPairs.getPairForSt(id);
    check(pair?.autoAreas && ref && ref.file === 'extra-' + id.toLowerCase() + '.json.gz' && validHash(ref.sha256));
    const url = new URL('data/layer-analysis/' + ref.file, base);
    url.searchParams.set('v', ref.sha256.slice(0, 16));
    const response = await global.fetch(url, {signal: AbortSignal.timeout(30000)});
    if (!response.ok) throw new Error(id + ' のSTデータを読み込めませんでした。');
    const bytes = await response.arrayBuffer();
    check(bytes.byteLength === ref.bytes);
    if (!global.crypto?.subtle) throw new Error('データの検証にはHTTPSまたはlocalhostで開いてください。');
    const digest = new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes));
    check(Array.from(digest, b => b.toString(16).padStart(2,'0')).join('') === ref.sha256);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const s = validate(await new Response(stream).json(), id, ref);
    check(pair.autoAreas.every(area => s.region.categories.includes(area)));
    return s;
  }
  function load(id) {
    if (!inFlight.has(id)) inFlight.set(id, read(id).finally(() => inFlight.delete(id)));
    return inFlight.get(id);
  }
  global.MsiStExtra = Object.freeze({load, validate});
})(window);
