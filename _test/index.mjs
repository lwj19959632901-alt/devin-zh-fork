// _test/index.mjs —— 自测入口（node --test _test 加载本文件；见 ../_test/package.json 说明）。
// 导入顺序：单元 → 集成（fixture 主流程 → 门禁/逃生阀 → 词库产物 H6/H7）。
import './tests/unit/util.test.mjs';
import './tests/unit/validate.test.mjs';
// 嵌套命名空间（~> 展平/展开）E1/E3
import './tests/unit/nested-keys.test.mjs';
// corrections 最高优先级覆盖（术语修正：社区/机翻旧值 → 人工确认译法）
import './tests/unit/corrections-overlay.test.mjs';
// behavior-check 抽样口径：嵌套 payload 叶子也要被抽到
import './tests/unit/behavior-sampling.test.mjs';
// dict 覆盖率分母口径（嵌套 ns 计入 total）
import './tests/unit/dict-coverage-nested.test.mjs';
// dict 重建的产物一致性（report 合并 / plural-report / mt-queue 口径 / manifest 指纹）
import './tests/unit/dict-build-consistency.test.mjs';
import './tests/unit/inject.test.mjs';
// document.title 本地化（窗口标题页名不在文本节点层）
import './tests/unit/dom-title.test.mjs';
import './tests/unit/dom-templates.test.mjs';
// P0 残留（08-final-home.png）：数值槽位规则（运行时不塞「个」+ 构建期专有名词量词模板摘除）
import './tests/unit/dom-slot-numeric.test.mjs';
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
// E2：derive-gaps 对嵌套命名空间的端到端展开（合成 app）
import './tests/integration/derive-gaps-nested.test.mjs';
// 语言包补丁态守卫（fail-closed + --allow-translated-pack）
import './tests/integration/derive-gaps-pack-guard.test.mjs';
// 外部工作流 jsonl（machine=main / 无 at / 只有 provenance）的合并口径
import './tests/integration/merge-external-jsonl.test.mjs';
import './tests/integration/fixture-flow.test.mjs';
import './tests/integration/gates.test.mjs';
import './tests/integration/official-verify.test.mjs';
