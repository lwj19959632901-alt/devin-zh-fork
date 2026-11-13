// P0 回归：DOM 模板护栏（实机截图：`john lin` → `john 个lin`、`My Team` → `My 个Team`）。
// 根因：上游词库含「只含占位符、无实词」的条目（`{0} {1}` → `{0} 个{1}`），
// 编译成 `^(.+?) (.+?)$` 后劫持任意文本节点。护栏 = 字面骨架长度/实词/覆盖率（util.domTemplateGuard）。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  domTemplateGuard,
  templateSkeleton,
  isTemplateEntry,
  TEMPLATE_MIN_COVERAGE,
} from '../../../src/util.mjs';
import { compileTemplates, buildDomRuntime } from '../../../src/inject.mjs';
import { filterDomTemplates } from '../../../src/dict-dom.mjs';

/* ------------------------------- 单元：骨架 ------------------------------- */

test('模板护栏：占位符判定只认占位符形态，普通条目恒通过', () => {
  assert.equal(isTemplateEntry('Settings'), false);
  assert.equal(isTemplateEntry('Delete session'), false);
  for (const en of ['{0} {1}', '{0}s', '{0} h', '{{count}}s', '%s', '%1$s items', '^(.+?) repos$']) {
    assert.equal(isTemplateEntry(en), true, `${en} 应识别为模板`);
  }
  const g = domTemplateGuard('Settings');
  assert.equal(g.ok, true);
  assert.equal(g.isTemplate, false);
  assert.equal(g.reason, null);
});

test('模板护栏：骨架提取 = 删占位符 + 去锚点 + trim', () => {
  assert.equal(templateSkeleton('{0} {1}').skeleton, '');
  assert.equal(templateSkeleton('{0} {1}{2}').skeleton, '');
  assert.equal(templateSkeleton('{0}s').skeleton, 's');
  assert.equal(templateSkeleton('{0} h').skeleton, 'h');
  assert.equal(templateSkeleton('{0} Devin').skeleton, 'Devin');
  assert.equal(templateSkeleton('^(.+?) repos$').skeleton, 'repos');
  assert.equal(templateSkeleton('^(.+?) of (.+?)$').skeleton, 'of');
  assert.equal(templateSkeleton('Closed {0} pull requests, {1} failed').skeleton, 'Closed  pull requests,  failed');
  // {0} 与 (.+?) 两种写法同判（占位符折算固定通配宽度）
  assert.equal(
    domTemplateGuard('{0} Devin').coverage,
    domTemplateGuard('^(.+?) Devin$').coverage,
    '两种写法的骨架覆盖率必须一致',
  );
});

test('模板护栏用例 1/6："{0} {1}" 骨架为空 → 丢弃', () => {
  const g = domTemplateGuard('{0} {1}');
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'skeleton-too-short');
  assert.equal(g.skeleton, '');
});

test('模板护栏用例 2/6："{0}s" 骨架仅 1 字符 → 丢弃', () => {
  const g = domTemplateGuard('{0}s');
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'skeleton-too-short');
  assert.equal(g.skeleton, 's');
});

test('模板护栏用例 3/6："{0} h" 骨架仅 1 字符 → 丢弃', () => {
  const g = domTemplateGuard('{0} h');
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'skeleton-too-short');
  assert.equal(g.skeleton, 'h');
});

test('模板护栏用例 4/6："^(.+?) repos$" 骨架 repos → 保留', () => {
  const g = domTemplateGuard('^(.+?) repos$');
  assert.equal(g.ok, true);
  assert.equal(g.skeleton, 'repos');
  assert.ok(g.coverage >= TEMPLATE_MIN_COVERAGE);
});

test('模板护栏用例 5/6："{0} Devin" 骨架 Devin → 保留（条目本身合法）', () => {
  const g = domTemplateGuard('{0} Devin');
  assert.equal(g.ok, true);
  assert.equal(g.skeleton, 'Devin');
  assert.equal(g.coverage, 5 / 10);
});

