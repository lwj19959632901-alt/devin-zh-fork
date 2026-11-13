#!/usr/bin/env node
// shard-fill.mjs —— 多设备并行机翻缺口：按内容键稳定分片，只写 jsonl（不写三份 fill JSON）
//
// 为什么只写 jsonl：多台机器同时 finalize 三份 fill JSON 会互相覆盖（见 procedures/
// 工具-汉化词库多机分片翻译.md）。fill JSON 由 merge-fills.mjs 在单机汇总时生成。
//
// 复用来源：tools/fill-missing.mjs（本工具不修改它）
//   - import：flattenGaps / buildPrompt / gate / termFix / stripBanner / parseJsonLoose /
//     punctAudit / normalizePunct / brandLint（fill-missing.mjs:126-253, 322-366）
//   - 复制：runLLM（fill-missing.mjs:257-320，未导出；本文件只加 429 退避分支）
//   - 复制：makeBatches / readJsonl（fill-missing.mjs:368-419）
//   - 复制：sha / idKey / sleep 语义（fill-missing.mjs:350-352）
//
// 分片：sha256(`class|module|key`) 的首字节 % n === i。各片互斥，并集为全量。
// 断点续跑：done 集合扫 dict/_work 下所有 fill-*.jsonl 与 shard-*.jsonl（跨机器复制来的也算）。
//
// 用法：
//   node tools/shard-fill.mjs --shard 0/2 --machine main --resume
//   node tools/shard-fill.mjs --shard 1/2 --machine bot --resume --size 20
//   node tools/shard-fill.mjs --shard 0/2 --dry-run
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  flattenGaps,
  buildPrompt,
  gate,
  termFix,
  stripBanner,
  parseJsonLoose,
  punctAudit,
} from './fill-missing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_LLM = 'C:/Users/<user>/.zcode/skills/local-ai/llm.mjs';

/* ------------------------------ CLI ------------------------------ */

const USAGE = `shard-fill.mjs —— 多设备并行机翻缺口（只写 jsonl）

用法：
  node tools/shard-fill.mjs --shard <i/n> [选项]

选项：
  --shard <i/n>             必填。第 i 片（0 起）/ 共 n 片；按 sha256(class|module|key) 首字节 % n
  --machine <tag>           机器标记（默认主机名）；写进 jsonl 文件名与每条记录
  --resume                  跳过所有 fill-*.jsonl / shard-*.jsonl 里已成功的条目（内容键匹配）
  --dry-run                 只分配不调模型，输出本片条数、分类与样例
  --batch <devin|rest|all>  分片后再按 scope 过滤（默认 all）
  --size <N>                每批条数，默认 20（多机并发时压 429 风险）
  --limit <N>               本次最多处理 N 条（自测用）
  --gaps <file>             gaps.json（默认 <repo>/dict/gaps.json）
  --dict <dir>              输出目录（默认 <repo>/dict）
  --llm <file>              llm.mjs 路径（默认 ${DEFAULT_LLM}）
  --timeout <ms>            单批总超时（默认 240000）
  --idle-timeout <ms>       单批空闲看门狗（默认 90000）
  --delay <ms>              批间停顿（默认 0；多机同时跑可设 500~1500）
  -h, --help                本帮助

产出：
  dict/_work/shard-<machine>-<i>of<n>.jsonl     成功条目（首行是 meta 运行标记）
  dict/_work/rejected.jsonl                     未过关条目（全机器共享追加；小行写入）

退出码：0 成功  2 用法错误  3 车道不可用  6 环境错误`;

