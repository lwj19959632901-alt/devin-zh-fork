// T08 注入器：统一正则（每文件新建）+ 固定 marker + 流式拼接（不把 54 MB 整体读进内存）。
// 关键点（DESIGN §3.1/§3.2）：禁止共享 /g 正则的 lastIndex；写入前 marker 计数必须为 0，写入后为 1。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ensureDir, exists, countOccurrences, sha256FileSync, readBuffer } from './fsx.mjs';
import { anchorError, validateError } from './errors.mjs';
import { MARKER, MARKER_COMMENT, DOM_MARKER, DOM_MARKER_COMMENT, LANG_KEY, LANG_BACKUP_KEY, LANG_RESET_FLAG } from './consts.mjs';
import { INJECT_RE_SRC, newInjectRe } from './targets.mjs';
import { jsonForJs, domTemplateGuard, isAnchoredRegexSource, normalizeDomKey, NUMERAL_CLASSIFIER_RE_SRC, NUMERIC_VALUE_RE_SRC, NUMERAL_SLOT_WINDOW } from './util.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** 在文件里流式查找注入锚点，返回绝对字节偏移与捕获变量 */
export function findAnchor(file, { chunkSize = 8 * 1024 * 1024, overlap = 8192 } = {}) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  try {
    let pos = 0;
    let carry = '';
    let carryStart = 0;
    const hits = [];
    const seen = new Set();
    while (pos < size) {
      const toRead = Math.min(chunkSize, size - pos);
      const buf = Buffer.allocUnsafe(toRead);
      let read = 0;
      while (read < toRead) {
        const n = fs.readSync(fd, buf, read, toRead - read, pos + read);
        if (n <= 0) break;
        read += n;
      }
      const chunk = buf.subarray(0, read).toString('latin1');
      const text = carry + chunk;
      const base = carryStart;
      // 每次新建正则：禁止共享 /g 的 lastIndex（DESIGN §3.1 原则 5）
      const re = new RegExp(INJECT_RE_SRC, 'g');
      let m;
      while ((m = re.exec(text))) {
        const abs = base + m.index;
        if (seen.has(abs)) continue;
        seen.add(abs);
        hits.push({
          offset: abs,
          endOffset: abs + m[0].length,
          match: m[0],
          i18nVar: m[1],
          pluginVar: m[2],
          resVar: m[3],
        });
      }
      carry = text.slice(Math.max(0, text.length - overlap));
      carryStart = base + text.length - carry.length;
      pos += read;
      if (read === 0) break;
    }
    return hits.sort((a, b) => a.offset - b.offset);
  } finally {
    fs.closeSync(fd);
  }
}

/** 断言锚点唯一；返回单个命中 */
export function requireUniqueAnchor(file, { log } = {}) {
  const hits = findAnchor(file);
  if (hits.length === 0) {
    throw anchorError(`注入锚点命中 0 次：${path.basename(file)}（构建未适配或锚点漂移；0 命中即中止，不产出半截补丁）`, {
      file,
    });
  }
  if (hits.length > 1) {
    throw anchorError(`注入锚点命中 ${hits.length} 次：${path.basename(file)}（歧义，中止）`, {
      file,
      offsets: hits.map((h) => h.offset),
    });
  }
  log?.debug?.('锚点命中', { file: path.basename(file), offset: hits[0].offset, vars: [hits[0].i18nVar, hits[0].pluginVar, hits[0].resVar] });
  return hits[0];
}

