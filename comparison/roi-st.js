/* ROI summaries use only local, verified counts. The upstream display API is
 * intentionally not a source of quantitative counts or library sizes. */
(function (global) {
  'use strict';
  const scriptURL = global.document?.currentScript?.src || global.location?.href;
  const base = scriptURL && new URL('data/layer-analysis/', scriptURL);
  const full = id => id === 'T462' || id === 'T503';
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const cache = new WeakMap();
  const catalogs = new WeakMap();
  let catalog, pending;
  function check(ok) {
    if (!ok) throw new Error('ROI用のSTデータと切片の対応を確認できません。再読込してください。');
  }
  async function hash(data) {
    check(global.crypto?.subtle);
    const raw = data instanceof ArrayBuffer ? data : new TextEncoder().encode(JSON.stringify(data));
    return Array.from(new Uint8Array(await global.crypto.subtle.digest('SHA-256', raw)),
      b => b.toString(16).padStart(2, '0')).join('');
  }
  async function get(name) {
    const response = await global.fetch(new URL(name, base), { credentials: 'omit' });
    if (!response.ok) throw new Error('ROI用STデータを読み込めません。再試行してください。');
    return response;
  }
  async function descriptor(id) {
    if (!pending) {
      pending = get('roi-panel-v1.json').then(r => r.json()).then(data => {
        check(data && data.T503 && Object.keys(data).every(k => /^T(420|430|479|503|512)$/.test(k)));
        catalog = data;
        return data;
      }).catch(e => { pending = null; throw e; });
    }
    return (await pending)[id] || null;
  }

  async function version(s) {
    // Additional sections have a local display panel, not cortical profiles.
    // Bind saved settings to the bin order, labels and verified panel as well.
    if (s.atlasExtra) return hash(['roi-extra-v1', s.id, s.x, s.y, s.layer, s.region,
      s.dataSha256, Object.keys(s.genes), s.sources.map(src => [src.id, src.offset, src.n, src.nCounts]),
      s.verifiedCounts || {}]);
    const summary = await global.STLayerData.loadProfiles(s.id);
    catalogs.set(s, new Set(summary.genes));
    const raw = s.id === 'T462'
      ? s.sources.map(source => [source.id, source.sha256, source.nCounts])
      : await descriptor(s.id);
    return hash(['roi-cp10k-v1', s.id, s.x, s.y, s.layer, s.region, summary.meta.dataSha256, raw]);
  }
  function verifiedGenes(s, src) {
    // A gene may be present in only one source block of a section.
    return Object.keys(s.verifiedCounts || {}).filter(gene => {
      const values = s.verifiedCounts[gene];
      if (!Array.isArray(values) || values.length !== s.x.length) return false;
      for (let i = src.offset; i < src.offset + src.n; i++) {
        if (Number.isSafeInteger(values[i]) && values[i] >= 0) return true;
      }
      return false;
    });
  }
  function support(s) {
    if (s.atlasExtra) {
      const verified = s.sources.flatMap(src => {
        const count = verifiedGenes(s, src).length;
        return count ? [src.id + ' ' + count + '遺伝子'] : [];
      });
      return (verified.length ? 'ST定量は原カウント検証済みの範囲に限ります（' + verified.join('、') + '）。' :
        '対象bin数を確認できます。') + '未検証の範囲はNAとし、表示用の値は集計しません。';
    }
    if (full(s.id)) return s.id === 'T462'
      ? '自由ROIに対応。由来ごとの未収録遺伝子を分母から除外します。'
      : '全収録遺伝子で領域・層・自由ROIの集計ができます。';
    const ref = catalog?.[s.id];
    if (ref) return '自由ROI・領域内の層別は検証済み' + (ref.initial.length + ref.extra.length) + '遺伝子に対応。その他は既存集計のみ。';
    if (!catalog) return '領域内の層別・自由ROIは検証済み遺伝子に限ります。';
    const regions = ['V1', 'V2'].filter(area => s.region.categories.includes(area));
    return '収録皮質全体・L1〜L6' + (regions.length ? '・' + regions.join('・') + '全体' : '') +
      'の既存集計のみ。自由ROI・領域内の層別用の分母は未収録です。';
  }
  // Call after panel() or version(). For full-shard sections the public
  // section catalog determines whether a requested gene exists.
  function canQuantify(s, gene) {
    if (s.atlasExtra) {
      const values = s.verifiedCounts?.[gene];
      return Array.isArray(values) && values.length === s.x.length &&
        values.some(v => Number.isSafeInteger(v) && v >= 0);
    }
    if (s.id === 'T462') return s.sources.some(source => source.genes.includes(gene));
    if (s.id === 'T503') return catalogs.get(s)?.has(gene) ?? own(s.genes, gene);
    const ref = catalog?.[s.id];
    return !!ref && (ref.initial.includes(gene) || ref.extra.includes(gene));
  }
  async function spatial(s) {
    const n = s.x.length;
    if (s.id === 'T462') {
      const counts = [];
      for (const source of s.sources) {
        check(source.offset === counts.length && source.nCounts.length === source.n &&
          source.nCounts.every(k => Number.isSafeInteger(k) && k > 0) &&
          source.nCounts.reduce((a, b) => a + b, 0) === source.totalCounts);
        counts.push(...source.nCounts);
      }
      check(counts.length === n);
      return { counts, extra: {} };
    }
    const ref = await descriptor(s.id);
    if (!ref) return null;
    const summary = await global.STLayerData.loadProfiles(s.id);
    check(ref.n === n && ref.sourceSha256 === summary.meta.sourceSha256 &&
      ref.coordinatesSha256 === await hash([s.x, s.y]) &&
      Array.isArray(ref.initial) && ref.initial.length === Object.keys(s.genes).length &&
      ref.initial.every(g => own(s.genes, g)) &&
      Array.isArray(ref.extra) && ref.extra.length <= 256 &&
      new Set([...ref.initial, ...ref.extra]).size === ref.initial.length + ref.extra.length &&
      ref.extra.every(g => summary.genes.includes(g)) &&
      /^[0-9a-f]{64}$/.test(ref.sha256) &&
      ref.file === 'roi-' + s.id.toLowerCase() + '-' + ref.sha256.slice(0, 16) +
        (ref.extra.length ? '.bin.gz' : '.bin'));
    const bytes = await (await get(ref.file)).arrayBuffer();
    check(bytes.byteLength === ref.bytes && await hash(bytes) === ref.sha256);
    const data = new DataView(ref.extra.length
      ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
      : bytes);
    check(data.byteLength === n * (4 + 2 * ref.extra.length));
    const counts = Array.from({ length: n }, (_, i) => data.getUint32(i * 4, true));
    check(counts.every(k => k > 0));
    const extra = Object.create(null);
    for (const [j, gene] of ref.extra.entries()) {
      extra[gene] = Array.from({ length: n }, (_, i) => data.getUint16(4 * n + 2 * (j * n + i), true));
    }
    return { counts, extra };
  }
  function load(s) {
    if (!cache.has(s)) cache.set(s, spatial(s).catch(error => { cache.delete(s); throw error; }));
    return cache.get(s);
  }
  async function panel(s) {
    if (s.atlasExtra) return s.verifiedCounts || {};
    return full(s.id) ? {} : (await load(s))?.extra || {};
  }
  // Export provenance only, never expression or per-bin arrays.
  function provenance(s, genes) {
    if (!s.atlasExtra) return;
    return {
      section_sha256: s.dataSha256,
      sources: s.sources.map(src => {
        const available = verifiedGenes(s, src);
        return {
          id: src.id, bins: src.n, metadata_sha256: src.metadataSha256,
          url: src.url, sha256: src.sha256, sha256Scope: src.sha256Scope,
          verifiedBy: available.length ? src.verifiedBy : 'ST原カウント未検証',
          raw_gene_count: available.length, verified_genes: genes.filter(gene => available.includes(gene))
        };
      })
    };
  }

  // Bins are identified by the verified native coordinate order. Multiple
  // polygons therefore count a shared bin only once, independent of zoom.
  function indices(s, area, layer, subset = null) {
    const n = s.x.length, result = [];
    let selected;
    if (subset != null) {
      selected = new Uint8Array(n);
      for (const i of subset) {
        check(Number.isInteger(i) && i >= 0 && i < n);
        selected[i] = 1;
      }
    }
    // A label union intersects both the polygon union and the layer filter.
    // Walk native bins once, even when the same label or polygon repeats.
    const areas = Array.isArray(area) ? area : area ? [area] : null;
    const codes = areas && new Set(areas.map(name => s.region.categories.indexOf(name)));
    const l = layer && layer !== 'all' ? s.layer.categories.indexOf(layer) : null;
    if (codes?.has(-1) || l === -1) return result;
    for (let i = 0; i < n; i++) {
      if ((!selected || selected[i]) && (!codes || codes.has(s.region.values[i])) &&
          (l === null || s.layer.values[i] === l)) result.push(i);
    }
    return result;
  }
  function absent(reason) {
    return { mean: null, detected: null, n: null, pct: null, reason };
  }
  function row(mean, detected, n) {
    return { mean, detected, n, pct: 100 * detected / n, reason: '' };
  }
  function aggregate(selected, counts, values) {
    if (!selected.length) return absent('対象binなし');
    let n = 0, detected = 0, sum = 0;
    for (const i of selected) {
      const value = values[i], total = counts[i];
      if (value === null || !(total > 0) || !Number.isFinite(total)) continue;
      check(Number.isSafeInteger(value) && value >= 0 && value <= total);
      n++;
      if (value > 0) detected++;
      sum += value * (10000 / total);
    }
    return n ? row(sum / n, detected, n) : absent('対象範囲で未収録・分母無効');
  }
  // A precomputed profile is allowed only for exactly the same population.
  // A whole cortex can be reconstructed from count-weighted disjoint layers
  // when all bins have one of the six labels (T462 cannot use this shortcut).
  function profileGroups(s, scope, summary) {
    if (scope.custom || Array.isArray(scope.area) || (scope.area && scope.layer)) return null;
    const group = scope.area || scope.layer;
    const names = group ? [group] : summary.layers;
    if (names.some(g => !summary.groups.includes(g))) return null;
    const n = names.reduce((total, g) =>
      total + summary.meta.counts[summary.groups.indexOf(g)], 0);
    if (n !== scope.indices.length) return null;
    const all = indices(s, scope.area, scope.layer);
    return all.length === n && all.every((v, i) => v === scope.indices[i]) ? names : null;
  }
  function fromProfile(profile, groups) {
    const rows = profile.filter(r => groups.includes(r.group));
    if (!rows.length) return absent('対象範囲で未収録');
    const n = rows.reduce((v, r) => v + r.n, 0);
    return row(rows.reduce((v, r) => v + r.mean * r.n, 0) / n,
      rows.reduce((v, r) => v + r.detected, 0), n);
  }
  // Never substitute display intensities or another section's precomputed
  // profile. A missing gene/source remains missing; a verified zero counts.
  function computeExtra(s, genes, selections, result) {
    const counts = [];
    for (const source of s.sources) {
      check(source.offset === counts.length && source.n === source.nCounts.length);
      for (const total of source.nCounts) counts.push(total);
    }
    check(counts.length === s.x.length);
    for (const gene of genes) {
      const values = canQuantify(s, gene) ? s.verifiedCounts[gene] : null;
      selections.forEach(({indices}, i) => {
        if (!indices.length) result[i][gene] = absent('対象binなし');
        else if (!values) result[i][gene] = absent('ST原カウント未検証');
        else {
          const stat = aggregate(indices, counts, values);
          if (stat.n === null) stat.reason = '対象範囲でST原カウント未検証・未収録';
          else if (stat.n < indices.length) stat.reason = '未検証・未収録の' + (indices.length - stat.n) + ' binを除外';
          result[i][gene] = stat;
        }
      });
    }
    return result;
  }
  async function compute({ section: s, genes, scopes, fetchGenes }) {
    const result = scopes.map(() => Object.create(null));
    const selections = scopes.map(scope => {
      const areas = scope.areas ?? scope.area;
      const area = Array.isArray(areas) && areas.length === 1 ? areas[0] : areas;
      const layer = scope.layer === 'all' ? '' : scope.layer;
      return { ...scope, area, layer, indices: indices(s, area, layer, scope.indices) };
    });
    const list = [...new Set(genes)];
    if (s.atlasExtra) return computeExtra(s, list, selections, result);
    const summary = await global.STLayerData.loadProfiles(s.id);
    check(summary);
    const groups = selections.map(scope => profileGroups(s, scope, summary));
    const spatialNeeded = selections.some((scope, i) => scope.indices.length && !groups[i]);
    const data = spatialNeeded ? await load(s) : null;
    // Fetch a bounded number of local count shards; failed reads propagate to
    // the caller, never yielding a partial "successful" matrix.
    for (let p = 0; p < list.length; p += 8) {
      const batch = list.slice(p, p + 8);
      const raw = data && full(s.id) ? await fetchGenes(s.id, batch) : null;
      for (const gene of batch) {
        const profile = summary.profile(gene);
        const values = raw ? raw[gene]?.values :
          own(s.genes, gene) ? s.genes[gene] : data?.extra[gene];
        if (raw) check(raw[gene]?.status === 'unavailable' ||
          (raw[gene]?.status === 'ready' && Array.isArray(values)));
        if (values) check(values.length === s.x.length);
        selections.forEach((scope, i) => {
          if (!scope.indices.length) result[i][gene] = absent('対象binなし');
          else if (groups[i]) result[i][gene] = fromProfile(profile, groups[i]);
          else if (!data || !values) result[i][gene] = absent(
            !profile.length || full(s.id) ? '遺伝子未収録' :
              !data ? '自由ROI・領域内の層別用の分母未収録' : '検証済み空間カウント未収録');
          else result[i][gene] = aggregate(scope.indices, data.counts, values);
        });
      }
    }
    return result;
  }
  const api = { compute, indices, support, version, panel, canQuantify, provenance };
  global.RoiST = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'object' ? window : globalThis);