test('模板护栏用例 6/6："^(.+?) of (.+?)$" 骨架 of → 覆盖率 2/(2+10) < 1/3 → 丢弃', () => {
  const g = domTemplateGuard('^(.+?) of (.+?)$');
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'low-skeleton-coverage');
  assert.equal(g.skeleton, 'of');
  assert.equal(Number(g.coverage.toFixed(3)), 0.167);
});

test('模板护栏：正常模板不误杀（^(.+?) pull requests$ / Closed … / %s items）', () => {
  const cases = [
    '^(.+?) pull requests$',
    'Closed {0} pull requests, {1} failed',
    'Assigned {0} findings to Devin',
    '%1$s items',
    '{0}ms',
  ];
  const expect = [true, true, true, true, false]; // {0}ms 骨架 2 字符但覆盖率 2/7 < 1/3
  cases.forEach((en, i) => assert.equal(domTemplateGuard(en).ok, expect[i], `${en} 判定不符`));
});

test('模板护栏：纯标点/复数后缀等无实词骨架 → 丢弃（skeleton-no-word）', () => {
  for (const en of ['{0} ({1})', '{{count}}s', '{{count}} {{severity}}']) {
    const g = domTemplateGuard(en);
    assert.equal(g.ok, false, `${en} 应被丢弃`);
    assert.ok(['skeleton-too-short', 'skeleton-no-word', 'low-skeleton-coverage'].includes(g.reason));
  }
  // 纯标点骨架：有 2 字符但无 ≥2 连字母/数字
  assert.equal(domTemplateGuard('{0} ({1})').reason, 'skeleton-no-word');
});

/* --------------------------- 构建层：白名单过滤 --------------------------- */

test('filterDomTemplates：脏模板摘除、合法条目原样保留、按原因计数并留样本', () => {
  const dirty = {
    '{0} {1}': '{0} 个{1}',
    '{0}s': '{0} 秒',
    '{0} h': '{0} 小时',
    '{0} Devin': '{0} 个 Devin',
    'Closed {0} pull requests, {1} failed': '关闭 {0} 个拉取请求，{1} 个失败',
    Settings: '设置',
  };
  const r = filterDomTemplates(dirty, { sampleLimit: 3 });
  // `{0} Devin` 另被数值槽位护栏摘除（单占位符 + 专有名词骨架 + 量词紧跟）
  assert.deepEqual(Object.keys(r.values).sort(), ['Closed {0} pull requests, {1} failed', 'Settings'].sort());
  assert.equal(r.stats.dropped, 4);
  assert.equal(r.stats.byReason['skeleton-too-short'], 3);
  assert.equal(r.stats.byReason['numeral-slot-proper-noun'], 1);
  assert.equal(r.stats.samples.length, 3);
  assert.equal(r.stats.input, 6);
  assert.equal(r.stats.kept, 2);
  const droppedDevin = r.dropped.find((d) => d.en === '{0} Devin');
  assert.equal(droppedDevin.reason, 'numeral-slot-proper-noun');
  assert.equal(droppedDevin.classifier, '个');
});