/**
 * 生成注入脚手架（marker 紧跟 resources:）。
 *
 * 与 DESIGN §3.2 伪代码的差异（有意为之，报告里单列）：
 * §3.2 的 `r.en[n]=Object.assign({},r.en[n],d)` 只做**一层**合并（n 是 locale 名），
 * 会把整个 translation/review 目录换成中文键集，丢掉未翻译的英文键
 * （与 §2.3 “按命名空间的浅合并、保留 5,000+ 条未翻译英文键”冲突，也是 klarkxy 明确警告的坑）。
 * 这里做**两层**合并：locale → namespace → key，英文键完整保留。
 * 命名空间内部的值现在可能是嵌套对象（schedules/botOverview/…），所以第三层改为**深合并**：
 * 字符串覆盖、普通对象递归（上限 6 层）、数组当值覆盖；扁平 payload 的行为与原来的
 * `Object.assign({},b[n],m)` 完全一致（同一批键顺序、同一个覆盖语义）。
 * 除 `en` 外，若资源里存在中文 locale 桶（zh / zh-CN / zh-cn / zh-Hans / zh-hans，
 * 大小写不敏感），同一批 key 也深合并进去（只覆盖 payload 里出现的 key，不动其它）。
 */
export function buildScaffold({ resVar, payload }) {
  const P = jsonForJs(payload);
  // H10 语言偏好可逆：原值先写独立备份 key（仅首次，避免二次归一覆盖最早的原始值），再归一为 en。
  return (
    `resources:${MARKER_COMMENT}(r=>{` +
    `try{const k='${LANG_KEY}',bk='${LANG_BACKUP_KEY}',v=localStorage.getItem(k);` +
    `if(v&&v!=='en'){` +
    `if(localStorage.getItem(bk)===null||localStorage.getItem(bk)===undefined)localStorage.setItem(bk,v);` +
    `localStorage.setItem(k,'en');` +
    `if(typeof window!=='undefined')window.${LANG_RESET_FLAG}=v;}}catch(e){}` +
    `const P=${P};` +
    // 深合并：返回新对象（不修改入参目录），普通对象递归、字符串/数组直接覆盖，最多 6 层。
    `const mg=(t,s,d)=>{const o={};` +
    `for(const k in t)if(k!=='__proto__')o[k]=t[k];` +
    `for(const k in s){const v=s[k],c=o[k];if(k==='__proto__')continue;` +
    `o[k]=(d<6&&v&&typeof v==='object'&&!Array.isArray(v)&&c&&typeof c==='object'&&!Array.isArray(c))?mg(c,v,d+1):v;}` +
    `return o;};` +
    // 中文 locale 桶判定：zh / zh-CN / zh-cn / zh-Hans / zh-hans（大小写不敏感）
    `const isZh=n=>/^zh(-cn|-hans)?$/i.test(n);` +
    `for(const L in P){const d=P[L];if(!d||typeof d!=='object')continue;` +
    `r.en=r.en||{};const b=r.en[L]=r.en[L]||{};` +
    `for(const n in d){const m=d[n];if(!m||typeof m!=='object')continue;` +
    `b[n]=mg(b[n]||{},m,0);}` +
    // zh 侧：只在桶已存在时覆盖，避免凭空创建语言
    `for(const z in r){if(z==='en'||!isZh(z))continue;const zd=r[z];if(!zd||typeof zd!=='object')continue;` +
    `const zb=zd[L]=zd[L]||{};` +
    `for(const n in d){const m=d[n];if(!m||typeof m!=='object')continue;` +
    `zb[n]=mg(zb[n]||{},m,0);}}}` +
    `return r;})(` +
    `${resVar}),`
  );
}

/** 计算替换区间：只替换 `resources:<res>,` 这一段 */
export function planReplacement(hit) {
  const relStart = hit.match.indexOf('resources:');
  if (relStart < 0) throw anchorError('锚点匹配内找不到 resources: 段');
  const startByte = hit.offset + relStart;
  const endByte = startByte + 'resources:'.length + hit.resVar.length + 1; // 含逗号
  const expect = `resources:${hit.resVar},`;
  return { startByte, endByte, expect };
}

/**
 * 把 prefix + scaffold + suffix 流式写入 dst。
 * @returns {bytesInjected}
 */
