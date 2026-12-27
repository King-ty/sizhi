# AGENTS.md — sizhi（司直）工程与协作约定

## 项目使命

`sizhi`（司直，本地目录与仓库名 `sizhi`；历史协议标识 `rule-sandbox` 在兼容字段中保持不变）是面向 Agent 的法律论据自证与规则对撞工作台：断案/咨询 Agent 把「结论 C + 模型论据 + 三值连接公式 + 法条引文 + 卷宗原话」组成论据包交来自证，系统用上游 `lean-cn-law` 原版 Lean 模型真值、纯 Lean 三值公式求值器与锁定全语料出核验报告（通过 `pass` 或打回 `rejected`），通过后做参数消元区分「无需核对」与「关键前提」。同时保留草案 IR 与上游模型对撞（含 Z3 辅助出题）工作台。

## 硬性红线

1. **法条与证据诚实**：上游模型的结果必须来自真实编译执行的原版 Lean 代码（WASM 现场执行、原生可执行或构建期原生预计算），严禁手写伪造结果或用 mock 冒充真实模型结果。连接公式代入求值也必须由纯 Lean（`bridge/lean/BridgeRuntime.lean` 中 `evalLogic`，编译进 WASM `logic_eval_c` 与原生 `--logic`）执行，TS 只传 JSON、不在 TS 里算公式真值。草案对撞报告区分三类证据：`已穷举全域`、`反例已确认（非全域无冲突证明）`、`本轮未发现冲突`，绝不把 Z3/SMT 的 `unsat` 称为「Lean 内核证明」。
2. **引文标记诚实与锁定语料**：全库扫描 `LegalModel` 不按白名单限制；模型自带 `quote` 若逐字（仅去空白）命中锁定语料标 `quoteVerbatim: true` 并记录 `quoteSourceFile`/`quoteFileSha256`（SHA-256 与内容 fail-closed 核对），非逐字 `quote` 保留供参考但标 `quoteVerbatim: false`，**严禁把非逐字 `quote` 当法条原文展示给用户**。给用户看的条文原文和引文核验统一走全语料核验器（`corpus-registry.json` + 哈希锁定 `corpus-packs/`）。`typeSupported` 可转换但原生通用样本真跑报错的模型在目录标 `supported: false` 与具体原因，不靠跳过失败对拍样本凑通过。
3. **许可与署名**：本项目自身代码与文档使用 `LICENSE` 中的 **MITNC-1.1**（版权 `Copyright (c) 2026 King-ty`，SPDX `LicenseRef-MITNC-1.1`），不得改成 MIT 或其它许可而不经所有者明确同意。**不将上游源码文件复制进本项目文件**（`bridge/lean` 只 import 上游模块做元数据提取与生成调用 wrapper）；上游 submodule 内文件保持其 Apache-2.0 授权，第三方组件登记在 `THIRD_PARTY_NOTICES.md`。上游 submodule 源文件保持干净（只允许 `.lake/` 构建产物变化），固定于 `config/upstream.json` 的 commit，只手动升级并生成差异报告。
4. **隐私与开源卫生（即使本地开发也全程遵守）**：
   - 源码与配置只使用相对路径或环境变量，严禁硬编码 `/Users/...` 等个人绝对路径、本机局域网 IP、任何令牌或私钥；
   - 严禁 `git add -A` 或 `git add .`，一律 `git add -- <显式路径>`；
   - 生成的预计算 JSON、`catalog.json`、`manifest.json`、语料分包、`wasm-packs.json` 与 `.wasm` 都放在 gitignore 忽略的输出目录（`public/model-data/`、`public/wasm/` 等）或经 Release 产物包分发，**不提交进 git 历史**；大体积产物不打进 git；
   - 测试、演示故事与示例中的草案与案情数据全部虚构。
5. **架构分层**：
   - `lib/ir`、`lib/collide`、`lib/verify`（引文核对等纯函数工具）、`lib/selfcheck` 是纯函数核心层，严禁 import `web/`、Node 内置模块（如 `node:fs`）、浏览器全局 API 或上游文件路径；语料文本包与 `corpusResolver` 通过参数注入，模型执行通过 `ModelBridge` 接口注入，公式求值通过 `LogicEvalFn` 注入；
   - Node 专属运行适配集中在 `cli/node-runtime.mjs`（供 `cli/verify.mjs` 与 `cli/mcp-server.mjs` 共用）；MCP 官方 SDK 与 `zod` 只准出现在 `cli/` 侧，不得 import 进 `lib/` 或 `web/`；
   - 页面与核心逻辑访问上游模型只能经过 `lib/bridge/` 的 `ModelBridge` 接口；WASM 分包（`public/wasm/wasm-packs.json`）加载与路由在 `web/wasm-loader.ts` 与 `cli/node-runtime.mjs` 适配；
   - 只有 `bridge/lean/` 与 `scripts/build-*.mjs` 内的构建期代码可以直接接触上游 Lean 模块与元编程；`BridgeMeta.lean` 元编程只用于签名解析、类型描述与递归 JSON 编解码 wrapper 生成（含枚举/多分支/带参类型/Subtype 合法值筛选/证明与依赖字段自动生成/有限真值表与 `fn-expr` 公式 DSL 函数参数/返回值函数参数外提与 Prop 命题编译为纯 Lean `FactStatus` 模板源码生成，外加失败子批二分隔离重生成辅助接口），全部映射类别与 DSL 语义详见 [`docs/bridge-mapping.md`](docs/bridge-mapping.md)；`BridgeRuntime.lean` 只用 prelude/基础类型不引入 `Lean` 元编程依赖。dispatch 根表（原生 `GeneratedWrappers` 与各 WASM `PackRoot`）必须按与 Lean `String` `<` 一致的码元顺序排序（禁止用 `localeCompare`），保证二分查找不漏链。
