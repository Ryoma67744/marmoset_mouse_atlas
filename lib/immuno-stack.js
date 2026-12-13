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
  const maxOverviewPixels = 24 * 1024 * 1024; // 72–216 MiB maximum for three RGB acquisitions
  function numberOf(project) {
    if (!project?.atlas || project.__deletedElsewhere) return null;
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

  // Master cloud stubs contain labels and names but not IndexedDB blob IDs.
  // Use unique placeholders on a copy only for the native group check.
  function cloudCandidate(project) {
    const row = project.__row, meta = row?.meta || {};
    if (!row || !project.id || row.id !== project.id) return null;
    const images = {};
    for (const [key, image] of Object.entries(project.images || {})) {
      if (/^IMMUNO(?:_|$)/.test(key)) images[key] = { ...image, blobId: 'metadata:' + key };
    }
    const stub = { ...project, images, sliceId: meta.sliceId ?? project.sliceId, plane: meta.plane ?? project.plane };
    const n = numberOf(stub);
    if (!n) return null;
    // A stale or conflicting cloud listing must not initiate a bundle read.
    for (const atlas of [meta.atlas, row.state?.atlas]) {
      if (atlas && numberOf({ ...stub, atlas, displayName: row.display_name || stub.displayName }) !== n) return null;
    }
    return stub;
  }

  function masterCandidates(projects) {
    const entries = [];
    for (const project of projects || []) {
      if (!project || project.__deletedElsewhere) continue;
      const candidate = project.__cloudOnly === true ? cloudCandidate(project) : project;
      if (candidate) entries.push(candidate);
    }
    return candidates(entries);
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
  // Sample the native image directly. In integer area units a source pixel is
  // w × h and a destination pixel is width × height, including fractional edges.
  function thumbnail(input, width, height, w, h, stride = 1, component = 0) {
    if (width === w && height === h && stride === 1) return input.slice();
    const result = new Uint8Array(w * h), row = new Float64Array(w);
    for (let y = 0; y < h; y++) {
      row.fill(0);
      const top = y * height, bottom = top + height;
      for (let sy = Math.floor(top / h); sy * h < bottom; sy++) {
        const overlap = Math.min(bottom, (sy + 1) * h) - Math.max(top, sy * h);
        let pos = sy * width * stride + component, left = w;
        for (let x = 0; x < w; x++) {
          let needed = width, sum = 0;
          while (needed >= left) {
            sum += left * input[pos];
            pos += stride;
            needed -= left;
            left = w;
          }
          if (needed) { sum += needed * input[pos]; left -= needed; }
          row[x] += sum * overlap;
        }
      }
      // This is a display copy only. Do not round a nonzero contribution away.
      for (let x = 0; x < w; x++) if (row[x] > 0)
        result[y * w + x] = Math.max(1, Math.round(row[x] / (width * height)));
    }
    return result;
  }
  function overview({ source, frames }, limit) {
    const scale = Math.min(1, limit / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const image = { width, height, frames: {} };
    for (const key of channels) {
      const { values, rgb } = frames[key];
      const frame = image.frames[key] = { width, height,
        values: thumbnail(values, source.width, source.height, width, height) };
      // Sample additional components in place, without full-size planar copies.
      if (!rgb) continue;
      if (rgb.length !== values.length * 3) throw new Error('免染原画像のRGB画素数が不正です。');
      for (const color of channels) {
        if (color === key) continue;
        const offset = 'RGB'.indexOf(color);
        let pos = offset;
        while (pos < rgb.length && rgb[pos] === 0) pos += 3;
        if (pos < rgb.length) {
          frame.other ||= {};
          frame.other[color] = thumbnail(rgb, source.width, source.height, width, height, 3, offset);
        }
      }
    }
    return image;
  }

  // Repeat the same acquisition checks on every native reread.
  async function readOne(record, { read, cancelled, openTemporary, signal }, rgb, keys) {
    let { project, n } = record;
    const parts = g.ImmunoNative.group(project);
    if (held(n) || numberOf(project) !== n || !parts)
      throw new Error('対象切片と原画像を確認できません。');
    if (project.__cloudOnly === true) {
      const id = project.id;
      if (!cloudCandidate(project) || typeof openTemporary !== 'function')
        throw new Error('クラウドの免染原画像を一時取得できません。');
      const opened = await openTemporary(project, signal);
      if (cancelled()) abort();
      const actual = opened?.project, group = g.ImmunoNative.group(actual);
      if (!actual || actual.id !== id || actual.__cloudOnly || numberOf(actual) !== n ||
          !group || !parts.every((part, i) => part.key === group[i].key &&
            part.label === group[i].label && part.filename === group[i].filename) ||
          typeof opened.storage?.getBlob !== 'function')
        throw new Error('取得した切片と免染原画像が一覧と一致しません。再読み込みしてください。');
      project = actual;
      const storage = opened.storage;
      read = blobId => storage.getBlob(blobId);
    }
    const data = keys
      ? await g.ImmunoNative.loadChannels(project, read, cancelled, keys, record)
      : await g.ImmunoNative.load(project, read, cancelled, rgb ? { rgb: true } : undefined);
    if (!data || cancelled()) abort();
    return { data, project };
  }

  // One cached selection, including an in-flight request. A later selection
  // supersedes that request and never inherits its result.
  function nativeAccess(records, cache, options) {
    let closed = false, local;
    function release() {
      closed = true;
      local?.abort();
      cache?.controller?.abort();
      cache = null;
      records.clear();
      options.signal?.removeEventListener('abort', release);
    }
    options.signal?.addEventListener('abort', release, { once: true });
    function recordFor(slice) {
      if (closed || options.cancelled()) { release(); abort(); }
      const record = records.get(slice);
      if (!record || record.n !== slice.n || record.id !== slice.id ||
          numberOf(record.project) !== record.n || record.project.id !== record.id)
        throw new Error('免染3Dの対象切片を確認できません。');
      return record;
    }
    async function native(slice) {
      const record = recordFor(slice);
      if (cache?.slice === slice) return cache.promise;
      cache?.controller?.abort();
      const controller = new AbortController(), signal = controller.signal;
      const cancelled = () => signal.aborted || options.cancelled();
      const promise = readOne(record, { ...options, signal, cancelled }, true).then(({ data }) => {
        if (cancelled()) abort();
        if (!['sha256', 'width', 'height'].every(key => data.source[key] === record[key]))
          throw new Error('免染原画像が変更されています。再読み込みしてください。');
        cache.data = data;
        return data;
      }).catch(error => {
        if (cache?.controller === controller) cache = null;
        if (cancelled()) abort();
        throw error;
      });
      cache = { slice, controller, promise };
      return promise;
    }
    // One transient projection read. A new projection may supersede it without
    // disturbing the selected TIFF, its in-flight request or its analysis.
    async function readLocal(slice, keys, signal) {
      const record = recordFor(slice);
      if (signal?.aborted) abort();
      if (!Array.isArray(keys) || !keys.length || !keys.every(k => channels.includes(k)))
        throw new Error('投影する染色を確認できません。');
      keys = [...new Set(keys)];
      local?.abort();
      const controller = local = new AbortController();
      const cancel = () => controller.abort();
      const cancelled = () => controller.signal.aborted || options.cancelled();
      signal?.addEventListener('abort', cancel, { once:true });
      try {
        // A resolved selection is already verified. Do not await an in-flight
        // selection here: a UI selection change could cancel that request.
        const data = cache?.slice === slice && cache.data
          ? cache.data
          : (await readOne(record, { ...options, signal:controller.signal, cancelled }, false, keys)).data;
        if (cancelled()) abort();
        const { width, height } = record, frames = {};
        for (const k of keys) frames[k] = { width, height, values:data.frames[k].values };
        return { width, height, frames };
      } catch (error) {
        if (cancelled()) abort();
        throw error;
      } finally {
        signal?.removeEventListener('abort', cancel);
        if (local === controller) local = null;
      }
    }
    return { native, readLocal, release };
  }
  async function load(items, { read = id => g.ProjectStorage.getBlob(id), onProgress, cancelled: isCancelled,
    step = 32, openTemporary, signal, tiff = false, preferredN, analyze } = {}) {
    const cancelled = () => signal?.aborted || isCancelled?.();
    const options = { read, cancelled, openTemporary, signal };
    const errors = [...(items.errors || [])], slices = [], byDigest = new Map(), rejected = new Set();
    const seen = new Set(), repeated = new Set();
    const limit = Math.min(1024, Math.floor(Math.sqrt(maxOverviewPixels / Math.max(1, items.length))));
    if (tiff && !limit) throw new Error('免染3Dの対象切片が多すぎます。');
    const records = new Map();
    let budget = maxCells, cache = null;
    if (cancelled?.()) abort();
    for (const { n } of items) {
      if (seen.has(n)) repeated.add(n);
      seen.add(n);
    }
    for (const n of repeated) errors.push({ n, message: '切片番号が重複するため表示できません。' });
    const preferred = seen.has(preferredN) && !held(preferredN) && !repeated.has(preferredN);
    for (const [i, item] of items.entries()) {
      if (cancelled?.()) abort();
      const { n } = item;
      if (!repeated.has(n)) {
        try {
          const keep = tiff && (preferred ? n === preferredN : !cache);
          const { data, project } = await readOne(item, options, tiff);
          const hash = data.source.sha256;
          if (byDigest.has(hash)) {
            // Do not arbitrarily keep the first copy when provenance is ambiguous.
            const first = byDigest.get(hash);
            if (!rejected.has(first)) errors.push({ n: first, message: 'Slice ' + n + ' と免染原画像が重複しています。' });
            rejected.add(first);
            if (cache?.slice.n === first) cache = null;
            errors.push({ n, message: 'Slice ' + first + ' と免染原画像が重複しています。' });
          } else {
            const slice = { ...reduce(data, step, budget), n, id: project.id, name: project.displayName || ('Slice ' + n) };
            if (tiff) {
              slice.overview = overview(data, limit);
              slice.analysis = await analyze?.(data, project);
              if (cancelled()) abort();
              records.set(slice, { n, id: slice.id, project: item.project, ...data.source, hashes:data.hashes.slice() });
              if (keep) cache = { slice, data, promise: Promise.resolve(data) };
            }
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
    const accepted = slices.filter(slice => !rejected.has(slice.n)).sort((a, b) => a.n - b.n);
    const result = { slices: accepted, errors };
    if (tiff) {
      for (const slice of records.keys()) if (rejected.has(slice.n)) records.delete(slice);
      Object.assign(result, nativeAccess(records, cache, options));
    }
    return result;
  }
  g.ImmunoStack = Object.freeze({ candidates, masterCandidates, reduce, count, load });
})(typeof window === 'undefined' ? globalThis : window);
