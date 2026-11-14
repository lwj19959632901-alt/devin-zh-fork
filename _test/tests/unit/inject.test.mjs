// inject 单测：marker 0→1（P1-4/A13）、每文件新建正则、H10 语言偏好可逆（vm 执行脚手架）、
// DOM 运行时白名单 + 异常自禁用（A12）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { buildScaffold, injectBundle, findAnchor, buildDomRuntime } from '../../../src/inject.mjs';
import { MARKER_COMMENT } from '../../../src/consts.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-unit-'));
}

const CATALOG = `{"ns1":{"k1":"Create a session with the agent","k2":"Delete it"},"ns2":{"k3":"Your usage and limits"}}`;
const REVIEW = `{"rev1":{"r1":"Suggested changes are ready"}}`;

function tinyBundle({ resVar = 'm', lngQuote = '"', vars = ['GT', '_Po'] } = {}) {
  return `const _ln=JSON.parse(\`${CATALOG}\`);
const oPo=JSON.parse(\`${REVIEW}\`);
function XPo({englishOverrides:c}={}){let m={en:{translation:t?_ln:_ln,review:oPo}};
return ${vars[0]}.use(${vars[1]}).init({resources:${resVar},lng:${lngQuote}en${lngQuote},fallbackLng:${lngQuote}en${lngQuote},ns:[${lngQuote}translation${lngQuote},${lngQuote}review${lngQuote}],defaultNS:"translation"}),m;}
export{XPo};
`;
}

test('marker 0→1：写前 0 写后 1（P1-4 / A13）', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 'bundle.js');
  fs.writeFileSync(src, tinyBundle());
  // 写前必须 0（这里隐含：源不含 marker）
  assert.equal(fs.readFileSync(src, 'utf8').includes(MARKER_COMMENT), false);

  const staged = path.join(dir, 'staged.js');
  const r = await injectBundle({ srcFile: src, stagedFile: staged, payload: { translation: { ns1: { k1: '新建会话' } } }, log: null });
  assert.equal(fs.readFileSync(staged, 'utf8').includes(MARKER_COMMENT), true);
  const cnt = fs.readFileSync(staged, 'utf8').split(MARKER_COMMENT).length - 1;
  assert.equal(cnt, 1);
  assert.equal(r.injectedBytes > 0, true);
});

test('重复注入拒绝：已含 marker（计数 1）→ anchorError，绝不叠加', async () => {
  const dir = tmpDir();
  const src = path.join(dir, 'bundle.js');
  const staged = path.join(dir, 'staged.js');
  fs.writeFileSync(src, tinyBundle());
  await injectBundle({ srcFile: src, stagedFile: staged, payload: {}, log: null });
  await assert.rejects(() => injectBundle({ srcFile: staged, stagedFile: path.join(dir, 'x.js'), payload: {}, log: null }), /marker/);
});

test('锚点 0 命中中止 / >1 命中止（fail-closed，§3.6）', async () => {
  const dir = tmpDir();
  const zero = path.join(dir, 'zero.js');
  fs.writeFileSync(zero, tinyBundle().replace('.init({resources:m,', '.init({resources:m ,'));
  assert.equal(findAnchor(zero).length, 0);
  const dup = path.join(dir, 'dup.js');
  fs.writeFileSync(dup, tinyBundle() + tinyBundle());
  assert.equal(findAnchor(dup).length, 2);
});

test('每文件新建正则：同一进程内先后扫两个文件都命中（lastIndex 不残留）', () => {
  const dir = tmpDir();
  const a = path.join(dir, 'a.js');
  const b = path.join(dir, 'b.js');
  fs.writeFileSync(a, tinyBundle({ vars: ['GT', '_Po'] }));
  fs.writeFileSync(b, tinyBundle({ vars: ['g0', 'Ap'] }));
  const ra = findAnchor(a);
  const rb = findAnchor(b);
  assert.equal(ra.length, 1);
  assert.equal(rb.length, 1);
  assert.equal(rb[0].offset, ra[0].offset, '第二个文件必须从 0 开始重新匹配（共享 /g 正则会漏掉本命中）');
});

