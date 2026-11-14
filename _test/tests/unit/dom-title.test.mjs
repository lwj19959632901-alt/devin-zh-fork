// 窗口标题本地化：document.title 不在文本节点白名单里，由 trTitle 单独处理。
// 约束：只处理第一段（<页名> Devin）、只翻 NAV 页面导航词、已含 CJK 原样、幂等、<title> 变化后自动重译。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildDomRuntime } from '../../../src/inject.mjs';

function runTitle(domEntries, initialTitle) {
  const { code } = buildDomRuntime(domEntries);
  const state = { nodes: [{ nodeType: 3, nodeValue: initialTitle }] };
  const titleEl = { nodeType: 1, tagName: 'TITLE' };
  const observers = [];
  class FakeMO {
    constructor(cb) {
      this.cb = cb;
      observers.push(this);
    }
    observe(el, opts) {
      this.el = el;
      this.opts = opts;
    }
    disconnect() {}
  }
  const document = {
    documentElement: { querySelectorAll: () => [] },
    querySelector: (sel) => (sel === 'title' ? titleEl : null),
    get title() {
      return state.nodes.map((n) => n.nodeValue).join('');
    },
    set title(v) {
      state.nodes = [{ nodeType: 3, nodeValue: String(v) }];
    },
  };
  const sandbox = {
    document,
    window: {},
    MutationObserver: FakeMO,
    console: { log() {}, warn() {}, error() {} },
  };
  vm.createContext(sandbox);
  new vm.Script(code, { filename: 'dom-title-runtime.js' }).runInContext(sandbox);
  const titleObservers = observers.filter((o) => o.el === titleEl);
  return {
    document,
    titleObservers,
    api: sandbox.window.__devinZhDom,
    // 模拟页面切换：改写 <title> 文本后按浏览器语义触发 observer
    setRaw(v) {
      state.nodes = [{ nodeType: 3, nodeValue: String(v) }];
      for (const o of titleObservers) o.cb([{ type: 'characterData', target: titleEl }]);
    },
  };
}

test('title：Review Devin - 设置 → 审查 Devin - 设置（初始化即本地化）', () => {
  const r = runTitle({ Review: '审查' }, 'Review Devin - 设置');
  assert.equal(r.api.exact, 1);
  assert.equal(r.document.title, '审查 Devin - 设置');
  // <title> 上挂了 observer，childList + characterData 都要收（SPA 两种写法都有）
  assert.equal(r.titleObservers.length, 1);
  assert.equal(r.titleObservers[0].opts.childList, true);
  assert.equal(r.titleObservers[0].opts.characterData, true);
  assert.equal(r.titleObservers[0].opts.subtree, true);
});

test('title：第一段已含 CJK 时原样返回（知识库 Devin - 设置）', () => {
  const r = runTitle({ Review: '审查', Knowledge: '知识', Base: '基础' }, '知识库 Devin - 设置');
  assert.equal(r.document.title, '知识库 Devin - 设置');
});

test('title：未知页名原样——EX 里的 Unknown→未知 不得被逐 token 套用', () => {
  const r = runTitle({ Review: '审查', Unknown: '未知' }, 'Some Unknown Devin - 设置');
  assert.equal(r.document.title, 'Some Unknown Devin - 设置');
});

test('title：品牌名护栏——Zoom/Cursor 命中 EX 也不替换（只在 NAV 白名单内翻 token）', () => {
  const entries = { Zoom: '缩放', Cursor: '光标', Review: '审查' };
  assert.equal(runTitle(entries, 'Zoom Devin - 设置').document.title, 'Zoom Devin - 设置');
  assert.equal(runTitle(entries, 'Cursor Devin - 设置').document.title, 'Cursor Devin - 设置');
  assert.equal(runTitle(entries, 'Review Devin - 设置').document.title, '审查 Devin - 设置');
});

test('title：段内实词翻不了就整段放弃（不产出「知识 Base Devin」半中半英）', () => {
  const r = runTitle({ Knowledge: '知识', Base: '基础' }, 'Knowledge Base Devin - 设置');
  assert.equal(r.document.title, 'Knowledge Base Devin - 设置');
});

test('title：幂等——重复触发 observer 结果不变', () => {
  const r = runTitle({ Review: '审查' }, 'Review Devin - 设置');
  assert.equal(r.document.title, '审查 Devin - 设置');
  r.setRaw(r.document.title);
  assert.equal(r.document.title, '审查 Devin - 设置');
  r.setRaw(r.document.title);
  assert.equal(r.document.title, '审查 Devin - 设置');
});

test('title：<title> observer 生效——页面切换后自动重译', () => {
  const r = runTitle({ Settings: '设置', Review: '审查' }, 'Settings Devin - 设置');
  assert.equal(r.document.title, '设置 Devin - 设置');
  r.setRaw('Review Devin - 设置');
  assert.equal(r.document.title, '审查 Devin - 设置');
  // 无导航词的未知页面切回来也不改写
  r.setRaw('Some Unknown Devin - 设置');
  assert.equal(r.document.title, 'Some Unknown Devin - 设置');
});

test('title：多词页名整短语命中（My Team Devin → 我的团队 Devin，不拆成 My 团队）', () => {
  const r = runTitle({ 'My Team': '我的团队' }, 'My Team Devin - 设置');
  assert.equal(r.document.title, '我的团队 Devin - 设置');
});
