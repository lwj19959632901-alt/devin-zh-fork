// _test/index.mjs —— 自测入口（node --test _test 加载本文件；见 ../_test/package.json 说明）。
// 导入顺序：单元 → 集成（fixture 主流程 → 门禁/逃生阀 → 词库产物 H6/H7）。
import './tests/unit/util.test.mjs';
import './tests/unit/validate.test.mjs';
import './tests/unit/inject.test.mjs';
import './tests/unit/dom-templates.test.mjs';
import './tests/unit/lock.test.mjs';
import './tests/unit/watchdog.test.mjs';
import './tests/unit/layers.test.mjs';
// B1–B7 加固项（2026-11-14）：product 语义 / 语言包独立来源 / gate-check 失明 / dom 重建 / journal
import './tests/unit/builds-product.test.mjs';
import './tests/unit/pack-source.test.mjs';
import './tests/unit/gate-check-pack.test.mjs';
import './tests/unit/dom-rebuild.test.mjs';
import './tests/unit/journal.test.mjs';
import './tests/integration/dict-artifacts.test.mjs';
import './tests/integration/fixture-flow.test.mjs';
import './tests/integration/gates.test.mjs';
import './tests/integration/official-verify.test.mjs';