test('H10：脚手架把原语言写进独立 key，再归一为 en（vm 实际执行）', () => {
  const scaffold = buildScaffold({ resVar: 'm', payload: { translation: { ns1: { k1: '\u65B0\u5EFA\u4F1A\u8BDD' } } } });
  const src = scaffold.slice('resources:'.length).replace(/,$/, '');
  const ls = new Map([
    ['devin-language', 'ja'],
    ['theme', 'dark'],
  ]);
  const sandbox = {
    localStorage: {
      getItem: (k) => (ls.has(k) ? ls.get(k) : null),
      setItem: (k, v) => ls.set(k, String(v)),
    },
    window: {},
  };
  const result = vm.runInNewContext(
    `(function(){ const m={en:{translation:{ns1:{k1:"Create a session with the agent",k2:"Keep me"}}}}; return (${src}); })()`,
    sandbox,
  );
  // 按命名空间浅合并：en 未翻译键保留（新增 zh 不改 en），zh 键并入
  assert.equal(result.en.translation.ns1.k2, 'Keep me');
  assert.equal(result.en.translation.ns1.k1, '\u65B0\u5EFA\u4F1A\u8BDD');
  // H10：原值持久化到独立 key；偏好归一为 en；重置值可观测
  assert.equal(ls.get('devin-language'), 'en');
  assert.equal(ls.get('devin-language.devin-zh-backup'), 'ja');
  assert.equal(sandbox.window.__devinZhLangReset, 'ja');
  assert.equal(ls.get('theme'), 'dark'); // 其它偏好不动
});

test('H10：备份 key 已存在时不覆盖最早的原始值', () => {
  const scaffold = buildScaffold({ resVar: 'm', payload: {} });
  const src = scaffold.slice('resources:'.length).replace(/,$/, '');
  const ls = new Map([
    ['devin-language', 'pt'],
    ['devin-language.devin-zh-backup', 'ja'],
  ]);
  const sandbox = { localStorage: { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)) }, window: {} };
  vm.runInNewContext(`(function(){ const m={}; return (${src}); })()`, sandbox);
  assert.equal(ls.get('devin-language'), 'en');
  assert.equal(ls.get('devin-language.devin-zh-backup'), 'ja'); // 最早的 ja 保留
  assert.equal(sandbox.window.__devinZhLangReset, 'pt');
});

test('E4：扁平 + 嵌套混合载荷深合并（扁平键不被破坏、嵌套叶子覆盖、未译英文保留）', () => {
  const payload = {
    translation: {
      ns1: {
        k1: '新建会话', // 覆盖面：字符串覆盖
        nested: { banner: '横幅' }, // 嵌套路径：bannerBody 覆盖，other 保留
        replaced: { deep: '对象覆盖字符串' }, // en 是字符串，payload 是对象 → 整体覆盖
      },
    },
    review: { rev1: { r1: '建议已就绪' } },
  };
  const scaffold = buildScaffold({ resVar: 'm', payload });
  const src = scaffold.slice('resources:'.length).replace(/,$/, '');
  const en = {
    en: {
      translation: {
        ns1: { k1: 'Create a session', k2: 'Keep me', nested: { banner: 'English banner', other: 'Keep nested' }, replaced: 'English string' },
      },
      review: { rev1: { r1: 'Suggested changes are ready', r2: 'Keep review' } },
    },
  };
  const sandbox = { localStorage: { getItem: () => null, setItem: () => {} }, window: {} };
  const r = vm.runInNewContext(`(function(){ const m=${JSON.stringify(en)}; return (${src}); })()`, sandbox);
  // 扁平行为不变：命中键覆盖、未命中键保留
  assert.equal(r.en.translation.ns1.k1, '新建会话');
  assert.equal(r.en.translation.ns1.k2, 'Keep me');
  assert.equal(r.en.review.rev1.r1, '建议已就绪');
  assert.equal(r.en.review.rev1.r2, 'Keep review');
  // 嵌套：叶子覆盖、兄弟保留
  assert.equal(r.en.translation.ns1.nested.banner, '横幅');
  assert.equal(r.en.translation.ns1.nested.other, 'Keep nested');
  // 字符串 ↔ 对象互转：payload 对象整体覆盖 en 字符串（跨 vm realm，浅拷贝后比较）
  assert.deepEqual({ ...r.en.translation.ns1.replaced }, { deep: '对象覆盖字符串' });
  // 入参目录不被就地改写（深合并返回新对象）
  assert.equal(en.en.translation.ns1.k1, 'Create a session');
  assert.equal(en.en.translation.ns1.nested.banner, 'English banner');
});

