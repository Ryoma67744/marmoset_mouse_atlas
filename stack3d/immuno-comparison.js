// Explicitly chosen, independent regions. No projection, correction, or project writes.
(function (g) {
  'use strict';
  const mismatch = '切片または原画像が変わりました。免染3Dを開き直してください。';
  async function prepare({ slice, item, openTemporary, signal }) {
    signal?.throwIfAborted();
    const original = item?.project;
    const matches = p => p?.id && p.id === slice.id && g.ImmunoStack.candidates([p])[0]?.n === slice.n;
    if (!matches(original) || item.n !== slice.n) throw new Error(mismatch);
    if (!slice.analysis.regions.length) throw new Error(slice.analysis.error ||
      '免染ROIがありません。先に選択切片の原画像でROIを作成してください。');
    const cloud = original.__cloudOnly === true;
    const { project, storage } = cloud ? await openTemporary(original, signal) :
      { project: await g.ProjectStorage.getProject(slice.id), storage: g.ProjectStorage };
    signal?.throwIfAborted();
    if (!matches(project) || project.__cloudOnly) throw new Error(mismatch);
    if (cloud) {
      // A temporary import creates new blob IDs. Compare the TIFF digest instead.
      const data = await g.ImmunoNative.load(project, id => storage.getBlob(id), () => signal?.aborted);
      signal?.throwIfAborted();
      if (data.source.sha256 !== slice.source.sha256) throw new Error(mismatch);
    } else {
      const parts = g.ImmunoNative.group(project);
      if (project.updatedAt !== original.updatedAt ||
          g.ImmunoNative.group(original).some((p,i) => p.blobId !== parts[i].blobId)) throw new Error(mismatch);
    }
    const definitions = g.MSIRaster.roiDefinitions(project.roi);
    const molecules = (project.molecules || []).filter(m => m.blobId);
    if (!definitions.length) throw new Error('この切片にMSIのROIがありません。Viewerで作成できます。');
    if (!molecules.length) throw new Error('この切片にMSIの分子データがありません。');
    const W = Number(project.grid?.W), H = Number(project.grid?.H);
    async function measure(roiIndex, moleculeIndex) {
      signal?.throwIfAborted();
      const def = definitions[roiIndex], m = molecules[moleculeIndex];
      if (!def || !m) throw new Error('MSIのROIと分子を選択してください。');
      if (!Number.isSafeInteger(W) || !Number.isSafeInteger(H) || W < 1 || H < 1 ||
          Number(m.grid?.W ?? W) !== W || Number(m.grid?.H ?? H) !== H)
        throw new Error('分子の画像とMSIの座標を照合できません。');
      const values = await storage.getValueRaster(m.blobId);
      signal?.throwIfAborted();
      const result = g.ImmunoNative.msiStats(def, { W, H, values });
      if (!result) throw new Error('このMSIのROIまたは画素データを集計できません。');
      return result;
    }
    return { definitions, molecules, measure };
  }

  async function open({ slice, item, openTemporary, signal }) {
    if (signal?.aborted || document.getElementById('ifcompare')) return;
    const dialog = document.createElement('dialog'), controller = new AbortController();
    dialog.id = 'ifcompare';
    dialog.setAttribute('aria-labelledby','ifcompare-title');
    dialog.innerHTML = [
      '<header><h2 id="ifcompare-title">免染とMSIのROIを比較 <span></span></h2><button id="ifcompare-close">閉じる</button></header>',
      '<p>同じ切片番号の領域をそれぞれ選択します。画素の位置合わせは行いません。強度の単位は異なります。</p>',
      '<section><label>免染ROI <select id="ifcompare-if-roi"></select></label>',
      '<output id="ifcompare-if-summary"></output></section>',
      '<section><label>MSIのROI <select id="ifcompare-msi-roi" disabled><option value="">選択</option></select></label>',
      '<label>分子 <select id="ifcompare-molecule" disabled><option value="">選択</option></select></label>',
      '<output id="ifcompare-msi-summary">切片を確認中…</output></section>',
      '<p>免染はTIFFの原画素値（0〜255）、MSIは補正前の生値で平均を計算します。いずれも0を含みます。</p>'
    ].join('');
    const el = id => dialog.querySelector('#ifcompare-' + id);
    const region = el('if-roi'), roi = el('msi-roi'), molecule = el('molecule'), summary = el('msi-summary');
    const close = () => { controller.abort(); dialog.close(); };
    el('close').onclick = close;
    dialog.oncancel = e => { e.preventDefault(); close(); };
    dialog.onkeydown = e => e.stopPropagation();
    dialog.onclose = () => { controller.abort(); signal?.removeEventListener('abort', close); dialog.remove(); };
    signal?.addEventListener('abort', close, { once:true });
    dialog.querySelector('h2 span').textContent = 'Slice ' + slice.n;
    document.body.append(dialog);
    dialog.showModal();
    const fmt = value => Number.isFinite(value) ? String(+value.toPrecision(6)) : '—';
    const regions = slice.analysis.regions;
    regions.forEach(({roi}, i) => region.add(new Option(roi.name, String(i))));
    region.disabled = !regions.length;
    region.onchange = () => {
      const stats = regions[region.value].stats;
      el('if-summary').textContent = stats.G.count + '画素　平均　' +
        ['TH ' + fmt(stats.G.mean), 'TPH2 ' + fmt(stats.R.mean), 'Hoechst ' + fmt(stats.B.mean)].join('　');
    };
    if (regions.length) region.onchange();
    try {
      const data = await prepare({ slice, item, openTemporary, signal: controller.signal });
      if (controller.signal.aborted) return;
      data.definitions.forEach((d,i) => roi.add(new Option(d.name, String(i))));
      data.molecules.forEach((m,i) => molecule.add(new Option(m.name || m.key, String(i))));
      roi.disabled = molecule.disabled = false;
      let request = 0;
      roi.onchange = molecule.onchange = async () => {
        const current = ++request;
        if (!roi.value || !molecule.value) { summary.textContent = 'MSIのROIと分子を選択してください。'; return; }
        summary.textContent = '集計中…';
        try {
          const result = await data.measure(roi.value, molecule.value);
          if (current !== request || controller.signal.aborted) return;
          summary.textContent = '有効 ' + result.count + '画素　欠測 ' + result.missing + '画素　平均 ' + fmt(result.mean);
        } catch (err) { if (current === request && !controller.signal.aborted) summary.textContent = err.message; }
      };
      roi.onchange();
    } catch (err) { if (!controller.signal.aborted) summary.textContent = err.message; }
  }
  g.ImmunoComparison = Object.freeze({ open, prepare });
})(typeof window === 'undefined' ? globalThis : window);
