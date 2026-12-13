// IF display settings are kept outside the project. An exported configuration applies
// to one exact list of native sources only, irrespective of cloud / local blob IDs.
(function (g) {
  'use strict';
  const colors = ['G', 'R', 'B'];
  const initial = () => ({
    mode: 'planes', opacity: 0.68, spacing: 180,
    channels: {
      G: { enabled: true, low: 12, high: 36, threshold: 18 },
      R: { enabled: false, low: 0, high: 40, threshold: 8 },
      B: { enabled: false, low: 0, high: 72, threshold: 14 }
    }
  });
  function check(condition, error = '免染3D設定の形式または値が不正です。') {
    if (!condition) throw new Error(error);
  }
  function scalar(value, min, max) {
    check(Number.isFinite(value) && value >= min && value <= max);
    return value;
  }
  function flag(value) { check(typeof value === 'boolean'); return value; }
  function pack(slices, view) {
    return {
      format: 'atlas-if-view', version: 1, series: 'mouse_tissue_1set',
      mode: view.mode, opacity: view.opacity, spacing: view.spacing, channels: structuredClone(view.channels),
      selectedN: view.selectedN,
      sections: slices.map(s => ({
        n: s.n, sha256: s.source.sha256, width: s.width, height: s.height, step: s.step,
        visible: !view.hidden.has(s.n), dx: view.poses[s.n].dx, dy: view.poses[s.n].dy, angle: view.poses[s.n].angle
      }))
    };
  }
  function restore(slices, record) {
    const mismatch = '切片一覧、原画像または集計単位が異なります。元の表示を保持しました。';
    check(record?.format === 'atlas-if-view' && record.version === 1 && record.series === 'mouse_tissue_1set');
    check(Array.isArray(record.sections) && record.sections.length === slices.length && slices.length > 0, mismatch);
    check(['planes', 'points'].includes(record.mode));
    const view = { mode: record.mode, opacity: scalar(record.opacity, 0, 1), spacing: scalar(record.spacing, 32, 600),
      selectedN: record.selectedN, channels: {}, poses: {}, hidden: new Set() };
    for (const k of colors) {
      const c = record.channels?.[k];
      check(c && c.low < c.high);
      view.channels[k] = { enabled: flag(c.enabled), low: scalar(c.low, 0, 254), high: scalar(c.high, 1, 255),
        threshold: scalar(c.threshold, 0, 255) };
      check([c.low, c.high, c.threshold].every(Number.isInteger));
    }
    check(colors.some(k => view.channels[k].enabled));
    check(slices.some(s => s.n === record.selectedN));
    const seen = new Set();
    slices.forEach((s, i) => {
      const row = record.sections[i];
      check(row && row.n === s.n && ![26,27].includes(s.n) && !seen.has(s.n) &&
        /^[0-9a-f]{64}$/.test(row.sha256) && row.sha256 === s.source.sha256 &&
        row.width === s.width && row.height === s.height && row.step === s.step, mismatch);
      seen.add(s.n);
      view.poses[s.n] = { dx: scalar(row.dx, -s.width, s.width), dy: scalar(row.dy, -s.height, s.height),
        angle: scalar(row.angle, -180, 180) };
      if (!flag(row.visible)) view.hidden.add(s.n);
    });
    check(view.hidden.size < slices.length);
    return view;
  }
  function blockCSV(s) {
    const lines = ['slice,source_sha256,x0,y0,x1_exclusive,y1_exclusive,n_native,TH,TPH2,Hoechst'];
    for (let i = 0; i < s.w * s.h; i++) {
      const x = i % s.w * s.step, y = Math.floor(i / s.w) * s.step;
      lines.push([s.n, s.source.sha256, x, y, Math.min(s.width, x + s.step), Math.min(s.height, y + s.step),
        g.ImmunoStack.count(s, i), ...colors.map(k => s.values[k][i])].join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }
  g.ImmunoView = Object.freeze({ initial, pack, restore, blockCSV });
})(typeof window === 'undefined' ? globalThis : window);