6. **论据自证诚实契约与抗刷绿红线**：
   - `SelfCheckReport.overall` 只有 `'pass'` 与 `'rejected'` 两态（网页文案为「验证通过」「打回重写」），**禁止 `partial` 模糊结论态**；
   - 四项硬指标任一不符即 `rejected` 且每项给中文 `reason` 与可执行 `help`：① 每条论据原版模型真算输出与 `expectedResult`/`expectedConclusion` 一致（`logic` 代入只使用模型实算值）；② `logic` 由 Lean 求值结果 `== conclusion` 且不得为 `undetermined`；③ `quotes` 逐字命中锁定语料且法名/条号/版次一致；④ 非 `undetermined`/`null` 参数的证据摘录在卷宗原文去空白逐字存在（≥6 字），数值参数的值出现在摘录数字（含中文数字解析）中。参数显式填 `undetermined`/`null` 豁免原话要求并进入消元；
   - 硬指标全过才自动消元（`tri` → `undetermined`、`option-int`/`option` → `null`，重跑原版模型与 Lean 公式）：结论不变写 `keyFacts.irrelevant`（label「无需核对」），结论变化写 `keyFacts.critical`（label「关键前提」，附原话与出处）。`pass` 回复用户时必须如实说明关键前提与原话，不得隐瞒打包票；
   - 严禁 `CLAIM_KEYWORDS` 或任何「数关键词句子假装理解中文定结论」的逻辑；旧的 `verifyClaim`/`verifyAgentAnswer` 与 MCP `legal_verify_answer_text` 已移除，不得恢复；
   - MCP `legal_selfcheck` 遇 `rejected` 必须作为正常结果返回（不标 `isError`），只有请求格式/schema 非法或运行异常才标 `isError`；CLI `selfcheck` 对应退出码 `1`（rejected）与 `2`（请求/运行错误），`0` 为 pass；
   - 核验器不做自动重试循环、不调用外部大模型 API；重试决策属于调用方 Agent。
7. **不操作上游与他人检出**：绝不修改用户主检出仓库；绝不执行 `git worktree prune`；不擅自改动 LICENSE 版权行。

## 本地验证命令

- `npm ci`：安装锁定依赖；
- `npm run fetch:artifacts`：下载 `config/artifacts.json` 锁定 Release 的预编译 WASM 与模型/语料数据（免登录，SHA-256 校验）；
- `npm run build:models`：全库分批补编缺失上游 `.olean`/`.c`、分片元程序提取（支持断点续跑）、编译原生桥接可执行 `.cache/bridge/bin/bridge_native` 并生成模型目录与预计算/全语料分包（仅本地/CI 构建产物，不进 git）；
- `EMSDK_ROOT=<emsdk目录> npm run build:wasm`：把可算模型编成按法律分组的懒加载 WASM 分包（复用 `.cache/wasm-build` 的 `libleanrt_wasm.a` 与带 `-DLEAN_EMSCRIPTEN` 编译缓存的 `libinit_wasm_leanems.a`；所有 Lean 生成的 `.c` 用 `emcc` 编译时必须带 `-DLEAN_EMSCRIPTEN`，否则 `LEAN_SCALAR_PTR_LITERAL` 在 32 位指针下截断标量字节；单包 >15MB 自动细分）并写 `wasm-packs.json`；
- `npm run verify`：提交或交付前必跑的总检查（隐私工作区与全历史检查、`tsc --noEmit`、`oxlint --deny-warnings`、全部 `node:test` 单测、桥接与逐字引文冒烟、原生/WASM 全量向量对拍与 Lean 公式求值对拍、CLI 通过与打回示例、Vite 静态构建检查）；
- `npm run test:e2e`：Playwright 浏览器端到端测试（独立端口 4185）；
- `npm run privacy:check`：单独运行敏感信息扫描（工作区与历史）。
