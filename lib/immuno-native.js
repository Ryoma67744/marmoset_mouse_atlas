// Only an unambiguous single acquisition can share a native ROI. No MSI transform is involved.
(function (g) {
  'use strict';
  const labels = ['TH', 'TPH2', 'Hoechst'];
  const colors = ['G', 'R', 'B'];
  function group(project) {
    if (!project?.images) return null;
    const a = project.atlas || {};
    if (/^mouse_tissue_1set_0?2[67]$/i.test(project.displayName) ||
        (a.seriesId === 'mouse_tissue_1set' &&
         [a.sectionNumber, project.sliceId].some(n => [26, 27].includes(Number(n))))) return null;
    const parts = Object.entries(project.images).filter(([k]) => /^IMMUNO(?:_|$)/.test(k))
      .map(([key, image]) => ({ key, image, match: /^(.+)_CH([123])\.tiff?$/i.exec(image?.filename || '') }))
      .filter(p => p.match).sort((l, r) => Number(l.match[2]) - Number(r.match[2]));
    if (parts.length !== 3 || new Set(parts.map(p => p.image.blobId)).size !== 3 ||
        !parts.every(({ image, match }, i) => image.blobId && match[1] === parts[0].match[1] &&
          Number(match[2]) === i + 1 && String(image.label).trim().toLowerCase() === labels[i].toLowerCase())) return null;
    return parts.map(({key, image}, i) => ({ key, blobId: image.blobId, filename: image.filename,
      label: labels[i], color: colors[i] }));
  }

  async function load(project, read, cancelled, options) {
    const parts = group(project);
    if (!parts) throw new Error('同じ撮影組の免染3色を確認できません。');
    if (!g.crypto?.subtle) throw new Error('原画像の照合にはHTTPSまたはローカル起動が必要です。');
    const hashes = new Uint8Array(96), frames = {};
    let width, height;
    for (const [i, part] of parts.entries()) {
      const row = await read(part.blobId);
      if (cancelled?.()) return null;
      if (!row?.blob) throw new Error(part.filename + ' を読み込めません。');
      const buffer = await row.blob.arrayBuffer();
      hashes.set(new Uint8Array(await g.crypto.subtle.digest('SHA-256', buffer)), 32 * i);
      if (cancelled?.()) return null;
      const frame = g.ImmunoQuant.decode(buffer, part.color, options);
      if (i && (frame.width !== width || frame.height !== height)) throw new Error('免染3色の原寸が異なります。');
      width = frame.width; height = frame.height;
      frames[part.color] = frame;
    }
    // SHA-256 over the three fixed-length binary SHA-256 digests in CH1,CH2,CH3 order.
    const digest = await g.crypto.subtle.digest('SHA-256', hashes);
    const sha256 = Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
    return { parts, source: { sha256, width, height }, frames };
  }

  function restore(state, source) {
    if (state == null) return [];
    if (state.version !== 1 || !Array.isArray(state.rois)) throw new Error('保存された免染ROIの形式を確認できません。');
    const ids = new Set();
    for (const roi of state.rois) {
      if (!roi?.source || !['sha256', 'width', 'height'].every(k => source[k] === roi.source[k]))
        throw new Error('原画像が変更されています。既存の免染ROIを適用せず、保存を停止しました。');
      if (typeof roi.name !== 'string' || !roi.name.trim() || typeof roi.id !== 'string' || !roi.id || ids.has(roi.id))
        throw new Error('免染ROIの名前またはIDが不正です。');
      ids.add(roi.id);
      g.ImmunoQuant.validatePolygon(roi.points, source.width, source.height);
    }
    return structuredClone(state.rois);
  }

  function msiStats(definition, raster) {
    if (!definition || !raster?.values || raster.values.length !== raster.W * raster.H) return null;
    const resolved = g.MSIRaster.roiMask(definition, raster.W, raster.H);
    if (!resolved.available) return null;
    let sum = 0, count = 0, missing = 0;
    for (let i = 0; i < resolved.mask.length; i++) if (resolved.mask[i]) {
      if (Number.isFinite(raster.values[i])) { sum += raster.values[i]; count++; }
      else missing++;
    }
    return { count, missing, mean: count ? sum / count : null };
  }
  g.ImmunoNative = Object.freeze({ group, load, restore, msiStats });
})(typeof window === 'undefined' ? globalThis : window);