export function spliceFile({ src, dst, startByte, endByte, scaffold }) {
  ensureDir(path.dirname(dst));
  const size = fs.statSync(src).size;
  // 校验边界：读 startByte 附近确认就是 'resources:<res>,'
  const fd = fs.openSync(src, 'r');
  let actual;
  try {
    const len = endByte - startByte;
    const buf = Buffer.allocUnsafe(len);
    fs.readSync(fd, buf, 0, len, startByte);
    actual = buf.toString('latin1');
  } finally {
    fs.closeSync(fd);
  }
  if (actual !== `resources:${scaffold.resVar},`) {
    throw anchorError('替换区间与预期不符（锚点漂移）', { startByte, endByte, actual: actual.slice(0, 80) });
  }

  const outFd = fs.openSync(dst, 'w');
  try {
    const copyRange = (from, to) => {
      if (to <= from) return;
      const step = 8 * 1024 * 1024;
      for (let p = from; p < to; p += step) {
        const len = Math.min(step, to - p);
        const buf = Buffer.allocUnsafe(len);
        const rfd = fs.openSync(src, 'r');
        try {
          let got = 0;
          while (got < len) {
            const n = fs.readSync(rfd, buf, got, len - got, p + got);
            if (n <= 0) break;
            got += n;
          }
        } finally {
          fs.closeSync(rfd);
        }
        fs.writeSync(outFd, buf.subarray(0, len));
      }
    };
    copyRange(0, startByte);
    fs.writeSync(outFd, Buffer.from(scaffold.text, 'utf8'));
    copyRange(endByte, size);
    fs.fsyncSync(outFd);
  } finally {
    fs.closeSync(outFd);
  }
  return { injectedBytes: Buffer.byteLength(scaffold.text, 'utf8'), outSize: fs.statSync(dst).size };
}

/**
 * 注入一个 bundle（不落盘到目标，只写 staged 文件）。
 * @returns {{staged, injectedBytes, beforeHash, afterHash, offset, vars}}
 */
export async function injectBundle({ srcFile, stagedFile, payload, log, expectMarkerFree = true }) {
  if (expectMarkerFree) {
    const markerCount = await countOccurrences(srcFile, MARKER_COMMENT);
    if (markerCount !== 0) {
      throw anchorError(`目标已含 marker（计数 ${markerCount}），拒绝二次注入：${path.basename(srcFile)}`, { markerCount });
    }
  }
  const hit = requireUniqueAnchor(srcFile, { log });
  const { startByte, endByte } = planReplacement(hit);
  const scaffold = { text: buildScaffold({ resVar: hit.resVar, payload }), resVar: hit.resVar };
  const beforeHash = sha256FileSync(srcFile);
  const { injectedBytes } = spliceFile({ src: srcFile, dst: stagedFile, startByte, endByte, scaffold });
  const afterMarker = await countOccurrences(stagedFile, MARKER_COMMENT);
  if (afterMarker !== 1) throw validateError(`注入后 marker 计数应为 1，实际 ${afterMarker}`, { file: stagedFile });
  return {
    staged: stagedFile,
    injectedBytes,
    beforeHash,
    afterHash: sha256FileSync(stagedFile),
    offset: hit.offset,
    vars: { i18n: hit.i18nVar, plugin: hit.pluginVar, res: hit.resVar },
  };
}

/* ------------------------------ DOM 追加 ------------------------------ */

// DESIGN §2.5：跳过 pre/code/textarea/input/.monaco-editor/[contenteditable] 与聊天/转录容器
const DOM_SKIP_SELECTOR =
  'pre,code,textarea,input,select,option,script,style,.monaco-editor,[contenteditable],' +
  '.chat-transcript,.transcript,.chat-message,.chat-body,[data-chat-transcript],[data-is-chat]';
