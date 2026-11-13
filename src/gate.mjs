// 版本门禁：fail-closed。未知构建/未核验官方哈希 → 退出码 3，0 写入。
// --force-unknown 仅允许在“锚点 dry-run 全部命中 + acorn 通过”时使用（DESIGN §7.4）。
import { gateError } from './errors.mjs';
import { loadBuilds, checkGate, officialFor, OFFICIAL_KEYS } from './builds.mjs';
import { TARGET_BUILD } from './consts.mjs';

export function formatGateTable(rows) {
  const lines = [];
  lines.push('门禁逐项（期望 / 实际）:');
  for (const r of rows) {
    lines.push(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.name.padEnd(26)} 期望 ${String(r.expected).padEnd(14)} 实际 ${r.actual}`);
  }
  return lines.join('\n');
}

/**
 * @returns {{pass:boolean, forced:boolean, build:object, official:object, doc:object, rows:Array}}
 */
export async function runGate({ paths, log, opts = {}, requireOfficial = true }) {
  const doc = loadBuilds(paths.buildsPath);
  const res = await checkGate({ paths, buildsDoc: doc, log, opts });

  if (!res.pass) {
    const table = formatGateTable(res.rows);
    const failing = res.rows.filter((r) => !r.ok);
    // official 未核验单独给指引（它与“构建未适配”是两类）
    const onlyOfficial = failing.every((r) => r.name.startsWith('builds.official'));
    const hint = onlyOfficial
      ? '\n官方哈希未核验：请重装/修复安装到官方 3.12.59 后运行 `patch --record-official --from-install-dir <干净安装目录>`。'
      : '';
    if (!opts.forceUnknown) {
      throw gateError(`Devin 构建未适配（fail-closed，未做任何修改）\n${table}${hint}`, { rows: res.rows });
    }
    if (!opts.dryRun) {
      throw gateError('--force-unknown 必须先配 --dry-run 跑通锚点 dry-run（DESIGN §7.4）');
    }
    const product = paths.product;
    if (product.version !== TARGET_BUILD.version || product.windsurfVersion !== TARGET_BUILD.windsurfVersion) {
      throw gateError(
        `--force-unknown 只允许“同一构建、仅哈希表/官方哈希缺失”的场景；` +
          `当前 version=${product.version} windsurfVersion=${product.windsurfVersion}（期望 ${TARGET_BUILD.version}/${TARGET_BUILD.windsurfVersion}）。`,
        { rows: res.rows },
      );
    }
    log?.warn?.('--force-unknown：门禁未全绿，已按显式要求继续（dry-run）', {
      failing: failing.map((f) => f.name),
    });
    return { pass: false, forced: true, rows: res.rows, build: res.build, official: res.official || {}, doc };
  }

  if (requireOfficial) {
    const { official, source } = officialFor(doc, paths.product.commit);
    const missing = OFFICIAL_KEYS.filter((k) => !official[k]);
    if (source === 'UNVERIFIED' || missing.length) {
      if (!opts.forceUnknown) {
        throw gateError(
          '官方哈希未核验（builds.json.officialSource=UNVERIFIED）：拒绝 patch / --restore。\n' +
            '请先重装或修复安装到官方 3.12.59，再运行：\n' +
            '  node src/cli.mjs patch --record-official --from-install-dir <干净安装目录> [--pack <语言包目录>]\n' +
            '然后重新执行 patch。',
          { missing, officialSource: source },
        );
      }
      log?.warn?.('--force-unknown：官方哈希未核验，继续（不允许 --restore）', { missing, officialSource: source });
    }
  }

  return { pass: true, forced: false, rows: res.rows, build: res.build, official: res.official || {}, doc };
}
