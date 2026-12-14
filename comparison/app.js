(() => {
  'use strict';
  if (window.MSI_ST_ROUTE?.error) return;
  const root=document.getElementById('marmoset-st-mock');
  const $=id=>root.querySelector('#'+id);
  const meta=JSON.parse($('mx-section-metadata').textContent);
  const registry=window.MsiStPairs;
  // ST resources are shared. UI selections and draft settings belong to the
  // exact MSI project and must not implicitly switch to a neighboring one.
  const pairKey=pair=>registry.getPairForSt(pair.st)===pair ? pair.st : pair.st+':'+pair.section;
  const choices=new Map();
  const pairGroups=[
    ['登録・解剖学的参照',[...registry.pairs].sort((a,b)=>a.st.localeCompare(b.st))],
    ['条件付き',registry.reviewPairs.filter(p=>p.adoption==='conditional')],
    ['保留',registry.reviewPairs.filter(p=>p.adoption==='deferred')]
  ];
  for(const [label,pairs] of pairGroups){
    const group=element('optgroup');
    group.label=label+'（'+pairs.length+'）';
    for(const pair of pairs){
      const {st,section}=pair;
      if(pair.reviewLabel && !Object.hasOwn(meta,st)){
        const url=new URL('https://db.genomics.cn/stomics/api/explore/');
        url.searchParams.set('q',JSON.stringify({dataset:'MBCSTA_'+st}));
        meta[st]={st,st_url:url.href};
      }
      const option=element('option','',st+'（'+section+'）'+(pair.reviewLabel?' · '+pair.reviewLabel:pair.autoAreas?' · ROI':''));
      option.value=pairKey(pair);
      choices.set(option.value,pair);
      group.append(option);
    }
    $('mx-pair-select').append(group);
  }
  const msiRoiData=JSON.parse($('mx-roi-data').textContent);
  for(const data of Object.values(msiRoiData.sections))for(const roi of data.rois)if(Array.isArray(roi.color))roi.color='rgb('+roi.color.join(',')+')';
  const defaults=['HTR1A','HTR2A','DRD1','SLC17A7','GAD1','CHRM1'];
  const labels={HTR1A:'セロトニン受容体',HTR2A:'セロトニン受容体',DRD1:'ドーパミン受容体',DRD2:'ドーパミン受容体',ADRA1A:'アドレナリン受容体',ADRB2:'アドレナリン受容体',SLC17A7:'小胞性グルタミン酸輸送',GAD1:'GABA合成',GAD2:'GABA合成',CHRM1:'ムスカリン受容体',CHRNA4:'ニコチン受容体',SST:'ソマトスタチン',VIP:'VIP',NPY:'ニューロペプチドY',PVALB:'パルブアルブミン',GRIA1:'AMPA受容体',GRIN1:'NMDA受容体',GABRA1:'GABA-A受容体',TH:'カテコールアミン合成',TPH2:'セロトニン合成'};
  const storageKey='marmoset-st-explorer-v2';
  let state={section:'T430',visible:[...defaults],active:'DRD1',mode:'gene',library:false,mappings:false,search:'',scope:'current',page:0};
  let sections={},catalogs={},union=[],unionSet=new Set(),availableSets={},ready=false,drawPending=false;
  const extras=window.MSI_ST_EXTRA||{};
  const isExtra=id=>!!window.MsiStPairs.getPairForSt(id)?.autoAreas;
  const bundledSections = new Set(['T462','T503',...Object.keys(extras)]);
  let selection=0, pendingSection='';
  const pairStatus=$('mx-pair-status');
  let unifiedSt = null, corticalReader = null;
  let msiViewer=null,msiLoadToken=0;
  const msiProjectCache=new Map();
  let roiPanel=null, roiHighlight=null, msiRead='loading';
  let layerPanel=null, msiSourceId=window.MSI_ST_ROUTE?.reference?.projectId||'', analysisMolecule='5-HT', activeLayerRegion='L1';
  const msiSources=()=>window.MsiStProject.layerSources(state.section);
  function analysisSource(){
    const sources=msiSources();
    return sources.find(source=>source.projectId===msiSourceId)||sources[0];
  }
  function currentPair(){
    const source=analysisSource();
    return registry.getPairForSt(state.section, source.mode==='reference' ? undefined : source.projectId);
  }
  function sectionLabel(pair){
    return pair.reviewLabel ? pair.reviewLabel+(pair.suggestedAreas.length?' · '+pair.suggestedAreas.join('・'):' · 近傍参照')
      : meta[pair.st].area;
  }
  function syncLayerPanel(){
    if(!layerPanel)return;
    const source=analysisSource(), roiSection=roiSectionData();
    layerPanel.update({section:state.section,gene:state.active,source,molecule:analysisMolecule,
      msiRows:window.MsiStProject.layerRows(roiSection,analysisMolecule),roiSection,
      msiStatus:$('mx-msi-load-status').textContent});
  }
  function showLayerRoi(region){
    activeLayerRegion=region;
    if(root.classList.contains('rc-active'))return;
    const row=window.MsiStProject.layerRows(roiSectionData(),analysisMolecule).find(r=>r.region===region);
    roiSelected=row?.roiId!=null?String(row.roiId):null;
    if(roiSelected)$('mx-roi-show').checked=true;
    $('mx-roi-overlay').toggleAttribute('hidden',!roiSectionData()||!$('mx-roi-show').checked);
    emphasizeRois();renderRoiDetail();
  }
  function renderAnalysisSource(){
    const source=analysisSource(),sources=msiSources(),select=$('mx-msi-source');
    if(select.dataset.st!==state.section){
      select.replaceChildren();
      for(const available of sources){
        const option=element('option','',available.section+(available.reviewLabel?'（'+available.reviewLabel+'）':available.mode==='reference'?'（同名層の参照）':'（登録ペア）'));
        option.value=available.projectId;select.append(option);
      }
      select.dataset.st=state.section;
    }
    select.value=source.projectId;$('mx-msi-source-field').hidden=sources.length<2;
    $('mx-msi-id').textContent=source.section;
  }
  let annotations={},annotationMetadata={},curated={},goJapanese={},searchIndex=new Map(),primarySearchIndex=new Map();
  const geneTypes={PROTEIN_CODING:'タンパク質を作る遺伝子','protein-coding':'タンパク質を作る遺伝子',ncRNA:'非コードRNA',PSEUDO:'偽遺伝子',pseudo:'偽遺伝子',pseudogene:'偽遺伝子',rRNA:'リボソームRNA',tRNA:'転移RNA',snRNA:'核内低分子RNA',snoRNA:'核小体低分子RNA',miscRNA:'非コードRNA',OTHER:'その他の遺伝子',other:'その他の遺伝子',unknown:'種類未確定'};
  const searchVocabulary={serotonin:'セロトニン',hydroxytryptamine:'セロトニン',dopamine:'ドーパミン',adrenergic:'アドレナリン ノルアドレナリン',norepinephrine:'ノルアドレナリン',glutamate:'グルタミン酸',glutamic:'グルタミン酸',aminobutyric:'GABA ギャバ',gaba:'GABA ギャバ',acetylcholine:'アセチルコリン',cholinergic:'アセチルコリン',histamine:'ヒスタミン',opioid:'オピオイド',oxytocin:'オキシトシン',receptor:'受容体',transporter:'輸送体 トランスポーター',channel:'チャネル',kinase:'キナーゼ リン酸化',ribosomal:'リボソーム',mitochondrial:'ミトコンドリア',collagen:'コラーゲン',olfactory:'嗅覚',immunoglobulin:'免疫グロブリン',uncharacterized:'機能未解明',pseudogene:'偽遺伝子'};
  function annotation(g){return annotations[g]||{};}
  function goTerms(g,aspect='molecularFunctions'){return annotation(g).go?.[aspect]||[];}
  function goLabel(term){const translated=goJapanese[term.id];return typeof translated==='string'?translated:translated?.label||term.name;}
  function usefulTerms(g){const terms=goTerms(g),specific=terms.filter(t=>!['GO:0005515','GO:0005488','GO:0003674'].includes(t.id));return (specific.length?specific:terms).slice(0,3);}
  function annotationType(g){const a=annotation(g);return a.name?(geneTypes[a.type]||a.type||'種類未確認'):'対応する注釈を未確認';}
  function shortDescription(g){const a=annotation(g);if(curated[g]?.shortLabel)return curated[g].shortLabel;if(a.name&&/uncharacterized|uncharacterised|uncharacterized LOC/i.test(a.name))return '機能未解明 · '+annotationType(g);return a.name||'名前・機能の注釈を未確認';}
  function roleDescription(g){const a=annotation(g);if(curated[g]?.description)return curated[g].description;if(!a.name)return a.oldIdStatus==='DISCONTINUED_GENE_ID'?'STには収録されていますが、対応するNCBIの旧IDは廃止されています。現行の遺伝子との対応・機能は未確認です。':'STには収録されていますが、現行のマーモセット遺伝子情報との対応を確認できていません。名前・機能は未確認です。';if(/uncharacteri[sz]ed/i.test(a.name))return annotationType(g)+'として登録されています。詳しい機能はまだ注釈されていません。';const mf=usefulTerms(g),bp=goTerms(g,'biologicalProcesses').slice(0,2),terms=mf.length?mf:bp;return annotationType(g)+'です。'+(terms.length?'機能注釈には「'+terms.map(goLabel).join('」「')+'」が登録されています（推定を含みます）。':'正式名称は「'+a.name+'」。日本語の詳しい役割説明は未整備です。');}
  function expandSearchText(text){text=text.toLowerCase();for(const [en,ja] of Object.entries(searchVocabulary))if(text.includes(en))text+=' '+ja;return text.toLowerCase();}
  function buildSearchIndex(){searchIndex=new Map();primarySearchIndex=new Map();for(const g of union){const a=annotation(g),c=curated[g]||{},terms=['molecularFunctions','biologicalProcesses','cellularComponents'].flatMap(k=>goTerms(g,k));const primary=expandSearchText([g,a.symbol,a.name,a.geneId,...(a.aliases||[]),...(a.alternateNames||[]),annotationType(g),c.shortLabel,c.description,c.category].filter(Boolean).join(' '));primarySearchIndex.set(g,primary);searchIndex.set(g,primary+' '+expandSearchText(terms.flatMap(t=>[t.name,goLabel(t)]).join(' ')));}}
  function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=text;return node;}
  function sourceLink(text,url){const link=element('a','',text);link.href=url;link.target='_blank';link.rel='noopener noreferrer';return link;}
  function sourceDetails(g){const a=annotation(g),c=curated[g],wrap=element('div','mx-info-sources');if(a.geneId)wrap.append(sourceLink('マーモセット：NCBI Gene ↗','https://www.ncbi.nlm.nih.gov/gene/'+encodeURIComponent(a.geneId)));if(c?.sourceUrl)wrap.append(sourceLink('役割説明の出典（ヒト参照）↗',c.sourceUrl));if(!a.geneId)wrap.append(sourceLink('NCBIで確認 ↗','https://www.ncbi.nlm.nih.gov/gene/?term='+encodeURIComponent(g+' AND txid9483[Organism]')));return wrap;}
  function appendAnnotationDetails(parent,g,{compact=false}={}){const a=annotation(g),c=curated[g];if(a.name)parent.append(element('p','mx-official-name','NCBI登録名：'+a.name));if(a.aliases?.length)parent.append(element('p','mx-official-name','別名：'+a.aliases.slice(0,12).join(' / ')));if(a.symbol&&a.symbol!==g)parent.append(element('p','mx-info-notice','ST表記 '+g+' → NCBI表記 '+a.symbol+'（'+(a.mappingKind==='replaced_gene_id'?'NCBIによる旧IDの置換':a.mappingKind==='gene_id'?'ID対応':'別名による対応')+'）'));const terms=usefulTerms(g);if(terms.length){parent.append(element('p','mx-official-name','機能注釈（GO）'));const list=element('div','mx-go-list');for(const t of terms){const term=sourceLink(goLabel(t),'https://amigo.geneontology.org/amigo/term/'+encodeURIComponent(t.id));term.className='mx-go-term';term.title=t.name+' · '+t.id+' · '+t.evidence;list.append(term);}parent.append(list);if(terms.some(t=>t.evidence==='IEA'))parent.append(element('p','mx-info-notice','IEAを含む注釈：計算による推定。実験での確認を意味しません。'));}if(c)parent.append(element('p','mx-info-notice','日本語の役割説明はヒト参照の一般的な分子機能です。'));parent.append(sourceDetails(g));if(!compact&&annotationMetadata.fetchedAt)parent.append(element('p','mx-official-name','遺伝子注釈：NCBI / Callithrix jacchus · 取得 '+new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo'}).format(new Date(annotationMetadata.fetchedAt))));}
  function renderGeneInfo(){const panel=$('mx-gene-info'),g=state.active;panel.replaceChildren();panel.hidden=!g||state.mode!=='gene';if(panel.hidden)return;const top=element('div','mx-info-top');top.append(element('h3','mx-info-heading',g+' · '+(curated[g]?.shortLabel||'遺伝子の説明')));const tags=element('div','mx-info-tags');tags.append(element('span','mx-info-tag',annotationType(g)));if(curated[g]?.category)tags.append(element('span','mx-info-tag',curated[g].category));top.append(tags);panel.append(top,element('p','mx-info-description',roleDescription(g)));appendAnnotationDetails(panel,g);}
  const pageSize=48,requests=new Map(),expressionCache=new Map(),catalogRequests=new Map();
  // GitHub Pages has no local API proxy; retrieve ST from the public endpoint.
  const direct=true;
  const upstream='https://db.genomics.cn/stomics/api/explore/api/';
  try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(saved){if(Object.hasOwn(meta,saved.section)){
    state.section=saved.section;
    if(msiSources().some(s=>s.projectId===saved.source))msiSourceId=saved.source;
  }if(Array.isArray(saved.visible))state.visible=[...new Set(saved.visible.filter(g=>typeof g==='string'&&g.length<200))];if(typeof saved.active==='string')state.active=saved.active;if(['gene','region','layer'].includes(saved.mode))state.mode=saved.mode;}}catch{}
  // An explicit entry link takes priority over the last viewed section.
  if(window.MSI_ST_ROUTE?.pair){
    const {pair,reference}=window.MSI_ST_ROUTE;
    state.section=pair.st;
    msiSourceId=(reference||pair).projectId;
  }
  if(isExtra(state.section))state.mode='region';
  function save(){try{localStorage.setItem(storageKey,JSON.stringify({section:state.section,source:analysisSource().projectId,visible:state.visible,active:state.active,mode:state.mode}));}catch{}}
  function announce(message,error=false){$('mx-status').textContent=message;$('mx-status').classList.toggle('mx-error',error);}
  function refreshUnion(){union=[...new Set(Object.values(catalogs).flat())].sort((a,b)=>a.localeCompare(b,'en'));unionSet=new Set(union);for(const [id,genes] of Object.entries(catalogs))availableSets[id]=new Set(genes);if(ready)buildSearchIndex();}
  const key=(id,g)=>id+'|'+g;
  let rawMap=false;
  const mapKey=(id,g)=>key(id,g)+(rawMap && isExtra(id)?'|raw':'');
  function entry(id,g){
    if(!g)return null;
    if(rawMap && isExtra(id))return expressionCache.get(mapKey(id,g))||{status:'unavailable'};
    if(extras[id]?.rawOnly?.includes(g))return {status:'unavailable'};
    if(availableSets[id]&&!availableSets[id].has(g))return {status:'unavailable'};return expressionCache.get(key(id,g))||{status:'idle'};}
  function makeReady(values){
    let max=0,min=Infinity,sum=0,positive=0,measured=0;
    for(const v of values){
      if(v===null)continue; // A source without this gene is unavailable, never a measured zero.
      if(!Number.isFinite(v)||v<0)throw Error('発現値の形式が正しくありません');
      measured++;if(v>0){positive++;min=Math.min(min,v);}max=Math.max(max,v);sum+=v;
    }
    if(!measured)throw Error('収録された発現値がありません');
    const pct=100*positive/measured;
    return {status:'ready',values,max,min:positive?min:0,positive,measured,missing:values.length-measured,percent:pct.toFixed(pct>0&&pct<.1?2:1),mean:sum/measured};
  }
  function decodeSparse(value,n){if(!value||!Array.isArray(value.indices)||!Array.isArray(value.values)||value.indices.length!==value.values.length)throw Error('APIから発現配列を取得できませんでした');const dense=new Array(n).fill(0),seen=new Set();for(let i=0;i<value.indices.length;i++){const index=value.indices[i],v=value.values[i];if(!Number.isInteger(index)||index<0||index>=n||seen.has(index)||!Number.isFinite(v)||v<0)throw Error('発現データと座標が一致しません');seen.add(index);dense[index]=v;}return dense;}
  async function request(url,options={}){const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60000);try{const r=await fetch(url,{...options,signal:controller.signal,credentials:'omit'});let data;try{data=await r.json();}catch{throw Error('データサーバーの応答を読み取れません');}if(!r.ok)throw Error(data.error?.message||data.message||(typeof data.error==='string'?data.error:'データ取得に失敗しました（'+r.status+'）'));return data;}catch(e){if(e.name==='AbortError')throw Error('取得がタイムアウトしました。再試行できます。');throw e;}finally{clearTimeout(timer);}}
  async function refreshCatalog(id){if(bundledSections.has(id))return;if(catalogRequests.has(id))return catalogRequests.get(id);const p=(async()=>{try{const result=await request(direct?upstream+'schema?id='+encodeURIComponent('MBCSTA_'+id):'/api/catalog?section='+id);const genes=direct?result.var:result.genes;if(!Array.isArray(genes)||!genes.length||genes.some(g=>typeof g!=='string'))throw Error('遺伝子一覧の形式が正しくありません');catalogs[id]=[...new Set([...catalogs[id],...genes])];refreshUnion();if(state.section===id){render();ensureGenes(id);}}catch(e){if(state.section===id)announce('保存済みの遺伝子一覧を使用中。一覧の更新に失敗しました：'+e.message,true);}finally{catalogRequests.delete(id);}})();catalogRequests.set(id,p);return p;}
  async function fetchGenes(id,genes){
    if(isExtra(id))return Object.fromEntries(genes.map(g=>[g,sections[id]?.genes[g]
      ?{status:'ready',values:sections[id].genes[g]}:{status:'unavailable'}]));
    if(id==='T462')return unifiedSt.fetchGenes(genes);
    if(id==='T503'){
      if(!corticalReader){
        corticalReader=window.MsiStData.createCortical(sections[id],catalogs[id],window.MSI_ST_T503_COUNTS)
          .catch(error=>{corticalReader=null;throw error;});
      }
      return (await corticalReader).fetchGenes(genes);
    }
    const n=sections[id].x.length;if(direct){const result=await request(upstream+'data',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'MBCSTA_'+id,embedding:[{name:'spatial'}],values:{measures:genes}})});const coords=result.embeddings?.[0]?.coordinates;if(!coords||coords.spatial_1?.length!==n||coords.spatial_2?.length!==n||coords.spatial_1.some((v,i)=>v!==sections[id].x[i])||coords.spatial_2.some((v,i)=>v!==sections[id].y[i]))throw Error('公開データの座標が保存済みの切片と一致しません');return Object.fromEntries(genes.map(g=>[g,{status:'ready',values:decodeSparse(result.values?.[g],n)}]));}const result=await request('/api/expression?section='+id+'&genes='+encodeURIComponent(genes.join(',')));if(result.section!==id||result.n!==n)throw Error('返却された切片と座標数を確認できません');return result.genes;}
  function ensureGenes(id,{retry=false}={}){
    if(!ready)return;
    const pending=state.visible.filter(g=>{const e=entry(id,g);return e.status==='idle'||(retry&&e.status==='error');});
    for(let i=0;i<pending.length;i+=12){
      const batch=pending.slice(i,i+12),requestKey=id+'|'+batch.join(',');
      if(requests.has(requestKey))continue;
      const loading={status:'loading'};
      for(const g of batch)expressionCache.set(key(id,g),loading);
      const p=(async()=>{
        try{
          const result=await fetchGenes(id,batch),received=[];
          for(const g of batch){
            // A verified local ROI panel may have populated the map during this request.
            if(expressionCache.get(key(id,g))!==loading)continue;
            const r=result?.[g];
            if(r?.status==='unavailable'){expressionCache.set(key(id,g),{status:'unavailable'});continue;}
            if(r?.status!=='ready'||!Array.isArray(r.values)||r.values.length!==sections[id].x.length)throw Error(g+'の発現配列を確認できません');
            expressionCache.set(key(id,g),makeReady(r.values));
            received.push(g);
          }
          if(state.section===id&&received.length)announce(received.join('・')+'の実データを読み込みました。');
        }catch(e){
          const failed=batch.filter(g=>expressionCache.get(key(id,g))===loading);
          for(const g of failed)expressionCache.set(key(id,g),{status:'error',message:e.message});
          if(state.section===id&&failed.length)announce('発現値を取得できませんでした。再試行してください。'+e.message,true);
        }finally{requests.delete(requestKey);if(state.section===id)render();}
      })();
      requests.set(requestKey,p);
    }
    if(pending.length&&state.section===id)render();
  }
  function displayNumber(v){return Number.isInteger(v)?v.toLocaleString():Number(v.toPrecision(4)).toString();}
  const stRangeStorage='marmoset-st-display-ranges-v1',stRanges=new Map();
  try{const saved=JSON.parse(localStorage.getItem(stRangeStorage)||'{}');for(const [id,value] of Object.entries(saved)){if(id.length>300||!value||!['auto','p99','manual'].includes(value.mode))continue;if(value.mode==='manual'&&(!Number.isFinite(value.min)||!Number.isFinite(value.max)||value.min<0||value.min>=value.max))continue;stRanges.set(id,{mode:value.mode,min:value.min,max:value.max,scale:value.scale==='log1p'?'log1p':'linear'});}}catch{}
  function saveStRanges(){try{localStorage.setItem(stRangeStorage,JSON.stringify(Object.fromEntries(stRanges)));}catch{}}
  function stRange(id,g,e=entry(id,g)){const config=stRanges.get(mapKey(id,g))||{mode:'auto',scale:'linear'};if(e?.status!=='ready'||!e.positive)return {...config,min:0,max:1};if(config.mode==='manual')return config;let maximum=e.max;if(config.mode==='p99'){if(e.positiveP99===undefined){const sorted=e.values.filter(v=>v>0).sort((a,b)=>a-b),position=(sorted.length-1)*.99,lower=Math.floor(position),fraction=position-lower;e.positiveP99=sorted[lower]*(1-fraction)+sorted[Math.min(lower+1,sorted.length-1)]*fraction;}maximum=e.positiveP99;}return {...config,min:e.min<maximum?e.min:0,max:maximum};}
  function stRangeFraction(value,range){const clipped=Math.max(range.min,Math.min(range.max,value));if(range.scale==='log1p'){const low=Math.log1p(range.min),high=Math.log1p(range.max);return high>low?(Math.log1p(clipped)-low)/(high-low):.5;}return range.max>range.min?(clipped-range.min)/(range.max-range.min):.5;}
  function updateStLegend(){if(state.mode!=='gene'||!state.active)return;const e=entry(state.section,state.active);if(e?.status!=='ready')return;const range=stRange(state.section,state.active,e);$('mx-min').textContent=displayNumber(range.min);$('mx-max').textContent=displayNumber(range.max);$('mx-legend-wrap').title='表示レンジ '+displayNumber(range.min)+'–'+displayNumber(range.max)+' · '+(range.scale==='log1p'?'log1p':'線形')+' · 値0は灰色 · 領域で未収録は斜線';}
  let stControlContext='',stControlEntry=null,stRangeExpanded=false;
  try{stRangeExpanded=localStorage.getItem('marmoset-st-range-expanded')==='true';}catch{}
  function updateStControls({preserveDraft=false}={}){const panel=$('mx-st-controls');if(!panel||panel.hidden)return;const e=entry(state.section,state.active),available=e?.status==='ready'&&e.positive>0,range=stRange(state.section,state.active,e),low=$('mx-st-range-min'),high=$('mx-st-range-max');if(!low)return;for(const node of panel.querySelectorAll('input,select,button'))node.disabled=!available;const focused=document.activeElement;if(!preserveDraft||focused!==low)low.value=String(range.min);if(!preserveDraft||focused!==high)high.value=String(range.max);const domain=Math.max(e?.max||0,range.max,1),step=Number((domain/1000).toPrecision(8));for(const [id,value]of [['mx-st-range-low',range.min],['mx-st-range-high',range.max]]){const input=$(id);input.min='0';input.max=String(domain);input.step=String(step);input.value=String(value);input.setAttribute('aria-valuetext',displayNumber(value));}$('mx-st-range-scale').value=range.scale;$('mx-st-range-state').textContent=range.mode==='manual'?'手動':range.mode==='p99'?'自動・正値P99':'自動・全範囲';$('mx-st-range-note').textContent=available?'表示する色の範囲を調整します。下限以下は低値色、上限以上は高値色。値0は灰色、領域で未収録は斜線。全領域に共通の表示レンジを適用します。元の発現値・検出率は変わりません。':e?.status==='ready'?'収録されたbinはすべて値0のため、調整できる発現分布がありません。':e?.status==='unavailable'?'この切片では未収録のため、表示レンジを調整できません。':e?.status==='error'?'発現データの取得後に調整できます。':'発現データの読み込み後に調整できます。';if(Number.isFinite(low.valueAsNumber)&&Number.isFinite(high.valueAsNumber)&&low.valueAsNumber>=0&&low.valueAsNumber<high.valueAsNumber){$('mx-st-range-error').textContent='';low.removeAttribute('aria-invalid');high.removeAttribute('aria-invalid');}updateStLegend();}
  function commitStRangeInputs(){const low=$('mx-st-range-min'),high=$('mx-st-range-max'),minimum=low.valueAsNumber,maximum=high.valueAsNumber,valid=Number.isFinite(minimum)&&Number.isFinite(maximum)&&minimum>=0&&minimum<maximum;low.setAttribute('aria-invalid',String(!valid));high.setAttribute('aria-invalid',String(!valid));$('mx-st-range-error').textContent=valid?'':'0以上の数値で、下限を上限より小さくしてください。';if(!valid)return;const prior=stRange(state.section,state.active);stRanges.set(mapKey(state.section,state.active),{mode:'manual',min:minimum,max:maximum,scale:prior.scale});saveStRanges();updateStControls({preserveDraft:true});scheduleDraw();}
  function setStRangePreset(mode){const prior=stRange(state.section,state.active);stRanges.set(mapKey(state.section,state.active),{mode,scale:prior.scale});saveStRanges();$('mx-st-range-error').textContent='';$('mx-st-range-min').removeAttribute('aria-invalid');$('mx-st-range-max').removeAttribute('aria-invalid');updateStControls();scheduleDraw();}
  function renderStControls(){const panel=$('mx-st-controls');if(!panel)return;panel.hidden=state.mode!=='gene'||!state.active;if(panel.hidden)return;const context=mapKey(state.section,state.active),e=entry(state.section,state.active);if(context===stControlContext&&e===stControlEntry){updateStControls({preserveDraft:true});return;}stControlContext=context;stControlEntry=e;panel.replaceChildren();const disclosure=element('details','mx-st-range-disclosure'),summary=element('summary','mx-st-range-summary'),body=element('div','mx-st-range-body');disclosure.open=stRangeExpanded;summary.setAttribute('aria-label','STのレンジ調整');disclosure.addEventListener('toggle',()=>{stRangeExpanded=disclosure.open;try{localStorage.setItem('marmoset-st-range-expanded',String(stRangeExpanded));}catch{}});const top=element('div','mx-st-range-top'),title=element('strong','','ST表示レンジ'),status=element('span','mx-subtle');status.id='mx-st-range-state';top.append(title,status);summary.append(top);disclosure.append(summary,body);panel.append(disclosure);const fields=element('div','mx-st-range-fields');for(const [id,text,sliderId]of [['mx-st-range-min','下限','mx-st-range-low'],['mx-st-range-max','上限','mx-st-range-high']]){const group=element('div','mx-st-range-field'),label=element('label','',text);label.htmlFor=id;const input=element('input');input.type='number';input.id=id;input.min='0';input.step='any';input.setAttribute('aria-label','ST表示レンジの'+text);input.addEventListener('input',commitStRangeInputs);const slider=element('input');slider.type='range';slider.id=sliderId;slider.setAttribute('aria-label','ST表示レンジの'+text+'スライダー');slider.addEventListener('input',()=>{const range=stRange(state.section,state.active),step=Number(slider.step);input.value=String(id==='mx-st-range-min'?Math.max(0,Math.min(slider.valueAsNumber,range.max-step)):Math.max(slider.valueAsNumber,range.min+step));commitStRangeInputs();});group.append(label,input,slider);fields.append(group);}const actions=element('div','mx-st-range-actions'),auto=element('button','','全範囲に戻す'),p99=element('button','','正値P99');auto.type=p99.type='button';auto.id='mx-st-range-auto';p99.id='mx-st-range-p99';auto.addEventListener('click',()=>setStRangePreset('auto'));p99.addEventListener('click',()=>setStRangePreset('p99'));p99.title='正の発現値の99パーセンタイルを表示上限にします';const scale=element('select');scale.id='mx-st-range-scale';scale.setAttribute('aria-label','ST表示レンジの変換');for(const [value,label]of [['linear','線形'],['log1p','log1p（弱い発現を見やすく）']]){const option=element('option','',label);option.value=value;scale.append(option);}scale.addEventListener('change',()=>{const prior=stRange(state.section,state.active);stRanges.set(mapKey(state.section,state.active),{...prior,scale:scale.value});saveStRanges();updateStControls({preserveDraft:true});scheduleDraw();});actions.append(auto,p99,scale);const error=element('p','mx-error');error.id='mx-st-range-error';error.setAttribute('role','status');const note=element('p','mx-st-range-note');note.id='mx-st-range-note';body.append(fields,actions,error,note);updateStControls();}
  function color(token){const probe=document.createElement('span');probe.style.cssText='display:none;color:var('+token+')';root.append(probe);const value=getComputedStyle(probe).color;probe.remove();return value;}
  const heat=t=>{const stops=[[55,108,199],[32,168,172],[245,202,78],[237,103,60]],v=Math.max(0,Math.min(.99999,t))*3,i=Math.floor(v),f=v-i;return 'rgb('+stops[i].map((n,j)=>Math.round(n*(1-f)+stops[Math.min(3,i+1)][j]*f)).join(',')+')';};
  const categoryColors=['#4f7dc9','#329f9a','#c48a3b','#a96db7','#dd7963','#75a24e','#8c80d2','#3e9cc2','#c46e98','#a39850'];
  function categorical(name){let h=0;for(const c of name)h=(h*31+c.charCodeAt(0))>>>0;return categoryColors[h%categoryColors.length];}
  let roiSection='',roiSelected=null,roiHovered=null;
  const roiSectionData=()=>msiRoiData.sections[analysisSource().section];
  function roiCountText(roi){if(roi.available===false)return '算出不可';return Number.isInteger(roi.measuredCount)?roi.measuredCount.toLocaleString()+'測定点':'測定点数未確認';}
  function emphasizeRois(){const target=roiHovered||roiSelected;$('mx-roi-overlay').querySelectorAll('[data-roi]').forEach(shape=>{shape.classList.toggle('is-emphasized',shape.dataset.roi===target);shape.classList.toggle('is-muted',!!target&&shape.dataset.roi!==target);});$('mx-roi-list').querySelectorAll('[data-roi]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.roi===roiSelected)));}
  function renderRoiDetail(){const panel=$('mx-roi-inspection'),data=roiSectionData(),roi=data?.rois.find(r=>String(r.id)===roiSelected);panel.replaceChildren();if(!data){panel.append(element('span','','MSI・ROIを読み込むと登録ROIを確認できます。'));return;}if(!roi){panel.append(element('span','',data.rois.length?'画像のROIにカーソルを合わせると名前を表示します。一覧または輪郭をクリックして選択。':'この切片には登録ROIがありません。'));return;}panel.append(element('strong','',roi.name));if(roi.available===false)panel.append(element('div','mx-info-notice',roi.reason||'層の境界を確認してください。'));const clear=element('button','mx-roi-clear','選択を解除');clear.type='button';clear.addEventListener('click',()=>{roiSelected=null;emphasizeRois();renderRoiDetail();});panel.append(clear,element('div','',(roi.kind==='cortical-layer'?roi.definition:roi.polygons.length+'箇所')+' · '+roiCountText(roi)),element('div','mx-roi-note','測定点数：保存済みMSIラスタで、ROI内にある測定座標の数。発現量や濃度ではありません。'));}
  function selectRoi(id){roiPanel?.pick('MSI',id);roiSelected=roiSelected===id?null:id;if(roiSelected){
    $('mx-roi-show').checked=true;
    const row=window.MsiStProject.layerRows(roiSectionData(),analysisMolecule).find(r=>r.roiId!=null&&String(r.roiId)===id);
    if(row && /^L[1-6]$/.test(row.region)){activeLayerRegion=row.region;layerPanel?.setGroup(row.region);}
  }$('mx-roi-overlay').toggleAttribute('hidden',!$('mx-roi-show').checked);emphasizeRois();renderRoiDetail();}
  function hideRoiTooltip(){roiHovered=null;$('mx-roi-tooltip').hidden=true;emphasizeRois();}
  function showRoiTooltip(roi,event){roiHovered=String(roi.id);const tip=$('mx-roi-tooltip');tip.replaceChildren(element('strong','',roi.name),element('div','',(roi.kind==='cortical-layer'?roi.definition:roi.polygons.length+'箇所')+' · '+roiCountText(roi)),element('div','mx-inspect-meta',analysisSource().section+' · MSI登録ROI'));tip.hidden=false;const rect=$('mx-msi-surface').getBoundingClientRect();tip.style.left=Math.max(6,Math.min(event.clientX-rect.left+14,rect.width-tip.offsetWidth-6))+'px';tip.style.top=Math.max(6,Math.min(event.clientY-rect.top+14,rect.height-tip.offsetHeight-6))+'px';emphasizeRois();}
  function renderMsiRois() {
    const section = analysisSource().section;
    if (section === roiSection) return;
    roiSection = section; roiSelected = null; roiHovered = null;
    const data = roiSectionData(), svg = $('mx-roi-overlay'), list = $('mx-roi-list');
    svg.replaceChildren(); list.replaceChildren(); $('mx-roi-tooltip').hidden = true;
    svg.toggleAttribute('hidden', !data || !$('mx-roi-show').checked);
    const rois = data?.rois || [];
    $('mx-roi-count').textContent = data ? rois.length + ' ROI' : 'ROI未読込';
    $('mx-roi-show').disabled = !data;
    if (data) { svg.setAttribute('viewBox', '0 0 ' + data.displayWidth + ' ' + data.displayHeight); svg.setAttribute('aria-label', section + 'のROI領域と輪郭'); }
    for (const roi of rois) {
      const id = String(roi.id), button = element('button', '', '');
      button.type = 'button'; button.dataset.roi = id;
      button.setAttribute('aria-label', roi.name + 'のROIを選択'); button.setAttribute('aria-pressed', 'false');
      button.title = roi.definition || roi.name;
      const swatch = element('span', 'mx-roi-dot'); swatch.style.backgroundColor = roi.color;
      button.append(swatch, document.createTextNode(roi.name + (roi.kind === 'cortical-layer' ? '（層）' : roi.polygons.length > 1 ? ' (' + roi.polygons.length + ')' : '')));
      button.addEventListener('click', () => selectRoi(id)); list.append(button);
      const appendShape = shape => {
        shape.dataset.roi = id; shape.setAttribute('class', 'mx-roi-shape'); shape.setAttribute('aria-label', roi.name);
        shape.addEventListener('pointermove', event => showRoiTooltip(roi, event));
        shape.addEventListener('pointerleave', hideRoiTooltip); shape.addEventListener('click', () => selectRoi(id)); svg.append(shape);
      };
      if (roi.kind === 'cortical-layer' && roi.areaPath) {
        const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        shape.setAttribute('d', roi.areaPath); shape.setAttribute('fill', roi.color); shape.setAttribute('stroke', 'none');
        shape.style.pointerEvents = 'fill'; appendShape(shape);
      }
      for (const polygon of roi.polygons) {
        const shape = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        shape.setAttribute('points', polygon.map(point => point.join(',')).join(' '));
        shape.setAttribute('fill', roi.kind === 'cortical-layer' ? 'none' : roi.color); shape.setAttribute('stroke', roi.color);
        if (roi.kind === 'cortical-layer') { shape.style.fillOpacity = '0'; shape.style.pointerEvents = 'stroke'; }
        appendShape(shape);
      }
    }
    renderRoiDetail();
  }
  $('mx-roi-show').addEventListener('change',()=>{$('mx-roi-overlay').toggleAttribute('hidden',!$('mx-roi-show').checked);hideRoiTooltip();});
  $('mx-msi-surface').addEventListener('pointerleave',hideRoiTooltip);
  function syncRoiComparison() {
    if(!ready || !roiPanel || !sections[state.section]) return;
    const source=analysisSource(), section=sections[state.section];
    roiPanel.bind({
      source,section,token:msiLoadToken,sources:msiSources(),loading:msiRead==='loading',
      loaded:msiRead==='ready'?msiProjectCache.get(source.projectId):null,
      catalog:catalogs[section.id]
    });
  }
  function msiLoadNotice(message,status='loading'){
    msiRead=status;
    syncRoiComparison();
    const notice=$('mx-msi-load-status');
    if(notice){notice.textContent=message;notice.classList.toggle('mx-error',status==='error');}
    $('mx-msi-surface').setAttribute('aria-busy',String(status==='loading'));
    syncLayerPanel();
  }
  function clearMsiView(){
    msiViewer?.destroy();msiViewer=null;
    const canvas=$('mx-msi-canvas');
    canvas.hidden=true;
    canvas.width=canvas.width;
    canvas.setAttribute('aria-label','MSIデータは未表示');
    $('mx-msi-image').hidden=true;
    $('mx-msi-image').removeAttribute('src');
    $('mx-msi-controls').replaceChildren();
    // A controller that failed during creation may not have returned destroy().
    $('mx-msi-surface').querySelectorAll('.mx-msi-message').forEach(node=>node.remove());
    $('mx-msi-heading').textContent='MSI';
    $('mx-msi-summary').textContent='MSI・ROIを読み込み中';
    for(const section of Object.keys(msiRoiData.sections))delete msiRoiData.sections[section];
    roiSection='';renderMsiRois();
  }
  async function loadMsiSection({force=false}={}){
    const id=state.section,pair=analysisSource(),section=pair.section,token=++msiLoadToken;
    clearMsiView();
    msiLoadNotice(section+'の保存済みMSI・ROIを読み込んでいます。');
    try{
      if(!pair||typeof window.MsiStProject?.load!=='function')throw Error('MSIの読み込み機能を確認できません。ページを再読み込みしてください。');
      if(force)msiProjectCache.delete(pair.projectId);
      const loaded=msiProjectCache.get(pair.projectId)||await window.MsiStProject.load(pair.projectId,pair.mode==='reference'?{referenceFor:id}:{});
      // A later section selection or reload always wins, including A → B → A.
      if(token!==msiLoadToken||state.section!==id)return;
      if(!loaded?.msiValues?.sections?.[section]||!loaded.msiValues.molecules?.length||!Array.isArray(loaded.roiData?.sections?.[section]?.rois)){
        throw Error('保存済みMSI・ROIの形式を確認できませんでした。');
      }
      const roiData=structuredClone(loaded.roiData.sections[section]);
      for(const roi of roiData.rois)if(Array.isArray(roi.color))roi.color='rgb('+roi.color.join(',')+')';
      msiViewer=window.createMsiViewer({root,data:loaded.msiValues,section,onSingleMolecule(molecule){
        analysisMolecule=molecule;syncLayerPanel();
      }});
      if(msiViewer.singleMolecule())analysisMolecule=msiViewer.singleMolecule();
      msiRoiData.sections[section]=roiData;
      msiProjectCache.set(pair.projectId,loaded);
      roiSection='';renderMsiRois();showLayerRoi(activeLayerRegion);
      msiLoadNotice(section+'の保存済みMSI・ROIを表示中。個別ページで保存した変更は「MSI・ROIを再読込」で反映できます。','ready');
    }catch(error){
      if(token!==msiLoadToken||state.section!==id)return;
      clearMsiView();
      $('mx-msi-summary').textContent='MSI・ROIは未表示';
      msiLoadNotice(section+'のMSI・ROIを表示できません。'+String(error?.message||error),'error');
    }
  }
  $('mx-msi-source').addEventListener('change',event=>{
    switchSource(event.target.value);
  });
  $('mx-msi-reload')?.addEventListener('click',()=>loadMsiSection({force:true}));
  let stHoverFrame=0,stPointer=null,stHovered=null,stPinned=null,stInspectionContext='';
  const stContext=()=>mapKey(state.section,state.active)+'|'+state.mode+'|'+(state.mode==='gene'?state.active:'');
  function stLabel(annotation,index){const label=annotation?.categories?.[annotation.values[index]];return label==null||label===''?'注釈なし':label==='None'?'注釈なし（None）':label;}
  function stDescription(point){
    const c=$('mx-st-canvas'),s=c._section,i=point[2],a=entry(s.id,state.active);
    const source=s.sources?.find(source=>i>=source.offset&&i<source.offset+source.n);
    const value=state.mode==='gene'&&a?.status==='ready'
      ?state.active+' = '+(a.values[i]===null?'この領域では未収録':displayNumber(a.values[i])):null;
    return {section:s.id,index:i,source:source?.label||'皮質',region:stLabel(s.region,i),layer:stLabel(s.layer,i),coordinate:'ST座標 x='+displayNumber(s.x[i])+', y='+displayNumber(s.y[i]),value};
  }
  function stText(info){return info.section+' · '+info.source+' · 領域 '+info.region+' · 皮質層 '+info.layer+(info.value?' · '+info.value:'')+' · '+info.coordinate;}

  function renderStCategories(){const list=$('mx-st-categories');list.replaceChildren();if(!ready||state.mode==='gene')return;const annotation=state.mode==='layer'?sections[state.section].layer:sections[state.section].region;for(const name of annotation.categories){const item=element('span','mx-category'),swatch=element('span','mx-category-swatch');swatch.style.backgroundColor=categorical(name);item.append(swatch,document.createTextNode(name==='None'?'注釈なし':name));list.append(item);}}
  function renderStInspection(){const panel=$('mx-st-inspection');if(!panel)return;const point=stPinned||stHovered;panel.replaceChildren();if(!point){panel.append(element('span','mx-inspect-text','STの点にカーソルを合わせると領域・皮質層を表示します。クリック / タップで固定。'));return;}const info=stDescription(point);panel.append(element('span','mx-inspect-text',(stPinned?'固定：':'カーソル位置：')+stText(info)));if(stPinned){const clear=element('button','mx-inspect-clear','固定を解除');clear.type='button';clear.addEventListener('click',()=>clearStInspection());panel.append(clear);}}
  function showStMarker(point){const marker=$('mx-st-marker');if(!marker)return;marker.hidden=!point;if(point){marker.style.left=point[0]+'px';marker.style.top=point[1]+'px';marker.classList.toggle('is-pinned',!!stPinned&&!stHovered);}}
  function hideStTooltip(){const tooltip=$('mx-st-tooltip');if(tooltip)tooltip.hidden=true;$('mx-st-canvas').removeAttribute('aria-describedby');}
  function clearStInspection(){if(stHoverFrame)cancelAnimationFrame(stHoverFrame);stHoverFrame=0;stPointer=null;stHovered=null;stPinned=null;hideStTooltip();showStMarker(null);renderStInspection();}
  function syncStInspection(){const context=stContext();if(context===stInspectionContext)return;stInspectionContext=context;clearStInspection();$('mx-st-canvas')._points=null;}
  function nearestStPoint(clientX,clientY){const c=$('mx-st-canvas');if(!ready||!c._points||c._context!==stContext())return null;const rect=c.getBoundingClientRect(),x=clientX-rect.left,y=clientY-rect.top,radius=c._hitRadius;let closest=null,best=Infinity;for(const point of c._points){const dx=point[0]-x,dy=point[1]-y;if(Math.abs(dx)>radius||Math.abs(dy)>radius)continue;const distance=dx*dx+dy*dy;if(distance<best){best=distance;closest=point;}}return closest;}
  function showStTooltip(point){const tooltip=$('mx-st-tooltip');if(!tooltip)return;const info=stDescription(point),primary=state.mode==='layer'?'皮質層 '+info.layer:'領域 '+info.region,secondary=state.mode==='layer'?'領域 '+info.region:'皮質層 '+info.layer;tooltip.replaceChildren(element('strong','mx-inspect-title',primary),element('div','mx-inspect-row',secondary));if(info.value)tooltip.append(element('div','mx-inspect-row',info.value));tooltip.append(element('div','mx-inspect-meta',info.section+' · '+info.source+' · '+info.coordinate));tooltip.hidden=false;const rect=$('mx-st-canvas').getBoundingClientRect(),tw=tooltip.offsetWidth,th=tooltip.offsetHeight;tooltip.style.left=Math.max(6,Math.min(point[0]+14,rect.width-tw-6))+'px';tooltip.style.top=Math.max(6,Math.min(point[1]+14,rect.height-th-6))+'px';$('mx-st-canvas').setAttribute('aria-describedby','mx-st-tooltip');}
  function inspectStPointer(){stHoverFrame=0;if(!stPointer)return;const point=nearestStPoint(stPointer.x,stPointer.y),changed=point?.[2]!==stHovered?.[2];stHovered=point;if(point)showStTooltip(point);else hideStTooltip();showStMarker(point||stPinned);if(changed&&!stPinned)renderStInspection();}
  function draw(canvas,s,g,mode='gene',mini=false){if(!canvas||!s)return;const rect=canvas.getBoundingClientRect(),w=rect.width,h=rect.height;if(!w||!h)return;const dpr=Math.min(devicePixelRatio||1,2);canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);ctx.clearRect(0,0,w,h);const b=s.bounds,padding=mini?8:22,scale=Math.min((w-padding*2)/(b[1]-b[0]+2),(h-padding*2)/(b[3]-b[2]+2)),ox=(w-(b[1]-b[0])*scale)/2,oy=(h-(b[3]-b[2])*scale)/2,dot=Math.max(mini?.65:1,scale*.82),e=entry(s.id,g),zero=color('--mx-zero'),missing=color('--mx-missing'),hatch=color('--mx-muted'),annotation=mode==='layer'?s.layer:s.region;const range=stRange(s.id,g,e),points=[];ctx.globalAlpha=mode==='gene'&&e?.status!=='ready'?.25:1;
    for(let i=0;i<s.x.length;i++){const x=ox+(s.x[i]-b[0])*scale,y=oy+(b[3]-s.y[i])*scale;let fill=zero;if(mode==='gene'){if(e?.status==='ready'){if(e.values[i]===null)fill=missing;else if(e.values[i]>0)fill=heat(stRangeFraction(e.values[i],range));}}else fill=categorical(annotation.categories[annotation.values[i]]);if (!mini && roiHighlight) ctx.globalAlpha=roiHighlight.has(i)?1:.12;
      ctx.fillStyle=fill;ctx.fillRect(x-dot/2,y-dot/2,dot,dot);if(mode==='gene'&&e?.status==='ready'&&e.values[i]===null&&!mini){ctx.strokeStyle=hatch;ctx.lineWidth=.6;ctx.beginPath();ctx.moveTo(x-dot/2,y+dot/2);ctx.lineTo(x+dot/2,y-dot/2);ctx.stroke();}if(!mini)points.push([x,y,i]);}ctx.globalAlpha=1;if(!mini){canvas._roiTransform={scale,ox,oy,minX:b[0],maxY:b[3]};
      roiPanel?.redraw();
      canvas._points=points;canvas._section=s;canvas._context=stContext();canvas._hitRadius=Math.max(dot,scale)/2+.15;canvas.setAttribute('aria-label',analysisSource().section+'と比較する'+s.id+'、'+(mode==='gene'?g+' '+(e?.status==='ready'?'発現値':'データ未表示'):mode==='layer'?'皮質層':'領域注釈')+'、'+s.x.length+'空間bin。カーソルで注釈、クリックで固定。');if(stPinned)stPinned=points[stPinned[2]];if(stHovered)stHovered=points[stHovered[2]];showStMarker(stHovered||stPinned);if(stHovered)showStTooltip(stHovered);if(stPinned||stHovered)renderStInspection();}}
  function scheduleDraw(){if(drawPending)return;drawPending=true;requestAnimationFrame(()=>{drawPending=false;if(!ready)return;const s=sections[state.section];draw($('mx-st-canvas'),s,state.active,state.active?state.mode:(state.mode==='gene'?'region':state.mode));root.querySelectorAll('canvas[data-gene]').forEach(c=>draw(c,s,c.dataset.gene,'gene',true));});}
  // A new pair is activated atomically. Until its ST has passed the integrity
  // checks the previous maps, URL, measurements and settings stay together.
  function switchSource(projectId){
    if(!msiSources().some(s=>s.projectId===projectId))return;
    // Invalidate any ST fetch still in flight before changing MSI alone.
    ++selection;
    pendingSection='';
    pairStatus.hidden=true;
    msiSourceId=projectId;
    loadMsiSection();render();save();
  }
  async function switchSection(keyValue,initial=false){
    const pair=choices.get(keyValue);
    if(!pair)return;
    const id=pair.st;
    if(!initial && ready && id===state.section){
      switchSource(pair.projectId);
      return;
    }
    const current=++selection;
    pendingSection=keyValue;
    $('mx-pair-select').value=keyValue;
    pairStatus.hidden=true;
    if(isExtra(id) && !sections[id]){
      pairStatus.hidden=false;
      pairStatus.textContent=id+' のST座標・領域を確認中…'+(ready?'　現在の表示は '+state.section+' です。':'');
      try {
        const s=await window.MsiStExtra.load(id);
        if(current!==selection)return;
        for(const [g,v] of Object.entries(s.genes))expressionCache.set(key(id,g),makeReady(v));
        for(const [g,v] of Object.entries(s.verifiedCounts))expressionCache.set(key(id,g)+'|raw',{...makeReady(v),verified:true});
        sections[id]=s;
      }catch(error){
        if(current!==selection)return;
        pendingSection='';
        $('mx-pair-select').value=pairKey(currentPair());
        const retry=element('button','',id+' を再読込');
        retry.type='button';retry.onclick=()=>switchSection(keyValue,initial);
        pairStatus.textContent=id+' の読込失敗。'+error.message+(ready?'　表示中は '+state.section+' です。':'　別の切片も選択できます。');
        pairStatus.append(' ',retry);
        return;
      }
    }
    pendingSection='';
    pairStatus.hidden=true;
    const previous=state.section;
    if(!initial)msiSourceId=pair.projectId;
    state.section=id;state.page=0;
    rawMap=!!Object.keys(sections[id].verifiedCounts||{}).length;
    if(isExtra(id))state.mode='region';
    else if(isExtra(previous)&&state.active&&state.mode==='region')state.mode='gene';
    ready=true;
    if(!initial)loadMsiSection();
    render();
    syncRoiComparison();
    if(isExtra(id))roiPanel.toggle(true);
    if(!initial)save();
    ensureGenes(id);refreshCatalog(id);
    announce(initial?Object.keys(meta).length+'切片・'+union.length.toLocaleString()+'遺伝子を検索できます。':
      analysisSource().section+'と'+id+'に切り替えました。');
  }
  function chooseGene(g){state.active=g;state.mode='gene';render();save();ensureGenes(state.section);}
  function toggleGene(g,on){if(on&&!state.visible.includes(g))state.visible.push(g);if(!on)state.visible=state.visible.filter(v=>v!==g);if(!state.visible.includes(state.active))state.active=state.visible[0]||null;if(on){state.active=g;state.mode='gene';}if(!state.active&&state.mode==='gene')state.mode='region';render();save();ensureGenes(state.section);announce(g+(on?'を追加しました。':'を非表示にしました。'));}
  function resultGenes(){let list=state.scope==='union'?union:state.scope==='selected'?state.visible:state.scope==='recommended'?defaults:(catalogs[state.section]||[]);const q=state.search.trim().toUpperCase();if(q){const tokens=q.toLowerCase().split(/\s+/);list=list.filter(g=>tokens.every(token=>(searchIndex.get(g)||g.toLowerCase()).includes(token)));list=[...list].sort((a,b)=>{const x=a.toUpperCase(),y=b.toUpperCase();return (x===q?0:x.startsWith(q)?1:tokens.every(t=>(primarySearchIndex.get(a)||'').includes(t))?2:3)-(y===q?0:y.startsWith(q)?1:tokens.every(t=>(primarySearchIndex.get(b)||'').includes(t))?2:3)||a.localeCompare(b,'en');});}else{const chosen=new Set(defaults);list=[...list].sort((a,b)=>(chosen.has(b)?1:0)-(chosen.has(a)?1:0)||a.localeCompare(b,'en'));}return list;}
  function renderLibrary(){const list=$('mx-library-list');list.replaceChildren();if(!ready)return;const found=resultGenes(),pages=Math.max(1,Math.ceil(found.length/pageSize));state.page=Math.min(state.page,pages-1);const offset=state.page*pageSize;for(const g of found.slice(offset,offset+pageSize)){const row=element('div','mx-library-result'),label=element('label','mx-library-item');const checkbox=document.createElement('input');checkbox.type='checkbox';checkbox.checked=state.visible.includes(g);checkbox.setAttribute('aria-label',g+'を表示');checkbox.addEventListener('change',()=>toggleGene(g,checkbox.checked));const span=element('span'),strong=element('strong','',g);span.append(strong,document.createTextNode(shortDescription(g)));label.append(checkbox,span);const description=element('p','mx-result-description',curated[g]?curated[g].description:roleDescription(g));const availability=availableSets[state.section].has(g)?'この切片に収録':'この切片では未収録';const status=element('p','mx-result-status',availability+' · '+annotationType(g)+(curated[g]?' · 一般的機能（ヒト参照）':''));if(!availableSets[state.section].has(g))row.classList.add('mx-unavailable');const details=element('details');details.append(element('summary','','正式名・別名・出典'));appendAnnotationDetails(details,g,{compact:true});row.append(label,description,status,details);list.append(row);}if(!found.length){const p=element('p','mx-empty',state.scope==='current'?'この切片には見つかりません。「全登録切片」でも検索できます。':'該当する遺伝子は見つかりません。');list.append(p);}$('mx-result-count').textContent=found.length?(offset+1).toLocaleString()+'–'+Math.min(offset+pageSize,found.length).toLocaleString()+' / '+found.length.toLocaleString()+'件':'0件';$('mx-prev-page').disabled=state.page===0;$('mx-next-page').disabled=state.page>=pages-1;$('mx-library-help').textContent='この切片：'+catalogs[state.section].length.toLocaleString()+'遺伝子 · 全登録切片の和集合：'+union.length.toLocaleString()+'遺伝子。遺伝子名・正式名・別名・日本語の役割や機能で検索できます。注釈未対応の遺伝子も検索対象です。';}
  function renderMappings(){
    if(!state.mappings)return;
    const list=$('mx-mapping-list'), active=currentPair();
    list.replaceChildren();
    for(const [label,pairs] of pairGroups){
      list.append(element('strong','mx-group-label',label+'（'+pairs.length+'）'));
      for(const pair of pairs){
        const button=element('button','mx-map-button');
        button.type='button';
        button.setAttribute('aria-pressed',String(pair===active));
        if(pair.reviewNote)button.title=pair.reviewNote;
        button.append(element('strong','',pair.st+'（'+pair.section+'）'),
          element('small','',sectionLabel(pair)+' · '+(catalogs[pair.st]?.length?.toLocaleString()||'—')+'遺伝子'));
        button.addEventListener('click',()=>switchSection(pairKey(pair)));
        list.append(button);
      }
    }
  }
  function statusText(e){return e?.status==='ready'?(e.positive===0?'収録binはすべて0':e.percent+'% >0')+(e.missing?' · 一部未収録':''):e?.status==='unavailable'?'この切片では未収録':e?.status==='error'?'取得失敗':e?.status==='loading'?'読み込み中':'未取得';}
  $('mx-map-source').addEventListener('change',e=>{
    rawMap=e.target.value==='raw';
    if(state.active)state.mode='gene';
    render();
  });
  function renderStCoverage(){
    const id=state.section, extra=isExtra(id), s=sections[id], note=$('mx-extra-note');
    note.hidden=!extra;
    const verified=s?.sources?.filter(a=>a.rawGenes?.length)||[];
    $('mx-map-source-wrap').hidden=!extra||!verified.length||verified.some(a=>a.id==='Cortex');
    $('mx-map-source').value=rawMap?'raw':'viewer';
    $('rc-normal').disabled=extra;
    $('rc-normal').title=extra?'この切片はROI比較で層を選択できます。全遺伝子の層別表は未収録です。':'';
    if(extra){
      const pair=currentPair();
      const rawLabels=verified.map(a=>a.label).join('・');
      const checked=verified.length?'原カウントで集計できる範囲は'+rawLabels+'です。':'STの定量はまだ利用できません。';
      const noteText=pair.reviewLabel
        ? pair.reviewLabel+'　'+pair.reviewNote+(pair.suggestedAreas.length?' 候補は手動で選択します。':' MSIを自動対応しません。')
        : '別個体の近い断面を比較します。座標登録なし。自動対応は '+pair.autoAreas.join('・')+' のみ。';
      const conflicts=s?.quarantine?.length;
      note.textContent=noteText+(conflicts?' 由来が重なる'+conflicts+'座標を除外しました。':'')+
        (extras[id]?.rawOnly?.length?' '+extras[id].rawOnly.join('、')+'は皮質下のみ収録しています。':'')+
        (s?' '+checked+' 未検証の値はNAです。':' STデータを確認中…');
      $('mx-st-coverage').textContent=s?s.sources.map(a=>a.label+' '+a.n.toLocaleString()+' bin').join(' ・ '):'ST領域注釈を準備中…';
      $('mx-st-data-note').textContent=rawMap
        ? '発現図は '+rawLabels+' のRNAカウント。'+(verified.some(a=>a.id==='Cortex')
          ? '公開Viewerの整数値を使用。全binのRNA総数・検出遺伝子数と、行列の一部をH5ADと照合しました。'
          : 'RDSのRNA countsを使用。斜線部分はこの図の対象外です。')
        : '発現図は公開Viewerの皮質データ（表示専用）。未検証の値はROI集計に使いません。';
      return;
    }
    const unified=state.section==='T462';
    $('mx-st-coverage').textContent=unified
      ?'表示範囲：皮質＋視床・線条体 · 11,337 binを1枚のSTとして表示。公開データの収録範囲であり、切片全面ではありません。'
      :'表示範囲：皮質 · 公開viewerに収録された皮質binを表示しています。切片全面ではありません。';
    $('mx-st-data-note').textContent=unified
      ?'ST：RNAカウント · 皮質＋視床・線条体 · MSIとの位置合わせ未実施'
      :state.section==='T503'?'ST：皮質7,205 binのRNAカウント · 層別表はbinごとのCP10k'
      :state.mode==='gene'&&entry(state.section,state.active)?.verified?'ST：検証済みRNAカウント · ROI集計はbinごとのCP10k · MSIとの位置合わせ未実施'
      :'ST：公開viewerの皮質データ（正規化未確認） · MSIとの位置合わせ未実施';
  }
  function render(){renderStCoverage();syncStInspection();renderMsiRois();const m=meta[state.section],s=sections[state.section];$('mx-section-name').textContent=m.st;$('mx-section-context').textContent=sectionLabel(currentPair())+' · Coronal'+(catalogs[m.st]?' · 空間図カタログ '+catalogs[m.st].length.toLocaleString('ja-JP')+' 遺伝子':'');$('mx-pair-select').value=pendingSection||pairKey(currentPair());$('mx-msi-id').textContent=analysisSource().section;$('mx-st-id').textContent=m.st;window.MSI_ST_ROUTE?.update(state.section,analysisSource().projectId);$('mx-st-link').href=m.st_url;$('mx-st-mode').value=state.mode;$('mx-mappings').hidden=!state.mappings;$('mx-mapping-toggle').setAttribute('aria-expanded',String(state.mappings));$('mx-library').hidden=!state.library;$('mx-library-toggle').setAttribute('aria-expanded',String(state.library));$('mx-library-toggle').textContent=state.library?'遺伝子リストを閉じる':(isExtra(state.section)?'＋ 収録遺伝子から追加':'＋ 全遺伝子から追加');$('mx-gene-count').textContent=state.visible.length+'遺伝子';$('mx-set-label').textContent=state.visible.length===defaults.length&&defaults.every(g=>state.visible.includes(g))?'推奨セット':'カスタムセット';$('mx-all-hidden').hidden=state.visible.length>0;
    const geneMode=state.mode==='gene'&&state.active,e=entry(state.section,state.active);$('mx-st-heading').textContent=geneMode?state.active+(labels[state.active]?' / '+labels[state.active]:''):state.mode==='layer'?'皮質層':'領域注釈';$('mx-legend-wrap').hidden=!geneMode||e?.status!=='ready'||!e.positive;$('mx-overlay').hidden=!geneMode||e?.status==='ready';$('mx-overlay').textContent=e?.status==='unavailable'?'この切片では未収録':e?.status==='error'?'取得できませんでした':'発現データを読み込み中…';$('mx-retry').hidden=!state.visible.some(g=>entry(state.section,g)?.status==='error');if(ready){if(geneMode&&e?.status==='ready'){$('mx-min').textContent=displayNumber(e.min);$('mx-max').textContent=displayNumber(e.max);$('mx-st-stat').textContent=e.positive?'値>0：'+e.percent+'% · '+e.positive.toLocaleString()+'/'+e.measured.toLocaleString()+' 収録bin':'収録された'+e.measured.toLocaleString()+' binはすべて値0';}else if(geneMode)$('mx-st-stat').textContent=statusText(e);else $('mx-st-stat').textContent=s.x.length.toLocaleString()+'空間bin · '+(state.mode==='layer'?s.layer.categories.join(' / '):s.region.categories.length+'領域');}
    const availability=$('mx-st-availability');availability.hidden=!geneMode||e?.status!=='ready'||!e.missing;availability.textContent=e?.missing?'斜線：この発現図の対象外（'+e.missing.toLocaleString()+' bin）。検出率は収録された'+e.measured.toLocaleString()+' binで計算。':'';
    const shelf=$('mx-gene-list');shelf.replaceChildren();for(const g of state.visible){const box=document.createElement('div');box.className='mx-gene'+(state.active===g&&state.mode==='gene'?' is-active':'');const b=document.createElement('button');b.type='button';b.className='mx-gene-select';b.setAttribute('aria-label',g+'を拡大表示');b.setAttribute('aria-pressed',String(state.active===g&&state.mode==='gene'));const strong=document.createElement('strong'),c=document.createElement('canvas');strong.textContent=g;c.dataset.gene=g;c.setAttribute('aria-hidden','true');const short=element('span','mx-gene-short',shortDescription(g));short.title=shortDescription(g);b.append(strong,short,c);b.addEventListener('click',()=>chooseGene(g));const bottom=document.createElement('div');bottom.className='mx-gene-meta';const rate=document.createElement('span');rate.textContent=ready?statusText(entry(state.section,g)):'準備中';const hide=document.createElement('button');hide.type='button';hide.className='mx-hide';hide.textContent='非表示';hide.setAttribute('aria-label',g+'を非表示');hide.addEventListener('click',()=>toggleGene(g,false));bottom.append(rate,hide);box.append(b,bottom);shelf.append(box);}renderGeneInfo();renderLibrary();renderMappings();renderStCategories();renderStControls();renderAnalysisSource();syncLayerPanel();scheduleDraw();}
  $('mx-pair-select').addEventListener('change',e=>switchSection(e.target.value));$('mx-st-mode').addEventListener('change',e=>{state.mode=e.target.value;render();save();});$('mx-mapping-toggle').addEventListener('click',()=>{state.mappings=!state.mappings;render();});$('mx-library-toggle').addEventListener('click',()=>{state.library=!state.library;render();if(state.library)$('mx-gene-search').focus();});let searchTimer;$('mx-gene-search').addEventListener('input',e=>{state.search=e.target.value;state.page=0;clearTimeout(searchTimer);searchTimer=setTimeout(renderLibrary,120);});$('mx-gene-category').addEventListener('change',e=>{state.scope=e.target.value;state.page=0;renderLibrary();});$('mx-prev-page').addEventListener('click',()=>{state.page=Math.max(0,state.page-1);renderLibrary();});$('mx-next-page').addEventListener('click',()=>{state.page++;renderLibrary();});$('mx-retry').addEventListener('click',()=>ensureGenes(state.section,{retry:true}));$('mx-recommend').addEventListener('click',()=>{state.visible=[...defaults];state.active='HTR2A';state.mode='gene';render();save();ensureGenes(state.section);announce('推奨6遺伝子に戻しました。');});
  $('mx-st-canvas').tabIndex=0;
  $('mx-st-canvas').addEventListener('pointermove',e=>{stPointer={x:e.clientX,y:e.clientY};if(!stHoverFrame)stHoverFrame=requestAnimationFrame(inspectStPointer);});
  $('mx-st-canvas').addEventListener('pointerleave',()=>{if(stHoverFrame)cancelAnimationFrame(stHoverFrame);stHoverFrame=0;stPointer=null;stHovered=null;hideStTooltip();showStMarker(stPinned);if(!stPinned)renderStInspection();});
  $('mx-st-canvas').addEventListener('click',e=>{const point=nearestStPoint(e.clientX,e.clientY);if(!point){clearStInspection();return;}roiPanel?.pick('ST',point[2]);stPinned=point;stHovered=point;showStTooltip(point);showStMarker(point);renderStInspection();announce('STの位置を固定しました。'+stText(stDescription(point)));});
  root.addEventListener('keydown',e=>{if(e.key==='Escape'){clearStInspection();}});
  let stCanvasSize='';new ResizeObserver(entries=>{const box=entries[0].contentRect,size=box.width+'|'+box.height;if(size!==stCanvasSize){stCanvasSize=size;clearStInspection();scheduleDraw();}}).observe($('mx-st-canvas'));
  layerPanel=window.STLayerPanel.create($('mx-layer-panel'),{
    gene(g){if(state.visible.includes(g))chooseGene(g);else toggleGene(g,true);},
    group:showLayerRoi,
    molecule(id){analysisMolecule=id;msiViewer?.showMolecule(id);syncLayerPanel();}
  });
  // The ROI comparison never writes to project storage. Masks are kept in
  // native coordinates so redrawing either map cannot change membership.
  function highlight(selection) {
    const data=roiSectionData(), overlay=$('mx-roi-overlay');
    overlay.querySelector('.rc-mask')?.remove();
    roiHighlight=selection?new Set(selection.indices):null;
    if (selection && roiSelected) {
      roiSelected=null; emphasizeRois(); renderRoiDetail();
    }
    overlay.classList.toggle('rc-filtering',!!selection);
    if(data && selection?.mask) {
      const {width,height,matrix}=data, mask=selection.mask, runs=[];
      for(let y=0;y<height;y++) for(let x=0;x<width;) {
        if(!mask[y*width+x]) {x++;continue;}
        const start=x;
        while(x<width && mask[y*width+x]) x++;
        runs.push('M'+start+' '+y+'h'+(x-start)+'v1H'+start+'Z');
      }
      const path=document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('class','rc-mask');path.setAttribute('d',runs.join(''));
      path.setAttribute('transform','matrix('+matrix.join(' ')+')');
      path.setAttribute('fill','#00e5ac');path.setAttribute('opacity','.52');
      path.setAttribute('pointer-events','none');
      overlay.append(path);
      overlay.removeAttribute('hidden');$('mx-roi-show').checked=true;
    }
    scheduleDraw();
  }
  roiPanel=window.RoiPanel.mount({
    highlight,fetchGenes,visible:()=>[...state.visible],redraw:scheduleDraw,
    reset:()=>showLayerRoi(activeLayerRegion),
    source:switchSource,
    cache(s,panel){
      if(s.atlasExtra||!Object.keys(panel).length)return;
      for(const [gene,values] of Object.entries({...s.genes,...panel})){
        expressionCache.set(key(s.id,gene),{...makeReady(values),verified:true});
      }
      if(state.section===s.id)render();
    },
    focus(kind,name){
      if(kind==='MSI') {analysisMolecule=name; msiViewer?.showMolecule(name);syncLayerPanel();}
      else if(!name) {state.mode='region';render();}
      else if(availableSets[state.section]?.has(name)) {
        if(isExtra(state.section))rawMap=!!sections[state.section].verifiedCounts[name];
        if(state.visible.includes(name))chooseGene(name);else toggleGene(name,true);
      }
    }
  });
  $('mx-pair-select').disabled=$('mx-mapping-toggle').disabled=true;
  if(isExtra(state.section))roiPanel.toggle(true);
  new ResizeObserver(scheduleDraw).observe(root);matchMedia('(prefers-color-scheme: dark)').addEventListener('change',scheduleDraw);render();loadMsiSection();
  (async()=>{
    try{
      const compressed=Uint8Array.from(atob(window.MARMOSET_BOOTSTRAP),c=>c.charCodeAt(0));
      const payload=JSON.parse(await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
      annotations=payload.annotations.genes;annotationMetadata=payload.annotations.metadata;curated=payload.curated.genes||payload.curated;goJapanese=payload.goJapanese;
      catalogs=payload.catalogs;
      for(const [id,ref] of Object.entries(extras))if(isExtra(id))catalogs[id]=[...ref.genes,...(ref.rawOnly||[])];
      // T462 is one map. Its three public sources share coordinates and RNA count units.
      // Its local catalog must never be replaced by the cortex-only upstream schema.
      unifiedSt=window.MsiStData.create(window.MSI_ST_T462);
      for(let s of payload.sections){
        if(s.id==='T462'){
          s={...unifiedSt.section,genes:unifiedSt.initialGenes};
          catalogs.T462=unifiedSt.genes;
        }
        s.bounds=[Math.min(...s.x),Math.max(...s.x),Math.min(...s.y),Math.max(...s.y)];
        for(const [g,values] of Object.entries(s.genes))expressionCache.set(key(s.id,g),makeReady(values));
        sections[s.id]=s;
      }
      refreshUnion();buildSearchIndex();
      state.visible=state.visible.filter(g=>unionSet.has(g));
      if(!state.visible.includes(state.active))state.active=state.visible[0]||null;
      if(!state.active&&state.mode==='gene')state.mode='region';
      $('mx-pair-select').disabled=$('mx-mapping-toggle').disabled=false;
      await switchSection(pairKey(currentPair()),true);
    }catch(e){announce('初期データを読み込めませんでした：'+e.message,true);}
  })();
})();
