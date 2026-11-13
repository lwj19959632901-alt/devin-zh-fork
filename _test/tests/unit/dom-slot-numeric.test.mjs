// P0 残留回归：数值槽位规则（08-final-home.png 实机：`连接你的代码库以免费试用 Devin` → `…试用 个 Devin`）。
// 根因：`^(.+?) Devin$`（`{0} Devin` -> `{0} 个 Devin`，骨架覆盖率 50% 合法保留）匹配任意以 Devin 结尾的句子；
// 该句没有句读，句读护栏失效。护栏分两层：
//   1) 运行时（inject.buildDomRuntime 的 tr）：`$n` 后紧跟中文量词的槽位，捕获值必须是数字形态；
//   2) 构建期（dict-dom.filterDomTemplates）：单占位符 + 专有名词骨架 + zh 量词紧跟 → 整条摘除并留痕。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  domTemplateNumericalGuard,
  classifierAtSlotSuffix,
  isProperNounSkeleton,
  isNumericSlotValue,
} from '../../../src/util.mjs';
import { buildDomRuntime } from '../../../src/inject.mjs';
import { filterDomTemplates } from '../../../src/dict-dom.mjs';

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
        if (/^\[([\w-]+)/.test(s) && this.attrs.has(/^\[([\w-]+)/.exec(s)[1])) return true;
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

/** 运行 DOM 运行时 IIFE；translate(text) = 把文本塞进 span 后读回 */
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
  return { translate, stats };
}

/* ------------------------------ 纯函数判定 ------------------------------ */

test('数值槽位：量词判定只认槽位后第一个非空白字符（执行/身份/选项 不算量词）', () => {
  assert.equal(classifierAtSlotSuffix(' 个 Devin'), '个');
  assert.equal(classifierAtSlotSuffix(' 分钟'), '分钟');
  assert.equal(classifierAtSlotSuffix(' 条目'), '条'); // 已知代价（见报告）
  assert.equal(classifierAtSlotSuffix('”执行的操作'), null); // 行 ∈ 执行，不是量词
  assert.equal(classifierAtSlotSuffix(' 身份运行'), null); // 份 ∈ 身份
  assert.equal(classifierAtSlotSuffix(' 选项…'), null); // 项 ∈ 选项
});

test('数值槽位：数字形态判定', () => {
  for (const v of ['3', ' 3 ', '1,234', '1.234', '+5', '-2.5', '12%', '3 456']) {
    assert.equal(isNumericSlotValue(v), true, `${JSON.stringify(v)} 应判为数字`);
  }
  for (const v of ['three', 'My Team', '连接你的代码库以免费试用', '3a', '']) {
    assert.equal(isNumericSlotValue(v), false, `${JSON.stringify(v)} 不应判为数字`);
  }
});

test('构建期护栏：专有名词骨架判定（普通名词大写开头不算专有名词）', () => {
  assert.equal(isProperNounSkeleton('Devin'), true);
  assert.equal(isProperNounSkeleton('Devins'), true);
  assert.equal(isProperNounSkeleton('ACU'), true);
  assert.equal(isProperNounSkeleton('ACUs'), true);
  assert.equal(isProperNounSkeleton('GitHub'), true);
  assert.equal(isProperNounSkeleton('Attempt'), false);
  assert.equal(isProperNounSkeleton('Flags'), false);
  assert.equal(isProperNounSkeleton('Bug'), false);
  assert.equal(isProperNounSkeleton('Vulnerability'), false);
});

/* ------------------------------ 运行时回归 ------------------------------ */

const RESIDUAL_DOM = {
  '{0} Devin': '{0} 个 Devin',
  'Closed {0} pull requests, {1} failed': '关闭 {0} 个拉取请求，{1} 个失败',
};

test('P0 残留：tr("连接你的代码库以免费试用 Devin") 不被改写（无句读整句也不能塞「个」）', () => {
  const { translate } = runDom(RESIDUAL_DOM);
  const sentence = '连接你的代码库以免费试用 Devin';
  assert.equal(translate(sentence), sentence);
  // 英文整句同理
  assert.equal(translate('Connect your codebase to try Devin for free'), 'Connect your codebase to try Devin for free');
});

test('P0 残留：数字形态仍命中（"3 Devin" → "3 个 Devin"，含千分位/百分比/负号）', () => {
  const { translate } = runDom(RESIDUAL_DOM);
  assert.equal(translate('3 Devin'), '3 个 Devin');
  assert.equal(translate('1,234 Devin'), '1,234 个 Devin');
  assert.equal(translate('12% Devin'), '12% 个 Devin');
  assert.equal(translate('-2.5 Devin'), '-2.5 个 Devin');
  assert.equal(translate('three Devin'), 'three Devin', '非数字值必须跳过模板');
});

test('数值槽位：量词窗口不误伤普通短语（执行/身份/选项）', () => {
  const { translate } = runDom({
    "Select an action for '{0}'": '选择对“{0}”执行的操作',
    'Runs as {0}': '以 {0} 身份运行',
    'Loading {0} options…': '正在加载 {0} 选项…',
  });
  // 若按「3 字符窗口内任意位置出现量词字符」判定，这三个都会被误判为数量槽而跳过
  assert.equal(translate("Select an action for 'Rename file'"), '选择对“Rename file”执行的操作');
  assert.equal(translate('Runs as root'), '以 root 身份运行');
  assert.equal(translate('Loading theme options...'), '正在加载 theme 选项…');
});

test('P0 回归：正常计数模板仍命中（Closed 3 pull requests, 1 failed）', () => {
  const { translate } = runDom(RESIDUAL_DOM);
  assert.equal(translate('Closed 3 pull requests, 1 failed'), '关闭 3 个拉取请求，1 个失败');
  // 非数字值不得套用计数模板
  assert.equal(translate('Closed some pull requests, 1 failed'), 'Closed some pull requests, 1 failed');
});

/* ------------------------------ 构建期回归 ------------------------------ */

test('构建期：{0} Devin -> {0} 个 Devin 被数值槽位护栏丢弃', () => {
  const g = domTemplateNumericalGuard('{0} Devin', '{0} 个 Devin');
  assert.equal(g.ok, false);
  assert.equal(g.reason, 'numeral-slot-proper-noun');
  assert.equal(g.classifier, '个');

  const r = filterDomTemplates({ '{0} Devin': '{0} 个 Devin', Settings: '设置' }, { sampleLimit: 2 });
  assert.deepEqual(Object.keys(r.values), ['Settings']);
  assert.equal(r.stats.byReason['numeral-slot-proper-noun'], 1);
  assert.equal(r.dropped[0].reason, 'numeral-slot-proper-noun');
});

test('构建期：普通名词计数模板不被误杀（Attempt {0} / {0} Bug / {0} Vulnerability）', () => {
  const values = {
    'Attempt {0}': '第 {0} 次尝试',
    '{0} Bug': '{0} 个缺陷',
    '{0} Vulnerability': '{0} 个漏洞',
  };
  const r = filterDomTemplates(values);
  assert.deepEqual(Object.keys(r.values).sort(), Object.keys(values).sort());
  assert.equal(r.stats.dropped, 0);
  for (const en of Object.keys(values)) {
    assert.equal(domTemplateNumericalGuard(en, values[en]).ok, true, `${en} 不应被丢弃`);
  }
});

test('构建期：多占位符模板不走本规则（交给运行时逐槽判定）', () => {
  const g = domTemplateNumericalGuard('{0} {1} Devin', '{0} 个{1} Devin');
  assert.equal(g.ok, true);
});
