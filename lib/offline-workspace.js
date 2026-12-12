/* Portable workspace archives. No credentials, browser storage dumps, or CSV conversions. */
(function (global) {
  'use strict';
  const FORMAT = 'marmoset-atlas-offline-workspace';
  const VERSION = 1;
  const LIMITS = Object.freeze({ archive: 3 * 1024 * 1024 * 1024, entry: 256 * 1024 * 1024,
    metadata: 16 * 1024 * 1024, entries: 20000, records: 10000, nodes: 1000000, depth: 100 });
  const SCALAR = '__atlas_scalar__';
  const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
    return n >>> 0;
  });
  function crc32(bytes, prior = 0) {
    let value = prior ^ 0xffffffff;
    for (let i = 0; i < bytes.length; i++) value = crcTable[(value ^ bytes[i]) & 255] ^ value >>> 8;
    return (value ^ 0xffffffff) >>> 0;
  }
  function fail(message) { throw new Error('オフライン保存: ' + message); }
  function checkSignal(signal) {
    if (signal && signal.aborted) { const error = new Error('保存を中止しました'); error.name = 'AbortError'; throw error; }
  }
  function progress(options, phase, completed, total) {
    checkSignal(options.signal);
    if (typeof options.onProgress === 'function') options.onProgress({ phase, completed, total });
    checkSignal(options.signal);
  }
  function dependencies() {
    if (!global.JSZip) fail('JSZip が読み込まれていません');
    if (!global.crypto || !global.crypto.subtle) fail('この環境では SHA-256 検証を利用できません。HTTPS または同梱ランチャーで開いてください');
  }
  function record(value) { return value && typeof value === 'object' && !Array.isArray(value); }
  function string(value, label, max) {
    if (typeof value !== 'string' || !value.length || value.length > (max || 1024) || /[\u0000-\u001f]/.test(value)) fail(label + ' が不正です');
    return value;
  }
  function workspaceId(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value)) fail('ワークスペース ID が不正です');
    return value;
  }
  function safePath(value) {
    string(value, 'ZIP 内のパス', 500);
    if (/[\\:*?"<>|]/.test(value) || value.startsWith('/') || value.endsWith(' ') || value.endsWith('.')) fail('ZIP 内のパスが不正です');
    const parts = value.replace(/\/$/, '').split('/');
    if (parts.some(p => !p || p === '.' || p === '..' || FORBIDDEN.has(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) fail('ZIP 内のパスが不正です');
    return value;
  }
  async function digest(bytes) {
    return Array.from(new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  }
  // ZIP32 offsets stay unsigned (including the 2–3 GiB range). Keep the
  // original Blob parts, allocating only headers and bounded verification reads.
  const ZIP_TYPE = 'application/zip';
  const CRC_CHUNK = 8 * 1024 * 1024;
  function archiveSize(size) {
    if (!Number.isSafeInteger(size) || size < 0) fail('ZIP のサイズが不正です');
    if (size > LIMITS.archive) fail('ZIP が上限の 3 GiB を超えています');
  }
  async function readPart(blob, offset, length) {
    if (offset < 0 || length < 0 || offset + length > blob.size) fail('ZIP の範囲が不正です');
    const bytes = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
    if (bytes.length !== length) fail('ZIP の長さが一致しません');
    return bytes;
  }
  async function crcOf(blob, signal) {
    let crc = 0;
    for (let offset = 0; offset < blob.size; offset += CRC_CHUNK) {
      checkSignal(signal);
      crc = crc32(await readPart(blob, offset, Math.min(CRC_CHUNK, blob.size - offset)), crc);
    }
    checkSignal(signal);
    return crc;
  }

  // STORE for workspace data and nested ZIPs, with optional reuse of a
  // pre-verified DEFLATE payload from the application template.
  function zipWriter() {
    const parts = [], directory = [], seen = new Set();
    let offset = 0, directorySize = 0;
    function append(name, blob, crc, method = 0, originalSize = blob.size) {
      const key = safePath(name).toLowerCase();
      if (seen.has(key)) fail('ZIP 内のパスが重複しています');
      seen.add(key);
      if (seen.size > LIMITS.entries) fail('ZIP エントリ数が上限を超えています');
      const path = encoder.encode(name);
      const local = new Uint8Array(30 + path.length);
      const h = new DataView(local.buffer);
      h.setUint32(0, 0x04034b50, true);
      h.setUint16(4, 20, true);
      h.setUint16(6, 0x800, true); // UTF-8
      h.setUint16(8, method, true);
      h.setUint16(12, 0x21, true); // 1980-01-01
      h.setUint32(14, crc, true);
      h.setUint32(18, blob.size, true);
      h.setUint32(22, originalSize, true);
      h.setUint16(26, path.length, true);
      local.set(path, 30);
      const central = new Uint8Array(46 + path.length);
      const c = new DataView(central.buffer);
      c.setUint32(0, 0x02014b50, true);
      c.setUint16(4, 20, true);
      central.set(local.subarray(4, 30), 6);
      if (name.endsWith('/')) c.setUint32(38, 16, true);
      c.setUint32(42, offset, true);
      central.set(path, 46);
      parts.push(local, blob);
      directory.push(central);
      offset += local.length + blob.size;
      directorySize += central.length;
      archiveSize(offset + directorySize + 22);
    }
    function finish() {
      const end = new Uint8Array(22), view = new DataView(end.buffer);
      view.setUint32(0, 0x06054b50, true);
      view.setUint16(8, directory.length, true);
      view.setUint16(10, directory.length, true);
      view.setUint32(12, directorySize, true);
      view.setUint32(16, offset, true);
      const zip = new Blob([...parts, ...directory, end], { type: ZIP_TYPE });
      if (zip.size !== offset + directorySize + end.length) fail('ZIP の作成に失敗しました');
      return zip;
    }
    return { append, finish };
  }

  // Bulk project exports contain complete ZIPs, so the workspace's per-raster
  // guard does not apply to these outer entries.
  async function storeZip(entries, options = {}) {
    checkSignal(options.signal);
    if (!Array.isArray(entries) || entries.length > LIMITS.entries) fail('ZIP エントリ数が不正です');
    let size = 22;
    const names = new Set();
    for (const { name, blob } of entries) {
      const key = safePath(name).toLowerCase();
      if (names.has(key)) fail('ZIP 内のパスが重複しています');
      names.add(key);
      if (!(blob instanceof Blob) || (name.endsWith('/') && blob.size)) fail('ZIP のファイルが不正です');
      size += 76 + 2 * encoder.encode(name).length + blob.size;
      archiveSize(size);
    }
    const writer = zipWriter();
    for (let i = 0; i < entries.length; i++) {
      progress(options, 'storeZip', i, entries.length);
      const { name, blob } = entries[i];
      writer.append(name, blob, await crcOf(blob, options.signal));
    }
    progress(options, 'storeZip', entries.length, entries.length);
    return writer.finish();
  }

  // Validate the tail and central directory before reading any payload.
  // Workspace entries are stored verbatim so restoration only needs one
  // binary at a time, even when the complete archive exceeds 2 GiB.
  async function inspectZip(blob, storeOnly, signal) {
    checkSignal(signal);
    archiveSize(blob && blob.size);
    if (blob.size < 22 || typeof blob.slice !== 'function') fail('ZIP ファイルが不正です');
    const tailOffset = Math.max(0, blob.size - 65557);
    const tail = await readPart(blob, tailOffset, blob.size - tailOffset);
    const footer = new DataView(tail.buffer);
    let end = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (footer.getUint32(i, true) === 0x06054b50 && i + 22 + footer.getUint16(i + 20, true) === tail.length) { end = i; break; }
    }
    if (end < 0) fail('ZIP 終端が見つかりません');
    const count = footer.getUint16(end + 10, true), offset = footer.getUint32(end + 16, true), size = footer.getUint32(end + 12, true);
    if (footer.getUint16(end + 4, true) || footer.getUint16(end + 6, true) || count !== footer.getUint16(end + 8, true) || count === 65535 || offset === 0xffffffff || size === 0xffffffff) fail('分割 ZIP / ZIP64 は対応していません');
    if (count > LIMITS.entries || size > LIMITS.metadata || offset + size !== tailOffset + end) fail('ZIP エントリ数または構造が不正です');
    const bytes = await readPart(blob, offset, size);
    const view = new DataView(bytes.buffer);
    let cursor = 0, total = 0;
    const entries = [], names = new Set(), ranges = [];
    for (let i = 0; i < count; i++) {
      checkSignal(signal);
      if (cursor + 46 > size || view.getUint32(cursor, true) !== 0x02014b50) fail('ZIP エントリが破損しています');
      const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true);
      const compressed = view.getUint32(cursor + 20, true), uncompressed = view.getUint32(cursor + 24, true);
      const nameSize = view.getUint16(cursor + 28, true), extraSize = view.getUint16(cursor + 30, true), commentSize = view.getUint16(cursor + 32, true);
      const local = view.getUint32(cursor + 42, true), attrs = view.getUint32(cursor + 38, true);
      if (cursor + 46 + nameSize + extraSize + commentSize > size || !nameSize || view.getUint16(cursor + 34, true)) fail('ZIP エントリが不正です');
      // The v1 workspace format does not use ZIP64 or Unicode-path extras.
      if (storeOnly && extraSize) fail('ワークスペース ZIP に未対応の拡張フィールドがあります');
      if (flags & ~(0x800 | 8) || (method !== 0 && (storeOnly || method !== 8))) fail('対応していない ZIP 圧縮形式です');
      if (uncompressed > LIMITS.entry || compressed > LIMITS.entry || (method === 0 && compressed !== uncompressed)) fail('ZIP エントリのサイズが上限を超えています');
      total += uncompressed;
      if (total > LIMITS.archive) fail('展開後の合計サイズが上限を超えています');
      if ((attrs >>> 16 & 0xf000) === 0xa000) fail('シンボリックリンクは保存できません');
      const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameSize);
      if (!(flags & 0x800) && nameBytes.some(b => b > 127)) fail('ZIP のファイル名エンコーディングが不正です');
      const name = safePath(decoder.decode(nameBytes)), key = name.toLowerCase();
      if (names.has(key)) fail('ZIP 内のパスが重複しています');
      names.add(key);
      if (name.endsWith('/') && uncompressed) fail('ZIP ディレクトリが不正です');
      if (local + 30 + nameSize > offset) fail('ZIP ローカルヘッダーが不正です');
      const header = await readPart(blob, local, 30 + nameSize);
      const localView = new DataView(header.buffer);
      if (localView.getUint32(0, true) !== 0x04034b50) fail('ZIP ローカルヘッダーが不正です');
      const localNameSize = localView.getUint16(26, true), localExtraSize = localView.getUint16(28, true);
      if (storeOnly && localExtraSize) fail('ワークスペース ZIP に未対応の拡張フィールドがあります');
      const start = local + 30 + localNameSize + localExtraSize;
      if (start + compressed > offset || localView.getUint16(6, true) !== flags || localView.getUint16(8, true) !== method || localNameSize !== nameSize || header.subarray(30).some((b, j) => b !== nameBytes[j])) fail('ZIP ローカルヘッダーが一致しません');
      const crc = view.getUint32(cursor + 16, true);
      if (!(flags & 8) && (localView.getUint32(18, true) !== compressed || localView.getUint32(22, true) !== uncompressed || localView.getUint32(14, true) !== crc)) fail('ZIP ローカルサイズが一致しません');
      ranges.push([local, start + compressed]);
      entries.push({ name, size: uncompressed, compressed, start, method, crc });
      cursor += 46 + nameSize + extraSize + commentSize;
    }
    if (cursor !== size) fail('ZIP ディレクトリの長さが一致しません');
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++) if (ranges[i][0] < ranges[i - 1][1]) fail('ZIP エントリが重なっています');
    return entries;
  }

  // Large import packages may include many images, of which only some are
  // needed. Validate the whole directory first, then CRC-check each requested
  // file in bounded chunks without loading all image payloads into memory.
  async function openStoredZip(blob, options = {}) {
    const entries = await inspectZip(blob, true, options.signal);
    const files = new Map(entries.filter(entry => !entry.name.endsWith('/')).map(entry => [entry.name, entry]));
    if (!files.size) fail('ZIP にファイルがありません');
    async function get(name) {
      checkSignal(options.signal);
      const entry = files.get(safePath(name));
      if (!entry) fail('ZIP 内にファイルが見つかりません: ' + name);
      const file = blob.slice(entry.start, entry.start + entry.size);
      if (file.size !== entry.size || await crcOf(file, options.signal) !== entry.crc) fail('ZIP ファイルの CRC が一致しません: ' + name);
      return file;
    }
    return { names: Array.from(files.keys()), get };
  }

  // Preserve uncommon numeric metadata and explicit undefined without changing
  // arbitrary user strings. Scientific raster bytes are stored independently.
  function transform(value, mode) {
    let nodes = 0;
    const active = new Set();
    function visit(item, depth) {
      if (++nodes > LIMITS.nodes || depth > LIMITS.depth) fail('メタデータが複雑すぎます');
      if (item === null || typeof item === 'string' || typeof item === 'boolean') return item;
      if (typeof item === 'number') {
        if (mode === 'encode' && (!Number.isFinite(item) || Object.is(item, -0))) return { [SCALAR]: Object.is(item, -0) ? '-0' : String(item) };
        if (!Number.isFinite(item)) fail('メタデータの数値が不正です');
        return item;
      }
      if (typeof item === 'undefined' && mode === 'encode') return { [SCALAR]: 'undefined' };
      if (!item || typeof item !== 'object' || active.has(item)) fail('メタデータの値が不正です');
      if (Object.keys(item).some(key => FORBIDDEN.has(key))) fail('メタデータに禁止されたキーがあります');
      if (Object.prototype.hasOwnProperty.call(item, SCALAR)) {
        if (mode !== 'decode' || Object.keys(item).length !== 1) fail('メタデータに予約済みキーがあります');
        const special = item[SCALAR];
        if (special === 'undefined') return undefined;
        if (special === 'NaN') return NaN;
        if (special === 'Infinity') return Infinity;
        if (special === '-Infinity') return -Infinity;
        if (special === '-0') return -0;
        fail('メタデータの特殊値が不正です');
      }
      if (Object.prototype.toString.call(item) !== '[object Object]' && !Array.isArray(item)) fail('対応していないメタデータ型です');
      active.add(item);
      const result = Array.isArray(item) ? Array.from(item, child => visit(child, depth + 1)) : {};
      if (!Array.isArray(item)) for (const key of Object.keys(item)) result[key] = visit(item[key], depth + 1);
      active.delete(item);
      return result;
    }
    return visit(value, 0);
  }
  function parseJSON(bytes) {
    if (bytes.length > LIMITS.metadata) fail('メタデータが上限を超えています');
    let parsed;
    try { parsed = JSON.parse(decoder.decode(bytes)); } catch (_) { fail('JSON メタデータが破損しています'); }
    // Run the bounded key/type check even on manifests that do not use scalars.
    transform(parsed, 'encode');
    return parsed;
  }
  function unique(records, label) {
    if (!Array.isArray(records) || records.length > LIMITS.records) fail(label + ' の件数が不正です');
    const map = new Map();
    for (const item of records) {
      if (!record(item)) fail(label + ' の構造が不正です');
      const id = string(item.id, label + ' ID');
      if (FORBIDDEN.has(id) || map.has(id)) fail(label + ' ID が重複または不正です');
      map.set(id, item);
    }
    return map;
  }
  function validateSnapshot(snapshot) {
    if (!record(snapshot)) fail('スナップショットが不正です');
    const projects = unique(snapshot.projects, 'データ'), folders = unique(snapshot.folders, 'フォルダ'), blobs = unique(snapshot.blobs, 'バイナリ');
    let total = 0;
    for (const item of blobs.values()) {
      if (!(item.blob instanceof Blob) || !Number.isSafeInteger(item.blob.size) || item.blob.size > LIMITS.entry) fail('バイナリのサイズまたは型が不正です');
      total += item.blob.size;
      archiveSize(total);
      if (item.mime != null && typeof item.mime !== 'string' || item.filename != null && typeof item.filename !== 'string') fail('バイナリの属性が不正です');
    }
    for (const folder of folders.values()) {
      if (folder.parentId != null && folder.parentId !== '' && !folders.has(folder.parentId)) fail('親フォルダが見つかりません');
    }
    const complete = new Set();
    for (const folder of folders.values()) {
      const seen = new Set();
      let parent = folder.id;
      while (parent) {
        if (complete.has(parent)) break;
        if (seen.has(parent)) fail('フォルダの階層が循環しています');
        seen.add(parent); parent = folders.get(parent).parentId;
      }
      for (const id of seen) complete.add(id);
    }
    for (const project of projects.values()) {
      if (project.folderId != null && project.folderId !== '' && !folders.has(project.folderId)) fail('データのフォルダが見つかりません');
      if (!Array.isArray(project.molecules) || (project.images != null && !record(project.images))) fail('データの分子または画像の構造が不正です');
      for (const reference of [...project.molecules, ...Object.values(project.images || {})]) {
        if (!record(reference) || typeof reference.blobId !== 'string' || !blobs.has(reference.blobId)) fail('参照先のバイナリが見つかりません');
        if (!blobs.get(reference.blobId).blob.size) fail('参照先のバイナリが空です');
      }
      if (project.molecules.length) {
        const grid = project.grid;
        if (!grid || !Number.isSafeInteger(grid.W) || !Number.isSafeInteger(grid.H) || grid.W <= 0 || grid.H <= 0 || !Number.isSafeInteger(grid.W * grid.H * 4)) fail('データの画素寸法が不正です');
        for (const molecule of project.molecules) if (blobs.get(molecule.blobId).blob.size !== grid.W * grid.H * 4) fail('分子ラスタの長さが画素寸法と一致しません');
      }
    }
  }
  function entryDescriptor(value, expectedPath) {
    if (!record(value) || value.path !== expectedPath || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > LIMITS.entry || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) fail('ファイル検証情報が不正です');
  }

  const encoded = new WeakMap();
  async function encode(snapshot, options) {
    options = options || {}; dependencies(); checkSignal(options.signal);
    validateSnapshot(snapshot);
    const id = workspaceId(options.workspaceId || global.crypto.randomUUID());
    const metadata = encoder.encode(JSON.stringify(transform({ projects: snapshot.projects, folders: snapshot.folders }, 'encode')));
    if (metadata.length > LIMITS.metadata) fail('メタデータが上限を超えています');
    const writer = zipWriter();
    writer.append('metadata.json', new Blob([metadata]), crc32(metadata));
    const manifest = { format: FORMAT, version: VERSION, appVersion: String(options.appVersion || global.APP_VERSION || ''), workspaceId: id,
      createdAt: new Date().toISOString(), counts: { projects: snapshot.projects.length, folders: snapshot.folders.length, blobs: snapshot.blobs.length },
      metadata: { path: 'metadata.json', size: metadata.length, sha256: await digest(metadata) }, blobs: [] };
    for (let i = 0; i < snapshot.blobs.length; i++) {
      progress(options, 'encode', i, snapshot.blobs.length);
      const item = snapshot.blobs[i], bytes = new Uint8Array(await item.blob.arrayBuffer());
      const path = 'blobs/' + String(i + 1).padStart(8, '0') + '.bin';
      manifest.blobs.push({ id: item.id, path, size: bytes.length, sha256: await digest(bytes), mime: item.mime == null ? item.blob.type || '' : item.mime, filename: item.filename == null ? '' : item.filename });
      writer.append(path, item.blob, crc32(bytes));
    }
    const manifestBytes = encoder.encode(JSON.stringify(manifest));
    if (manifestBytes.length > LIMITS.metadata) fail('マニフェストが上限を超えています');
    writer.append('manifest.json', new Blob([manifestBytes]), crc32(manifestBytes));
    progress(options, 'encode', snapshot.blobs.length, snapshot.blobs.length);
    const result = writer.finish();
    encoded.set(result, { workspaceId: id, appVersion: manifest.appVersion });
    return result;
  }

  async function decode(blob, options) {
    options = options || {}; dependencies(); checkSignal(options.signal);
    const entries = await inspectZip(blob, true, options.signal), info = new Map(entries.map(entry => [entry.name, entry]));
    for (const entry of entries) if (entry.name !== 'manifest.json' && entry.name !== 'metadata.json' && !/^blobs\/[0-9]{8}\.bin$/.test(entry.name)) fail('予期しないファイルが含まれています');
    if (!info.has('manifest.json') || !info.has('metadata.json') || info.get('manifest.json').size > LIMITS.metadata || info.get('metadata.json').size > LIMITS.metadata) fail('マニフェストまたはメタデータが不正です');
    async function readEntry(entry) {
      checkSignal(options.signal);
      const bytes = await readPart(blob, entry.start, entry.size);
      if (crc32(bytes) !== entry.crc) fail('ZIP ファイルの CRC が一致しません');
      return bytes;
    }
    const manifest = parseJSON(await readEntry(info.get('manifest.json')));
    if (manifest.format !== FORMAT || manifest.version !== VERSION) fail('対応していないワークスペース形式またはバージョンです');
    workspaceId(manifest.workspaceId);
    if (!record(manifest.counts) || !Array.isArray(manifest.blobs) || manifest.blobs.length > LIMITS.records || manifest.counts.blobs !== manifest.blobs.length || entries.length !== manifest.blobs.length + 2) fail('マニフェストの件数が一致しません');
    entryDescriptor(manifest.metadata, 'metadata.json');
    async function verified(descriptor) {
      checkSignal(options.signal);
      const entry = info.get(descriptor.path);
      if (!entry || entry.size !== descriptor.size) fail('ファイルのサイズまたは参照先が一致しません');
      const value = await readEntry(entry);
      if (value.length !== descriptor.size || await digest(value) !== descriptor.sha256) fail('ファイルの SHA-256 が一致しません: ' + descriptor.path);
      return value;
    }
    const metadataBytes = await verified(manifest.metadata);
    let metadata;
    try { metadata = JSON.parse(decoder.decode(metadataBytes)); } catch (_) { fail('JSON メタデータが破損しています'); }
    metadata = transform(metadata, 'decode');
    if (!record(metadata) || !Array.isArray(metadata.projects) || !Array.isArray(metadata.folders) || metadata.projects.length !== manifest.counts.projects || metadata.folders.length !== manifest.counts.folders) fail('メタデータの件数が一致しません');
    const blobs = [];
    for (let i = 0; i < manifest.blobs.length; i++) {
      progress(options, 'decode', i, manifest.blobs.length);
      const item = manifest.blobs[i];
      entryDescriptor(item, 'blobs/' + String(i + 1).padStart(8, '0') + '.bin');
      string(item.id, 'バイナリ ID');
      if (typeof item.mime !== 'string' || typeof item.filename !== 'string') fail('バイナリ属性が不正です');
      await verified(item);
      const { start, size } = info.get(item.path);
      blobs.push({ id: item.id, blob: blob.slice(start, start + size, item.mime), mime: item.mime, filename: item.filename });
    }
    const snapshot = { projects: metadata.projects, folders: metadata.folders, blobs };
    validateSnapshot(snapshot);
    progress(options, 'decode', blobs.length, blobs.length);
    return { snapshot, manifest };
  }

  async function packageApp(templateBlob, workspaceBlob, options) {
    options = options || {}; dependencies(); checkSignal(options.signal);
    // Only reuse metadata for the exact immutable Blob produced here. Any
    // imported or cloned archive must pass the full structure/hash checks.
    const manifest = encoded.get(workspaceBlob) || (await decode(workspaceBlob, options)).manifest;
    const id = workspaceId(options.workspaceId || manifest.workspaceId);
    if (id !== manifest.workspaceId) fail('アプリとデータのワークスペース ID が一致しません');
    if (templateBlob.size > LIMITS.entry) fail('アプリテンプレートのサイズが上限の 256 MiB を超えています');
    const entries = await inspectZip(templateBlob, false, options.signal);
    if (entries.reduce((size, entry) => size + entry.size, 0) > LIMITS.entry) fail('アプリテンプレートの展開サイズが上限の 256 MiB を超えています');
    for (const entry of entries) {
      if (!/^(?:app\/|runtime\/|LICENSES\/|offline\/(?:server\.cjs|package-files\.json)$|START_ATLAS\.cmd$|launch[^/]*\.(?:cmd|ps1|sh)$|README[^/]*$|LICENSE[^/]*$|[^/]*manifest\.json$)/i.test(entry.name)) fail('アプリテンプレートに予期しないパスがあります');
      if (/^app\/data\/(workspace\.zip|app-files\.json)$/i.test(entry.name)) fail('アプリテンプレートにデータが含まれています');
    }
    if (!entries.some(entry => entry.name === 'app/index.html') || !entries.some(entry => /^(?:START_ATLAS|launch[^/]*)\.cmd$/i.test(entry.name))) fail('アプリテンプレートに本体またはランチャーがありません');
    const config = { enabled: true, workspaceId: id, workspaceArchive: 'data/workspace.zip', appVersion: String(options.appVersion || manifest.appVersion || '') };
    const configPath = 'app/lib/offline-config.js';
    const configBytes = encoder.encode('window.ATLAS_OFFLINE = ' + JSON.stringify(config).replace(/</g, '\\u003c') + ';\nwindow.ATLAS_OFFLINE_WORKSPACE_ID = window.ATLAS_OFFLINE.workspaceId;\n');
    const total = entries.reduce((sum, entry) => sum + (entry.name === configPath ? 0 : entry.size), workspaceBlob.size + configBytes.length);
    if (total > LIMITS.archive) fail('アプリとデータの合計が上限の 3 GiB を超えています');

    // Only the bounded template goes through JSZip. Verify each file and
    // preserve its original compressed bytes when constructing the outer ZIP.
    const source = await global.JSZip.loadAsync(await templateBlob.arrayBuffer());
    const writer = zipWriter();
    let completed = 0;
    for (const entry of entries) {
      progress(options, 'package', completed++, entries.length);
      if (entry.name.endsWith('/')) continue;
      const file = source.file(entry.name);
      if (!file) fail('アプリテンプレートのパスが一致しません');
      const bytes = await file.async('uint8array');
      if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) fail('アプリテンプレートのサイズまたは CRC が一致しません');
      if (entry.name !== configPath) {
        writer.append(entry.name, templateBlob.slice(entry.start, entry.start + entry.compressed), entry.crc, entry.method, entry.size);
      }
    }
    writer.append(configPath, new Blob([configBytes]), crc32(configBytes));
    writer.append('app/data/workspace.zip', workspaceBlob, await crcOf(workspaceBlob, options.signal));
    progress(options, 'package', entries.length, entries.length);
    return writer.finish();
  }
  global.OfflineWorkspace = Object.freeze({ FORMAT, VERSION, LIMITS, encode, decode, packageApp, storeZip, openStoredZip });
})(window);