const DOM_TARGET_SELECTOR =
  'button,a,label,span,p,div,li,td,th,h1,h2,h3,h4,h5,h6,summary,figcaption,legend,strong,em,small';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 模板键 → [正则源码, 输出模板]；只处理 {n} 型 slot（{{name}} 跳过，避免错配）。
 *
 * P0 防线（与 dict-dom 的 filterDomTemplates 共用 util.domTemplateGuard）：
 * 上游若仍喂来「只含占位符」的条目（`{0} {1}`），编译结果 `^(.+?) (.+?)$` 会劫持任意文本，
 * 因此这里再判一次；另加锚定校验（非 `^...$` 的正则可在文本中段命中）。
 */
export function compileTemplates(entries) {
  const out = [];
  for (const [en, zh] of entries) {
    if (/\{\{[^}]+\}\}/.test(en)) continue;
    const slots = [...en.matchAll(/\{(\d+)\}/g)];
    if (!slots.length) continue;
    // 模板护栏：骨架过短/无实词/覆盖率过低 → 不编译（防御性复制，不复制判定逻辑）
    if (!domTemplateGuard(en).ok) continue;
    // slot 必须含数字、不得是整句（DESIGN §2.5 上游防护）
    const literals = en.split(/\{\d+\}/);
    if (literals.some((p) => p.length > 80)) continue;
    let n = 0;
    const src = '^' + escapeRegExp(en).replace(/\\\{(\d+)\\\}/g, () => '(.+?)') + '$';
    const outTpl = zh.replace(/\{(\d+)\}/g, () => `$${++n}`);
    if (!src.includes('(.+?)')) continue;
    if (!isAnchoredRegexSource(src)) continue; // 必须整串锚定，否则不进 DOM 层
    out.push([src, outTpl]);
  }
  return out;
}

/**
 * 模板 slot 的取值形态护栏（P0 第二道，运行时）：slot 捕获到**句读**说明命中的是整句、
 * 不是一个"值"，放弃这次替换。
 * 例：`^(.+?) Devin$` 命中「你的免费额度已用完。请订阅以继续使用 Devin」时，slot 含「。」→ 不改写；
 * 命中「3 Devin」时 slot 不含句读 → 正常输出「3 个 Devin」。
 * 说明：`{0} Devin` 按构建层规则（骨架 Devin，5 字符）合法保留；本护栏只约束它的运行时命中范围。
 * 形态：CJK 句读（。！？；）或「.!? + 空白」（「1.2.3」不含空白，不受影响）。
 */
export const DOM_SLOT_SENTENCE_RE_SRC = '[。！？；]|[.!?]\\s';

/**
 * 生成 DOM 运行时 IIFE（白名单 MutationObserver，异常整层自禁用）。
 *
 * 数值槽位规则（P0 第三道，运行时）：模板译文中 `$n` 后紧跟中文量词时，
 * 该槽位的捕获值必须是数字形态，否则跳过这条模板。
 * 实机（08-final-home.png）：`^(.+?) Devin$` 命中「连接你的代码库以免费试用 Devin」，
 * 该句没有句读，句读护栏失效，slot 捕获「连接你的代码库以免费试用」，输出「…免费试用 个 Devin」。
 * 判定按量词位置（见 util.classifierAtSlotSuffix），`3 Devin` 仍 → `3 个 Devin`。
 */
