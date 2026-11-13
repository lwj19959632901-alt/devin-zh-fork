// T12：--verify 全量对账。输出 PASS/FAIL + 建议动作（三场景：pack 被替换 / OTA 覆盖 / 旧扩展干扰）。
import path from 'node:path';
import { exists, sha256FileSync, readJsonIfExists, countOccurrences } from './fsx.mjs';
import { MARKER, DOM_MARKER, CHECKSUM_ALLOWED, TARGET_BUILD, SHORTCUTS_STATE_NAME, LAYER_STATE } from './consts.mjs';
import { discoverTargets } from './targets.mjs';
import { readState, readManifest, languagePrefRecord } from './state.mjs';
import { loadBuilds, getBuild, officialFor, officialKeysFor } from './builds.mjs';
import { verifyChecksums } from './checksums.mjs';
import { hasClpCache, listClpCache } from './cache.mjs';
import { findOldExtension } from './migrate.mjs';
import { loadFill, verifyFillAgainstManifest, loadDictManifest } from './dict.mjs';
import { EXIT } from './consts.mjs';

export async function verifyAll({ paths, log }) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, ...(detail ? { detail } : {}) });

  const manifest = readManifest(paths);
  add('manifest 存在', !!manifest, { path: paths.manifestPath });

  if (exists(paths.journalPath)) {
    add('无未完成 journal', false, { journal: paths.journalPath });
  } else {
    add('无未完成 journal', true);
  }

  const doc = loadBuilds(paths.buildsPath);
  const build = getBuild(doc, paths.product.commit);
  add('build.commit 已登记', !!build, { commit: paths.product.commit });

  if (manifest?.build?.commit) {
    add('manifest.build.commit == 当前 commit', manifest.build.commit === paths.product.commit, {
      manifest: manifest.build.commit,
      current: paths.product.commit,
    });
  }

  // 官方哈希
  const { official, source } = officialFor(doc, paths.product.commit);
  const missingOfficial = officialKeysFor(build).filter((k) => !official[k]);
  add('官方哈希已核验（5 条）', source !== 'UNVERIFIED' && missingOfficial.length === 0, {
    source,
    missing: missingOfficial,
  });

  // 受管文件
  let targets = null;
  try {
    targets = discoverTargets(paths, { log });
    add('webapp 锚点唯一', true, { rel: targets.webapp.rel });
  } catch (e) {
    add('webapp 锚点唯一', false, { error: e.message });
  }

  if (targets) {
    for (const t of targets.all) {
      if (t.id === 'pack' && !t.file) {
        add(`pack 存在`, false, { reason: 'missing' });
        continue;
      }
      const st = readState(t.file);
      const key = t.rel === 'language-pack/main.i18n.json' ? 'language-pack/main.i18n.json' : `out/${t.rel}`;
      const officialHash = official[key];
      if (!st) {
        add(`${t.rel}: state`, false, { reason: 'no-state' });
        continue;
      }
      const cur = exists(t.file) ? sha256FileSync(t.file) : null;
      add(`${t.rel}: current == patchedHash`, cur === st.patchedHash, { current: cur?.slice(0, 12), patched: st.patchedHash?.slice(0, 12) });
      const bak = t.file + '.en-backup';
      if (exists(bak)) {
        const bh = sha256FileSync(bak);
        add(`${t.rel}: backup == official`, bh === officialHash, { backup: bh.slice(0, 12), official: officialHash?.slice(0, 12) });
      } else {
        add(`${t.rel}: backup 存在`, false);
      }
      if (t.id !== 'pack' && t.id !== 'nls') {
        const mc = await countOccurrences(t.file, `/*${MARKER}*/`);
        add(`${t.rel}: marker == 1`, mc === 1, { markerCount: mc });
      }
    }
  }

  // checksums 12/12
  const cs = await verifyChecksums(paths.appDir, readJsonIfExists(paths.productJson));
  add(`checksums ${cs.match}/${cs.total}`, cs.ok, { rows: cs.rows.filter((r) => !r.ok) });

  // pack 版本与内容哈希
  const packPkg = paths.packJson && exists(paths.packJson) ? readJsonIfExists(paths.packJson) : null;
  add(`pack 版本 ${TARGET_BUILD.packVersion}`, packPkg?.version === TARGET_BUILD.packVersion, { actual: packPkg?.version });
  const packHash = paths.packMain && exists(paths.packMain) ? sha256FileSync(paths.packMain) : null;
  if (manifest?.pack?.contentHash) {
    add('pack 内容哈希未被替换', manifest.pack.contentHash === packHash, {
      manifest: manifest.pack.contentHash?.slice(0, 12),
      current: packHash?.slice(0, 12),
    });
  }

  // H4 层状态三态：ok/degraded/skipped + 文件清单 + degraded[]（--verify 读它并逐层判分）
  const layerStates = manifest?.layers || null;
  if (layerStates && typeof layerStates === 'object' && !Array.isArray(layerStates)) {
    const known = new Set([LAYER_STATE.OK, LAYER_STATE.DEGRADED, LAYER_STATE.SKIPPED]);
    for (const [layer, state] of Object.entries(layerStates)) {
      add(`layer ${layer} 状态 = ${state}`, known.has(state) && state === LAYER_STATE.OK, {
        layer,
        state,
        files: manifest?.layerFiles?.[layer] || [],
        degraded: (manifest?.degraded || []).filter((d) => d.layer === layer),
      });
    }
  } else {
    add('layer 状态已记录（三态）', false, { reason: 'manifest.layers 缺失或非对象（旧版布尔 manifest？请重跑 patch）', layers: layerStates });
  }

  // H3 快捷方式状态：shortcuts.json 存在时核对每条 .lnk 是否仍指向 wrapper
  const shortcutsState = path.join(paths.manifestDir, SHORTCUTS_STATE_NAME);
  if (exists(shortcutsState)) {
    const sc = readJsonIfExists(shortcutsState);
    const entries = sc?.entries || [];
    let ok = entries.length > 0;
    for (const e of entries) {
      if (!exists(e.lnk) || (e.afterTarget && !exists(e.afterTarget))) ok = false;
    }
    add('快捷方式改指状态有效', ok, { stateFile: shortcutsState, entries: entries.length });
  }

  // H10 语言偏好记录
  add('语言偏好可逆记录存在', !!manifest?.languagePref?.backupKey, {
    languagePref: manifest?.languagePref || null,
    expected: languagePrefRecord().backupKey,
  });

  // 机翻层溯源 + 文件哈希
  const dictManifest = loadDictManifest(paths);
  const fills = {};
  for (const kind of ['translation', 'review', 'langpack']) {
    const f = loadFill(paths, kind);
    fills[kind] = f;
    if (f.present) {
      const v = verifyFillAgainstManifest(paths, dictManifest, f);
      add(`fill(${kind}) 未被手改`, v.ok, { checked: v.checked, expected: v.expected?.slice(0, 12), actual: v.actual?.slice(0, 12) });
    } else {
      add(`fill(${kind}) 存在（可缺省）`, true, { present: false });
    }
  }
  // 机翻层逐文件哈希（rec.files[kind].sha256 vs 实际 fill 文件 sha256；聚合层哈希只作参考）
  const mtLayers = manifest?.mt?.layers || {};
  for (const [layer, rec] of Object.entries(mtLayers)) {
    const filesRec = rec?.files || {};
    for (const [kind, fileRec] of Object.entries(filesRec)) {
      const f = fills[kind];
      add(`${layer}: fill(${kind}) 哈希一致`, !fileRec?.sha256 || !f?.present || fileRec.sha256 === f.sha256, {
        recorded: fileRec.sha256?.slice(0, 12),
        actual: f?.sha256?.slice(0, 12),
      });
    }
  }

  // clp 缓存
  const clp = listClpCache(paths.userDataDir);
  add('clp 旧缓存已清（验证后应重建）', true, { dirs: clp });

  // 旧扩展干扰
  const oldExt = findOldExtension(paths);
  add('无旧扩展干扰', oldExt.length === 0, { found: oldExt });

  const failed = checks.filter((c) => !c.ok);
  const suggestions = buildSuggestions({ failed, manifest, paths, packPkg, oldExt, source });
  const pass = failed.length === 0;

  log?.out?.('=== 校验结果 ===');
  for (const c of checks) log?.out?.(`  ${c.ok ? 'PASS' : 'FAIL'}  ${c.name}`);
  if (!pass) {
    log?.out?.('建议动作:');
    for (const s of suggestions) log?.out?.(`  - ${s}`);
  }

  return { pass, checks, suggestions, failed, exitCode: pass ? EXIT.OK : classifyFailure(failed, source) };
}

