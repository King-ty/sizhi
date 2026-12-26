# 司直（sizhi）产品形态重构规格与验收判据（Goal 执行依据）

本文件是本轮 Goal 的执行依据与验收合同。项目本地目录为仓库根目录（执行环境 `<仓库根目录>`），上游 submodule 位于 `third_party/lean-cn-law`。

## 核心定位与计算边界

以「Agent 带论据来自证 → 系统出验证报告 → Agent 给用户准确法律回应」为核心（Agent 负责中文案情→参数翻译，系统负责硬核验与证明报告），同时保留给法律同行演示的网页入口。计算（原版模型真值、参数改未知后的消元重算、三值连接公式求值）全部由原版 Lean 代码执行；法条引文核对明确标为文本逐字核验，不冒充 Lean 证明。彻底移除「关键词数句子假装理解中文」的旧核验逻辑与模糊 partial 结论态（硬指标不过只有 rejected / 打回重写，附精确 help 修改指令）。

## 模块与转换器要求

1. 转换器模块（`bridge/lean/BridgeMeta.lean`）独立、可随上游升级一键重跑；扫描上游全库 `LegalModel`（不限 6 模块白名单），不再因模型自带 `quote` 非逐字而拒绝接入模型（`quote` 保留在目录里并标 `quoteVerbatim` 布尔标记供参考；给用户看的上位法原文统一由全语料核验器查锁定语料展示）。
2. 参数/结果 JSON 转换代码改为按 Lean 类型递归生成（至少支持 `FactStatus`、`Bool`、`Nat`、`Int`、`String`、`Option`（含嵌套）、元组、含支持类型字段的结构体、基础元素 `List`；隐式/实例参数由 Lean 自动推断不作为 JSON 参数；支持 `expected` 为 0 参值或函数）。遇到确实无法生成转换的类型不崩溃、不阻塞全库，在目录标 `supported:false` 及原因，其余可支持模型全部接入。
3. 全库构建与提取防坑：扫 `third_party/lean-cn-law/CnLaw` 下 `.lean` 模块名清单，分批显式 `lake build` 模块名（不依赖默认 `defaultTargets`）；元程序提取按每批 80~150 模块分片跑（避免单进程 import 全库撑爆内存）并支持断点续跑，分片 JSON 合并；耗时后台编译用 `nohup` 或长超时/无超时后台任务，不被 600s 默认超时杀掉。
4. 流水线自动产出：按法律/领域可检索的模型目录 `catalog` JSON（含参数类型/单位/`externalFacts`/`conclusion`/`scopeNote`/`quote`/`quoteVerbatim`/`supported` 与原因）+ 编译好的调用分发器与模型 WASM（复用 `.cache/wasm-build` 里现成的 `libleanrt_wasm.a` 与 `libinit_wasm.a` 不重编 Init/runtime；wrapper 按模块拆多个 `.lean` 文件生成；实测 `.wasm` 体积，>15MB 则按法律/领域分包懒加载）+ 原生桥接可执行文件。

## 新「论据自证」内核（全部真执行，非 mock）

5. 输入契约：Agent 提交 `{ conclusion: C（三值）, claims: [{ id, modelId, args, expectedResult?, expectedConclusion?, evidence?: [{argIndex, excerpt, materialId?}] }], logic（结构化三值 JSON 逻辑 AST，支持 and/or/not/implies/cmp 等，以论据 id 引用各论据真值）, quotes, caseMaterials }`（字段命名以实现后在文档固定为准，保持简洁一致）。
6. 连接公式求值器用纯 Lean（prelude，不依赖 Lean 元编程运行时）实现，作为独立函数编进模型 `.wasm` 与原生可执行程序，由 Lean 真执行代入求值（TS 只传 JSON 收发，不在 TS 里算公式）。
7. 硬指标（任一不符即整体 `rejected` 打回，给每项精确中文 `reason` + `help` 修改指令，报告只有 `pass` / `rejected` 两态）：① 每条论据原版模型真算输出与声称一致；② 连接公式由 Lean 代入各论据模型真算输出求值结果 == 结论 C（注意 `undetermined` 不得算作成立）；③ 法条引文逐字命中锁定语料（中文 `citation` / `lawTitle`+`article` 定位与条号一致）；④ 每个非 `undetermined`/`null` 参数的证据摘录在卷宗原文逐字存在（去空白 ≥6 字），数值参数的值出现在摘录数字（含中文数字）中。证据不足/未附原话的参数若 Agent 显式填 `undetermined`/`null` 则允许（进入消元判断），否则打回提示补原话或标未知。
8. 通过后自动消元：把参数逐个改为未知（`tri` → `undetermined`、`option-int` → `null`）重跑原版模型真值与连接公式，筛出「改未知后结论不变（不影响结论的事实，标无需人核）」与「改未知后结论变化（关键前提，附原话）」写进报告。

## 输出双格式

