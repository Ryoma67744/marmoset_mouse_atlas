/* Measurements on one native, unscaled TIFF colour plane. Geometry uses pixel
 * edges in the source image, independent of the viewer's rotation and zoom. */
(function (global) {
  'use strict';

  const MAX_BYTES = 100 * 1024 * 1024, MAX_SIDE = 16384, MAX_PIXELS = 24000000;
  const MAX_POINTS = 1024;
  const badTiff = 'TIFFの形式が不正、または画像データが欠けています。';
  function check(ok, message = badTiff) { if (!ok) throw new Error(message); }
  function dimensions(w, h) {
    check(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 &&
      w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_PIXELS, '免染画像の寸法が不正か、解析上限を超えています。');
  }

  // Read only the main strip directory. Never traverse linked thumbnails or
  // EXIF directories, or pass unchecked dimensions/offset counts to UTIF.
  const tags = new Set([254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 284, 317, 338, 339]);
  function directory(buffer) {
    const v = new DataView(buffer), order = v.getUint16(0), le = order === 0x4949;
    const u16 = i => v.getUint16(i, le), u32 = i => v.getUint32(i, le);
    check((le || order === 0x4d4d) && u16(2) === 42);
    const first = u32(4);
    check(first >= 8 && first + 2 <= v.byteLength);
    const count = u16(first), end = first + 2 + 12 * count + 4;
    check(count <= 512 && end <= v.byteLength);
    const image = {}, regions = [[first, end]];
    for (let p = first + 2; p < end - 4; p += 12) {
      const tag = u16(p);
      check(tag < 322 || tag > 325, 'タイル形式のTIFFには対応していません。');
      if (!tags.has(tag)) continue;
      const type = u16(p + 2), n = u32(p + 4), key = 't' + tag;
      const limit = tag === 273 || tag === 279 ? MAX_SIDE : tag === 258 || tag === 339 ? 4 : 1;
      check(!image[key] && n > 0 && n <= limit && (type === 3 || type === 4));
      const size = type === 3 ? 2 : 4, offset = size * n <= 4 ? p + 8 : u32(p + 8);
      check(offset >= 8 && offset + size * n <= v.byteLength);
      if (size * n > 4) regions.push([offset, offset + size * n]);
      image[key] = Array.from({ length: n }, (_, j) => size === 2 ? u16(offset + j * size) : u32(offset + j * size));
    }
    return { image, regions };
  }

  // UTIF 3.1 reads LZW codes until EOI, ignoring StripByteCounts. Require a
  // complete bounded stream and its exact output length before decoding it.
  function checkLzw(bytes, offset, size, expected, lengths) {
    const stop = (offset + size) * 8;
    let pos = offset * 8, bits = 9, next = 258, oldLength = 0, produced = 0, pool = 1032;
    while (pos + bits - 1 <= stop) {
      const p = pos >>> 3;
      const word = (bytes[p] << 16) | (bytes[p + 1] << 8) | bytes[p + 2];
      const code = (word >>> (24 - (pos & 7) - bits)) & ((1 << bits) - 1);
      // Some microscope encoders write EOI in the preceding code width
      // exactly at a dictionary growth boundary. UTIF would miss that EOI
      // and read the next strip. Record only that final code for repacking.
      if (produced === expected && next + 1 === (1 << (bits - 1)) &&
          stop - pos < bits + 7 && (code >>> 1) === 257) {
        return { byte: p - offset, mask: (code ^ 257) << (24 - (pos & 7) - bits) };
      }
      check(pos + bits <= stop && (pos !== offset * 8 || code === 256));
      pos += bits;
      if (code === 257) { check(produced === expected); return; }
      if (code === 256) {
        check(oldLength || pos === offset * 8 + 9);
        bits = 9; next = 258; oldLength = 0; pool = 1032;
        continue;
      }
      check(code <= next && (oldLength || code < 256));
      const length = code < 256 ? 1 : code === next ? oldLength + 1 : lengths[code];
      produced += length;
      check(produced <= expected);
      if (oldLength) {
        lengths[next++] = oldLength + 1;
        pool += (oldLength + 4) & ~3;
        check(pool <= 2000000); // UTIF 3.1's dictionary byte pool.
        if (next + 1 === (1 << bits)) { bits++; check(bits <= 12); }
      }
      oldLength = length;
    }
    throw new Error(badTiff);
  }

  function decode(buffer, channel, { rgb = false } = {}) {
    const component = ['R', 'G', 'B'].indexOf(channel);
    check(component >= 0, 'R、G、B のいずれかを指定してください。');
    check(buffer && buffer.byteLength >= 8 && buffer.byteLength <= MAX_BYTES, 'TIFFのサイズが不正か100 MiBを超えています。');
    if (ArrayBuffer.isView(buffer)) buffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    check(Object.prototype.toString.call(buffer) === '[object ArrayBuffer]');
    const { image: img, regions } = directory(buffer);
    const width = img.t256?.[0], height = img.t257?.[0];
    dimensions(width, height);
    const samples = img.t277?.[0], compression = img.t259?.[0] ?? 1;
    check((samples === 3 || samples === 4) && img.t262?.[0] === 2 &&
      img.t258?.length === samples && img.t258.every(b => b === 8) &&
      (!img.t339 || img.t339.every(f => f === 1)) &&
      (samples === 3 ? !img.t338 : [1, 2].includes(img.t338?.[0])),
      '符号なし8ビットのRGBまたはRGBAのTIFFを選んでください。');
    check(!(img.t254?.[0] & 5) && (img.t274?.[0] ?? 1) === 1 &&
      (img.t284?.[0] ?? 1) === 1 && (img.t266?.[0] ?? 1) === 1,
      '左上原点で色成分が連続した原寸TIFFを選んでください。');
    check([1, 5].includes(compression) && [1, 2].includes(img.t317?.[0] ?? 1),
      '無圧縮またはLZWのTIFFを選んでください。');
    const rows = Math.min(height, img.t278?.[0] ?? height), strips = Math.ceil(height / rows);
    check(rows > 0 && img.t273?.length === strips && img.t279?.length === strips);
    img.t278 = [rows];
    const bytes = new Uint8Array(buffer), lengths = new Uint16Array(4096);
    let total = 0;
    const repairs = [];
    for (let s = 0; s < strips; s++) {
      const start = img.t273[s], size = img.t279[s];
      const expected = width * samples * Math.min(rows, height - s * rows);
      total += size;
      check(start >= 8 && size && start + size <= bytes.length && total <= bytes.length);
      regions.push([start, start + size]);
      if (compression === 1) check(size === expected);
      else {
        check(size !== width * height * samples); // UTIF would copy it as uncompressed.
        repairs[s] = checkLzw(bytes, start, size, expected, lengths);
      }
    }
    regions.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < regions.length; i++) check(regions[i - 1][1] <= regions[i][0]);
    check(global.UTIF && typeof global.UTIF.decodeImage === 'function', 'TIFFの読み込み機能が利用できません。');
    if (repairs.some(Boolean)) {
      // Leave the source unchanged. One padding byte per strip allows the
      // wider EOI even when the original ended exactly on a byte boundary.
      const copy = new Uint8Array(2 + total + strips);
      copy.set(bytes.subarray(0, 2));
      let dest = 2;
      for (let s = 0; s < strips; s++) {
        const start = img.t273[s], size = img.t279[s], fix = repairs[s];
        copy.set(bytes.subarray(start, start + size), dest);
        img.t273[s] = dest;
        if (fix) {
          const p = dest + fix.byte;
          copy[p] ^= fix.mask >>> 16; copy[p + 1] ^= fix.mask >>> 8; copy[p + 2] ^= fix.mask;
        }
        dest += size + 1;
      }
      buffer = copy.buffer;
    }
    global.UTIF.decodeImage(buffer, img);
    check(img.width === width && img.height === height && img.data?.length === width * height * samples);
    // Use native bytes: no colour rendering, alpha blending or gamma adjustment.
    const values = new Uint8Array(width * height);
    for (let i = 0, j = component; i < values.length; i++, j += samples) values[i] = img.data[j];
    // Keep RGB for true-colour views independently of the measured stain component.
    const frame = { width, height, values };
    if (rgb && samples === 3) frame.rgb = img.data;
    if (rgb && samples === 4) {
      frame.rgb = new Uint8Array(values.length * 3);
      for (let j = 0, k = 0; j < img.data.length; j += 4) {
        frame.rgb[k++] = img.data[j]; frame.rgb[k++] = img.data[j+1]; frame.rgb[k++] = img.data[j+2];
      }
    }
    return frame;
  }

  function cross(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }
  function intersects(a, b, c, d) {
    for (let k = 0; k < 2; k++) {
      if (Math.max(a[k], b[k]) < Math.min(c[k], d[k]) ||
          Math.max(c[k], d[k]) < Math.min(a[k], b[k])) return false;
    }
    return cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0;
  }
  function validatePolygon(points, width, height) {
    dimensions(width, height);
    check(Array.isArray(points) && points.length >= 3 && points.length <= MAX_POINTS,
      '領域は3～1024点で囲んでください。');
    for (const p of points) {
      check(Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) &&
        p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= height, '領域の頂点が画像の範囲外です。');
    }
    const n = points.length;
    let twiceArea = 0;
    for (let i = 0; i < n; i++) {
      const a = points[i], b = points[(i + 1) % n], c = points[(i + 2) % n];
      check(a[0] !== b[0] || a[1] !== b[1], '重複する頂点を取り除いてください。');
      check(cross(a, b, c) !== 0 || (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) > 0,
        '折り返して重なる辺を修正してください。');
      twiceArea += cross(points[0], a, b);
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;
        check(!intersects(a, b, points[j], points[(j + 1) % n]), '領域の辺が交差または接触しています。');
      }
    }
    check(Math.abs(twiceArea) > 0, '面積のある領域を指定してください。');
    return true;
  }

  // Half-open scanlines: include left/top pixel centres, exclude right/bottom.
  function stats(frame, points, { quartiles = false } = {}) {
    const { width, height, values } = frame || {};
    validatePolygon(points, width, height);
    check(ArrayBuffer.isView(values) && Object.prototype.toString.call(values) === '[object Uint8Array]' &&
      values.length === width * height, '免染画像の画素数または形式が不正です。');
    const hist = new Uint32Array(256), xs = [];
    const edges = [];
    let first = height, end = 0, count = 0;
    for (let i = 0; i < points.length; i++) {
      let a = points[i], b = points[(i + 1) % points.length];
      if (a[1] === b[1]) continue;
      if (a[1] > b[1]) [a, b] = [b, a];
      const lo = Math.ceil(a[1] - 0.5), hi = Math.ceil(b[1] - 0.5);
      first = Math.min(first, lo); end = Math.max(end, hi);
      edges.push({ a, b, lo, hi });
    }
    for (let y = first; y < end; y++) {
      xs.length = 0;
      for (const { a, b, lo, hi } of edges) {
        if (y >= lo && y < hi) xs.push(a[0] + ((y + 0.5 - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k < xs.length; k += 2) {
        const left = Math.ceil(xs[k] - 0.5), right = Math.ceil(xs[k + 1] - 0.5);
        count += right - left;
        for (let p = y * width + left, stop = y * width + right; p < stop; p++) hist[values[p]]++;
      }
    }
    if (!count) return { count, mean: null, median: null, min: null, max: null, sd: null, at255: 0,
      ...(quartiles ? { q1: null, q3: null } : {}) };
    function at(rank) {
      for (let i = 0; i < hist.length; i++) { rank -= hist[i]; if (rank < 0) return i; }
    }
    const mean = hist.reduce((sum, n, i) => sum + n * i, 0) / count;
    const sd = Math.sqrt(hist.reduce((sum, n, i) => sum + n * (i - mean) ** 2, 0) / count);
    // Inclusive linear interpolation, equivalent to Excel QUARTILE.INC.
    function quantile(p) {
      const rank = (count - 1) * p, lo = Math.floor(rank), a = at(lo);
      return a + (rank - lo) * (at(Math.ceil(rank)) - a);
    }
    return { count, mean, median: quantile(0.5), min: at(0), max: at(count - 1), sd, at255: hist[255],
      ...(quartiles ? { q1: quantile(0.25), q3: quantile(0.75) } : {}) };
  }

  global.ImmunoQuant = Object.freeze({ decode, validatePolygon, stats });
})(window);