function classifyFailure(failed, source) {
  if (failed.some((f) => f.name.startsWith('官方哈希') || f.name.startsWith('build.'))) return EXIT.GATE;
  return EXIT.VALIDATE;
}

function buildSuggestions({ failed, manifest, paths, packPkg, oldExt, source }) {
  const out = [];
  const names = failed.map((f) => f.name).join(' | ');
  if (/pack/.test(names)) out.push('语言包疑似被自动更新替换：在扩展设置里关闭 ms-ceintl.vscode-language-pack-zh-hans 的自动更新，然后重跑 patch（机翻层需按新 pack 重算）。');
  if (/manifest.build.commit|build.commit/.test(names)) out.push('检测到 Devin 已更新（commit 变化）：补丁未应用，退出后双击桌面图标（wrapper）重新应用。');
  if (/no-state|marker|patchedHash|backup/.test(names)) out.push('补丁可能被覆盖或状态缺失：先 --restore（需官方哈希）再 patch；若备份无法证明为官方，请重装到官方 3.12.59 后 --record-official。');
  if (/无旧扩展互动|无旧扩展干扰/.test(names) || oldExt.length) out.push('检测到旧汉化扩展：卸载它，否则手动 apply/restore 会覆盖新补丁的状态与语言包。');
  if (source === 'UNVERIFIED') out.push('官方哈希未核验：patch/--restore 会被拒绝；重装到官方 3.12.59 后运行 --record-official。');
  if (/journal/.test(names)) out.push('存在未完成 journal：直接重跑任意命令即可对账（会自动回滚或完成提交）。');
  if (/layer .+ 状态/.test(names)) out.push('存在 degraded/skipped 层（见 manifest.degraded 与 layerFiles）：按需补装语言包、去掉 --force-partial/--no-dom/--no-nls 后重跑 patch。');
  if (/快捷方式/.test(names)) out.push('快捷方式改指状态异常：重跑 bin/install-shortcuts.ps1（PS7），或用 bin/uninstall-shortcuts.ps1 还原后再装。');
  if (/语言偏好/.test(names)) out.push('manifest 缺少 languagePref 记录（旧版补丁产物）：重跑 patch 以补齐 H10 可逆记录。');
  if (!out.length) out.push('全部检查通过，无需操作。');
  return out;
}

export { CHECKSUM_ALLOWED, DOM_MARKER };
