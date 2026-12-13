/* Conservative, display-only IF pose suggestions in native pixel units.
 * No transform is applied to measurements, sources, or other modalities. */
(function (g) {
  'use strict';
  const unchanged = reason => ({ dx: 0, dy: 0, angle: 0, ok: false, reason });
  const radians = Math.PI / 180;
  function tissue(w, h, B) {
    const count = w * h;
    const sorted = Float32Array.from(B).sort();
    const floor = sorted[Math.floor(count * 0.05)], level = sorted[Math.floor(count * 0.65)];
    const threshold = floor + Math.max(2, Math.min(5, 0.18 * (level - floor)));
    // A majority filter and the largest contiguous region suppress bright
    // dust, torn fragments and the edges of adjacent sections.
    const mask = new Uint8Array(count);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let hits = 0;
      for (let j = i - w; j <= i + w; j += w)
        hits += (B[j - 1] > threshold) + (B[j] > threshold) + (B[j + 1] > threshold);
      if (hits >= 5) mask[i] = 1;
    }
    const links = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
    let largest = [], other = 0;
    for (let seed = 0; seed < count; seed++) if (mask[seed]) {
      const queue = [seed];
      mask[seed] = 0;
      for (let k = 0; k < queue.length; k++) for (const delta of links) {
        const neighbor = queue[k] + delta;
        if (mask[neighbor]) { queue.push(neighbor); mask[neighbor] = 0; }
      }
      if (queue.length > largest.length) { other = largest.length; largest = queue; }
      else other = Math.max(other, queue.length);
    }
    if (largest.length < count * 0.1 || other > largest.length * 0.4) return null;
    const intensity = new Float32Array(count);
    const scale = Math.max(1, sorted[Math.floor(count * 0.95)] - floor);
    for (const i of largest) intensity[i] = 0.5 + 0.5 * Math.max(0, Math.min(1, (B[i] - floor) / scale));
    return { intensity, largest };
  }

  function center(ids, w, cos, sin) {
    // Use trimmed extents, not the brightest part of a section.
    const axis = Float64Array.from(ids, i => (i % w) * cos + Math.floor(i / w) * sin).sort();
    const k = Math.floor(axis.length * 0.01);
    return (axis[k] + axis[axis.length - k - 1]) / 2;
  }
  function tilt(intensity, largest, w, h, cx, cy) {
    // Estimate tilt by agreement across a hypothetical midline. Only
    // coordinates are compared; the actual images are never mirrored.
    const stride = Math.ceil(largest.length / 1600);
    const samples = largest.filter((_, j) => !(j % stride));
    const n = samples.length;
    const xs = new Float32Array(n), ys = new Float32Array(n), weights = new Float32Array(n);
    let denom = 0;
    for (let j = 0; j < n; j++) {
      const i = samples[j];
      xs[j] = i % w;
      ys[j] = Math.floor(i / w);
      weights[j] = intensity[i];
      denom += weights[j];
    }
    const scores = [], us = new Float32Array(n), vs = new Float32Array(n);
    for (let theta = -26; theta <= 26; theta += 2) {
      const c = Math.cos(theta * radians), s = Math.sin(theta * radians);
      for (let j = 0; j < n; j++) {
        const twice = 2 * ((xs[j] - cx) * c - (ys[j] - cy) * s);
        us[j] = xs[j] - twice * c;
        vs[j] = ys[j] + twice * s;
      }
      const slack = Math.min(8, Math.ceil(w * 0.065));
      let best = 0;
      for (let offset = -slack; offset <= slack; offset += 1) {
        const ox = 2 * offset * c, oy = -2 * offset * s;
        let sum = 0;
        for (let j = 0; j < n; j++) {
          const u = Math.round(us[j] + ox), v = Math.round(vs[j] + oy);
          if (u >= 0 && u < w && v >= 0 && v < h)
            sum += Math.max(0, weights[j] - Math.abs(weights[j] - intensity[v * w + u]));
        }
        best = Math.max(best, sum);
      }
      scores.push({ theta, score: best / denom });
    }
    // Require substantial improvement over the unrotated section and
    // distinct alternatives. These are visual heuristics, not calibrated
    // estimates of anatomical alignment. Avoid the edge of the search.
    const original = scores.find(v => v.theta === 0).score;
    scores.sort((a, b) => b.score - a.score);
    const best = scores[0];
    const second = scores.find(v => Math.abs(v.theta - best.theta) >= 8);
    return best.score >= 0.75 && Math.abs(best.theta) < 26 && Math.abs(best.theta) >= 8 &&
      best.score - original >= 0.06 && best.score - second.score >= 0.025 ? best.theta : 0;
  }

  function estimate(slice) {
    if ([26, 27].includes(Number(slice?.n))) return unchanged('保留中の切片です。');
    const { width, height, w, h, step, values } = slice || {};
    if (![width, height, w, h, step].every(x => Number.isSafeInteger(x) && x > 0) ||
        w !== Math.ceil(width / step) || h !== Math.ceil(height / step) ||
        w < 12 || h < 12 || w * h > 262144 || (!Array.isArray(values?.B) && !ArrayBuffer.isView(values?.B)) ||
        values.B.length !== w * h ||
        !values.B.every(v => Number.isFinite(v) && v >= 0 && v <= 255))
      return unchanged('原寸またはHoechstの格子を確認してください。');
    const region = tissue(w, h, values.B);
    if (!region) return unchanged('組織の範囲が不明瞭です。');
    const { intensity, largest } = region;
    const cx = center(largest, w, 1, 0), cy = center(largest, w, 0, 1);
    const angle = tilt(intensity, largest, w, h, cx, cy);
    const c = Math.cos(angle * radians), s = Math.sin(angle * radians);
    const x = width / 2 - step / 2, y = height / 2 - step / 2;
    // Clockwise about the native image center, followed by translation.
    const dx = Math.round(x * c - y * s - (angle ? center(largest, w, c, -s) : cx) * step) || 0;
    const dy = Math.round(x * s + y * c - (angle ? center(largest, w, s, c) : cy) * step) || 0;
    return { dx, dy, angle, ok: true, reason: angle ? 'Hoechstで中央・傾きを推定' : 'Hoechstで中央のみ推定' };
  }
  g.ImmunoPose = Object.freeze({ estimate });
})(typeof window === 'undefined' ? globalThis : window);