test('E4：深合并最大 6 层，超出层级的子树整体替换（数组当值覆盖）', () => {
  const deepPayload = { a: { b: { c: { d: { e: { f: { g: '深层新值' } } } } } } };
  const scaffold = buildScaffold({ resVar: 'm', payload: { translation: { ns: deepPayload, arr: [1, 2, 3] } } });
  const src = scaffold.slice('resources:'.length).replace(/,$/, '');
  const en = {
    en: {
      translation: {
        ns: { a: { b: { c: { d: { e: { f: { g: '旧值', keep: '深兄弟' }, keepF: 'F 保留' }, keepE: 'E 保留' }, keepD: 'D 保留' }, keepC: 'C 保留' }, keepB: 'B 保留' }, keepA: 'A 保留' },
        arr: ['old'],
      },
    },
  };
  const sandbox = { localStorage: { getItem: () => null, setItem: () => {} }, window: {} };
  const r = vm.runInNewContext(`(function(){ const m=${JSON.stringify(en)}; return (${src}); })()`, sandbox);
  assert.equal(r.en.translation.ns.a.b.c.d.e.f.g, '深层新值');
  assert.equal(r.en.translation.arr[0], 1, '数组当值覆盖');
  assert.equal(r.en.translation.ns.keepA, 'A 保留', '浅层未覆盖键保留');
});

/* ------------------------------ DOM 运行时 ------------------------------ */

