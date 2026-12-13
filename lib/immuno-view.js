// IF display settings are kept outside the project. An exported configuration applies
// to one exact list of native sources only, irrespective of cloud / local blob IDs.
(function (g) {
  'use strict';
  const colors = ['G', 'R', 'B'];
  const contrast = Object.freeze({ G: 36, R: 40, B: 72 });
  const initial = () => ({
    mode: 'overview', single: false, opacity: 0.68, spacing: 180,
    channels: {
      G: { enabled: true, high: 255, opacity: 1 },
      R: { enabled: false, high: 255, opacity: 1 },
      B: { enabled: false, high: 255, opacity: 1 }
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
  const rad = Math.PI / 180;
  function localCenter(slices, n) {
    const slice = slices.find(s => s.n === n);
    check(slice && Number.isSafeInteger(n) && n > 0 && n !== 26 && n !== 27,
      '局所表示の中心切片を確認できません。');
    return slice;
  }
  function initialLocal(slices, center) {
    const s = localCenter(slices, center);
    const scale = Math.min(1, s.width / 3200, s.height / 1900);
    return {
      channel: 'R', gray: true, enhance: true, center, radius: 2,
      box: { x: -1460 * scale, y: -680 * scale, w: 2920 * scale, h: 1500 * scale },
      camera: { yaw: 46 * rad, pitch: -15 * rad, zoom: 1, panX: 0, panY: 0 },
      right: { zoom: 1, panX: 0, panY: 0 }
    };
  }
  // View coordinates may extend beyond a single TIFF after rotation or panning.
  // Store the observation box in common XY, independently of native analysis ROIs.
  function localSettings(slices, local) {
    check(local?.box && local.camera && local.right && colors.includes(local.channel));
    localCenter(slices, local.center);
    check(Number.isInteger(local.radius));
    const { box, camera, right } = local;
    const offset = v => scalar(v, -1e6, 1e6);
    const viewport = v => ({ zoom: scalar(v.zoom, 0.2, 32), panX: offset(v.panX), panY: offset(v.panY) });
    const yaw = scalar(camera.yaw, -2 * Math.PI - 0.01, 2 * Math.PI + 0.01);
    const pitch = scalar(camera.pitch, -85 * rad, 85 * rad);
    // An edge-on section has no area and cannot be inverted for a local MIP.
    check(Math.abs(Math.cos(yaw) * Math.cos(pitch)) >= 1e-10);
    return {
      channel: local.channel, gray: flag(local.gray), enhance: flag(local.enhance),
      center: local.center, radius: scalar(local.radius, 0, 34),
      box: { x: offset(box.x), y: offset(box.y), w: scalar(box.w, 1e-4, 1e6), h: scalar(box.h, 1e-4, 1e6) },
      camera: { yaw, pitch, ...viewport(camera) },
      right: viewport(right)
    };
  }
  function channelSettings(channels, version) {
    const result = {};
    for (const key of colors) {
      const c = channels?.[key];
      check(c && Number.isInteger(c.high));
      // Validate legacy files, but never apply or re-export either low-signal cutoff.
      if (version === 1) {
        check(Number.isInteger(c.low) && c.low >= 0 && c.low < c.high);
        check(Number.isInteger(c.threshold) && c.threshold >= 0 && c.threshold <= 255);
      }
      result[key] = { enabled: flag(c.enabled), high: scalar(c.high, 1, 255),
        opacity: version >= 3 ? scalar(c.opacity, 0, 1) : 1 };
    }
    check(colors.some(key => result[key].enabled));
    return result;
  }
  function pack(slices, view) {
    // A saved overview keeps its last observation window without starting a
    // projection on restore. A saved split view still opens as a v4 file.
    const version = view.mode === 'overview' ? 5 : view.mode === 'local' ? 4 : 3;
    return {
      format: 'atlas-if-view', version, series: 'mouse_tissue_1set',
      mode: view.mode, opacity: view.opacity, spacing: view.spacing, channels: channelSettings(view.channels, version),
      ...(version >= 4 ? { local: localSettings(slices, view.local) } : {}),
      single: view.single, selectedN: view.selectedN,
      sections: slices.map(s => ({
        n: s.n, sha256: s.source.sha256, width: s.width, height: s.height, step: s.step,
        visible: !view.hidden.has(s.n), dx: view.poses[s.n].dx, dy: view.poses[s.n].dy, angle: view.poses[s.n].angle
      }))
    };
  }
  function restore(slices, record) {
    const mismatch = '切片一覧、原画像または集計単位が異なります。元の表示を保持しました。';
    check(record?.format === 'atlas-if-view' && [1, 2, 3, 4, 5].includes(record.version) && record.series === 'mouse_tissue_1set');
    check(Array.isArray(record.sections) && record.sections.length === slices.length && slices.length > 0, mismatch);
    const modes = record.version === 5 ? ['overview'] : record.version === 4 ? ['local'] : ['planes', 'points'];
    check(modes.includes(record.mode));
    const view = { mode: record.mode, opacity: scalar(record.opacity, 0, 1), spacing: scalar(record.spacing, 32, 600),
      single: record.version >= 3 ? flag(record.single) : false,
      selectedN: record.selectedN, channels: channelSettings(record.channels, record.version), poses: {}, hidden: new Set() };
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
    if (view.single) check(view.hidden.size === slices.length - 1 && !view.hidden.has(view.selectedN));
    if (record.version >= 4) view.local = localSettings(slices, record.local);
    return view;
  }
  // 3D drawings are independent of saved project ROIs. Never replace a saved ROI.
  function packRois(s) {
    const rois = g.ImmunoStatistics.rois(s).filter(r => s.draftRoiIds.has(r.id));
    return { format: 'atlas-if3d-rois', version: 1, n: s.n, sha256: s.source.sha256, rois };
  }
  function restoreRois(s, record) {
    check(!s.analysis.error, s.analysis.error);
    check(record?.format === 'atlas-if3d-rois' && record.version === 1 && record.n === s.n &&
      ![26,27].includes(s.n) && s.native && record.sha256 === s.source.sha256,
      '切片番号または免染の原画像が異なります。');
    check(Array.isArray(record.rois) && record.rois.length > 0 && record.rois.length <= 256,
      '免染ROIは1〜256件のファイルを選択してください。');
    const original = g.ImmunoStatistics.rois(s).filter(r => !s.draftRoiIds.has(r.id));
    const names = new Set(original.map(r => r.name.trim()));
    const incoming = record.rois.map(r => {
      check(typeof r?.id === 'string' && /^if3d-[0-9a-f-]{36}$/.test(r.id) && typeof r.name === 'string' && r.name.trim() &&
        r.name.length <= 100 && !names.has(r.name.trim()), '免染ROIのIDまたは名前を確認してください。');
      names.add(r.name.trim());
      return { id:r.id, name:r.name.trim(), points:r.points, source:r.source };
    });
    // Validate all sources and polygons and recalculate from the native data before assigning.
    g.ImmunoStatistics.setRois(s, s.native, [...original, ...incoming]);
    s.draftRoiIds = new Set(incoming.map(r => r.id));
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
  g.ImmunoView = Object.freeze({ initial, initialLocal, contrast, pack, restore, packRois, restoreRois, blockCSV });
})(typeof window === 'undefined' ? globalThis : window);
