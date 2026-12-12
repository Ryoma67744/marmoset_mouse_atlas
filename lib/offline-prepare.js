/* Collect every local dataset and the current cloud inventory without uploading,
 * resolving conflicts, or silently skipping records. */
(function (global) {
  'use strict';
  function check(signal) {
    if (signal && signal.aborted) throw new DOMException('キャンセルしました', 'AbortError');
  }
  function inventory(rows) {
    return JSON.stringify(rows.map(r => [r.id, r.updated_at, r.bundle_path || '', r.bundle_rev,
      r.folder_path || [], r.display_name || '', r.state || {}, r.meta || {}]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  }
  function folderInventory(folders) {
    return JSON.stringify(folders.map(f => [f.id, f.parentId || null, f.name, f.normalizationGroupId || null, f.updatedAt])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  }
  function checkRemote(row, remote) {
    if (!remote || inventory([remote]) !== inventory([row])) {
      throw new Error('取得中にクラウドの内容が変更されました。もう一度出力してください。');
    }
  }
  function checkPending(rows, pendingFolderChanges) {
    const changes = typeof pendingFolderChanges === 'function' ? pendingFolderChanges() : pendingFolderChanges;
    if (changes && (typeof changes.then === 'function' || rows.some(r =>
      typeof changes.has === 'function' ? changes.has(r.id) : Array.isArray(changes) ? changes.includes(r.id) : changes[r.id]))) {
      throw new Error('フォルダー変更の同期が完了していません。同期後にもう一度出力してください。');
    }
  }

  // Build missing branches only in the portable copy. Retain the original
  // Blob handles: copying their bytes would defeat the temporary read path.
  function appendTemporary(snapshot, temporary) {
    const projects = snapshot.projects.slice(), folders = snapshot.folders.map(f => ({ ...f }));
    const blobs = snapshot.blobs.slice(), blobIds = new Set(blobs.map(b => b.id));
    const folderIds = new Set(folders.map(f => f.id)), touched = new Set();
    let serial = 0;
    for (const { project, folderPath, blobs: entries } of temporary) {
      let parentId = null;
      for (const [index, name] of folderPath.entries()) {
        if (typeof name !== 'string' || !name.trim()) throw new Error('クラウドのフォルダー名が不正です。');
        const matches = folders.filter(f => (f.parentId || null) === parentId && f.name === name);
        if (matches.length > 1) throw new Error('同名のフォルダーが複数あり、所属を確認できません。');
        let folder = matches[0];
        if (!folder) {
          let id;
          do { id = 'offline-folder-' + (++serial); } while (folderIds.has(id));
          const now = new Date().toISOString();
          folder = { id, parentId, name, createdAt: now, updatedAt: now };
          folders.push(folder); folderIds.add(id);
        }
        if (index === 1) touched.add(folder.id);
        parentId = folder.id;
      }
      if (project.folderId && project.folderId !== parentId) throw new Error('取得中に所属フォルダーが変更されました。');
      const binding = project.normalizationBinding;
      if (binding?.groupId && (folderPath.length < 2 || JSON.stringify(binding.folderPath) !== JSON.stringify(folderPath.slice(0, 2)))) {
        throw new Error('補正グループの所属がクラウドのフォルダーと一致しません。');
      }
      const portable = { ...project, folderId: parentId };
      // Match ProjectStorage.exportWorkspaceSnapshot for uncached records.
      for (const key of Object.keys(portable)) if (/^cloud[A-Z]|^__/.test(key)) delete portable[key];
      const refs = new Set([...(portable.molecules || []), ...Object.values(portable.images || {})].map(r => r.blobId));
      for (const entry of entries) {
        if (blobIds.has(entry.id) || !refs.delete(entry.id)) throw new Error('一時取得したファイルIDが重複または不正です。');
        blobIds.add(entry.id);
        blobs.push(entry);
      }
      if (refs.size) throw new Error('一時取得した画像または分子の原本が不足しています。');
      projects.push(portable);
    }
    if (touched.size) {
      const { groups } = global.NormalizationScope.buildGroups(projects, folders);
      for (const group of groups) {
        if (!touched.has(group.folderId)) continue;
        if (group.identityConflict || group.projects.some(p => p.normalizationBinding?.groupId &&
            JSON.stringify(p.normalizationBinding.folderPath) !== group.key)) {
          throw new Error('補正グループのIDまたは所属が一致しません。既存の設定は変更していません。');
        }
        const folder = folders.find(f => f.id === group.folderId);
        if (group.groupId && !folder.normalizationGroupId) folder.normalizationGroupId = group.groupId;
      }
    }
    return { projects, folders, blobs };
  }

  async function collect(options) {
    const { storage, cloud, sync, zip, signal } = options;
    const report = options.onProgress || function () {};
    check(signal);
    const before = await storage.listProjects();
    const required = new Set(before.map(p => p.id));
    const checked = new Map(), temporary = [];
    const useCloud = cloud && cloud.configured();
    let rows = [], folderGuard;
    if (useCloud) {
      if (!cloud.signedIn()) throw new Error('全データを取得するため、クラウドへログインしてください。');
      if (typeof cloud.listAllProjects !== 'function') throw new Error('全データの一覧を取得する機能がありません。アプリを再読み込みしてください。');
      report('クラウドとこのPCのデータ一覧を確認しています…');
      rows = await cloud.listAllProjects({ signal });
      if (!Array.isArray(rows)) throw new Error('クラウドの全データ一覧を取得できませんでした。');
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('クラウドの全データ一覧に重複があります。');
      // Resolve existing cache entries first. A normal sync may create folders
      // of its own. No local writes are expected during the temporary pass.
      const missing = typeof sync.openTemporary === 'function' ? rows.filter(r => !required.has(r.id)) : [];
      const cached = missing.length ? rows.filter(r => required.has(r.id)) : rows;
      if (missing.length) for (const p of before) checked.set(p.id, p.updatedAt);
      const dependencies = { storage, cloud, zip, signal, pendingFolderChanges: options.pendingFolderChanges };
      for (let i = 0; i < cached.length; i++) {
        check(signal);
        const row = cached[i];
        required.add(row.id);
        report('データを取得・確認しています (' + (i + 1) + '/' + rows.length + ')：' + (row.display_name || row.id));
        if (missing.length && (await storage.getProject(row.id))?.updatedAt !== checked.get(row.id)) {
          throw new Error('出力準備中に別の画面でデータが変更されました。もう一度出力してください。');
        }
        const project = await sync.ensureLocal(row.id, { ...dependencies, confirmReplace: async () => false });
        const status = sync.statusOf(project);
        if (!project || project.id !== row.id || !['current', 'updated', 'local-edits'].includes(status.status)) {
          throw new Error((row.display_name || row.id) + '：' + (status.reason || '最新版を確認できません。同期状況を確認してください。'));
        }
        checkRemote(row, status.remoteRow);
        checked.set(project.id, project.updatedAt);
      }
      if (missing.length) {
        check(signal);
        checkPending(rows, options.pendingFolderChanges);
        folderGuard = folderInventory(await storage.listFolders());
        let totalBytes = 0;
        const limits = global.OfflineWorkspace.LIMITS;
        for (const [i, row] of missing.entries()) {
          check(signal);
          report('未取得のデータを一時的に読み込んでいます (' + (cached.length + i + 1) + '/' + rows.length + ')：' + (row.display_name || row.id));
          const result = await sync.openTemporary(row.id, { ...dependencies, requireAbsent: true, expectedRow: row });
          check(signal);
          checkRemote(row, result.row);
          const { project, folderPath, blobs } = result;
          if (project?.id !== row.id || !Array.isArray(folderPath) || JSON.stringify(folderPath) !== JSON.stringify(row.folder_path || []) ||
              !Array.isArray(blobs)) throw new Error('一時取得したデータまたは所属を確認できません。');
          for (const record of blobs) {
            if (!record.blob?.size || record.blob.size > limits.entry) throw new Error('一時取得したファイルのサイズが不正か、上限を超えています。');
            totalBytes += record.blob.size;
            if (totalBytes > limits.archive) throw new Error('全データのサイズが上限を超えています。');
          }
          temporary.push({ project, folderPath, blobs });
        }
      }
      check(signal);
      const after = await cloud.listAllProjects({ signal });
      if (!Array.isArray(after) || inventory(rows) !== inventory(after)) {
        throw new Error('取得中にクラウドの一覧が変更されました。もう一度出力してください。');
      }
    }
    check(signal);
    report('画像・強度データ・ROI・フォルダをまとめています…');
    const snapshot = await storage.exportWorkspaceSnapshot();
    check(signal);
    const captured = new Map(snapshot.projects.map(p => [p.id, p]));
    for (const id of required) {
      if (!captured.has(id)) throw new Error('出力準備中にデータが削除されました。もう一度出力してください。');
    }
    for (const [id, revision] of checked) {
      if (captured.get(id).updatedAt !== revision) {
        throw new Error('出力準備中に別の画面でデータが変更されました。保存を終えてから再実行してください。');
      }
    }
    if (temporary.length) {
      checkPending(rows, options.pendingFolderChanges);
      if (captured.size !== required.size || folderGuard !== folderInventory(snapshot.folders)) {
        throw new Error('一時取得中に別の画面でデータまたはフォルダーが変更されました。もう一度出力してください。');
      }
      return appendTemporary(snapshot, temporary);
    }
    return snapshot;
  }
  global.OfflinePrepare = { collect };
})(window);