9. Agent 侧：MCP 工具与 CLI 输出结构化 JSON 报告，含整体 `pass`/`rejected`、逐项 `checks`（`code`/`title`/`target`/`actual`/`expected`/`reason`/`help`）、`keyFacts`（含无需核对项与关键前提项 + 原话出处）、以及排版好的纯文本编译器风诊断字符串 `textDiagnostic`（含 `↳` 定位、`^` 或高亮标记、`help`、`note` 关键前提区）。MCP 保留必要的查模型/查 spec/单跑模型工具与新自证核验工具，移除旧的 `legal_verify_answer_text` 关键词版。Skill（`SKILL.md`）更新教 Agent「自证 → 被打回按 help 改 → 复检 → 向用户说明关键前提」的完整闭环。

## 网页三个清晰画面（无杂乱子页签）

10. 画面 1「Agent 自证演示」（默认首页）：预置至少 2 个完整虚构演示故事（含 1 个「Agent 答错 → 自证被打回 → 按 help 修正再自证 → 验证通过 → 输出最终准确回答」的完整闭环，与 1 个「前提消元演示（部分参数改未知后结论仍成立，部分为关键前提）」），一键或按「下一步」播放 5 步，旁边提供可粘贴/编辑真实论据包 JSON 并核验的入口与编译器风诊断卡片展示。画面 2「草案对撞」：保留精简后的原对撞工作台（含 Z3 与报告导出）。画面 3「法条与模型库」：整合原模型库检索、查看真实锁定条文原文（非逐字 `quote` 不冒充原文）、手动填参 WASM 真值试算、单句法条原文核对。页面全中文文案（验证通过/打回重写），不再展示 `rejected`/`partial` 英文按钮黑话（`data-*` 属性值不受此文案限制）。

## 附加安全与边界红线

- 不修改 `<用户主检出路径>` 用户主检出（不 cd 进去做写操作、不 checkout、不提交）；不修改 `third_party/lean-cn-law` submodule 内上游源文件（`.lake` 构建产物除外，保持上游 `git status` 干净）；绝不执行 `git worktree prune`。
- 只用 `git add -- <显式路径>`，严禁 `git add -A` 或 `git add .`；提交前检查命令用 `set -e` 或 `&&` 串联（注意 `cmd | tail` 会吞掉非零退出码，需开 `set -o pipefail`）。
- 生成的模型 JSON、语料分包与 `.wasm` 不提交进 git 历史；隐私检查覆盖工作区与全部 git commit 历史零命中。
- 许可证保持官方 MITNC-1.1 全文不动，仅版权行 `Copyright (c) 2026 King-ty`。

## 完成判据（A–E，必须本地与远端真实执行通过）

- **A**：在仓库根目录执行 `npm run verify` 退出码 0（覆盖 `tsc --noEmit`、`oxlint`、隐私工作区与历史检查、全部 `node:test` 单测、原生/WASM 对拍、CLI/示例冒烟、Vite 静态构建检查）；Playwright e2e 全过（覆盖新首页 5 步演示故事、手动 JSON 自证包通过与打回、草案对撞与报告导出、模型库试算与法条核对）。
- **B**：真实接入上游可算模型 `supported` 且通过原生与 WASM 对拍的数量 **≥200 个**且覆盖 **≥8 部不同法律**（全库扫描非人为白名单限制，非伪造非 mock；不许靠降低对拍标准凑数）。每个接入可算模型至少由生成器按其参数 schema 自动构造 **5 组合法测试参数**（含边界值）同时跑原生可执行与 WASM，结果 **100% 一致且调用错误数为 0**（生成器编解码 bug 不许靠跳过失败样本掩盖）。
- **C**：Lean 公式求值（由 Lean 编译代码执行）、消元关键事实筛选、四类打回条件与 `help`、双格式 JSON/`textDiagnostic` 一致性均有 `node:test` 单测覆盖；grep 确认不再存在基于关键词计数决定结论的旧核验逻辑（`CLAIM_KEYWORDS` 等已移除）。
- **D**：`LICENSE` 与官方 MITNC-1.1 一致且仅版权行为 `Copyright (c) 2026 King-ty`；全历史与 HEAD 隐私检查零命中；生成的模型 JSON 与 `.wasm` 不入 git 历史；本地全部提交用显式路径 `git add`；结束时 `git status` 干净。
- **E**：`origin main` 最新代码 GitHub CI `completed/success`；存在非 prerelease 的 `v0.2.0` Release 且为 `releases/latest`（`v0.1.0` 未删除未篡改），新预编译产物已上传且 `config/artifacts.json` 的 SHA-256 匹配，无 token 免登录 `npm run fetch:artifacts` 验证成功；已手动触发 `pages.yml` 成功部署新版 Pages，并用无头浏览器在线上 `https://king-ty.github.io/sizhi/` 实测新「Agent 自证演示」5 步流程与全语料法条核对通过。发布顺序：本地全绿提交推送 → CI 绿 → 发 `v0.2.0` Release 并更新 `config/artifacts.json`（配置更新后再推一次让 main 指向有效 Release 且 CI 绿）→ 手动触发 Pages 部署与线上实测。
