// T20：启动检测器（轻量脚本，可作为登录任务或由 wrapper 调用）。
// 语义：OTA 后只提示“未应用补丁”，绝不静默修改运行中的文件。
// 退出码：0=一致/无 manifest（无需提示）；7=检测到构建变化（提示重打）；8=marker/哈希缺失（提示重跑 patch）。
import { exists, sha256FileSync, readBuffer } from './fsx.mjs';
import { MARKER, LAYER_STATE } from './consts.mjs';
import { readManifest, writeManifest } from './state.mjs';
import { discoverTargets } from './targets.mjs';

export const DETECT_OTA = 7;
export const DETECT_BROKEN = 8;

/** H4：读三态层状态 → 摘要行（ok 层不提；degraded/skipped 层点名） */
export function layerSummary(manifest) {
  const layers = manifest?.layers;
  if (!layers || typeof layers !== 'object' || Array.isArray(layers)) return null;
  const issues = Object.entries(layers)
    .filter(([, s]) => s !== LAYER_STATE.OK)
    .map(([name, s]) => `${name}=${s}`);
  if (!issues.length) return { ok: true, text: '各层 ok（i18n/dom/nls）', issues: [] };
  const degraded = (manifest?.degraded || []).map((d) => `${d.layer}:${d.reason}${d.rel ? `(${d.rel})` : ''}`);
  return { ok: false, text: `层状态：${issues.join(', ')}${degraded.length ? `；${degraded.join('; ')}` : ''}`, issues };
}

/** 流式无关的轻量 marker 检测：只搜索 ASCII 串 */
function hasMarker(file, marker) {
  const buf = readBuffer(file);
  return buf.includes(Buffer.from(marker));
}

export function detect({ paths, log }) {
  const product = paths.product;
  const manifest = readManifest(paths);
  const commit = product?.commit || null;
  const out = { commit, manifestCommit: manifest?.build?.commit || null };

  if (!manifest) {
    out.status = 'no-manifest';
    out.message = '未发现汉化补丁记录：如需中文界面，请退出 Devin 后双击桌面图标（wrapper）应用补丁。';
    log?.out?.(out.message);
    return { code: 0, ...out };
  }

  if (manifest.build?.commit !== commit) {
    out.status = 'ota-detected';
    out.message =
      `检测到 Devin 已更新（commit ${String(commit).slice(0, 8)}，补丁记录为 ${String(manifest.build?.commit).slice(0, 8)}）：` +
      '汉化补丁未应用。请退出 Devin 后双击桌面图标（wrapper）重新应用。';
    manifest.warnings = [...(manifest.warnings || []), { at: new Date().toISOString(), kind: 'ota-detected', commit }];
    writeManifest(paths, manifest);
    log?.warn?.(out.message);
    return { code: DETECT_OTA, ...out };
  }

  const missing = [];
  try {
    const targets = discoverTargets(paths, { log });
    for (const t of targets.all) {
      if (t.id === 'pack' || t.id === 'nls') continue;
      if (!t.file || !exists(t.file)) {
        missing.push({ rel: t.rel, reason: 'missing' });
        continue;
      }
      if (!hasMarker(t.file, MARKER)) missing.push({ rel: t.rel, reason: 'marker-missing' });
      const rec = manifest.files?.[t.rel];
      if (rec?.patchedHash && sha256FileSync(t.file) !== rec.patchedHash) missing.push({ rel: t.rel, reason: 'hash-changed' });
    }
  } catch (e) {
    missing.push({ rel: '(discover)', reason: e.message });
  }

  if (missing.length) {
    out.status = 'broken';
    out.message = `补丁可能被覆盖（${missing.map((m) => m.rel).join(', ')}）：请重跑 patch。`;
    manifest.warnings = [...(manifest.warnings || []), { at: new Date().toISOString(), kind: 'broken', missing }];
    writeManifest(paths, manifest);
    log?.warn?.(out.message);
    return { code: DETECT_BROKEN, ...out, missing };
  }

  // H4：层状态三态（degraded/skipped 不能静默）
  const layers = layerSummary(manifest);
  out.layers = layers;
  if (layers && !layers.ok) {
    out.status = 'degraded';
    out.message = `补丁已应用，但存在降级层：${layers.text}。详见 %APPDATA%\\Devin\\devin-zh-desktop\\manifest.json 的 layerFiles/degraded。`;
    manifest.warnings = [...(manifest.warnings || []), { at: new Date().toISOString(), kind: 'layer-degraded', issues: layers.issues }];
    writeManifest(paths, manifest);
    log?.warn?.(out.message);
    return { code: 0, ...out };
  }

  out.status = 'ok';
  out.message = '补丁状态正常。';
  log?.info?.(out.message);
  return { code: 0, ...out };
}