export function buildDomRuntime(domEntries) {
  const exact = {};
  const pairs = [];
  let templates = 0;
  for (const [en, zh] of Object.entries(domEntries)) {
    if (typeof en !== 'string' || typeof zh !== 'string') continue;
    // P2-8：查找键与运行时输入必须同一归一化口径（trim + 弯引号/省略号统一），
    // 否则 `"Continue "` 这类源键永远匹配不到（运行时先 t.trim() 再查）。
    const key = normalizeDomKey(en);
    if (key.length < 2) continue; // 长度 ≤1 的键默认禁用
    if (Object.hasOwn(exact, key)) continue; // 归一后撞键：先到先得
    exact[key] = zh;
    // 防御性复制：上游再喂脏数据（`{0} {1}`）也不进模板层（判定同 dict-dom，共用纯函数）
    if (/\{\d+\}/.test(key) && domTemplateGuard(key).ok) pairs.push([key, zh]);
  }
  const tpl = compileTemplates(pairs);
  templates = tpl.length;
  const payload = jsonForJs({ exact, tpl });
  const code = `
;(function(){
if(typeof document==='undefined')return;
try{
var P=${payload};
var EX=P.exact||{}, TPL=(P.tpl||[]).map(function(p){return [new RegExp(p[0]),p[1]];});
var CAPBAD=new RegExp(${JSON.stringify(DOM_SLOT_SENTENCE_RE_SRC)});
var CLS=new RegExp(${JSON.stringify(NUMERAL_CLASSIFIER_RE_SRC)});
var NUM=new RegExp(${JSON.stringify(NUMERIC_VALUE_RE_SRC)});
var WIN=${NUMERAL_SLOT_WINDOW};
var SKIP=${JSON.stringify(DOM_SKIP_SELECTOR)};
var SEL=${JSON.stringify(DOM_TARGET_SELECTOR)};
function nk(s){
  return String(s).trim()
    .replace(/[\\u2018\\u2019\\u201A\\u201B]/g,"'")
    .replace(/[\\u201C\\u201D\\u201E\\u201F]/g,'"')
    .replace(/\\u2026/g,'...');
}
function numOk(o,m){
  for(var k=1;k<m.length;k++){
    var tag='$'+k;
    var at=o.indexOf(tag);
    while(at>=0){
      var tail=o.slice(at+tag.length,at+tag.length+WIN).replace(/^\\s+/,'');
      if(CLS.test(tail)&&!NUM.test(m[k]))return false;
      at=o.indexOf(tag,at+tag.length+WIN);
    }
  }
  return true;
}
function tr(s){
  if(typeof s!=='string'||!s)return null;
  s=nk(s);
  if(Object.prototype.hasOwnProperty.call(EX,s))return EX[s];
  for(var i=0;i<TPL.length;i++){
    var m=s.match(TPL[i][0]);
    if(!m)continue;
    var bad=false;
    for(var k=1;k<m.length;k++){if(CAPBAD.test(m[k])){bad=true;break;}}
    if(bad)continue;
    var o=TPL[i][1];
    if(!numOk(o,m))continue;
    for(var j=1;j<m.length;j++){o=o.split('$'+j).join(m[j]);}
    return o;
  }
  return null;
}
// 窗口标题本地化：document.title 不是文本节点，上面的 visit 碰不到。
// 只处理第一段（形如「<页名> Devin」），只翻 NAV 白名单里的页面导航词。
// 不做无差别 token 查表：EX 里也有 Unknown→未知、Zoom→缩放、Cursor→光标，
// 那样 "Some Unknown Devin" 会变 "Some 未知 Devin"、品牌名 "Zoom" 会变「缩放」。
var CJK=/[\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF]/;
var NAV={Home:1,Inbox:1,Sessions:1,Chats:1,Apps:1,Ask:1,Automations:1,Review:1,
Security:1,Compliance:1,Customize:1,Customizations:1,Settings:1,Analytics:1,
Billing:1,Usage:1,Knowledge:1,Wiki:1,Library:1,Team:1,Members:1,Organizations:1,
Organization:1,Admin:1,Agents:1,Skills:1,Plugins:1,Hooks:1,Memory:1,Docs:1,
Documentation:1,Community:1,Support:1,Feedback:1,Labs:1,Plans:1,Pricing:1,
Invoices:1,Approvals:1,Permissions:1,Environments:1,Repositories:1,Machines:1,
Snapshots:1,Secrets:1,Logs:1,Blueprint:1,Blueprints:1,Boards:1,Migrations:1,
Oncall:1,Dashboard:1,Search:1,Insights:1,Metrics:1,Reports:1,Deployments:1,
Workspace:1,Workspaces:1,Profile:1,Account:1,Audit:1,Roles:1,Access:1,
Integrations:1,Playbooks:1,Scans:1,Schedules:1,Budgets:1,Notifications:1,
Activity:1,Costs:1,Credits:1,Marketplace:1,Models:1,Previews:1,Todos:1,
Tasks:1,Workflows:1,Templates:1,Servers:1,Connections:1,Webhooks:1,
Clusters:1,Controls:1,Catalogs:1,Findings:1,Threats:1,Incidents:1,Runbooks:1};
function titleTok(tok){
  if(!/^[A-Za-z][A-Za-z0-9-]*$/.test(tok))return null;
  if(!Object.prototype.hasOwnProperty.call(NAV,tok))return null;
  if(!Object.prototype.hasOwnProperty.call(EX,tok))return null;
  var z=EX[tok];
  return (typeof z==='string'&&CJK.test(z))?z:null;
}
function trSeg(seg){
  var k=nk(seg);
  if(Object.prototype.hasOwnProperty.call(EX,k))return EX[k];
  var ph=/^(\\s*)(.*\\S)\\s+Devin$/.exec(seg);
  var base=seg,lead='',tail='';
  if(ph){
    lead=ph[1];base=ph[2];tail=' Devin';
    // 多词页名（My Team → 我的团队）优先整短语命中；单 token 不走这里，
    // 否则品牌名（Zoom/Cursor）会被 EX 整词命中译坏。
    if(/\\s/.test(base)){
      var pk=nk(base);
      if(Object.prototype.hasOwnProperty.call(EX,pk))return lead+EX[pk]+tail;
    }
  }
  // 逐 token 只翻 NAV 页面导航词；段内只要有一个实词翻不了就整段放弃，
  // 避免「Knowledge Base Devin」半中半英成「知识 Base Devin」。
  var parts=base.split(/(\\s+)/),out='',ch=false;
  for(var i=0;i<parts.length;i++){
    var p=parts[i];
    if(!p||/^\\s+$/.test(p)){out+=p;continue;}
    if(!/^[A-Za-z][A-Za-z0-9-]*$/.test(p)){out+=p;continue;}
    var z=titleTok(p);
    if(z===null)return seg;
    out+=z;ch=true;
  }
  return ch?lead+out+tail:seg;
}
function trTitle(t){
  if(typeof t!=='string'||!t)return t;
  var at=t.indexOf(' - ');
  var seg=at<0?t:t.slice(0,at),rest=at<0?'':t.slice(at);
  if(!seg||CJK.test(seg))return t;
  var z=trSeg(seg);
  return z===seg?t:z+rest;
}
function fixTitle(){
  try{var t=document.title;if(typeof t!=='string'||!t)return;
    var z=trTitle(t);if(z!==t)document.title=z;}catch(e){}
}
var tEl=null,tmo=null;
function hookTitle(){
  // <title> 元素被整只替换时（少数 SPA），旧 observer 已失效，重挂到新元素
  if(tEl&&tEl.isConnected===false){tEl=null;tmo=null;}
  if(tEl)return;
  var el=document.querySelector?document.querySelector('title'):null;
  if(!el)return;
  tEl=el;
  if(typeof MutationObserver==='undefined')return;
  tmo=new MutationObserver(function(){fixTitle();});
  tmo.observe(el,{childList:true,characterData:true,subtree:true});
}
function visit(root){
  var els=root.querySelectorAll?root.querySelectorAll(SEL):[];
  for(var i=0;i<els.length;i++){
    var el=els[i];
    if(el.closest&&el.closest(SKIP))continue;
    if(el.getAttribute&&el.getAttribute('data-devin-zh')==='1')continue;
    var c=el.firstChild;
    while(c){var nx=c.nextSibling;
      if(c.nodeType===3){var t=c.nodeValue;
        if(t&&t.length<=200){var tt=nk(t);var v=tr(t);
          if(v&&v!==tt){var pad=t.match(/^\\s+/);c.nodeValue=(pad?pad[0]:'')+v;}}}
      c=nx;}
    if(el.setAttribute)el.setAttribute('data-devin-zh','1');
  }
}
var mo=new MutationObserver(function(list){
  for(var i=0;i<list.length;i++){var an=list[i].addedNodes;
    for(var j=0;j<an.length;j++){if(an[j].nodeType===1)visit(an[j]);}}
  hookTitle();});
mo.observe(document.documentElement,{childList:true,subtree:true});
visit(document.documentElement);
fixTitle();
hookTitle();
if(typeof window!=='undefined')window.__devinZhDom={exact:Object.keys(EX).length,templates:TPL.length};
}catch(e){if(typeof window!=='undefined')window.__devinZhDom=null;}
})();
`;
  return { code: `\n;${DOM_MARKER_COMMENT}` + code, stats: { exact: Object.keys(exact).length, templates } };
}

