/* Read-only comparison of independently selected MSI masks and ST bins. */
(function (global) {
  'use strict';
  const cfg = global.RoiConfig;
  const layers = ['L1','L2','L3','L4','L5','L6'];
  const fmt = v => Number.isFinite(v) ? v.toLocaleString('ja-JP', { maximumSignificantDigits: 6 }) : 'NA';
  const el = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const option = (text, value) => new Option(text, value);
  const $ = name => document.getElementById('rc-' + name);
  const selectedText = id => $(id).selectedOptions[0]?.text || '';
  const check = (text, value, checked) => {
    const l = el('label'), i = el('input');
    i.type = 'checkbox'; i.value = value; i.checked = checked;
    l.append(i, document.createTextNode(text));
    return l;
  };
  const readChecks = node => Array.from(node.querySelectorAll('input:checked'), e => e.value);

  function seriesFor(columns, settings) {
    const {metric, stMetric} = settings;
    const result = [];
    const field = {median:'median',mean:'mean',corrected:'correctedMean',ratio:'positiveD4Mean'}[metric];
    for (const name of settings.molecules) {
      if (metric === 'ratio' && name !== '5-HT') continue;
      const rows = columns.map(c => c.stats?.[name] || {});
      const unit = metric === 'corrected' ? rows.find(r => r.unit)?.unit || '補正値' : metric === 'ratio' ? '比' : 'a.u.';
      result.push({
        label: metric === 'ratio' ? '5-HT / D4' : name, kind:'MSI', unit, key:name,
        values: rows.map(r => r[field] ?? null),
        details: rows.map((r,i) => {
          const n = metric === 'corrected' ? r.correctedN : metric === 'ratio' ? r.positiveD4N : r.n;
          const reason = metric === 'corrected' ? r.correctedReason : metric === 'ratio' ? r.positiveD4Reason : r.reason;
          return columns[i].reason || reason || (fmt(n) + ' / ' + fmt(columns[i].geometry) + ' 画素');
        })
      });
    }
    for (const gene of settings.genes) {
      const rows = columns.map(c => c.expression[gene]);
      result.push({
        label:gene, kind:'ST', key:gene, unit:stMetric === 'mean' ? 'CP10k' : '%',
        values:rows.map(r => r[stMetric]),
        details:rows.map(r => r.reason || ('検出 ' + fmt(r.detected) + ' / ' + fmt(r.n) + ' bin'))
      });
    }
    return result;
  }

  function mount(adapter) {
    const root = document.getElementById('marmoset-st-mock');
    const map = document.getElementById('mx-st-canvas');
    const sets = cfg.shelf('genes');
    const jump = node => node.scrollIntoView({block:'start'});
    let open = false, ctx = null, report = null, editor = null, sessions = null;
    let task = 0, current = 0, mode = 'profile', polygons = [], groups = [], focusGroup = 0;
    let catalog = new Set(), maskLists = [], incident = '';
    const message = (text = '', error = false) => {
      $('message').textContent = text;
      $('message').classList.toggle('rc-warning',error);
    };
    const listen = (id, fn, type='click') => $(id).addEventListener(type, event => {
      try { Promise.resolve(fn(event)).catch(e => message(e.message,true)); }
      catch(e) { message(e.message,true); }
    });
    const auto=global.RoiAuto;
    let added=[], candidates=[], initial=null, replaced=null;
    // The untouched ST-only placeholder is not an additional proposal.
    // Object identity distinguishes it from any manual or restored group.
    function retained() { return groups.length===1 && groups[0]===initial ? [] : groups; }
    function autoControl(tag,id,text) {
      const e=el(tag,text);
      e.id='rc-auto'+(id?'-'+id:'');
      if (tag==='button') e.type='button';
      return e;
    }
    function setupAuto() {
      const toggle=autoControl('button','','STのROIを自動作成');
      toggle.setAttribute('aria-controls','rc-auto-panel');
      toggle.setAttribute('aria-expanded','false');
      const undo=autoControl('button','undo','直前の追加を取り消す');
      undo.hidden=true;
      $('sources').append(toggle,undo);
      const panel=autoControl('section','panel');
      panel.className='rc-box';
      panel.hidden=true;
      panel.setAttribute('aria-label','STのROI候補');
      const controls=el('div',null,'rc-row');
      const field=(text,control)=>{const wrap=el('label',text);wrap.append(control);controls.append(wrap);};
      const mode=autoControl('select','mode'), layer=autoControl('select','layer');
      mode.append(option('比較候補','paired'),option('STの全領域から選択','all'));
      layer.append(option('領域全体','all'),option('領域 × L1〜L6','layers'),...layers.map(l=>option(l,l)));
      const filter=autoControl('input','search');
      filter.type='search'; filter.placeholder='例　Caudate';
      field('作成元 ',mode);field('層 ',layer);field('絞り込み ',filter);
      controls.append(autoControl('button','close','閉じる'));
      const table=autoControl('div','table');
      table.className='rc-data';
      const actions=el('div',null,'rc-row');
      const status=autoControl('span','status'), add=autoControl('button','add','選択を追加');
      add.className='rc-primary';
      status.setAttribute('role','status');
      const all=check('表示中をすべて選択','all',false);
      all.firstChild.id='rc-auto-all';
      actions.append(all,status,add);
      panel.append(controls,autoControl('p','note'),table,actions,
        el('p','8近傍で数えた全成分を保持。領域 × 層では該当binのある層のみ表示し、L2-AlloはL2に含めません。追加後は各組の「範囲」で複数領域・層・自由ROIを指定できます。'));
      $('groups').before(panel);
      listen('auto',()=>{
        if (!panel.hidden) return closeAuto();
        if (!ctx || editor?.editing()) throw Error('読込または自由ROIの編集を完了してください。');
        panel.hidden=false;toggle.setAttribute('aria-expanded','true');
        const hasCandidates=auto.candidateAreas(ctx.section,registry()).some(a=>ctx.section.region.categories.includes(a));
        mode.options[0].disabled=!hasCandidates;
        mode.value=hasCandidates?'paired':'all';
        layer.value='all';filter.value='';
        refreshAuto();
      });
      listen('auto-close',()=>closeAuto());
      listen('auto-mode',refreshAuto,'change');
      listen('auto-layer',refreshAuto,'change');
      listen('auto-search',filterAuto,'input');
      listen('auto-table',autoStatus,'change');
      listen('auto-all',()=>{
        for (const box of $('auto-table').querySelectorAll('tr:not([hidden]) input:enabled')) box.checked=$('auto-all').checked;
        autoStatus();
      },'change');
      listen('auto-add',()=>{
        if (!ctx || panel.hidden || editor?.editing()) return;
        const keep=retained();
        const batch=auto.additions(keep,checkedAuto(),$('layer').value);
        if (!batch.length) return;
        added=batch;replaced=keep.length?null:initial;
        const first=keep.length;
        groups=keep.concat(batch);
        groupInputs();edited(first);
        message(batch.length+'組を追加しました。'+(replaced?'':'既存の組は保持しています。'));
      });
      listen('auto-undo',()=>{
        if (!ctx || !added.length || editor?.editing()) return;
        const keep=groups.filter(g=>!added.includes(g));
        if (replaced) keep.unshift(replaced);
        if (!keep.length) throw Error('比較する組を1件以上残してください。');
        groups=keep; added=[];replaced=null; groupInputs(); edited(0);
        message('直前に自動追加した未編集の組を取り消しました。');
      });
    }
    function sourceLabel(source,section) {
      if (source.mode==='reference') return '近傍参照';
      if (source.reviewLabel) return source.reviewLabel;
      return section?.atlasExtra || global.MsiStPairs?.getPairForSt(section?.id,source.projectId)?.adoption==='anatomical_reference'
        ? '解剖学的参照' : '登録ペア';
    }
    function registry() { return global.MsiStPairs?.getPairForSt(ctx.section.id,ctx.source.projectId); }
    function closeAuto(restoreHighlight=true) {
      if ($('auto-panel').hidden) return;
      $('auto-panel').hidden=true;$('auto').setAttribute('aria-expanded','false');
      $('auto-table').replaceChildren();candidates=[];
      if (restoreHighlight) {
        if (report) showValues(); else preview(focusGroup);
      }
    }
    function checkedAuto() {
      return Array.from($('auto-table').querySelectorAll('tr:not([hidden]) input:checked'),i=>candidates[Number(i.value)]);
    }
    function autoStatus() {
      const count=checkedAuto().length, keep=retained().length, room=12-keep;
      const n=$('auto-table').querySelectorAll('tr:not([hidden]) input:enabled').length;
      $('auto-all').disabled=!n;
      $('auto-all').checked=!!n && count===n;
      $('auto-all').indeterminate=count>0 && count<n;
      const status=$('auto-status');
      status.classList.toggle('rc-warning',count>room);
      status.textContent=(keep?'既存 '+keep+'組':'初期のST全域を置換')+'　追加可能 '+room+'組'+(count>room?'　12組までです。分けて比較してください。':'');
      $('auto-add').textContent='選択した'+count+'件を追加';
      $('auto-add').disabled=!count || count>room;
    }
    function filterAuto() {
      const query=auto.normalized($('auto-search').value);
      let visible=0;
      for (const row of $('auto-table').querySelectorAll('tbody tr')) {
        row.hidden=!candidates[Number(row.dataset.index)].keywords.includes(query);
        if (!row.hidden) visible++;
      }
      $('auto-table').querySelector('table').hidden=!visible;
      $('auto-table').querySelector('p').hidden=!!visible;
      autoStatus();
    }
    function refreshAuto() {
      if (!ctx || $('auto-panel').hidden) return;
      const s=ctx.section,pair=registry();
      candidates=auto.candidates(s,ctx.msi,pair,$('auto-layer').value,$('auto-mode').value==='paired');
      let genes=[];
      try { genes=cfg.parseGenes($('genes').value,catalog); } catch { /* Input validation occurs on run. */ }
      const verified=s.atlasExtra?genes.filter(g=>RoiST.canQuantify(s,g)):[];
      const table=el('table'), head=table.createTHead().insertRow(), body=table.createTBody();
      for (const label of ['採用','MSI保存ROI','画素','ST領域','層','bin','成分','判定',...(s.atlasExtra?['ST定量']:[]),'地図']) head.append(el('th',label));
      candidates.forEach((c,i)=>{
        const g=c.group, row=body.insertRow(), box=el('input');
        const duplicate=auto.duplicate(groups,g,$('layer').value);
        row.dataset.index=i;
        box.type='checkbox';box.value=String(i);
        box.disabled=duplicate;box.checked=!duplicate && c.preselect;
        const description=g.area+(g.layer==='all'?'':' '+g.layer);
        box.setAttribute('aria-label',description+' を追加');
        row.insertCell().append(box);
        for (const value of [c.roi?.name||'STのみ',c.roi?fmt(c.geometry):'—',g.area,g.layer==='all'?'全域':g.layer,
          fmt(c.indices.length),fmt(c.sizes.length),duplicate?'追加済み':c.reason||'一意に対応']) row.insertCell().textContent=value;
        row.cells[6].title=c.sizes.map(fmt).join(' + ')+' bin';
        if (s.atlasExtra) {
          const sources=s.sources.filter(src=>c.indices.some(j=>j>=src.offset && j<src.offset+src.n));
          const available=verified.filter(g=>sources.some(src=>src.rawGenes?.includes(g)));
          const cell=row.insertCell();
          cell.textContent=!genes.length?'遺伝子未指定':available.length?available.length+'/'+genes.length+' 遺伝子':'未検証・NA';
          cell.title=sources.map(src=>src.id).join('、')+(available.length?'　'+available.join('、'):'');
        }
        const button=el('button','確認');
        button.setAttribute('aria-label',description+' を地図で確認');
        button.onclick=()=>{
          if (!ctx || editor?.editing()) return;
          const layer=g.layer==='all'?'':g.layer;
          highlight(g,layer,false);jump($('map-info'));
        };
        row.insertCell().append(button);
      });
      const unassigned=s.region.values.reduce((n,v)=>n+Number(s.region.categories[v]==='None'),0);
      const review=pair?.adoption==='conditional'?'条件付き。地図と対応範囲を確認し、採用する候補を選択してください。':
        pair?.adoption==='deferred'?'保留。ST領域だけを作成します。MSIとの自動対応はありません。':'';
      $('auto-note').textContent='別標本・独立座標。'+review+(pair?.reviewNote||'')+
        (!ctx.msi?'MSI未読込です。ST単独で確認する領域を選択してください。':review?'':'承認範囲で一意に対応する組だけを初期選択します。')+
        '表示中のチェックのみ追加します。領域未割当 '+fmt(unassigned)+' bin（対象外）。'+
        (s.quarantine?.length?'重複する '+fmt(s.quarantine.length)+' 座標は除外済みです。':'')+
        (s.atlasExtra?'ST定量は検証済みの原値のみ。未検証はNAです。':'');
      $('auto-table').replaceChildren(table,el('p','該当する候補がありません。作成元・層・検索語を変更してください。'));
      filterAuto();
    }
    function invalidate() {
      closeAuto(false);
      task++; report = null; current = 0; maskLists = [];
      $('results').hidden = $('jump').hidden = true;
      $('plot').replaceChildren(); $('detail').replaceChildren(); $('download-status').textContent = '';
      $('run').disabled = !ctx || !!editor?.editing();
      adapter.highlight(null);
      message();
    }
    function defaults(visual) {
      if (visual) return ['V1','V2'].map(name => {
        const rois = ctx.msi?.rois.filter(r => r.region === name) || [];
        return {name,roiId:rois.length === 1 ? rois[0].id : null,area:name,ids:[]};
      });
      return [{name:'全域',roiId:ctx.msi ? '' : null,area:'',ids:[]}];
    }
    function forgetAddition(g,renamed=false) {
      if (g===initial) initial=null;
      if (!renamed) delete g.autoKey;
      added=added.filter(item=>item!==g);
      $('auto-undo').hidden=!added.length;
    }
    function groupInputs() {
      added=added.filter(item=>groups.includes(item));
      $('auto-undo').hidden=!added.length;
      $('groups').replaceChildren();
      const labels = ctx.section.region.categories;
      groups.forEach((g,i) => {
        const row = el('div',null,'rc-group');
        row.dataset.index = i;
        const field = (title,input) => {
          const wrap = el('label',title);
          input.setAttribute('aria-label',title + ' ' + (i+1));
          wrap.append(input); row.append(wrap); return input;
        };
        const name = field('比較名',el('input')); name.maxLength = 36; name.value = g.name;
        const msi = field('MSI保存ROI',el('select'));
        msi.append(option('STのみ','-'));
        if (ctx.msi) {
          msi.append(option('全測定範囲','*'));
          for (const r of ctx.msi.rois) msi.append(option(r.name + (r.available === false ? '（算出不可）':''), 'r'+r.id));
        }
        msi.value = g.roiId === null ? '-' : g.roiId === '' ? '*' : 'r'+g.roiId;
        const area = field('ST領域',el('select'));
        area.append(option('全領域',''));
        const display=v=>v==='None'?'注釈なし（None）':v;
        for (const v of labels) if (v) area.append(option(display(v),v));
        const d=el('details'), title=el('summary'), options=el('div');
        const union=el('div',null,'rc-areas'), level=el('div',null,'rc-level'), choices=el('div',null,'rc-areas');
        d.className='rc-polys';
        for (const value of ['', 'all', ...layers]) {
          const label=check(value==='all'?'全域':value || '共通',value,(g.layer || '')===value);
          const radio=label.firstChild;
          radio.type='radio';radio.name='rc-group-layer-'+i;
          level.append(label);
        }
        for (const v of labels) if (v) union.append(check(display(v),v,(g.areas || [g.area]).includes(v)));
        const joined=option('','*');
        function syncSummary() {
          joined.remove();
          if (g.areas?.length>1) {
            joined.textContent=g.areas.join(' ∪ ');area.prepend(joined);area.value='*';
          } else area.value=g.areas?.[0] || g.area;
          title.textContent='範囲　'+(g.layer==='all'?'全域':g.layer || '共通')+(g.ids.length?'・自由 '+g.ids.length:'');
        }
        syncSummary();
        if (!polygons.length) choices.append(el('p','下のST地図でROIを作成できます。'));
        else for (const p of polygons) choices.append(check(p.name,p.id,g.ids.includes(p.id)));
        options.append(el('strong','この組の層'),level,
          el('p','「共通」で上の対象範囲を使用します。'),el('strong','ST領域の和集合'),el('p','未選択で全領域。'),union,
          el('strong','自由ROIで限定'),choices,el('p','複数選択は和集合。ST領域・層との交差で集計します。'));
        d.append(title,options);
        const remove=el('button','削除'); remove.disabled=groups.length<2;
        remove.setAttribute('aria-label','比較する組を削除 '+(i+1));
        row.append(d,remove);
        row.addEventListener('focusin',()=>{ focusGroup=i; });
        row.addEventListener('input',event=>{
          const target=event.target;
          if (target===name) {
            g.name=name.value;
            forgetAddition(g,true);
          } else {
            forgetAddition(g);
            if (target===msi) g.roiId=msi.value==='-' ? null : msi.value==='*' ? '' : msi.value.slice(1);
            if (target===area && area.value!=='*') {
              g.area=area.value;delete g.areas;
              for (const input of union.querySelectorAll('input')) input.checked=g.area===input.value;
            }
            if (union.contains(target)) {
              const values=readChecks(union);
              g.area=values[0] || '';
              if (values.length>1) g.areas=values; else delete g.areas;
            }
            if (level.contains(target)) {
              if (target.value) g.layer=target.value; else delete g.layer;
            }
            if (choices.contains(target)) g.ids=readChecks(choices);
            syncSummary();
          }
          edited(i);
        });
        remove.onclick=()=>{ groups.splice(i,1); groupInputs(); edited(0); };
        $('groups').append(row);
      });
      $('add').disabled = groups.length>=12;
    }

    function scope(g, layer) {
      const indices = g.ids.length ? RoiPolygon.indices(ctx.section, polygons, g.ids) : null;
      return {area:g.area,areas:g.areas,autoKey:g.autoKey,layer,custom:!!g.ids.length,
        indices:RoiST.indices(ctx.section,g.areas || g.area,layer,indices)};
    }
    function measure(g,layer,molecules) {
      if (g.roiId == null || !ctx.msi) return {stats:{},mask:null,geometry:null,reason:ctx.msi?'対象外（STのみ）':'未読込'};
      return ctx.msi.measure(g.roiId,layer,molecules);
    }
    function groupLabel(g,layer) {
      return layer && !g.name.endsWith('・'+layer) ? g.name+'・'+layer : g.name;
    }
    function highlight(g,layer,split) {
      const st=scope(g,layer), m=measure(g,layer,[]);
      const name = groupLabel(g,layer) + (split?'（層分割前）':'');
      const label = name + '　MSI ' + (m.reason || fmt(m.geometry)+' 画素') + '　/　ST ' + fmt(st.indices.length) + ' bin・'+fmt(auto.components(ctx.section,st.indices).length)+'成分';
      $('counts').textContent = $('highlight').textContent = label;
      adapter.highlight({mask:m.mask,indices:st.indices});
    }
    function preview(i) {
      if (!ctx || !open || !groups[i]) return;
      focusGroup=i;
      const g=groups[i], value=g.layer || $('layer').value;
      highlight(g,layers.includes(value)?value:'',value==='layers');
    }
    function edited(i=focusGroup) {
      invalidate(); preview(i);
      $('rule').textContent = $('metric').value === 'ratio'
        ? '参考指標は5-HTのみ。実測5-HTを同じ画素の正のD4-5-HTで割って平均します。保存補正の下限・飽和条件は適用しません。'
        : $('metric').value === 'corrected' ? '有効な保存補正のみ使用し、未設定・失効はNAです。D4-5-HT自体は原値で確認します。'
        : '原値は実測0を含みます。地図の色範囲・表示スケールは数値に影響しません。';
      const molecules = readChecks($('molecules'));
      let genes = [], hint = '';
      try {
        genes=cfg.parseGenes($('genes').value,catalog);
        const absent=genes.filter(g=>!catalog.has(g));
        if (absent.length) hint='この切片の未収録候補（NA）　'+absent.join('、');
        if (ctx && (ctx.section.atlasExtra || groups.some(g => g.ids.length || g.areas || g.area && ((g.layer || $('layer').value)!=='all' || !['V1','V2'].includes(g.area))))) {
          const unavailable=genes.filter(g => catalog.has(g) && !RoiST.canQuantify(ctx.section,g));
          if (unavailable.length) hint+=(ctx.section.atlasExtra?'　検証済み原値なし（NA）　':'　自由ROI・領域内の層別では未収録（NA）　')+unavailable.join('、');
        }
      } catch (e) { hint=e.message; }
      $('choices').textContent = molecules.join('・') + '　/　' + genes.slice(0,4).join('、') + (genes.length>4?' ほか'+(genes.length-4)+'件':'');
      $('gene-status').textContent=hint;
      $('availability').textContent=hint;
    }
    function refreshSets() {
      const p=$('preset'); p.replaceChildren();
      for (const name of Object.keys(cfg.presets)) p.append(option(name, 'p'+name));
      for (const item of sets.list()) p.append(option('保存　'+item.name,'u'+item.name));
    }
    function refreshSaved(name) {
      const items=sessions.list(), s=$('saved'); s.replaceChildren();
      if (!items.length) s.append(option('保存条件なし',''));
      for (const item of items) s.append(option(item.name,item.name));
      if (name) s.value=name;
      for (const id of ['load','update','remove']) $(id).disabled=!items.length;
    }
    function installEditor() {
      editor?.destroy(); editor=null;
      if (!open || !ctx) return;
      editor=RoiPolygon.mount({
        container:$('polygon'),canvas:map,section:ctx.section,items:polygons,
        onEditing(editing) {
          if (editing) {
            invalidate(); $('run').disabled=true;
            message('ST地図で自由ROIを確定または取消してください。');
          } else if (ctx) $('run').disabled=false;
        },
        onChange(items,id) {
          polygons=items;
          const valid=new Set(items.map(p=>p.id));
          const removed=groups.some(g=>g.ids.some(key=>!valid.has(key)));
          for (const g of groups) g.ids=g.ids.filter(key=>valid.has(key));
          if (id && !groups.some(g=>g.ids.includes(id))) {
            forgetAddition(groups[focusGroup]);groups[focusGroup].ids.push(id);
          }
          groupInputs(); edited();
          message(removed?'削除された自由ROIを選択から外しました。残る範囲を確認してください。':'自由ROIを更新しました。対象の組とST領域を確認してください。',removed);
        }
      });
    }
    function read() {
      if (!ctx || editor?.editing()) throw Error('読込またはROI編集の完了後に操作してください。');
      const source=ctx.source;
      return cfg.validate({
        format:cfg.format,st:ctx.section.id,msi:source.section,projectId:source.projectId,reference:source.mode==='reference',
        version:ctx.version,fingerprint:ctx.msi?.fingerprint||null,
        groups:structuredClone(groups),polygons:structuredClone(polygons),layer:$('layer').value,
        genes:cfg.parseGenes($('genes').value,catalog),molecules:readChecks($('molecules')),
        metric:$('metric').value,stMetric:$('st-metric').value,mode,relative:$('relative').checked,selected:current
      },ctx);
    }
    function restore(data) {
      if (!ctx || editor?.editing()) throw Error('対象の切片を読み込み、ROI編集を終了してください。');
      cfg.validate(data,ctx);
      const copy=structuredClone(data);
      groups=copy.groups; polygons=copy.polygons; mode=copy.mode; focusGroup=0;
      $('genes').value=copy.genes.join(' '); $('layer').value=copy.layer; $('metric').value=copy.metric;
      $('st-metric').value=copy.stMetric; $('relative').checked=copy.relative;
      for (const input of $('molecules').querySelectorAll('input')) input.checked=copy.molecules.includes(input.value);
      installEditor(); groupInputs(); edited(); current=copy.selected;
      return run();
    }
    function table(qc) {
      const div=el('div',null,'rc-data'), t=el('table');
      function header(cells) {
        const row=t.createTHead().insertRow();
        cells.forEach(h=>row.append(el('th',h)));
      }
      header(qc ? ['比較範囲','分子 / 遺伝子','対象数','実測・有効','補正有効','判定と除外理由'] :
        ['比較範囲','分子 / 遺伝子','原値中央値','原値平均','原値 Q1〜Q3','保存補正平均','参考 D4比','平均CP10k','検出 / 有効','検出率']);
      const body=t.createTBody();
      function row(i, s, cells) {
        const tr=body.insertRow();
        if (i===current) tr.className='rc-chosen';
        const button=el('button',report.columns[i].label);
        button.onclick=()=>select(i,s,true);
        tr.insertCell().append(button);
        cells.forEach(text=>{ tr.insertCell().textContent=text; });
      }
      report.columns.forEach((c,i)=>{
        for (const name of report.molecules) {
          const m=c.stats[name] || {};
          const num=(n)=>Number.isFinite(n)?fmt(n):'NA';
          const value=m.correctedMean == null?'NA':fmt(m.correctedMean)+' '+(m.unit||'');
          const ratio=name==='5-HT' && report.settings.metric==='ratio';
          const note=[c.reason,m.reason,m.method,m.correctedReason,m.warnings,
            ...(Object.entries(m.reasonCounts||{}).map(([r,n])=>r+' '+n)),
            ratio && (m.positiveD4Reason || 'D4正値 '+fmt(m.positiveD4N)+' 画素')].filter(Boolean);
          row(i,{kind:'MSI',key:name},qc ?
            [name,num(c.geometry),num(m.n),num(m.correctedN),[...new Set(note)].join(' ・ ') || '—'] :
            [name,num(m.median),num(m.mean),m.q1==null?'NA':fmt(m.q1)+'〜'+fmt(m.q3),value,ratio?num(m.positiveD4Mean):'—','—',num(m.n)+' 画素','—']);
        }
        for (const gene of report.genes) {
          const r=c.expression[gene];
          row(i,{kind:'ST',key:gene},qc ?
            [gene,fmt(c.bins),fmt(r.n),'—',r.reason || ('除外 '+fmt(c.bins-r.n)+' bin')] :
            [gene,'—','—','—','—','—',fmt(r.mean),fmt(r.detected)+' / '+fmt(r.n),r.pct==null?'NA':fmt(r.pct)+'%']);
        }
      });
      div.append(t); $('plot').replaceChildren(div);
    }
    function showValues() {
      const c=report.columns[current];
      $('column').value=String(current);
      $('highlight').textContent=c.label+'　MSI '+(c.reason||fmt(c.geometry)+' 画素')+'　/　ST '+fmt(c.bins)+' bin';
      const node=$('detail'); node.replaceChildren();
      const name = c.roiName + (c.layer ? ' ∩ '+c.layer : '');
      node.append(el('p','MSI　'+name+'　 /　ST　'+(c.areas?.join(' ∪ ')||c.area||'全域')+(c.polygons.length?' ∩ ('+c.polygons.join(' ∪ ')+')':'')+(c.layer?' ∩ '+c.layer:'')+'　　'+(c.reason||fmt(c.geometry)+' 画素')+' ・ '+fmt(c.bins)+' bin'));
      const legend=el('div',null,'rc-legend');
      report.series.forEach(s=>{
        const button=el('button',null,'rc-value');
        button.dataset.kind=s.kind;
        button.append(el('strong',s.label+'　'+fmt(s.values[current])+' '+s.unit),el('small',s.details[current]));
        button.onclick=()=>select(current,s,true);
        legend.append(button);
      });
      node.append(legend);
      $('counts').textContent=$('highlight').textContent;
      adapter.highlight(maskLists[current]);
    }
    function render() {
      if (!report) return;
      const chart=mode==='profile'||mode==='heatmap';
      for (const button of $('modes').children) button.setAttribute('aria-pressed',button.dataset.mode===mode);
      $('svg').hidden=$('png').hidden=$('scale').hidden=!chart;
      const relative=$('relative').checked;
      report.relative=chart && relative;
      Object.assign(report.settings,{mode,relative,selected:current});
      const old=$('plot').firstElementChild;
      const left=old?.scrollLeft || 0, top=old?.scrollTop || 0;
      if (!chart) table(mode==='qc');
      else RoiCharts.render($('plot'),{...report,mode,selected:current,
        onSelect:(i,j)=>select(i,report.series[j],false)});
      const next=$('plot').firstElementChild;
      if(next){next.scrollLeft=left;next.scrollTop=top;}
      showValues();
    }
    function select(index,series,scroll) {
      if (!report || !report.columns[index]) return;
      current=index;
      if (series) adapter.focus(series.kind,series.kind==='MSI'||(catalog.has(series.key)&&RoiST.canQuantify(ctx.section,series.key))?series.key:null);
      render();
      if(scroll) jump($('map-info'));
    }
    async function run() {
      const settings=read(), token=++task;
      closeAuto(false);
      const {section,source,msi}=ctx;
      $('results').hidden=$('jump').hidden=true; $('run').disabled=true;
      $('download-status').textContent='';
      report=null;
      message('対象の画素・binを集計しています…');
      try {
        const columns=[], scopes=[], masks=[];
        for (const g of settings.groups) {
          const roiName=g.roiId==null?'STのみ':msi.rois.find(r=>r.id===g.roiId)?.name||'全測定範囲';
          const value=g.layer || settings.layer;
          for (const layer of value==='layers'?layers:[value==='all'?'':value]) {
            const st=scope(g,layer), m=measure(g,layer,settings.molecules);
            columns.push({group:g.name,label:groupLabel(g,layer),layer,area:g.area,areas:g.areas,autoKey:g.autoKey,roiId:g.roiId,roiName,
              polygons:g.ids.map(id=>polygons.find(p=>p.id===id).name),
              bins:st.indices.length,geometry:m.geometry,reason:m.reason,stats:m.stats});
            scopes.push(st);masks.push({indices:st.indices,mask:m.mask});
          }
        }
        const data=await RoiST.compute({section,scopes,genes:settings.genes,fetchGenes:adapter.fetchGenes});
        if(token!==task) return;
        columns.forEach((c,i)=>{ c.expression=data[i]; });
        const title=source.section+' × '+section.id+'　'+sourceLabel(source,section)+' ・ 別標本、座標未登録';
        const subtitle='MSI '+selectedText('metric')+'　/　ST '+selectedText('st-metric')+'　/　'+(settings.groups.some(g=>g.layer)?'各組の指定層を優先':selectedText('layer'));
        maskLists=masks;
        const firstGene=settings.genes.find(g=>catalog.has(g) && RoiST.canQuantify(section,g));
        adapter.focus('ST',firstGene);
        if(msi) adapter.focus('MSI',settings.metric==='ratio'?'5-HT':settings.molecules[0]);
        report={...settings,title,subtitle,settings,columns,series:seriesFor(columns,settings),
          evaluation:{profile:msi?.profile||null,fingerprint:settings.fingerprint,st_sources:RoiST.provenance(section,settings.genes),
            quarantined_coordinates:source.reviewLabel ? section.quarantine?.length ?? 0 : undefined}};
        $('column').replaceChildren(...columns.map((c,i)=>option(c.label,String(i))));
        $('results').hidden=$('jump').hidden=false;
        render();
        const missing=report.series.reduce((n,s)=>n+s.values.filter(v=>!Number.isFinite(v)).length,0);
        const reason=columns.find(c=>c.reason)?.reason;
        const warning=[reason,missing?'NA '+missing+'件。品質確認で理由を確認できます。':''].filter(Boolean).join('　');
        message(columns.length+'範囲を集計しました。'+warning,!!warning);
      } catch(e) {
        if(token===task){report=null;$('results').hidden=$('jump').hidden=true;message('集計できません。'+e.message+'　再度「選択した対応で比較」を押してください。',true);}
      } finally { if(token===task) $('run').disabled=false; }
    }

    // Bind a result only to the exact immutable read of a project. An earlier
    // async response is discarded even when a user switches A → B → A.
    let binding = 0, last = null;
    const drafts = new Map();
    function preserve() {
      if (!ctx) return;
      try { drafts.set(ctx.source.projectId,read()); }
      catch { /* Invalid drafts are never applied to a different section. */ }
    }
    function detach() {
      preserve(); initial=replaced=null;added=[];$('auto-undo').hidden=true;binding++; ctx=null; editor?.destroy(); editor=null;
      invalidate(); $('run').disabled=true;
      $('groups').replaceChildren(); $('counts').textContent=''; $('support').textContent='';
      $('highlight').textContent=''; $('source').replaceChildren();
      $('library').hidden=true;
    }
    async function bind(next) {
      last=next;
      if(!open || (ctx && ctx.token===next.token)) return;
      detach();
      const id=binding;
      const {section,source,loaded,token}=next;
      $('context').textContent=source.section+' × '+section.id+'　'+sourceLabel(source,section)+'　｜　別標本・座標未登録';
      $('setup').setAttribute('aria-busy','true');
      $('source-wrap').hidden=next.sources.length<2;
      $('source').replaceChildren(...next.sources.map(s=>option(s.section+'（'+sourceLabel(s,section)+'）',s.projectId)));
      $('source').value=source.projectId;
      message('比較用データを確認しています…');
      if (!section || next.loading) return;
      try {
        const [msi,version,panel]=await Promise.all([loaded?RoiMSI.prepare(loaded):null,RoiST.version(section),RoiST.panel(section)]);
        if(id!==binding) return;
        adapter.cache(section,panel);
        ctx={section,source,msi,version,token};
        catalog=new Set(next.catalog);
        sessions=cfg.shelf(section.id+'/'+source.projectId);
        $('support').textContent=RoiST.support(section);
        $('name').value='';
        try {refreshSaved();refreshSets();} catch(e) {incident='このブラウザの保存領域が利用できません。JSON出力をご利用ください。';}
        const visual=['V1','V2'].every(k=>section.region.categories.includes(k));
        $('visual').hidden=!visual || !!section.atlasExtra;
        polygons=[];groups=defaults(visual);focusGroup=0;
        $('layer').value=(!visual || msi?.rois.some(r=>r.kind==='cortical-layer'))?'layers':'all';
        if (section.atlasExtra) {
          initial={name:'ST全域',area:'',roiId:null,ids:[]};groups=[initial];
          $('layer').value='all';
        }
        if (section.id==='T462') {
          const cd=msi?.rois.filter(r=>r.name.trim().toLowerCase()==='caudate');
          if (cd?.length===1 && section.region.categories.includes('Cd')) {
            groups=[{name:'Caudate / Cd',area:'Cd',roiId:cd[0].id,ids:[]}];
            $('layer').value='all';
          }
        }
        $('genes').value='HTR2A HTR1B'; $('metric').value='median';$('st-metric').value='mean';
        $('molecules').replaceChildren(...cfg.molecules.map(m=>check(m,m,m==='5-HT')));
        mode='profile'; $('relative').checked=false;
        const existing=drafts.get(source.projectId);
        let warning='';
        if (existing) {
          try { cfg.validate(existing,ctx); }
          catch { warning='前回から入力が変更されました。対応を改めて確認してください。'; }
          if (!warning) {
            groups=existing.groups; polygons=existing.polygons; $('layer').value=existing.layer;
            $('genes').value=existing.genes.join(' ');$('metric').value=existing.metric;$('st-metric').value=existing.stMetric;
            mode=existing.mode;$('relative').checked=existing.relative;
            for (const input of $('molecules').querySelectorAll('input')) input.checked=existing.molecules.includes(input.value);
          }
        }
        groupInputs();installEditor();edited();
        message(incident||warning||(section.atlasExtra?'「STのROIを自動作成」で比較候補と対象bin数を確認できます。':!msi?'MSIは未読込です。ST単独で利用できます。': '候補を表示しています。左右の範囲を確認してから比較してください。'),!!warning);
        adapter.redraw();
      } catch(e) {
        if(id===binding) message('比較用データを準備できません。'+e.message+'　「MSI・ROIを再読込」で再試行できます。',true);
      } finally {if(id===binding)$('setup').setAttribute('aria-busy','false');}
    }
    function toggle(show) {
      if (open===show) return;
      open=show;
      root.classList.toggle('rc-active',show);
      $('setup').hidden=$('polygon').hidden=$('map-info').hidden=!show;
      document.getElementById('mx-layer-panel').hidden=show;
      $('normal').setAttribute('aria-pressed',!show);
      $('open').setAttribute('aria-pressed',show);
      const url=new URL(location.href);
      if (show) url.searchParams.set('view','roi'); else url.searchParams.delete('view');
      try { history.replaceState(null,'',url); } catch {}
      if (show && last) bind(last);
      if (!show) {
        detach(); $('context').textContent='収録皮質全体の遺伝子発現';
        adapter.reset();
      }
    }
    setupAuto();
    listen('open',()=>toggle(true));
    listen('normal',()=>toggle(false));
    listen('source',()=>adapter.source($('source').value),'change');
    listen('run',run);
    listen('session',()=>{ $('library').hidden=!$('library').hidden; if (ctx) refreshSaved(); });
    listen('visual',()=>{groups=defaults(true);groupInputs();edited(0);});
    listen('whole',()=>{groups=defaults(false);groupInputs();edited(0);});
    listen('map',()=>jump($('map-info')));
    listen('show',()=>jump($('map-info')));
    listen('back',()=>jump($('setup')));
    listen('jump',()=>jump($('results')));
    listen('add',()=>{
      initial=null;groups.push({name:'比較 '+(groups.length+1),roiId:null,area:'',ids:[]});
      groupInputs();edited(groups.length-1);
    });
    for (const id of ['layer','metric','st-metric','molecules','genes']) listen(id,()=>{
      if (id==='layer') initial=null;
      edited();
    },'input');
    listen('modes',event=>{
      if (event.target.dataset.mode) {mode=event.target.dataset.mode; render();}
    });
    listen('column',()=>select(Number($('column').value)),'change');
    listen('relative',render,'change');
    listen('visible',()=>{ $('genes').value=adapter.visible().join(' '); edited(); });
    listen('apply',()=>{
      const v=$('preset').value;
      $('genes').value=v.startsWith('p') ? cfg.presets[v.slice(1)] : sets.list().find(it=>it.name===v.slice(1)).data.join(' ');
      edited();
    });
    listen('keep-set',()=>{
      const name=$('set-name').value.trim(), genes=cfg.parseGenes($('genes').value,catalog);
      const duplicate=sets.list().some(it=>it.name===name);
      if(duplicate && !confirm('遺伝子セット「'+name+'」を上書きしますか？')) return;
      sets.save(name,genes,duplicate);refreshSets();$('preset').value='u'+name;message('遺伝子セットを保存しました。');
    });
    listen('delete-set',()=>{
      const v=$('preset').value;
      if (!v.startsWith('u')) return message('保存したセットを選択してください。');
      if (confirm('遺伝子セット「'+v.slice(1)+'」を削除しますか？')) {sets.remove(v.slice(1));refreshSets();}
    });
    listen('save',()=>{const name=$('name').value.trim();sessions.save(name,read());refreshSaved(name);message('このブラウザに比較条件を保存しました。');});
    listen('load',()=>{
      const item=sessions.list().find(i=>i.name===$('saved').value);
      if(!item) throw Error('保存条件を選択してください。');
      $('name').value=item.name;return restore(item.data);
    });
    listen('update',()=>{
      const name=$('saved').value;
      if (name && confirm('「'+name+'」の比較条件を上書きしますか？')) {
        sessions.save(name,read(),true);message('比較条件を更新しました。');
      }
    });
    listen('remove',()=>{
      const name=$('saved').value;
      if (name && confirm('「'+name+'」の保存条件を削除しますか？')) {sessions.remove(name);refreshSaved();}
    });
    listen('json',()=>{
      const settings=read();
      const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(settings)],{type:'application/json'}));
      a.download='ROI_'+settings.msi+'_'+settings.st+'.json';a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    });
    listen('import',()=>$('file').click());
    listen('file',async()=>{
      const f=$('file').files[0], prev=ctx; $('file').value='';
      if (!f) return;
      if (f.size>4*1024*1024) throw Error('比較用JSONは4 MiBまでです。');
      const text=await f.text();
      if (prev!==ctx) return;
      let data;
      try {data=JSON.parse(text);} catch {throw Error('比較用JSONを読み取れません。');}
      await restore(data);
    },'change');
    for (const format of ['csv','xlsx','svg','png']) listen(format,async()=>{
      const snapshot=report;
      if (!snapshot) return;
      const status=$('download-status');
      $(format).disabled=true;
      status.textContent='出力中…';
      try {
        if(format==='csv'||format==='xlsx') await RoiExport.download(snapshot,format);
        else await RoiCharts.download($('plot'),format,'ROI_'+snapshot.msi+'_'+snapshot.st+'_'+mode);
        if (report===snapshot) status.textContent='出力しました。';
      } catch (error) {
        if(report===snapshot) status.textContent='出力できません。'+error.message;
      } finally {$(format).disabled=false;}
    });
    function pick(kind,value) {
      if(!ctx || !open || editor?.editing() || !$('auto-panel').hidden) return;
      const isMsi=kind==='MSI';
      const match=maskLists.findIndex(m=>!isMsi && m.indices.includes(value));
      if (match>=0) { select(match);return; }
      if (isMsi) {
        const col=report?.columns.findIndex(c=>c.roiId===value);
        if (col>=0) {select(report.columns[current].roiId===value?current:col);return;}
        const layer=ctx.msi?.rois.find(r=>r.id===value)?.region;
        const matchLayer=report?.columns.findIndex(c=>c.group===report.columns[current].group && c.layer===layer);
        if(matchLayer>=0){select(matchLayer);return;}
      }
      // Unmatched map clicks may change a draft, never replace a confirmed pair.
      if(report) return;
      const g=groups[focusGroup];
      forgetAddition(g);
      if(isMsi) g.roiId=value;
      else {g.area=ctx.section.region.categories[ctx.section.region.values[value]]||'';delete g.areas;}
      groupInputs();edited();
    }
    toggle(new URLSearchParams(location.search).get('view')==='roi');
    return {bind,pick,toggle,redraw:()=>editor?.redraw()};
  }
  global.RoiPanel={mount};
})(window);
