// H4 层状态三态 + H10 语言偏好记录（state.mjs）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildState, normalizeLayers, languagePrefRecord } from '../../../src/state.mjs';
import { LANG_KEY, LANG_BACKUP_KEY } from '../../../src/consts.mjs';

test('H4：normalizeLayers —— 布尔旧格式映射到三态', () => {
  const a = normalizeLayers({ layers: { i18n: true, dom: false, nls: true } });
  assert.equal(a.i18n, 'ok');
  assert.equal(a.dom, 'skipped');
  assert.equal(a.nls, 'ok');
});

test('H4：三态透传 + layerFiles + degraded[]', () => {
  const a = normalizeLayers({
    layers: { i18n: 'degraded', dom: 'skipped', nls: 'ok' },
    layerFiles: { i18n: ['vs/sessions/sessions.desktop.main.js'], dom: [], nls: ['nls.messages.json'] },
    degraded: [{ layer: 'i18n', reason: 'anchor-zero (forced skip)', rel: 'x' }],
  });
  assert.equal(a.i18n, 'degraded');
  assert.equal(a.dom, 'skipped');
  assert.equal(a.nls, 'ok');
  assert.deepEqual(a.layerFiles.i18n, ['vs/sessions/sessions.desktop.main.js']);
  assert.equal(a.degraded.length, 1);
  // 未知值按 degraded 处理（fail-visible）
  assert.equal(normalizeLayers({ layers: { i18n: '???', dom: true, nls: true } }).i18n, 'degraded');
});

test('H4：buildState 产出三态 layers + layerFiles + degraded + languagePref', () => {
  const st = buildState({
    sourceHash: 'aa',
    officialHash: 'bb',
    patchedHash: 'cc',
    dictHash: 'dd',
    layers: { i18n: true, dom: true, nls: 'degraded' },
    layerFiles: { i18n: ['a'], dom: ['a'], nls: ['nls.messages.json'] },
    degraded: [{ layer: 'nls', reason: 'pack-missing' }],
    injectedBytes: 1,
    build: { version: '1.141.2', commit: 'c' },
  });
  assert.equal(st.layers.i18n, 'ok');
  assert.equal(st.layers.nls, 'degraded');
  assert.ok(st.layerFiles);
  assert.equal(st.degraded.length, 1);
  assert.equal(st.languagePref.backupKey, LANG_BACKUP_KEY);
  assert.equal(st.languagePref.storageKey, LANG_KEY);
  assert.equal(st.markerCount, 1);
});

test('H10：languagePrefRecord 的恢复路径自描述', () => {
  const r = languagePrefRecord();
  assert.equal(r.reversible, true);
  assert.ok(r.note.includes(LANG_BACKUP_KEY));
});