export async function appendDomRuntime({ srcFile, stagedFile, domEntries, log }) {
  const markerCount = await countOccurrences(srcFile, DOM_MARKER_COMMENT);
  if (markerCount !== 0) throw anchorError(`目标已含 DOM marker：${path.basename(srcFile)}`);
  const { code: runtime, stats: domStats } = buildDomRuntime(domEntries);
  const beforeHash = sha256FileSync(srcFile);
  const src = fs.statSync(srcFile).size;
  const outFd = fs.openSync(stagedFile, 'w');
  try {
    const step = 8 * 1024 * 1024;
    const rfd = fs.openSync(srcFile, 'r');
    try {
      for (let p = 0; p < src; p += step) {
        const len = Math.min(step, src - p);
        const buf = Buffer.allocUnsafe(len);
        let got = 0;
        while (got < len) {
          const n = fs.readSync(rfd, buf, got, len - got, p + got);
          if (n <= 0) break;
          got += n;
        }
        fs.writeSync(outFd, buf.subarray(0, got));
      }
    } finally {
      fs.closeSync(rfd);
    }
    fs.writeSync(outFd, Buffer.from(runtime, 'utf8'));
    fs.fsyncSync(outFd);
  } finally {
    fs.closeSync(outFd);
  }
  const after = await countOccurrences(stagedFile, DOM_MARKER_COMMENT);
  if (after !== 1) throw validateError(`DOM marker 计数应为 1，实际 ${after}`);
  log?.debug?.('DOM 运行时已追加', { file: path.basename(srcFile), ...domStats });
  return {
    staged: stagedFile,
    injectedBytes: Buffer.byteLength(runtime, 'utf8'),
    beforeHash,
    afterHash: sha256FileSync(stagedFile),
    domStats,
  };
}

/* --------------------------- acorn 子进程门禁 --------------------------- */

export function parseWithAcorn(file, { log, timeoutMs = 600000, memoryMb = 4096, worker: workerOverride } = {}) {
  // H11 看门狗：子进程超时即 SIGKILL 并报错，绝不把 wrapper 卡死。
  const worker = workerOverride || path.join(HERE, 'acorn-worker.mjs');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${memoryMb}`, worker, file, '--module'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
      reject(validateError(`acorn 子进程超时（${timeoutMs} ms）：${path.basename(file)}`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(validateError(`acorn 子进程启动失败：${e.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const line = out.trim().split('\n').filter(Boolean).pop();
      let res = null;
      try {
        res = line ? JSON.parse(line) : null;
      } catch {
        res = null;
      }
      if (!res) {
        reject(validateError(`acorn 子进程无有效输出（exit=${code}）`, { stderr: err.slice(0, 2000) }));
        return;
      }
      if (!res.ok) {
        reject(validateError(`acorn 解析失败：${path.basename(file)} — ${res.error}`, res));
        return;
      }
      log?.debug?.('acorn parse OK', { file: path.basename(file), ms: res.ms, heapMB: Math.round((res.heapUsed || 0) / 1048576) });
      resolve(res);
    });
  });
}
