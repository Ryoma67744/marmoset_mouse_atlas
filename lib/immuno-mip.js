/* Local maximum projection of measured sections. Accumulate one acquisition at
 * a time. The projection never retains a TIFF or reads block means. */
(function (g) {
  'use strict';

  const stains = {
    G: { k: 34, p: 9, color: [45, 252, 140], pale: [202, 255, 196] },
    R: { k: 40, p: 5, color: [255, 72, 63], pale: [255, 212, 147] },
    B: { k: 105, p: 4, color: [70, 124, 255], pale: [171, 223, 255] }
  };
  function curve(v, k, p) {
    const power = (v / k) ** p;
    return power / (1 + power) * (1 + (k / 255) ** p);
  }

  // Straight (not premultiplied) RGB. The overview applies global opacity once.
  // These transfer functions are display presets, independent of the raw maximum.
  function lut(channel, enhance = true) {
    const { k, p, color, pale } = stains[channel];
    const table = new Uint8ClampedArray(256 * 4);
    for (let v = 1; v < 256; v++) {
      const t = enhance ? curve(v, k, p) : v / 255;
      for (let c = 0; c < 3; c++) {
        table[v * 4 + c] = enhance ? color[c] + (pale[c] - color[c]) * t ** 3.6
          : ('RGB'[c] === channel ? 255 : 0);
      }
      table[v * 4 + 3] = Math.max(1, t * 255);
    }
    return table;
  }

  // Invert the renderer's corner-based affine transform at each screen pixel
  // center, first to the box, then from the common XY coordinates to the TIFF.
  function inverse(m) {
    const det = m.a * m.d - m.b * m.c;
    return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det };
  }
  function nativeMap(slice, pose) {
    const geometry = g.ImmunoRenderer.geometry;
    const base = geometry.transform(slice, pose, geometry.basis(0, 0), 0);
    return { ...inverse(base), x: base.x, y: base.y };
  }
  function prepare(m, slice, pose, box, width, height) {
    const inv = inverse(m), native = nativeMap(slice, pose);
    const ax = m.a * box.w, bx = m.b * box.w, cy = m.c * box.h, dy = m.d * box.h;
    const x0 = Math.max(0, Math.floor(m.x + Math.min(0, ax) + Math.min(0, cy)));
    const x1 = Math.min(width, Math.ceil(m.x + Math.max(0, ax) + Math.max(0, cy)));
    const y0 = Math.max(0, Math.floor(m.y + Math.min(0, bx) + Math.min(0, dy)));
    const y1 = Math.min(height, Math.ceil(m.y + Math.max(0, bx) + Math.max(0, dy)));
    const full = { x: 0, y: 0, w: slice.width, h: slice.height };
    function index(x, y, region = full, sx = 1, sy = 1) {
      const dx = x + 0.5 - m.x, dy = y + 0.5 - m.y;
      const u = inv.a * dx + inv.c * dy, v = inv.b * dx + inv.d * dy;
      if (u < 0 || u >= box.w || v < 0 || v >= box.h) return -1;
      const px = u + box.x - native.x, py = v + box.y - native.y;
      const i = Math.floor((native.a * px + native.c * py) * sx) - region.x;
      const j = Math.floor((native.b * px + native.d * py) * sy) - region.y;
      return i >= 0 && i < region.w && j >= 0 && j < region.h ? j * region.w + i : -1;
    }
    return { x0, y0, x1, y1, index };
  }

  // Clip the transformed box to the actual image before enclosing it in a
  // native-pixel rectangle. A rotated corner can miss the TIFF entirely.
  function clip(points, axis, edge, side) {
    const inside = [];
    let prev = points.at(-1);
    for (const next of points) {
      const a = (prev[axis] - edge) * side, b = (next[axis] - edge) * side;
      if ((a < 0) !== (b < 0)) {
        const t = a / (a - b);
        inside.push(prev.map((v, j) => j === axis ? edge : v + t * (next[j] - v)));
      }
      if (b >= 0) inside.push(next);
      prev = next;
    }
    return inside;
  }
  function crop(slice, pose, box, source, keys) {
    const { width, height } = slice;
    const native = nativeMap(slice, pose);
    let points = [[0, 0], [box.w, 0], [box.w, box.h], [0, box.h]].map(([u, v]) => {
      const x = u + box.x - native.x, y = v + box.y - native.y;
      return [native.a * x + native.c * y, native.b * x + native.d * y];
    });
    points = clip(clip(points, 0, 0, 1), 0, width, -1);
    points = clip(clip(points, 1, 0, 1), 1, height, -1);
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const x = points.length ? Math.floor(Math.min(...xs)) : 0;
    const y = points.length ? Math.floor(Math.min(...ys)) : 0;
    // In a rotated TIFF an included left/top edge can be the upper bound.
    // If it lands exactly on an integer, floor() samples that pixel too.
    const upper = (coords, limit, reversed) => {
      const max = Math.max(...coords);
      return Math.min(limit, reversed ? Math.floor(max) + 1 : Math.ceil(max));
    };
    let w = upper(xs, width, native.a < 0 || native.c < 0) - x;
    let h = upper(ys, height, native.b < 0 || native.d < 0) - y;
    if (w <= 0 || h <= 0) w = h = 0;
    const frames = {}, size = source?.source ?? source;
    for (const key of keys) {
      const data = source?.frames?.[key]?.values;
      if (size?.width !== width || size.height !== height || data?.length !== width * height ||
          data.BYTES_PER_ELEMENT !== 1) throw new Error('Slice ' + slice.n + ' の原寸画素が揃っていません。');
      // A subarray alone would keep the full acquisition alive.
      const values = new Uint8Array(w * h);
      for (let row = 0; row < h; row++) {
        const start = (y + row) * width + x;
        values.set(data.subarray(start, start + w), row * w);
      }
      frames[key] = { values };
    }
    return { width, height, crop: { x, y, w, h }, frames };
  }

  function create(slices, options, width, height) {
    const { center, radius, channel, poses, spacing = 180, yaw = 0, pitch = 0,
      zoom = 1, panX = 0, panY = 0 } = options;
    const box = { ...options.box };
    if (!['G', 'R', 'B'].includes(channel) ||
        ![width, height].every(v => Number.isSafeInteger(v) && v > 0) ||
        ![box.x, box.y, box.w, box.h, yaw, pitch, zoom, panX, panY, spacing].every(Number.isFinite) ||
        box.w <= 0 || box.h <= 0 || zoom <= 0 || spacing <= 0 ||
        !Number.isSafeInteger(center) || !Number.isSafeInteger(radius) || radius < 0)
      throw new Error('局所MIPの表示条件を確認してください。');
    const all = slices.filter(s => Number.isSafeInteger(s.n) && s.n !== 26 && s.n !== 27).sort((a, b) => a.n - b.n);
    const list = all.filter(s => Math.abs(s.n - center) <= radius);
    if (!list.some(s => s.n === center) || new Set(list.map(s => s.n)).size !== list.length)
      throw new Error('局所MIPの対象切片を確認してください。');

    const geometry = g.ImmunoRenderer.geometry, axis = geometry.basis(yaw, pitch);
    if (Math.abs(axis.depth) < 1e-10) throw new Error('切片が真横を向いています。視点を変えてください。');
    const mid = (all[0].n + all.at(-1).n) / 2;
    const rect = { width: box.w, height: box.h };
    const origin = { dx: box.x + box.w / 2, dy: box.y + box.h / 2 };
    const planes = list.map(s => ({ slice: rect, m: geometry.transform(rect, origin, axis, (s.n - mid) * spacing) }));
    geometry.frame(planes, width, height, zoom, panX, panY, Math.min(width, height) * 0.055);
    const maps = list.map((slice, i) => prepare(planes[i].m, slice, poses?.[slice.n], box, width, height));

    // One bit per section preserves every tie, including a measured zero.
    // All bits clear denotes no intersection. Reuse the exact inverse on click.
    const maximum = new Uint8Array(width * height);
    const nuclear = options.gray && channel !== 'B' ? new Uint8Array(maximum.length) : null;
    const winners = Array.from({ length: Math.ceil(list.length / 8) }, () => new Uint8Array(maximum.length));
    const seen = new Set();
    let preview = false;
    function add(slice, source) {
      const id = list.indexOf(slice);
      if (id < 0 || seen.has(id)) throw new Error('局所MIPの切片番号を確認してください。');
      const { width: w, height: h } = source?.source ?? source ?? {};
      const values = source?.frames?.[channel]?.values, blue = source?.frames?.B?.values;
      const region = source?.crop, native = w === slice.width && h === slice.height;
      const area = region ? region.w * region.h : w * h;
      const valid = data => data?.length === area && data.BYTES_PER_ELEMENT === 1;
      if (![w, h].every(v => Number.isSafeInteger(v) && v > 0) || !valid(values) || (nuclear && !valid(blue)) ||
          (region && (!native || ![region.x, region.y, region.w, region.h].every(v => Number.isInteger(v) && v >= 0) ||
            region.x + region.w > w || region.y + region.h > h)))
        throw new Error('Slice ' + slice.n + ' の免染画素が揃っていません。');
      seen.add(id);
      if (!native) preview = true;
      if (!area) return;
      const { x0, x1, y0, y1, index } = maps[id];
      const rect = region || { x: 0, y: 0, w, h };
      const sx = w / slice.width, sy = h / slice.height;
      const bits = winners[id >> 3], mask = 1 << (id & 7);
      for (let y = y0; y < y1; y++) {
        for (let x = x0, i = y * width + x; x < x1; x++, i++) {
          const pos = index(x, y, rect, sx, sy);
          if (pos < 0) continue;
          if (nuclear && blue[pos] > nuclear[i]) nuclear[i] = blue[pos];
          const value = values[pos];
          if (value < maximum[i]) continue;
          if (value > maximum[i]) {
            maximum[i] = value;
            for (let j = 0; j < winners.length; j++) winners[j][i] = 0;
          }
          bits[i] |= mask;
        }
      }
    }
    function hit(x, y) {
      if (preview || seen.size !== list.length || !Number.isInteger(x) || !Number.isInteger(y) ||
          x < 0 || x >= width || y < 0 || y >= height) return null;
      const i = y * width + x, hits = [];
      for (let id = 0; id < list.length; id++) {
        if (!(winners[id >> 3][i] & (1 << (id & 7)))) continue;
        const s = list[id], pos = maps[id].index(x, y);
        hits.push({ n: s.n, x: pos % s.width, y: Math.floor(pos / s.width) });
      }
      return hits.length ? { value: maximum[i], hits } : null;
    }
    function paint(ctx, enhance = true) {
      const image = ctx.createImageData(width, height), pixels = image.data;
      const color = lut(channel, enhance);
      const gray = nuclear && Float32Array.from({ length: 256 }, (_, v) => 0.43 * curve(v, 65, 2.1));
      for (let i = 0; i < maximum.length; i++) {
        const k = 4 * maximum[i], t = color[k + 3] / 255, rest = 1 - t;
        const bg = nuclear ? rest * gray[nuclear[i]] : 0;
        pixels[4 * i] = 6 * rest + t * color[k] + bg * 213;
        pixels[4 * i + 1] = 13 * rest + t * color[k + 1] + bg * 218;
        pixels[4 * i + 2] = 23 * rest + t * color[k + 2] + bg * 227;
        pixels[4 * i + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
    }
    return { list, add, hit, paint };
  }
  g.ImmunoMIP = Object.freeze({ create, crop, lut });
})(typeof window === 'undefined' ? globalThis : window);
