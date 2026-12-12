/* Attach channel originals by an exact, unique hash of the registered composite.
 * A preview has no side effects. Each publish replaces only the cloud pointer
 * and the immunostain summary after the new complete ZIP has been read back.
 * Old bundles remain available; unrelated projects and state are never patched.
 */
(function (global) {
  'use strict';
  const sessions = new WeakMap();
  const hashPattern = /^[a-f0-9]{64}$/;
  const safe = s => typeof s === 'string' && s.length > 0 && s.length <= 160 && !/[\x00-\x1f\x7f]/.test(s);
  function requireValue(ok, text) { if (!ok) throw new Error(text); }
  function check(o) {
    if (o.signal?.aborted) throw new DOMException('中止しました', 'AbortError');
    requireValue(global.Cloud.configured() && global.Cloud.signedIn(), 'クラウドにログインしてください。');
  }
  async function sha(blob) {
    const bytes = await global.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
  }
  async function readPackage(file, options) {
    const archive = await global.OfflineWorkspace.openStoredZip(file);
    const index = await archive.get('immuno.json');
    requireValue(index.size <= 2 * 1024 * 1024, '免染の索引が大きすぎます。');
    const { format, version, targets, groups, labels, preferredSamples = [] } = JSON.parse(await index.text());
    const bounded = a => Array.isArray(a) && a.length > 0 && a.length <= 500;
    requireValue(format === 'atlas-immuno-channels' && version === 1 && bounded(targets) && bounded(groups),
      '対応する免染チャンネルZIPを選んでください。');
    requireValue(Array.isArray(labels) && labels.length === 3 &&
      labels.every(l => safe(l) && l.length <= 60 && l === l.trim().normalize('NFC')) &&
      new Set(['Overlay',...labels]).size === 4, '染色名が不正または重複しています。');
    const ids = new Set(), paths = new Set(['immuno.json']), byHash = new Map(), used = new Set();
    for (const t of targets) {
      requireValue(/^[A-Za-z0-9_-]+$/.test(t.id) && safe(t.id) && safe(t.name) && !ids.has(t.id),
        '登録先が不正または重複しています。');
      ids.add(t.id);
    }
    for (const g of groups) {
      requireValue(safe(g.source) && /^[a-zA-Z0-9_-]+\/[0-9]+$/.test(g.source) && !used.has(g.source) &&
        hashPattern.test(g.overlay) && !byHash.has(g.overlay) && Array.isArray(g.channels) && g.channels.length === 3 &&
        [g.width,g.height].every(v => Number.isSafeInteger(v) && v > 0 && v <= 32768) &&
        g.width*g.height <= 64000000, '撮影組の寸法・識別子またはOverlayのハッシュが不正か重複しています。');
      used.add(g.source);
      byHash.set(g.overlay, g);
      g.channels.forEach((item, i) => {
        requireValue(item.path === g.source + '_CH' + (i+1) + '.tif' && !paths.has(item.path) &&
          hashPattern.test(item.sha256), '撮影組とチャンネルが一致しません。');
        paths.add(item.path);
      });
    }
    requireValue(paths.size === archive.names.length && archive.names.every(name => paths.has(name)), '専用ZIPのファイル構成が一致しません。');
    check(options);
    requireValue(Array.isArray(preferredSamples) && preferredSamples.every(key => used.has(key)),
      '先行照合用の撮影組が不正です。');
    return {archive, targets, byHash, labels, preferredSamples};
  }
  async function dataFiles(g, archive, options) {
    const files = [];
    for (const item of g.channels) {
      check(options);
      const blob = await archive.get(item.path);
      requireValue(blob.size && await sha(blob) === item.sha256, 'チャンネルのSHA-256が一致しません。');
      const buf = await blob.arrayBuffer(), frame = global.UTIF.decode(buf)[0];
      requireValue(frame && (!frame.t256 || (frame.t256[0] === g.width && frame.t257?.[0] === g.height)), '原寸サイズが一致しません。');
      global.UTIF.decodeImage(buf, frame);
      requireValue(frame.width === g.width && frame.height === g.height &&
        global.UTIF.toRGBA8(frame).length === g.width*g.height*4, 'TIFFを原寸で復号できません。');
      files.push({blob, filename:item.path.split('/').pop()});
    }
    return files;
  }
  function current(target, row) {
    requireValue(row?.id === target.id && row.display_name === target.name && row.meta?.hasImmuno &&
      row.updated_at && Number.isSafeInteger(row.bundle_rev) && row.bundle_rev >= 0 &&
      row.bundle_path?.startsWith(target.id + '/') && !row.bundle_path.includes('..'), '対象の名前・免染・保存版を確認してください。');
  }
  async function localGuard(row, pending) {
    const project = await global.ProjectStorage.getProject(row.id);
    if (!project) return;
    const status = global.ProjectSync.localStatus(project, {remoteRow: row, pendingFolderChanges: pending});
    requireValue(status.status === 'current', status.reason || '未送信の編集があります。');
  }
  function hold(item, reason) { item.status = 'hold'; item.reason = reason; }
  async function inspect(remote, pack, options) {
    const original = await global.Cloud.downloadBundle(remote.bundle_path);
    const zip = await global.OfflineWorkspace.openStoredZip(original);
    const json = zip.names.filter(n => /^[^/]+\.json$/i.test(n));
    requireValue(json.length === 1, '単一の復元用ZIPを確認できません。');
    const manifest = await zip.get(json[0]);
    requireValue(manifest.size <= 16*1024*1024, '登録情報が大きすぎます。');
    const doc = JSON.parse(await manifest.text());
    requireValue(doc.format === global.ZipIO.FORMAT && doc.version === 1 && doc.images?.IMMUNO &&
      doc.data?.path && zip.names.includes(doc.data.path) && Object.values(doc.images).every(im => zip.names.includes(im?.path)), '元のZIPに必要な原本がありません。');
    const sourceHash = await sha(await zip.get(doc.images.IMMUNO.path));
    const g = pack.byHash.get(sourceHash);
    requireValue(g, 'Overlayの原本一致なし');
    const stains = global.ImmunoImages.entries(doc);
    if (stains.length !== 1) {
      requireValue(stains.length === 4 && stains.every((im,i) => im.label === ['Overlay',...pack.labels][i]), '追加済みの免染があります。');
      for (let i=1; i<4; i++) {
        requireValue(await sha(await zip.get(doc.images[stains[i].key].path)) === g.channels[i-1].sha256,
          '同名で内容が異なる免染があります。');
      }
      requireValue(global.Cloud.sameSyncState(remote.meta.immunoImages,stains), '既存の免染一覧に差異があります。');
      return {g,done:true,original};
    }
    requireValue(['免疫染色','Overlay'].includes(stains[0].label) && !(remote.meta.immunoImages?.length > 1),
      '既存の免染名または一覧を確認してください。');
    const additions = await dataFiles(g,pack.archive,options);
    const entries = [];
    for (const name of zip.names) {
      check(options);
      if (name !== json[0]) entries.push({name,blob:await zip.get(name)});
    }
    Object.assign(doc.images.IMMUNO,{label:'Overlay',order:0});
    additions.forEach(({blob,filename},i) => {
      const path='Immuno/'+filename;
      requireValue(!zip.names.some(n => n.toLowerCase() === path.toLowerCase()), '同じ原本名が既にあります。');
      global.ImmunoImages.append(doc,{filename,mime:'image/tiff',path,label:pack.labels[i]},'IMMUNO_CH'+(i+1));
      entries.push({name:path,blob});
    });
    entries.push({name:json[0],blob:new Blob([JSON.stringify(doc,null,2)])});
    const result = await global.OfflineWorkspace.storeZip(entries,{signal:options.signal});
    const images = global.ImmunoImages.entries(doc);
    requireValue(images.length === 4 && images.every((im,i)=>im.label === ['Overlay',...pack.labels][i]), '追加予定の免染名と順番が一致しません。');
    // The ZIP only carries the previous state snapshot. Authoritative ROI and
    // alignment state live in the cloud row and are not sent by this operation.
    return {g, original, result, images};
  }
  async function preview(file, options = {}) {
    check(options);
    const pack = await readPackage(file,options);
    const live = new Map((await global.Cloud.listAllProjects({signal:options.signal})).map(r=>[r.id,r]));
    const plan = {labels:[...pack.labels],rows:[]};
    const seen = new Map(), work = [];
    for (const target of pack.targets) {
      check(options);
      const row = {id:target.id,name:target.name,source:'',status:'hold',reason:'',bytes:0};
      plan.rows.push(row);
      options.onProgress?.('照合中　'+plan.rows.length+' / '+pack.targets.length+'　'+row.name);
      try {
        const remote = live.get(target.id);
        current(target,remote);
        await localGuard(remote,options.pendingFolderChanges);
        const {g,original,result,images,done} = await inspect(remote,pack,options);
        row.source = g.source;
        row.overlay = g.overlay;
        row.bytes = (result || original).size;
        row.originalSha256 = await sha(original);
        row.revision = remote.bundle_rev;
        if (seen.has(g.overlay)) {
          hold(seen.get(g.overlay),'同じOverlayが複数の切片にあります。');
          hold(row,'同じOverlayが複数の切片にあります。');
          continue;
        }
        seen.set(g.overlay,row);
        row.status = done ? 'done':'ready';
        row.reason = done ? '原本確認済み・登録済み':'Overlay原本一致';
        if (!done) work.push({row,remote,images,result,hash:await sha(result)});
      } catch(error) {
        if (error.name === 'AbortError' || error.status || error.outcomeUnknown) throw error;
        hold(row,error.message);
      }
    }
    const ready = work.filter(item=>item.row.status==='ready');
    for (const item of pilots(ready,pack.preferredSamples)) item.row.reason += "・先行登録対象";
    sessions.set(plan,{work:ready,preferred:pack.preferredSamples,pending:options.pendingFolderChanges,pilotDone:false,running:false});
    return plan;
  }
  async function publish(item, session, options) {
    const {row,remote,result,images,hash} = item;
    const cloud = global.Cloud;
    async function guard() {
      check(options);
      const fresh = await cloud.getProject(remote.id);
      requireValue(fresh && fresh.updated_at === remote.updated_at && fresh.bundle_path === remote.bundle_path &&
        fresh.bundle_rev === remote.bundle_rev && fresh.display_name === remote.display_name &&
        cloud.sameSyncState(fresh.state,remote.state) && cloud.sameSyncState(fresh.meta,remote.meta) &&
        cloud.sameSyncState(fresh.folder_path,remote.folder_path), '照合後に更新されています。再照合してください。');
      await localGuard(fresh,session.pending);
    }
    await guard();
    const revision = remote.bundle_rev+1;
    const path = cloud.bundlePath(remote.id,revision).replace(/\.zip$/, '-upload-'+global.crypto.randomUUID()+'.zip');
    let uploaded = false, mayBeCurrent = false;
    try {
      await cloud.uploadBundle(path,result);
      uploaded = true;
      const checkBlob = await cloud.downloadBundle(path);
      requireValue(checkBlob.size === result.size && await sha(checkBlob) === hash, '送信後のZIPのSHA-256が一致しません。');
      await guard();
      check(options);
      // A network failure during publication is ambiguous. Never remove a
      // bundle that might have become authoritative.
      mayBeCurrent = true;
      const saved = await cloud.patchRowIfUnchanged(remote.id,{
        meta:{...remote.meta,hasImmuno:true,immunoImages:images},bundle_path:path,bundle_rev:revision
      },remote.updated_at);
      if (!saved) {
        mayBeCurrent = false;
        throw new Error('送信中に他の編集がありました。再照合してください。');
      }
      const live = await cloud.getProject(remote.id);
      requireValue(live && live.bundle_path === path && live.bundle_rev === revision &&
        cloud.sameSyncState(live.meta.immunoImages,images) && cloud.sameSyncState(live.state,remote.state),
        '更新後の状態を確認できません。再照合してください。');
      Object.assign(row,{status:'done',reason:'登録・再取得確認済み',newRevision:revision,savedSha256:hash});
      item.result = null;
    } catch(error) {
      if (uploaded && !mayBeCurrent) {
        try { await cloud.removeBundle(path); } catch (_) { /* never remove the old bundle */ }
      }
      if (mayBeCurrent) hold(row,'保存済みの可能性があります。再照合してください。');
      else hold(row,error.message);
      throw error;
    }
  }
  function pilots(list,preferredSamples) {
    // Prefer the largest ZIP plus two distinct acquisition groups when available.
    const large = list.slice().sort((a,b)=>b.result.size-a.result.size)[0];
    if (!large) return [];
    const selected = new Set([large]);
    for (const preferred of preferredSamples) {
      if (selected.size === 3) break;
      const item = list.find(v=>v.row.source===preferred);
      if (item) selected.add(item);
    }
    for (const item of list) if (selected.size < 3) selected.add(item);
    return [...selected];
  }
  async function apply(plan, options = {}) {
    const session = sessions.get(plan);
    requireValue(session && !session.running && (options.pilot === true ? !session.pilotDone : session.pilotDone),
      '先行登録の結果を確認してください。エラー時は再照合が必要です。');
    const ready = session.work.filter(item=>item.row.status==='ready');
    const list = options.pilot ? pilots(ready,session.preferred) : ready;
    requireValue(list.length,'追加できる切片がありません。');
    session.running = true;
    try {
      for (let i=0; i<list.length; i++) {
        check(options);
        const item = list[i];
        options.onProgress?.('登録・再取得　'+(i+1)+' / '+list.length+'　'+item.remote.display_name);
        await publish(item,session,options);
        if ((i+1)%5 === 0 || i+1 === list.length) {
          const batch = list.slice(i-(i%5),i+1);
          for (const previous of batch) {
            const fresh = await global.Cloud.getProject(previous.remote.id);
            requireValue(fresh && fresh.bundle_rev === previous.row.newRevision &&
              global.Cloud.sameSyncState(fresh.meta.immunoImages,previous.images) &&
              global.Cloud.sameSyncState(fresh.state,previous.remote.state), '再確認時に更新がありました。再照合してください。');
          }
        }
      }
      session.pilotDone = true;
      return plan;
    } catch(error) {
      sessions.delete(plan);
      throw error;
    } finally { session.running = false; }
  }
  global.ImmunoBatch = Object.freeze({preview,apply});
})(window);