function parseArgs(argv) {
  const o = {
    shard: null,
    machine: null,
    resume: false,
    dry: false,
    batch: 'all',
    size: 20,
    limit: Infinity,
    gaps: null,
    dict: null,
    llm: DEFAULT_LLM,
    timeout: 240000,
    idleTimeout: 90000,
    delay: 0,
    help: false,
  };
  const need = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${name} 缺少值`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--shard') o.shard = need(i, '--shard'), i++;
    else if (a.startsWith('--shard=')) o.shard = a.slice(8);
    else if (a === '--machine') o.machine = need(i, '--machine'), i++;
    else if (a.startsWith('--machine=')) o.machine = a.slice(10);
    else if (a === '--resume') o.resume = true;
    else if (a === '--dry-run' || a === '--dry') o.dry = true;
    else if (a === '--batch') o.batch = need(i, '--batch'), i++;
    else if (a.startsWith('--batch=')) o.batch = a.slice(8);
    else if (a === '--size') o.size = Number(need(i, '--size')), i++;
    else if (a.startsWith('--size=')) o.size = Number(a.slice(7));
    else if (a === '--limit') o.limit = Number(need(i, '--limit')), i++;
    else if (a.startsWith('--limit=')) o.limit = Number(a.slice(8));
    else if (a === '--gaps') o.gaps = need(i, '--gaps'), i++;
    else if (a.startsWith('--gaps=')) o.gaps = a.slice(7);
    else if (a === '--dict') o.dict = need(i, '--dict'), i++;
    else if (a.startsWith('--dict=')) o.dict = a.slice(7);
    else if (a === '--llm') o.llm = need(i, '--llm'), i++;
    else if (a.startsWith('--llm=')) o.llm = a.slice(6);
    else if (a === '--timeout') o.timeout = Number(need(i, '--timeout')), i++;
    else if (a.startsWith('--timeout=')) o.timeout = Number(a.slice(10));
    else if (a === '--idle-timeout') o.idleTimeout = Number(need(i, '--idle-timeout')), i++;
    else if (a.startsWith('--idle-timeout=')) o.idleTimeout = Number(a.slice(15));
    else if (a === '--delay') o.delay = Number(need(i, '--delay')), i++;
    else if (a.startsWith('--delay=')) o.delay = Number(a.slice(8));
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  if (!o.help && o.shard === null) throw new Error('--shard 必填，例如 --shard 0/2');
  if (o.shard !== null) {
    const m = /^(\d+)\/(\d+)$/.exec(String(o.shard));
    if (!m) throw new Error(`--shard 格式应为 i/n，收到 ${o.shard}`);
    o.shardIndex = Number(m[1]);
    o.shardCount = Number(m[2]);
    if (!Number.isInteger(o.shardCount) || o.shardCount < 1 || o.shardCount > 1024) throw new Error(`--shard 的 n 必须在 1..1024，收到 ${o.shardCount}`);
    if (!Number.isInteger(o.shardIndex) || o.shardIndex < 0 || o.shardIndex >= o.shardCount) throw new Error(`--shard 的 i 必须在 0..${o.shardCount - 1}，收到 ${o.shardIndex}`);
  }
  if (!['devin', 'rest', 'all'].includes(o.batch)) throw new Error(`--batch 只能是 devin|rest|all，收到 ${o.batch}`);
  if (!Number.isFinite(o.size) || o.size < 5 || o.size > 40) throw new Error(`--size 必须在 5..40，收到 ${o.size}`);
  if (o.limit !== Infinity && (!Number.isFinite(o.limit) || o.limit < 0)) throw new Error(`--limit 必须 ≥0，收到 ${o.limit}`);
  if (!Number.isFinite(o.timeout) || o.timeout < 1000) throw new Error(`--timeout 必须 ≥1000ms，收到 ${o.timeout}`);
  if (!Number.isFinite(o.idleTimeout) || o.idleTimeout < 1000) throw new Error(`--idle-timeout 必须 ≥1000ms，收到 ${o.idleTimeout}`);
  if (!Number.isFinite(o.delay) || o.delay < 0) throw new Error(`--delay 必须 ≥0，收到 ${o.delay}`);
  return o;
}

/* ------------------------------ 分片 ------------------------------ */

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** 稳定分片键：题面指定 class|module|key（不含 srcHash） */
export function shardKey(e) {
  return `${e.class}|${e.module}|${e.key}`;
}

/** 首字节 % n === i */
export function shardIndex(e, n) {
  return crypto.createHash('sha256').update(shardKey(e)).digest()[0] % n;
}

/** 机器标记只保留文件名安全字符 */
export function sanitizeMachine(tag) {
  const s = String(tag ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'machine';
}

/* ------------------------------ 车道 ------------------------------ */

// 复制自 tools/fill-missing.mjs:257-320（原函数未导出）。差异：
//   - 记录 429/限流信号，供 doBatch 做更长退避；其余看门狗语义逐行保持一致。
function runLLM(llmPath, prompt, { timeoutMs, idleMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, [llmPath, 'chat', '--cloud', 'spark', prompt], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolve({ code: -1, out: '', err: String(e), killed: 'spawn-error' });
      return;
    }
    let out = '';
    let err = '';
    let done = false;
    let killed = null;
    let lastData = Date.now();
    let overallTimer = null;
    let idleTimer = null;

    const cleanup = () => {
      if (overallTimer) clearTimeout(overallTimer);
      if (idleTimer) clearInterval(idleTimer);
      overallTimer = null;
      idleTimer = null;
    };
    const finish = (res) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(res);
    };
    const kill = (reason) => {
      if (done || killed) return;
      killed = reason;
      err += `\n[watchdog:${reason}] no output for ${Date.now() - lastData}ms`;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
      setTimeout(() => finish({ code: -1, out, err, killed: reason }), 2000).unref?.();
    };

    overallTimer = setTimeout(() => kill('timeout'), timeoutMs);
    const tick = Math.max(250, Math.min(1000, Math.floor(idleMs / 4) || 250));
    idleTimer = setInterval(() => {
      if (Date.now() - lastData > idleMs) kill('idle');
    }, tick);

    child.stdout.on('data', (d) => {
      lastData = Date.now();
      out += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
      lastData = Date.now();
      err += d.toString('utf8');
    });
    child.on('close', (code) => finish({ code, out, err, killed }));
    child.on('error', (e) => finish({ code: -1, out, err: String(e), killed: 'spawn-error' }));
  });
}

/* ------------------------------ 数据 ------------------------------ */

const idKey = (e) => `${e.class}\u0000${e.module}\u0000${e.key}\u0000${e.srcHash}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* 半行（进程被杀）忽略 */
    }
  }
  return out;
}

