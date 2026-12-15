/* Shared raster presentation for section stacks. Values are never modified. */
(function (global) {
  'use strict';
  // The two M+2 acquisitions are distinct measurement channels. A series
  // name, a filename or a nominal mass difference cannot identify a label.
  const set3Labels = Object.freeze({ DA: 'DA', DAplus2: '[18]O-DA', '5-HT': '5HT', HTplus2: '[18]O-5HT' });
  // Clockwise display rotations relative to the legacy viewer. Shared by all four channels.
  // A reset restores these defaults only for this series. A saved manual rotation takes precedence.
  const originalRotation = Object.freeze({
    3: -90, 5: -90, 7: 0, 9: 0, 11: 0, 12: 180, 14: -176, 16: 0,
    18: -6, 20: -3, 22: 3, 24: 0, 26: -10, 28: -4, 30: -4, 32: 180,
    34: 173, 36: 180, 38: 174, 40: 170, 42: 180, 44: 180, 46: 176, 48: 0,
    50: 0, 52: 0, 54: 0, 56: 180, 58: 180, 60: 180, 62: 180, 64: 180,
    66: 180, 68: 85, 70: 90, 72: -90, 74: -90, 76: 174, 78: 180, 79: 177
  });
  const set3Rotation = Object.freeze(Object.fromEntries(Object.entries(originalRotation)
    .map(([n, degrees]) => [n, ((degrees - 90 + 539) % 360) - 179])));
  // Resolve v2.66.4 defaults on read. Do not write back while browsing.
  // Explicit rotations in the new frame win even if they equal the old default.
  function displayRotation(project) {
    const saved = project.rotation || {};
    if (!isSet3(project) || saved.set3CCW90 === true) return saved;
    const n = project.atlas?.sectionNumber;
    if (!Object.hasOwn(originalRotation, n)) return saved;
    if (saved.all != null && Number(saved.all) !== originalRotation[n]) return saved;
    return { ...saved, all: set3Rotation[n] };
  }
  function savedRotation(project, state) {
    const angles = { all: state.all, he: state.he, msi: state.msi };
    if (isSet3(project)) angles.set3CCW90 = true;
    return angles;
  }
  const SET3 = Object.freeze({ defaultRotation: set3Rotation, seriesId: 'marmoset_o18_200630', name: 'Marmoset_Set3_18O',
    warning: '未補正・登録確認用（QC）。[18]O は M+2 測定チャンネルの名称です。標識率や濃度の定量、切片間の比較には使えません。',
    qc: '未補正・登録確認用', labels: set3Labels, channels: Object.freeze(Object.keys(set3Labels)) });
  function isSet3(value) {
    const item = value?.project || value;
    return (typeof item === 'string' ? item : item?.atlas?.seriesId ?? item?.seriesId ?? item?.id) === SET3.seriesId;
  }
  // Keep the established Viewer compound colours (NE is yellow).
  const COLORS = Object.freeze({ DA: Object.freeze([255, 0, 0]), NE: Object.freeze([255, 255, 0]), '5-HT': Object.freeze([0, 255, 0]),
    DAplus2: Object.freeze([255, 128, 0]), HTplus2: Object.freeze([0, 255, 255]),
    'GABA-DPP': Object.freeze([0, 200, 255]), 'Histamine-DPP': Object.freeze([255, 128, 0]),
    'Dopamine-DPP': Object.freeze([255, 0, 0]), 'Norepinephrine-DPP': Object.freeze([255, 255, 0]),
    'Serotonin-DPP': Object.freeze([0, 255, 0]), 'Serotonin-d4-DPP': Object.freeze([190, 120, 255]) });
  const clamp = value => Math.max(0, Math.min(1, value));
  function paintChannel(values, rawValues, W, H, options) {
    const opts = options || {};
    const canvas = global.MSIRaster.paintRasterToCanvas(values, W, H, {
      color: COLORS[opts.analyte] || null, win: opts.range, gamma: 1
    });
    if (opts.derived) {
      const ctx = canvas.getContext('2d'), pixels = ctx.getImageData(0, 0, W, H);
      for (let i = 0; i < values.length; i++) {
        if (!Number.isFinite(values[i]) && Number.isFinite(rawValues[i])) pixels.data.set([128, 128, 128, 255], i * 4);
      }
      ctx.putImageData(pixels, 0, 0);
    }
    return canvas;
  }
  function mergeChannels(layers, W, H, options) {
    const opts = options || {}, threshold = clamp(Number(opts.threshold) || 0);
    const preview = document.createElement('canvas'); preview.width = W; preview.height = H;
    const ctx = preview.getContext('2d', { willReadFrequently: true });
    // Native additive composition matches the 2D Viewer, within one section.
    ctx.globalCompositeOperation = 'lighter';
    for (const layer of layers) {
      ctx.globalAlpha = Number.isFinite(layer.opacity) ? clamp(layer.opacity) : 1;
      ctx.drawImage(layer.canvas, 0, 0);
    }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
    const image = ctx.getImageData(0, 0, W, H);
    const measured = new Uint8Array(W * H), invalid = new Uint8Array(W * H);
    const signal = new Float32Array(W * H), invalidSignal = new Float32Array(W * H);
    for (const layer of layers) {
      const opacity = Number.isFinite(layer.opacity) ? clamp(layer.opacity) : 1;
      for (let i = 0; i < W * H; i++) {
        if (Number.isFinite(layer.rawValues[i])) measured[i] = 1;
        if (layer.derived && Number.isFinite(layer.rawValues[i]) && !Number.isFinite(layer.values[i])) {
          invalid[i] = 1; invalidSignal[i] = Math.max(invalidSignal[i], 0.35 * opacity);
        }
        if (Number.isFinite(layer.values[i])) signal[i] = Math.max(signal[i], global.MSIRaster.msiValueEval(layer.values[i], layer.range) * opacity);
      }
    }
    const texture = document.createElement('canvas'); texture.width = W; texture.height = H;
    const textureCtx = texture.getContext('2d'), pixels = textureCtx.createImageData(W, H);
    let measuredPixels = 0, invalidPixels = 0, visiblePixels = 0;
    for (let i = 0; i < W * H; i++) {
      const p = i * 4;
      if (measured[i]) measuredPixels++;
      if (invalid[i]) invalidPixels++;
      // Native canvas reads unpremultiplied RGB. Flatten against black before
      // assigning the independent, explicitly display-only 3D opacity.
      const a = image.data[p + 3] / 255;
      pixels.data[p] = Math.round(image.data[p] * a);
      pixels.data[p + 1] = Math.round(image.data[p + 1] * a);
      pixels.data[p + 2] = Math.round(image.data[p + 2] * a);
      const strength = Math.max(invalidSignal[i], signal[i]);
      const alpha = invalidSignal[i] > 0 ? strength : strength > threshold ? (strength - threshold) / (1 - threshold) : 0;
      pixels.data[p + 3] = measured[i] ? Math.round(255 * clamp(alpha)) : 0;
      if (pixels.data[p + 3]) visiblePixels++;
    }
    textureCtx.putImageData(pixels, 0, 0);
    return { canvas: texture, previewCanvas: preview, measuredPixels, invalidPixels, visiblePixels };
  }
  // Display only. Do not rotate reference pixels before matching their original hash.
  function showReference(project,key,source){
    if(!isSet3(project) || !String(key).startsWith('IMMUNO_'))return source;
    const w=source.naturalWidth||source.width,h=source.naturalHeight||source.height;
    const out=document.createElement('canvas');out.width=h;out.height=w;
    const ctx=out.getContext('2d');ctx.imageSmoothingEnabled=false;
    ctx.setTransform(0,-1,1,0,0,w);ctx.drawImage(source,0,0);
    return out;
  }
  global.SectionDisplay = { displayRotation, savedRotation, showReference, COLORS, SET3, isSet3, paintChannel, mergeChannels };
})(window);

