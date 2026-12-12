'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startBrowserHarness } = require('./browser-harness.cjs');

async function setup(t, cloud = true) {
  const h = await startBrowserHarness();
  t.after(() => h.close());
  const { page, context, baseURL } = h;
  await context.route(/\/lib\/cloud-config\.js(?:\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript', body: 'window.CLOUD_CONFIG = {};'
  }));
  if (cloud) {
    const source = await fs.readFile(path.join(__dirname, '../lib/cloud.js'), 'utf8');
    await context.route(/\/lib\/cloud\.js(?:\?.*)?$/, route => route.fulfill({
      contentType: 'application/javascript', body: source +
        ';Cloud.configured = Cloud.signedIn = () => true; Cloud.listProjects = async () => [];'
    }));
  }
  await context.route(/\/lib\/immuno-batch\.js(?:\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `
      window.calls = [];
      window.ImmunoBatch = {
        async preview(file, { onProgress, signal, pendingFolderChanges }) {
          if (typeof pendingFolderChanges !== 'function') throw Error('Missing folder guard');
          calls.push('preview');
          if (!file.name) window.joined = await file.text();
          onProgress('照合中');
          if (file.name === 'slow.zip') return new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          });
          const rows = ['ready','ready','ready','ready','done','hold'].map((status, i) => ({
            id: String(i), name: 'Slice ' + i, source: '<img src=x>', status, bytes: 2 * 1048576,
            overlay: 'a'.repeat(64), revision: 2, originalSha256: 'b'.repeat(64),
            reason: status === 'hold' ? '不一致' : '', privateField: 'not for export'
          }));
          return { rows, labels: ['TH','TPH2','Hoechst'], privateField: 'not for export' };
        },
        async apply(plan, { pilot, signal, onProgress }) {
          signal.throwIfAborted();
          calls.push(pilot ? 'pilot' : 'remaining');
          onProgress('登録中');
          if (window.failWrite) throw Error('更新競合');
          const ready = plan.rows.filter(row => row.status === 'ready');
          for (const row of ready.slice(0, pilot ? 3 : ready.length)) {
            Object.assign(row, { status: 'done', newRevision: 3, savedSha256: 'c'.repeat(64) });
          }
        }
      };
    `
  }));
  await page.goto(baseURL + '/');
  return h;
}

const archive = name => ({ name, mimeType: 'application/zip', buffer: Buffer.from('fixture') });
test('Master previews a single immuno archive before pilot and remaining writes', { timeout: 60000 }, async t => {
  const { page, errors } = await setup(t);
  await page.click('#immuno-batch-open');
  await page.setInputFiles('#immuno-batch-file', archive('channels.zip'));
  await page.locator('#immuno-batch-pilot:enabled').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['preview']);
  assert.equal(await page.locator('#immuno-batch-apply').isDisabled(), true);
  assert.equal(await page.locator('#immuno-batch-rows img').count(), 0);
  assert.match(await page.locator('#immuno-batch-rows').textContent(), /<img src=x>/);
  assert.match(await page.locator('#immuno-batch-summary').textContent(), /登録可能 4件.*登録済み 1件.*保留 1件/);
  await page.click('#immuno-batch-pilot');
  await page.locator('#immuno-batch-apply:enabled').waitFor();
  assert.equal(await page.locator('#immuno-batch-rows [data-status="done"]').count(), 4);
  await page.click('#immuno-batch-apply');
  await page.locator('#immuno-batch-save:enabled').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['preview','pilot','remaining']);
  assert.equal(await page.locator('#immuno-batch-apply').isDisabled(), true);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#immuno-batch-save')]);
  const report = JSON.parse(await fs.readFile(await file.path(), 'utf8'));
  assert.deepEqual(report.rows.map(r => r.status), ['done','done','done','done','done','hold']);
  assert.deepEqual(report.labels, ['TH','TPH2','Hoechst']);
  assert.equal(report.rows[0].revision, 2);
  assert.equal(report.rows[0].newRevision, 3);
  assert.equal(report.rows[0].overlay, 'a'.repeat(64));
  assert.equal(report.rows[0].originalSha256, 'b'.repeat(64));
  assert.equal(report.rows[0].savedSha256, 'c'.repeat(64));
  assert.doesNotMatch(JSON.stringify(report), /privateField/);
  await page.click('#immuno-batch-close');
  await page.click('#immuno-batch-open');
  assert.equal(await page.locator('#immuno-batch-rows tr').count(), 0);
  assert.deepEqual(errors, []);
});

test('Master stops an immuno preview and requires a fresh check after a conflict', { timeout: 60000 }, async t => {
  const { page, errors } = await setup(t);
  await page.click('#immuno-batch-open');
  await page.setInputFiles('#immuno-batch-file', archive('slow.zip'));
  await page.keyboard.press('Escape');
  await page.click('#immuno-batch-cancel');
  await page.locator('#immuno-batch-file:enabled').waitFor();
  assert.match(await page.locator('#immuno-batch-status').textContent(), /中止/);
  await page.setInputFiles('#immuno-batch-file', archive('channels.zip'));
  await page.evaluate(() => { window.failWrite = true; });
  await page.click('#immuno-batch-pilot');
  await page.locator('#immuno-batch-retry:enabled').waitFor();
  assert.match(await page.locator('#immuno-batch-status').textContent(), /更新競合.*再照合/);
  assert.equal(await page.locator('#immuno-batch-pilot').isDisabled(), true);
  assert.equal(await page.locator('#immuno-batch-apply').isDisabled(), true);
  await page.click('#immuno-batch-retry');
  await page.locator('#immuno-batch-pilot:enabled').waitFor();
  assert.deepEqual(await page.evaluate(() => window.calls), ['preview','preview','pilot','preview']);
  assert.deepEqual(errors, []);
});

test('Master hides immuno batch controls in local mode', { timeout: 60000 }, async t => {
  const { page } = await setup(t, false);
  assert.equal(await page.locator('#immuno-batch-open').isVisible(), false);
});

test('Master only joins a complete matching pair in suffix order before the preview', {timeout:60000}, async t => {
  const { page } = await setup(t);
  await page.click('#immuno-batch-open');
  const part = (name, byte) => ({ ...archive(name), buffer: Buffer.from(byte) });
  const first = part('batch.zip.001','A'), second = part('batch.zip.002','B');
  for (const files of [[first], [part('different.zip.001','C'), second]]) {
    await page.setInputFiles('#immuno-batch-file',files);
    await page.locator('#immuno-batch-status').filter({ hasText:'両方' }).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.calls),[]);
  }
  await page.setInputFiles('#immuno-batch-file',[second,first]);
  await page.locator('#immuno-batch-pilot:enabled').waitFor();
  assert.equal(await page.evaluate(()=>window.joined),'AB');
  assert.deepEqual(await page.evaluate(()=>window.calls),['preview']);
});