/* ------------------------- 运行时回归：真实 tr 行为 ------------------------- */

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
  append(...nodes) {
    for (const n of nodes) {
      n.parentNode = this;
      this.childNodes.push(n);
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

/** 运行 DOM 运行时 IIFE；返回 translate(text) = 把 text 塞进白话 span 后读回的值 */
function runDom(domEntries) {
  const { code, stats } = buildDomRuntime(domEntries);
  const root = new FakeElement('html');
  const body = new FakeElement('body');
  root.append(body);
  let mo = null;
  const sandbox = {
    document: { documentElement: root, body },
    window: {},
    MutationObserver: class {
      constructor(cb) {
        mo = { cb };
      }
      observe() {}
      disconnect() {}
    },
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  new vm.Script(code, { filename: 'dom-runtime.js' }).runInContext(sandbox);
  const translate = (text) => {
    const host = new FakeElement('div');
    const el = new FakeElement('span');
    el.append(new FakeText(text));
    host.append(el);
    body.append(host);
    mo.cb([{ addedNodes: [host] }]);
    return el.firstChild.nodeValue;
  };
  return { translate, stats, api: sandbox.window.__devinZhDom };
}

const DIRTY_DOM = {
  '{0} {1}': '{0} 个{1}',
  '{0} {1}{2}': '{0} 个{1}{2}',
  '{0}s': '{0} 秒',
  '{0} h': '{0} 小时',
  '{0} Devin': '{0} 个 Devin',
  'Closed {0} pull requests, {1} failed': '关闭 {0} 个拉取请求，{1} 个失败',
  Settings: '设置',
};

test('P0 回归：脏 DOM 词典不产出全通配正则（`^(.+?) (.+?)$` 类）', () => {
  const tpl = compileTemplates(
    Object.entries(DIRTY_DOM).filter(([en]) => /\{\d+\}/.test(en)),
  );
  const sources = tpl.map(([src]) => src);
  // `{0} Devin` 骨架 Devin（5 字符，覆盖率 50%）按规则保留；全通配的 `{0} {1}`/`{0}s`/`{0} h` 必须消失
  assert.deepEqual(
    sources,
    ['^(.+?) Devin$', '^Closed (.+?) pull requests, (.+?) failed$'],
    `只应保留合法模板，实际：${sources.join(' | ')}`,
  );
  assert.equal(sources.includes('^(.+?) (.+?)$'), false);
  assert.equal(sources.includes('^(.+?)s$'), false);
  // 结构性不变量：每个编译出的模板，去掉 (.+?) 后的骨架必须有 ≥2 字符且含 ≥2 连实词
  for (const [src] of tpl) {
    const { skeleton } = templateSkeleton(src);
    assert.ok(skeleton.length >= 2, `${src} 骨架过短`);
    assert.match(skeleton, /[A-Za-z0-9]{2,}/, `${src} 骨架无实词`);
  }
});

test('P0 回归：tr("My Team") / tr("john lin") 不被任何模板改写', () => {
  const { translate, stats, api } = runDom(DIRTY_DOM);
  assert.equal(translate('My Team'), 'My Team', '「My Team」绝不能变成「My 个Team」');
  assert.equal(translate('john lin'), 'john lin', '「john lin」绝不能变成「john 个lin」');
  assert.equal(translate('Settings'), '设置', '精确条目仍应命中');
  // tpl 只应剩 2 条（`{0} Devin` + Closed … failed），脏条目不再编译进模板层
  assert.equal(stats.templates, 2);
  assert.equal(api.templates, 2);
});

test('P0 回归：tr("Closed 3 pull requests, 1 failed") 仍命中正常模板', () => {
  const { translate } = runDom(DIRTY_DOM);
  assert.equal(translate('Closed 3 pull requests, 1 failed'), '关闭 3 个拉取请求，1 个失败');
});

test('P0 回归：slot 吞到整句（含句读）时放弃替换，短值仍翻译', () => {
  const { translate } = runDom(DIRTY_DOM);
  // 实机截图第 3 例：`^(.+?) Devin$` 把整句改写成「…使用 个 Devin」
  const sentence = '你的免费额度已用完。请订阅以继续使用 Devin';
  assert.equal(translate(sentence), sentence, '整句（slot 含「。」）不得被模板改写');
  assert.equal(
    translate('Your free quota is used up. Subscribe to continue using Devin'),
    'Your free quota is used up. Subscribe to continue using Devin',
    '英文整句（slot 含「. 」）不得被模板改写',
  );
  // 真正的短值不受影响
  assert.equal(translate('3 Devin'), '3 个 Devin');
  // 句点不跟空白的版本号形态不受影响（不被 `[.!?]\s` 误伤）
  assert.equal(translate('1.2.3 Devin'), '1.2.3 个 Devin');
});
