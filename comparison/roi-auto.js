/* Exact anatomical names select existing ST bin IDs. No coordinate transfer,
 * expression threshold, polygon filling, or removal of small components. */
(function (global) {
  'use strict';
  const revision = 'anatomy-v1';
  const layers = ['L1','L2','L3','L4','L5','L6'];
  const dictionary = new Map([
    ['V1', ['V1', 'Occipital lobe (V1)']],
    ['V2', ['V2', 'Occipital lobe (V2)']],
    ['Cd', ['Caudate']],
    ['Pu', ['Putaman', 'Putamen']],
    ['Tha', ['Thalamus']]
  ]);
  const normalized = text => String(text).normalize('NFKC').trim().toLowerCase()
    .replace(/\s+/g, ' ').replace(/\s*\(\s*/g, '(').replace(/\s*\)/g, ')');
  function approvedAreas(section, pair) {
    if (pair?.st && pair.st!==section.id) return [];
    if (pair?.adoption==='conditional' || pair?.adoption==='deferred') return [];
    if (pair?.autoAreas) return pair.autoAreas;
    if (section.atlasExtra) return [];
    if (section.id==='T462') return ['Cd','Tha'];
    return ['T420','T430','T479','T503','T512'].includes(section.id) ? ['V1','V2'] : [];
  }
  // A proposed anatomical match can be inspected without being selected.
  // Never borrow another MSI project's proposals on a shared ST section.
  function candidateAreas(section, pair) {
    if (pair?.adoption==='conditional' && pair.st===section.id) return pair.suggestedAreas || [];
    return approvedAreas(section,pair);
  }
  function match(msi, area, layer, proposed) {
    if (!proposed) return {reason:'自動対応の対象外'};
    if (!msi) return {reason:'MSI未読込'};
    const names = dictionary.get(area)?.map(normalized) || [];
    const choices = msi.rois.filter(r => names.includes(normalized(r.name)));
    if (!choices.length) return {reason:'該当ROIなし'};
    if (choices.length !== 1) return {reason:'同名候補 '+choices.length+'件・要確認'};
    const roi = choices[0];
    if (roi.available === false) return {reason:'ROI算出不可'};
    const selection = msi.measure(roi.id, layer, []);
    if (!selection.geometry || selection.reason) return {reason:selection.reason || '対象画素なし'};
    return {roi, geometry:selection.geometry};
  }

  // Integer bin grid. Each disconnected component is retained, including
  // isolated bins. The padding prevents a row-end wrap in the numeric key.
  function components(s, indices) {
    if (!indices.length) return [];
    let left=Infinity, right=-Infinity;
    for (const i of indices) { left=Math.min(left,s.x[i]); right=Math.max(right,s.x[i]); }
    const stride=right-left+3, remaining=new Set();
    const offsets=[-stride-1,-stride,-stride+1,-1,1,stride-1,stride,stride+1];
    for (const i of indices) remaining.add(s.y[i]*stride+s.x[i]-left);
    const result=[];
    for (const start of remaining) {
      const stack=[start];
      remaining.delete(start);
      let count=0;
      while (stack.length) {
        const key=stack.pop();
        count++;
        for (const offset of offsets) if (remaining.delete(key+offset)) stack.push(key+offset);
      }
      result.push(count);
    }
    return result.sort((a,b)=>b-a);
  }

  function candidates(section, msi, pair, layerMode='all', pairedOnly=true) {
    const approved=approvedAreas(section,pair);
    const paired=candidateAreas(section,pair);
    const regions=pairedOnly ? paired : [...new Set([...paired,...section.region.categories])];
    const result=[];
    const areas=new Map();
    for (const area of regions) {
      if (!area || area==='None' || !section.region.categories.includes(area)) continue;
      const list=new Map();
      for (const layer of layerMode==='layers'?layers:[layerMode]) list.set(layer,[]);
      areas.set(area,list);
    }
    for (let i=0; i<section.x.length; i++) {
      const rows=areas.get(section.region.categories[section.region.values[i]]);
      if (!rows) continue;
      const layer=layerMode==='all' ? 'all' : section.layer.categories[section.layer.values[i]];
      rows.get(layer)?.push(i);
    }
    for (const [area, rows] of areas) for (const [layer,indices] of rows) {
      if (!indices.length) continue;
      const matchInfo=match(msi,area,layer==='all'?'':layer,paired.includes(area));
      const preselect=!!matchInfo.roi && approved.includes(area);
      if (matchInfo.roi && !preselect) matchInfo.reason='条件付き・要確認';
      const group={
        name:layer==='all'?area.slice(0,36):area.slice(0,33)+'・'+layer,roiId:matchInfo.roi?.id ?? null,area,ids:[],layer,
        autoKey:[revision,section.id,area,layer].join('/')
      };
      result.push({...matchInfo,preselect,group,indices,sizes:components(section,indices),
        keywords:normalized([area,...(dictionary.get(area)||[]),layer].join(' '))});
    }
    return result;
  }
  function duplicate(groups, group, commonLayer) {
    return groups.some(g=>{
      const layer=g.layer || commonLayer;
      const areas=g.areas || [g.area];
      return !g.ids.length && areas.length===1 && areas[0]===group.area &&
        g.roiId===group.roiId && (layer===group.layer || (layer==='layers' && layers.includes(group.layer)));
    });
  }
  function additions(groups, selected, commonLayer) {
    const names=new Set(groups.map(g=>g.name.trim())), batch=[];
    for (const candidate of selected) {
      const g=candidate.group;
      if (duplicate([...groups,...batch],g,commonLayer)) continue;
      let name=g.name;
      for (let i=2; names.has(name); i++) {
        const suffix=' ('+i+')';
        name=g.name.slice(0,36-suffix.length)+suffix;
      }
      names.add(name);
      batch.push({...g,name,ids:[]});
    }
    if (groups.length+batch.length>12) throw Error('12組までです。選択を減らし、分けて比較してください。');
    return batch;
  }
  const api={approvedAreas,candidateAreas,candidates,components,duplicate,additions,normalized};
  if (typeof module==='object' && module.exports) module.exports=api;
  else global.RoiAuto=api;
})(globalThis);