/** 已完成的内容键：fill-*.jsonl + shard-*.jsonl 都算（跨机器复制来的也算） */
function loadDone(workDir) {
  const done = new Set();
  if (!fs.existsSync(workDir)) return done;
  for (const f of fs.readdirSync(workDir)) {
    if (!/^(fill|shard)-.*\.jsonl$/.test(f)) continue;
    for (const r of readJsonl(path.join(workDir, f))) {
      if (r.status === 'ok' && r.zh) done.add(idKey(r));
    }
  }
  return done;
}

// 复制自 tools/fill-missing.mjs:396-419（未导出）：按 class+module 聚批，兼顾条数与字符预算。
function makeBatches(items, perBatch, maxChars) {
  const sorted = [...items].sort((a, b) => (a.class === b.class ? 0 : a.class < b.class ? -1 : 1) || (a.module === b.module ? 0 : a.module < b.module ? -1 : 1) || a.key.localeCompare(b.key));
  const batches = [];
  let cur = [];
  let chars = 0;
  for (const it of sorted) {
    const cost = it.en.length + it.key.length + 24;
    const tooBig = cost > maxChars;
    if (cur.length && (cur.length >= perBatch || chars + cost > maxChars || cur[0].class !== it.class || cur[0].module !== it.module)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += cost;
    if (tooBig && cur.length === 1) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
  }
  if (cur.length) batches.push(cur);
  return batches;
}

const rateLimited = (s) => /\b429\b|too many requests|rate.?limit|overloaded/i.test(String(s));

/* ------------------------------ 主流程 ------------------------------ */

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (o.help) {
    console.log(USAGE);
    return;
  }

  const gapsFile = path.resolve(o.gaps || path.join(REPO_ROOT, 'dict', 'gaps.json'));
  const dictDir = path.resolve(o.dict || path.join(REPO_ROOT, 'dict'));
  const workDir = path.join(dictDir, '_work');
  if (!fs.existsSync(gapsFile)) {
    console.error(`缺少 gaps.json：${gapsFile}（先跑 node tools/derive-gaps.mjs）`);
    process.exit(6);
  }
  if (!o.dry && !fs.existsSync(o.llm)) {
    console.error(`车道不可用：找不到 ${o.llm}`);
    process.exit(3);
  }

  const machine = sanitizeMachine(o.machine || os.hostname());
  const shardTag = `${o.shardIndex}of${o.shardCount}`;

  const gaps = JSON.parse(fs.readFileSync(gapsFile, 'utf8'));
  const all = flattenGaps(gaps);
  const totalGaps = all.length;
  const shardEntries = all.filter((e) => shardIndex(e, o.shardCount) === o.shardIndex);
  let selected = o.batch === 'all' ? shardEntries : shardEntries.filter((e) => e.scope === o.batch);

  const done = o.resume ? loadDone(workDir) : new Set();
  const afterResume = o.resume ? selected.filter((e) => !done.has(idKey(e))) : selected;
  const resumedSkipped = selected.length - afterResume.length;
  const remainingAfterResume = selected.filter((e) => !done.has(idKey(e))).length;
  let todo = afterResume;
  if (Number.isFinite(o.limit)) todo = todo.slice(0, o.limit);

  const batches = makeBatches(todo, o.size, 4200);
  const byClass = {};
  for (const e of shardEntries) byClass[e.class] = (byClass[e.class] || 0) + 1;

  if (o.dry) {
    console.log(
      JSON.stringify(
        {
          dry: true,
          tool: 'shard-fill.mjs',
          shard: `${o.shardIndex}/${o.shardCount}`,
          machine,
          gaps: totalGaps,
          shardTotal: shardEntries.length,
          byClass,
          batch: o.batch,
          selected: selected.length,
          resumedSkipped,
          todo: todo.length,
          batches: batches.length,
          size: o.size,
          samples: shardEntries.slice(0, 3).map((e) => ({ class: e.class, module: e.module, key: e.key })),
        },
        null,
        1,
      ),
    );
    return;
  }

  fs.mkdirSync(workDir, { recursive: true });
  const progressFile = path.join(workDir, `shard-${machine}-${shardTag}.jsonl`);
  const rejFile = path.join(workDir, 'rejected.jsonl');

  const isNew = !fs.existsSync(progressFile) || fs.statSync(progressFile).size === 0;
  const outFd = fs.openSync(progressFile, 'a');
  const rejFd = fs.openSync(rejFile, 'a');
  const write = (fd, obj) => fs.writeSync(fd, JSON.stringify(obj) + '\n');

  if (isNew) {
    // 运行标记：合并阶段据此识别机器/分片；不含业务数据，merge 会跳过 type=meta。
    write(outFd, {
      type: 'meta',
      tool: 'shard-fill.mjs',
      schema: 'devin-zh-shard/v1',
      machine,
      host: os.hostname(),
      shard: `${o.shardIndex}/${o.shardCount}`,
      gaps: totalGaps,
      shardTotal: shardEntries.length,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    });
  }

  console.error(
    JSON.stringify({
      tool: 'shard-fill.mjs',
      shard: `${o.shardIndex}/${o.shardCount}`,
      machine,
      gaps: totalGaps,
      shardTotal: shardEntries.length,
      selected: selected.length,
      resumedSkipped,
      todo: todo.length,
      batches: batches.length,
      size: o.size,
      resume: o.resume,
      progress: path.basename(progressFile),
    }),
  );

  if (!batches.length) {
    fs.closeSync(outFd);
    fs.closeSync(rejFd);
    console.log(
      JSON.stringify({
        tool: 'shard-fill.mjs',
        shard: `${o.shardIndex}/${o.shardCount}`,
        machine,
        shardTotal: shardEntries.length,
        done: 0,
        rejected: 0,
        remaining: remainingAfterResume,
        note: '没有待处理条目（分片为空或都已续跑跳过）',
      }),
    );
    return;
  }

  let next = 0;
  let okCount = 0;
  let rejCount = 0;
  let batchFail = 0;
  let emptyStreak = 0;
  let rateLimitHits = 0;
  let stopped = false;

  function rec(it, idx) {
    return {
      id: `${Date.now()}-${process.pid}-${sha(shardKey(it) + '\u0000' + it.srcHash).slice(0, 12)}`,
      class: it.class,
      module: it.module,
      key: it.key,
      en: it.en,
      srcHash: it.srcHash,
      scope: it.scope,
      shard: `${o.shardIndex}/${o.shardCount}`,
      machine,
      batch: idx + 1,
      at: new Date().toISOString(),
    };
  }

  async function doBatch(items, idx) {
    if (stopped) return;
    const prompt = buildPrompt(items);
    let attempt = 0;
    let parsed = null;
    let lastErr = '';
    while (attempt < 3) {
      attempt++;
      const { code, out, err, killed } = await runLLM(o.llm, prompt, { timeoutMs: o.timeout, idleMs: o.idleTimeout });
      const body = stripBanner(out || '');
      if (!body) {
        emptyStreak++;
        lastErr = `${killed ? `watchdog-${killed}` : `empty(code=${code})`} ${String(err).slice(0, 160).replace(/\n/g, ' ')}`;
        if (rateLimited(err) || rateLimited(out)) rateLimitHits++;
        if (emptyStreak >= 20) {
          stopped = true;
          console.error('STOP：连续 20 批空回答，疑似车道不可用或持续限流');
          return;
        }
        await sleep((rateLimited(err) ? 8000 : 2000) * attempt);
        continue;
      }
      emptyStreak = 0;
      const obj = parseJsonLoose(out);
      if (!obj || typeof obj !== 'object') {
        lastErr = `parse-fail ${body.slice(0, 140).replace(/\n/g, ' ')}`;
        await sleep(1500 * attempt);
        continue;
      }
      parsed = obj;
      break;
    }

    if (!parsed) {
      batchFail++;
      for (const it of items) {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason: `batch-failed:${lastErr}`, attempt });
        rejCount++;
      }
      console.error(`batch#${idx + 1} FAILED ${items.length} 条：${lastErr}`);
      return;
    }

    items.forEach((it, i) => {
      const raw = parsed[String(i + 1)] ?? parsed[i + 1];
      if (typeof raw !== 'string') {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason: 'missing-in-response', attempt });
        rejCount++;
        return;
      }
      const { zh: fixed, fixes } = termFix(it.en, raw.trim());
      const pa = punctAudit(it.en, fixed);
      const reason = gate(it.en, fixed);
      if (reason) {
        write(rejFd, { ...rec(it, idx), status: 'rejected', reason, candidate: fixed.slice(0, 300), attempt });
        rejCount++;
        return;
      }
      write(outFd, {
        ...rec(it, idx),
        zh: fixed,
        status: 'ok',
        termFix: fixes.length ? fixes : undefined,
        punctNormalized: pa ? true : undefined,
      });
      okCount++;
    });
    if ((idx + 1) % 5 === 0) {
      console.error(`progress batch#${idx + 1}/${batches.length} ok=${okCount} rej=${rejCount} fail=${batchFail}`);
    }
  }

  async function worker() {
    while (!stopped) {
      const i = next++;
      if (i >= batches.length) return;
      await doBatch(batches[i], i);
      if (o.delay) await sleep(o.delay);
    }
  }
  // 单机串行：多机并行靠分片，不靠单机高并发（避免 spark 429）。
  await worker();

  fs.closeSync(outFd);
  fs.closeSync(rejFd);
  console.error(`progress done: ok=${okCount} rej=${rejCount} batchFail=${batchFail} stopped=${stopped} rateLimited=${rateLimitHits}`);

  const doneAfter = loadDone(workDir);
  const remaining = selected.filter((e) => !doneAfter.has(idKey(e))).length;

  console.log(
    JSON.stringify(
      {
        tool: 'shard-fill.mjs',
        shard: `${o.shardIndex}/${o.shardCount}`,
        machine,
        shardTotal: shardEntries.length,
        selected: selected.length,
        resumedSkipped,
        todo: todo.length,
        batches: batches.length,
        done: okCount,
        rejected: rejCount,
        batchFailed: batchFail,
        rateLimitHits,
        stopped,
        remaining,
        progress: progressFile,
      },
      null,
      1,
    ),
  );
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  main().catch((e) => {
    console.error(`未捕获错误：${e.stack || e.message}`);
    process.exit(6);
  });
}
