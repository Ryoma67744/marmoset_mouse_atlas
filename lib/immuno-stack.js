/* Native immunofluorescence stack. Never use MSI pose, values, masks or normalization. */
(function (g) {
  'use strict';
  const channels = ['G', 'R', 'B'];
  const held = n => n === 26 || n === 27;
  function ordinal(value) {
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  // The 3 Float32 planes retained for display must fit together, even at a custom step.
  const maxCells = 8 * 1024 * 1024;
  function numberOf(project) {
    if (!project?.atlas) return null;
    const series = g.Stack3D.seriesOf(project);
    if (series.id !== 'mouse_tissue_1set' || series.species !== 'mouse' || series.plane !== 'coronal') return null;
    const atlas = project.atlas, value = atlas.sectionNumber;
    const fallback = ordinal(project.sliceId), n = value == null || value === '' ? fallback : ordinal(value);
    const named = ordinal(/^mouse_tissue_1set_(\d+)$/i.exec(String(project.displayName).trim())?.[1]);
    if (!n || held(n) || (named && named !== n) || (fallback && fallback !== n)) return null;
    const section = g.Stack3D.naturalSection({ ...project, atlas: { ...atlas, sectionNumber: n } });
    return section?.canonical === series.id + ':' + n ? n : null;
  }

  function candidates(projects) {
    const items = [], errors = [], seen = new Map();
    for (const project of projects || []) {
      const n = numberOf(project);
      if (!n) continue;
      if (seen.has(n)) {
        if (seen.get(n)) errors.push({ n, message: '切片番号が重複するため表示できません。' });
        seen.set(n, null);
      } else seen.set(n, project);
    }
    for (const [n, project] of seen) {
      if (!project) continue;
      if (g.ImmunoNative.group(project)) items.push({ project, n });
      else if (Object.entries(project.images || {}).some(([key, image]) =>
        /^IMMUNO(?:_|$)/.test(key) && /_CH[123]\.tiff?$/i.test(image?.filename))) {
        errors.push({ n, message: '同じ撮影組の免染3色を特定できません。' });
      }
    }
    items.errors = errors;
    return items.sort((a, b) => a.n - b.n);
  }

  // Counts reflect clipped edge blocks. No zero padding or background subtraction.
  function count({ w, h, width, height, step }, index) {
    if (!Number.isInteger(index) || index < 0 || index >= w * h) return 0;
    return Math.min(step, width - index % w * step) * Math.min(step, height - Math.floor(index / w) * step);
  }
  function reduce(data, step = 32, budget = maxCells) {
    const { frames, source } = data;
    const { width, height } = source;
    if (!Number.isSafeInteger(step) || step < 1) throw new Error('集計幅が不正です。');
    if (![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 16384) || width * height > 24000000)
      throw new Error('免染画像の寸法が不正です。');
    const w = Math.ceil(width / step), h = Math.ceil(height / step), values = {};
    if (w * h > budget) throw new Error('3D表示用のデータが大きすぎます。集計幅を広げてください。');
    for (const key of channels) {
      const frame = frames?.[key], pixels = frame?.values;
      if (frame?.width !== width || frame.height !== height || pixels?.length !== width * height ||
          Object.prototype.toString.call(pixels) !== '[object Uint8Array]') throw new Error('免染3色の原寸画素が揃っていません。');
      const means = values[key] = new Float32Array(w * h);
      let index = 0;
      for (let y = 0; y < height; y += step) {
        const bottom = Math.min(y + step, height);
        for (let x = 0; x < width; x += step) {
          const right = Math.min(x + step, width);
          let sum = 0;
          for (let row = y * width; row < bottom * width; row += width) {
            for (let i = row + x, end = row + right; i < end; i++) sum += pixels[i];
          }
          means[index++] = sum / ((right - x) * (bottom - y));
        }
      }
    }
    return { w, h, width, height, step, values, source };
  }

  function abort() {
    const error = new Error('免染3Dの読み込みを中止しました。');
    error.name = 'AbortError';
    throw error;
  }
  // Only one source triplet is decoded at a time. Return only the reduced planes.
  async function loadOne({ project, n }, read, cancelled, step, budget) {
    if (held(n) || numberOf(project) !== n || !g.ImmunoNative.group(project))
      throw new Error('対象切片と原画像を確認できません。');
    const data = await g.ImmunoNative.load(project, read, cancelled);
    if (!data || cancelled?.()) abort();
    return { ...reduce(data, step, budget), n, id: project.id, name: project.displayName || ('Slice ' + n) };
  }
  async function load(items, { read = id => g.ProjectStorage.getBlob(id), onProgress, cancelled, step = 32 } = {}) {
    const errors = [...(items.errors || [])], slices = [], byDigest = new Map(), rejected = new Set();
    const seen = new Set(), repeated = new Set();
    let budget = maxCells;
    if (cancelled?.()) abort();
    for (const { n } of items) {
      if (seen.has(n)) repeated.add(n);
      seen.add(n);
    }
    for (const n of repeated) errors.push({ n, message: '切片番号が重複するため表示できません。' });
    for (const [i, item] of items.entries()) {
      if (cancelled?.()) abort();
      const { n } = item;
      if (!repeated.has(n)) {
        try {
          const slice = await loadOne(item, read, cancelled, step, budget);
          const hash = slice.source.sha256;
          if (byDigest.has(hash)) {
            // Do not arbitrarily keep the first copy when provenance is ambiguous.
            const first = byDigest.get(hash);
            if (!rejected.has(first)) errors.push({ n: first, message: 'Slice ' + n + ' と免染原画像が重複しています。' });
            rejected.add(first);
            errors.push({ n, message: 'Slice ' + first + ' と免染原画像が重複しています。' });
          } else {
            byDigest.set(hash, n);
            budget -= slice.w * slice.h;
            slices.push(slice);
          }
        } catch (error) {
          if (cancelled?.()) abort();
          if (error?.name === 'AbortError') throw error;
          errors.push({ n, message: error.message || '原画像を読み込めません。' });
        }
      }
      onProgress?.({ completed: i + 1, total: items.length, n });
      if (g.requestAnimationFrame) await new Promise(resolve => g.setTimeout(resolve, 0));
    }
    if (cancelled?.()) abort();
    return { slices: slices.filter(slice => !rejected.has(slice.n)).sort((a, b) => a.n - b.n), errors };
  }
  g.ImmunoStack = Object.freeze({ candidates, reduce, count, load });
})(typeof window === 'undefined' ? globalThis : window);