class FakeText {
  constructor(v) {
    this.nodeType = 3;
    this.nodeValue = v;
    this.nextSibling = null;
  }
}
class FakeElement {
  constructor(tag, attrs = {}, parent = null) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.childNodes = [];
    this.parentNode = parent;
    this.nextSibling = null;
  }
  append(...n) {
    for (const x of n) {
      x.parentNode = this;
      this.childNodes.push(x);
    }
    for (let i = 0; i < this.childNodes.length; i++) this.childNodes[i].nextSibling = this.childNodes[i + 1] || null;
    return this;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  getAttribute(n) {
    return this.attrs.has(n) ? this.attrs.get(n) : null;
  }
  setAttribute(n, v) {
    this.attrs.set(n, String(v));
  }
  matches(sel) {
    for (const raw of sel.split(',')) {
      const s = raw.trim();
      if (s.startsWith('.')) {
        if (String(this.attrs.get('class') || '').split(/\s+/).includes(s.slice(1))) return true;
      } else if (s.startsWith('[')) {
        const m = /^\[([\w-]+)(?:=["']?([^"'\]]+)["']?)?\]$/.exec(s);
        if (m && this.attrs.has(m[1])) return true;
      } else if (/^[A-Za-z][\w-]*$/.test(s)) {
        if (this.tagName === s.toUpperCase()) return true;
      }
    }
    return false;
  }
  closest(sel) {
    let n = this;
    while (n && n.nodeType === 1) {
      if (n.matches(sel)) return n;
      n = n.parentNode;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType !== 1) continue;
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

function runDom(domEntries) {
  const { code } = buildDomRuntime(domEntries);
  const root = new FakeElement('html');
  const body = new FakeElement('body');
  root.append(body);
  let mo = null;
  const sandbox = {
    document: { documentElement: root, body },
    window: {},
    MutationObserver: class {
      constructor(cb) {
        mo = { cb, added: [] };
      }
      observe() {}
      disconnect() {}
    },
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  const script = new vm.Script(code, { filename: 'dom-runtime.js' });
  script.runInContext(sandbox);
  return { sandbox, body, mo, api: sandbox.window.__devinZhDom };
}

test('DOM 运行时：白名单命中、pre/code/textarea/monaco/contenteditable 跳过（A12）', () => {
  const { body, mo, api } = runDom({ Settings: '\u8BBE\u7F6E', 'Delete session': '\u5220\u9664\u4F1A\u8BDD' });
  assert.ok(api);
  assert.equal(api.exact, 2);

  const hit = (tag, attrs, text) => {
    const host = new FakeElement('div');
    const el = new FakeElement(tag, attrs);
    el.append(new FakeText(text));
    host.append(el);
    body.append(host);
    mo.cb([{ addedNodes: [host] }]);
    return el.firstChild.nodeValue;
  };
  assert.equal(hit('button', {}, 'Settings'), '\u8BBE\u7F6E');
  assert.equal(hit('pre', {}, 'Settings'), 'Settings'); // pre 不译
  assert.equal(hit('div', { class: 'monaco-editor' }, 'Settings'), 'Settings'); // 编辑器不译
  assert.equal(hit('span', { contenteditable: 'true' }, 'Settings'), 'Settings');
  assert.equal(hit('div', { class: 'chat-transcript' }, 'User: how do I refactor this function?'), 'User: how do I refactor this function?');
});

test('P2-8：DOM 运行时 key/文本同口径归一化（trim + 省略号 → 尾随空格键也能命中）', () => {
  const { body, mo } = runDom({
    'Continue ': '\u7EE7\u7EED',
    'Reconnecting\u2026': '\u6B63\u5728\u91CD\u65B0\u8FDE\u63A5\u2026',
  });
  const hit = (text) => {
    const host = new FakeElement('div');
    const el = new FakeElement('span');
    el.append(new FakeText(text));
    host.append(el);
    body.append(host);
    mo.cb([{ addedNodes: [host] }]);
    return el.firstChild.nodeValue;
  };
  assert.equal(hit('Continue'), '\u7EE7\u7EED', '源键带尾随空格时，归一化后仍必须命中');
  assert.equal(hit('Reconnecting...'), '\u6B63\u5728\u91CD\u65B0\u8FDE\u63A5\u2026', 'U+2026 与 ... 必须互通');
});

test('DOM 运行时：异常时整层自禁用（A12：__devinZhDom 不置位、不崩）', () => {
  const { code } = buildDomRuntime({ Settings: '\u8BBE\u7F6E' });
  const sandbox = {
    document: {
      get documentElement() {
        throw new Error('boom');
      },
    },
    window: {},
    MutationObserver: class {
      observe() {}
    },
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  new vm.Script(code, { filename: 'dom-runtime.js' }).runInContext(sandbox);
  assert.equal(sandbox.window.__devinZhDom, null);
});

test('E8：zh 侧覆盖——payload 同 key 深合并进 zh / zh-CN 桶，只动 payload 键', () => {
  const payload = {
    translation: { ns: { flat: '新扁平', nested: { leaf: '新叶子' } } },
    review: { rev: { r: '新评审' } },
  };
  const scaffold = buildScaffold({ resVar: 'm', payload });
  const src = scaffold.slice('resources:'.length).replace(/,$/, '');
  const en = {
    en: {
      translation: { ns: { flat: 'Old flat', sibling: 'Keep en', nested: { leaf: 'Old leaf', other: 'Keep en nested' } } },
      review: { rev: { r: 'Old review' } },
    },
    zh: {
      translation: { ns: { flat: '旧扁平', sibling: '中文兄弟保留', nested: { leaf: '旧叶', other: '嵌套保留' } } },
      review: { rev: { r: '旧评审', keep: '评审保留' } },
    },
    'zh-CN': {
      translation: { ns: { flat: '旧扁平CN', nested: { leaf: '旧叶CN' } } },
    },
    ja: { translation: { ns: { flat: '古い' } } },
  };
  const sandbox = { localStorage: { getItem: () => null, setItem: () => {} }, window: {} };
  const r = vm.runInNewContext(`(function(){ const m=${JSON.stringify(en)}; return (${src}); })()`, sandbox);

  // en 侧行为不变
  assert.equal(r.en.translation.ns.flat, '新扁平');
  assert.equal(r.en.translation.ns.nested.other, 'Keep en nested');
  // zh 侧：payload 键覆盖、非 payload 键保留、嵌套深合并
  assert.equal(r.zh.translation.ns.flat, '新扁平');
  assert.equal(r.zh.translation.ns.sibling, '中文兄弟保留');
  assert.equal(r.zh.translation.ns.nested.leaf, '新叶子');
  assert.equal(r.zh.translation.ns.nested.other, '嵌套保留');
  assert.equal(r.zh.review.rev.r, '新评审');
  assert.equal(r.zh.review.rev.keep, '评审保留');
  // zh-CN 同样命中；ja 不受影响
  assert.equal(r['zh-CN'].translation.ns.flat, '新扁平');
  assert.equal(r['zh-CN'].translation.ns.nested.leaf, '新叶子');
  assert.equal(r.ja.translation.ns.flat, '古い');
});
