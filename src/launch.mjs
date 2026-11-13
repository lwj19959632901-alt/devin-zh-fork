// T16：入口包装的进程侧逻辑 —— 退出检查、patch --launch、启动 Devin。
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { exists } from './fsx.mjs';
import { envError } from './errors.mjs';

/** 用 tasklist 查进程（Windows）；非 Windows 退化为空 */
export function listProcessNames() {
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync('ps', ['-eo', 'comm='], { encoding: 'utf8' });
      return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }
  try {
    const out = execFileSync('tasklist', ['/NH', '/FO', 'CSV'], { encoding: 'utf8', windowsHide: true });
    return out
      .split(/\r?\n/)
      .slice(1)
      .map((line) => {
        const m = line.match(/^"([^"]+)"/);
        return m ? m[1] : null;
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** @param {string[]} exePaths 期望检测的可执行文件路径（按 basename 匹配） */
export function findRunning(exePaths) {
  const names = exePaths.filter(Boolean).map((p) => path.basename(p).toLowerCase());
  if (!names.length) return [];
  const running = listProcessNames().map((n) => n.toLowerCase());
  return names.filter((n) => running.includes(n)).map((n) => ({ name: n }));
}

export function isProcessRunning(exePath) {
  return findRunning([exePath]).length > 0;
}

/** 启动 Devin（detached，不阻塞 wrapper） */
export function spawnDevin(exePath, { log } = {}) {
  if (!exists(exePath)) throw envError(`Devin.exe 不存在：${exePath}`);
  const child = spawn(exePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  log?.info?.('已启动 Devin', { exe: exePath, pid: child.pid });
  return child.pid;
}

/**
 * patch --launch 的编排：运行中不 patch；门禁失败仍启动原版（不阻塞用户）。
 * @param {Function} runPatchFn 注入 runPatch（避免循环依赖）
 */
export async function launchFlow({ paths, log, opts, runPatchFn }) {
  const running = findRunning([paths.exePath, paths.updaterPath]);
  if (running.length) {
    log?.warn?.('Devin/更新器正在运行：跳过补丁（补丁需在完全退出后应用），直接启动', { running });
    if (!opts.noLaunch) spawnDevin(paths.exePath, { log });
    return { patched: false, reason: 'running', launched: !opts.noLaunch };
  }
  let patchResult = null;
  let patchError = null;
  try {
    patchResult = await runPatchFn({ paths, log, opts });
  } catch (e) {
    patchError = e;
    log?.error?.('补丁失败，仍启动原版 Devin（不阻塞用户）', { error: e.message, code: e.code });
  }
  if (!opts.noLaunch) spawnDevin(paths.exePath, { log });
  return { patched: !!patchResult, patchResult, patchError: patchError ? { message: patchError.message, code: patchError.code } : null, launched: !opts.noLaunch };
}
