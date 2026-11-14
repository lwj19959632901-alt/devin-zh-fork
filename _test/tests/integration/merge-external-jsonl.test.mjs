// 外部工作流产出 jsonl 的合并口径：machine:"main" + 无 at + 只有 provenance（无 model/lane）
// 必须被正常接收，manifest 不得回落成 spark。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dvzh-merge-'));
  const dictDir = path.join(root, 'dict');
  const workDir = path.join(dictDir, '_work');
  fs.mkdirSync(workDir, { recursive: true });
  const gaps = {
    schema: 'devin-zh-gaps/v1',
    translation: {
      entries: [
        { class: 'i18next', module: 'nsA', key: 'a~>b', en: 'Hello nested', srcHash: 'h1', scope: 'rest' },
        { class: 'i18next', module: 'nsA', key: 'flat', en: 'Hello flat', srcHash: 'h2', scope: 'rest' },
      ],
    },
    review: { entries: [] },
    langpack: { gapA: [], gapB: [] },
    totals: { translation: 2, review: 0, langpackA: 0, langpackB: 0, total: 2 },
  };
  fs.writeFileSync(path.join(dictDir, 'gaps.json'), JSON.stringify(gaps));
  const rec = { class: 'i18next', module: 'nsA', key: 'a~>b', en: 'Hello nested', zh: '嵌套你好', status: 'ok', provenance: 'mt-glm-5.3-flash', machine: 'main' };
  fs.writeFileSync(path.join(workDir, 'fill-glm53f-1.jsonl'), JSON.stringify(rec) + '\n');
  return { root, dictDir, workDir };
}

test('merge-fills：machine=main / 无 at / 仅有 provenance 的记录能合并，manifest 不写 spark', () => {
  const { dictDir } = makeWorkspace();
  const out = execFileSync(process.execPath, [
    path.join(REPO_ROOT, 'tools', 'merge-fills.mjs'),
    '--dict', dictDir,
    '--gaps', path.join(dictDir, 'gaps.json'),
  ], { encoding: 'utf8' });
  const summary = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  assert.equal(summary.fills.translation.entries, 1, '无 at 的记录也必须进入 fill');

  const manifest = JSON.parse(fs.readFileSync(path.join(dictDir, 'dict-manifest.json'), 'utf8'));
  assert.equal(manifest.provenance, 'mt-glm-5.3-flash');
  assert.equal(manifest.model, 'glm-5.3-flash', 'model 从 mt-<model> 反推');
  assert.match(manifest.tools.lane, /provenance=mt-glm-5\.3-flash/);
  assert.doesNotMatch(manifest.tools.lane, /spark/);

  const fill = JSON.parse(fs.readFileSync(path.join(dictDir, 'zh.fill.translation.json'), 'utf8'));
  assert.equal(fill.nsA['a~>b'].zh, '嵌套你好');
  assert.equal(fill.nsA['a~>b'].provenance, 'mt-glm-5.3-flash');
  assert.equal(fill.nsA['a~>b'].at, null, '缺 at 时写 null，不伪造时间');
});
