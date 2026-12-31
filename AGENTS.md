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
   - **Goal/临时规划文档不入库**：开 Goal 前的临时实施计划、拍板草稿、一次性分析笔记一律放 `.cache/`（已 gitignore）或仓库外临时目录，不 commit 进 `docs/`（`.gitignore` 已忽略 `docs/plan-*.md`）；只有长期正式设计与说明文档才入库。
5. **架构分层**：
   - `lib/ir`、`lib/collide`、`lib/verify`（引文核对等纯函数工具）、`lib/selfcheck` 是纯函数核心层，严禁 import `web/`、Node 内置模块（如 `node:fs`）、浏览器全局 API 或上游文件路径；语料文本包与 `corpusResolver` 通过参数注入，模型执行通过 `ModelBridge` 接口注入，公式求值通过 `LogicEvalFn` 注入；
   - `lib/search` 与 `lib/graph` 同属纯函数核心层（默认原文扫描 `scan` 与可选 `sqlite-fts5` 查询逻辑、`graphology` 内存图路径与 `checkGraphGaps` 查漏纯函数），同样禁止 import `node:*`、`web/`、`adapters/` 或浏览器 DOM 全局；SQLite WASM 与原文包加载只在 `adapters/search-text-packs.ts`、`adapters/sqlite-fts5-runtime.ts` 与宿主组装层完成；
   - 五层依赖方向：L4 宿主（`web/` React、`cli/` CLI/MCP/serve）→ L3 用例编排（`lib/app/`）与 `lib/selfcheck/` 等流程 → L2 纯函数端口与模型桥接口（`lib/bridge/`）→ L1 适配器（`adapters/`，其中共享文件 `adapters/*.ts` 非 `node-` 前缀者也不得 import `node:*`，Node 专属源与磁盘缓存放 `adapters/node-*.ts`）→ L0 Lean/WASM 计算产物；禁止反向依赖（单测 `tests/unit/architecture.test.mjs` 自动把关）；
   - Node 宿主组装与共享运行时集中在 `cli/node-runtime.mjs`（供 `cli/verify.mjs`、`cli/sizhi.mjs`、`cli/mcp-server.mjs` 与 `cli/serve.mjs` 共用）；MCP 官方 SDK 与 `zod` 只准出现在 `cli/` 侧，不得 import 进 `lib/`、`adapters/` 共享文件或 `web/`；
   - 页面与核心逻辑访问上游模型只能经过 `lib/bridge/` 的 `ModelBridge` 接口，且默认自证/试算/搭建器运行**只走 `adapters/wasm-model-bridge.ts` 的共享 `WasmModelBridge`**（通过 `ResourceSource` 取 `.wasm` 字节传 `wasmBinary` 实例化，LRU 缓存上限统一 8，公式走包 0 `logic_eval_c`）；`web/wasm-loader.ts` 与 `cli/node-runtime.mjs` 只是组装 `ResourceSource` 与 glue 加载方式的薄适配层，不再维护各自重复的分包加载循环；原生 `bridge_native` 仅用于 CI/开发对拍（`getNodeBridge('native')`）与显式开发选项，不作为默认运行时；
   - 只有 `bridge/lean/` 与 `scripts/build-*.mjs` 内的构建期代码可以直接接触上游 Lean 模块与元编程；`BridgeMeta.lean` 元编程只用于签名解析、类型描述与递归 JSON 编解码 wrapper 生成（含枚举/多分支/带参类型/Subtype 合法值筛选/证明与依赖字段自动生成/有限真值表与 `fn-expr` 公式 DSL 函数参数/返回值函数参数外提与 Prop 命题编译为纯 Lean `FactStatus` 模板源码生成，外加失败子批二分隔离重生成辅助接口），全部映射类别与 DSL 语义详见 [`docs/bridge-mapping.md`](docs/bridge-mapping.md)；`BridgeRuntime.lean` 只用 prelude/基础类型不引入 `Lean` 元编程依赖。dispatch 根表（原生 `GeneratedWrappers` 与各 WASM `PackRoot`）必须按与 Lean `String` `<` 一致的码元顺序排序（禁止用 `localeCompare`），保证二分查找不漏链。
   - **运行资源与 `qa-data` 分离**：`build:models` 把运行时资源写到 `public/model-data/`（只含精简 `models-index.json` ≤8MB、含完整参数与模型说明原文数组的 `spec-packs/`、锁定语料 `corpus-*`、`resource-hashes.json` 哈希清单），把 `manifest.json`、`catalog.json`、`verification-vectors.json` 与 `precompute-*.json` 写到独立 `qa-data/`（gitignore，仅 CI/验收脚本与显式开发者 `precompute` 模式读取）；`dist-web`、小首包与全量离线包严禁包含这些 `qa-data` 文件（`verify.mjs` 与打包脚本反向断言）。运行时模型查询只走 `IndexModelBridge`（`listModels` 只读 `models-index.json`，`getModelSpec` 按需读对应 `spec-pack`），严禁默认路径回退读取胖 `manifest.json`/`catalog.json` 或预计算表。
   - **模型法名标签诚实与 fail loud**：`lawId` 原值不改（`.pending` 保留 `pending:` 前缀），展示用 `lawTitle` 必须由上游权威来源解析为合法中文（含汉字、非空、不含 `pending:`），解析规则与 `lawRegKind`/`lawOfficialTitle` 字段见 `docs/bridge-mapping.md` 2.1 节；全部来源（含 `config/upstream.json` `lawTitles` 人工例外表）均无法给出合法中文名时构建必须 fail loud 报错退出，严禁回退把编号当 `lawTitle`。`lawTitles` 仅保留最小必要人工映射（单测拒绝自动来源已覆盖的冗余条目）。`quoteVerbatim` 仍只按真实上游语料 `.md` 逐字命中标记，不因法名修复放宽。
   - **参数说明与逻辑搭建诚实**：参数 `name` 保持 `p0`/`p1` 位置名；上游模型说明是模型级原文（`conclusion`、`scopeNote`、`externalFacts`/`externalFactsArr`、`assumptions`），在 `ModelSpec`、表单上方、`getModelSpec` 与 `legal_get_model_spec` 完整返回，**严禁拆句/按顿号切分贴到单个参数或恢复旧的逐参数位置硬贴字段**。可视化搭建器（`lib/logic-builder/` + `web/components/LogicBuilderPage.tsx`）图转 `evalLogic` JSON AST（`var`/`lit`/`and`/`or`/`not`/`implies` 与 `extract`），模型值只来自 `ModelBridge.run`，所有逻辑节点角标与根总结论只调 `logicEval`（纯 Lean `evalLogic`），TS 严禁自行计算 `and/or/not/implies` 真值，必须拦截成环与非法端口连接；搭建器试算不得冒充 `selfcheck` 论据包 `pass`。
6. **论据自证诚实契约与抗刷绿红线**：
   - `SelfCheckReport.overall` 只有 `'pass'` 与 `'rejected'` 两态（网页文案为「验证通过」「打回重写」），**禁止 `partial` 模糊结论态**；
   - 四项硬指标任一不符即 `rejected` 且每项给中文 `reason` 与可执行 `help`：① 每条论据原版模型真算输出与 `expectedResult`/`expectedConclusion` 一致（`logic` 代入只使用模型实算值）；② `logic` 由 Lean 求值结果 `== conclusion` 且不得为 `undetermined`；③ `quotes` 逐字命中锁定语料且法名/条号/版次一致；④ 非 `undetermined`/`null` 参数的证据摘录在卷宗原文去空白逐字存在（≥6 字），数值参数的值出现在摘录数字（含中文数字解析）中。参数显式填 `undetermined`/`null` 豁免原话要求并进入消元；
   - 硬指标全过才自动消元（`tri` → `undetermined`、`option-int`/`option` → `null`，重跑原版模型与 Lean 公式）：结论不变写 `keyFacts.irrelevant`（label「无需核对」），结论变化写 `keyFacts.critical`（label「关键前提」，附原话与出处）。`pass` 回复用户时必须如实说明关键前提与原话，不得隐瞒打包票；
   - 严禁 `CLAIM_KEYWORDS` 或任何「数关键词句子假装理解中文定结论」的逻辑；旧的 `verifyClaim`/`verifyAgentAnswer` 与 MCP `legal_verify_answer_text` 已移除，不得恢复；
   - MCP `legal_selfcheck` 遇 `rejected` 必须作为正常结果返回（不标 `isError`），只有请求格式/schema 非法或运行异常才标 `isError`；CLI `selfcheck` 对应退出码 `1`（rejected）与 `2`（请求/运行错误），`0` 为 pass；
   - 核验器不做自动重试循环、不调用外部大模型 API；重试决策属于调用方 Agent。
   - 检索与图查漏诚实边界（与 `selfcheck` 解耦）：`legal_search` / `legal_check_gaps` 只用于找法条、模型与关联线索，绝不参与或改变四关核验与 `reportHash`；`legal_search` 默认附只读上位法核对提示 `guidance`（`statutory-basis` 仅取自上游 `admin_regulations_lock.json` 的 `statutory_basis` 锁定字段并附原句、`scenario` 为处罚/许可/强制场景通用建议、`non-law-level` 取自上游 `norm_level`/锁定表，精确对齐歧义即跳过，不得按法名后缀猜位阶；`includeGuidance: false` 关闭时响应不含 `guidance` 键，缺包时优雅降级且不中断检索），`guidance`/`suggestedCall` 仅供 agent/人补查参考，绝不自动补入论据包或改判 `pass`/`rejected`；`legal_check_gaps` 默认 `strict=false` 时 `strictOk` 必须为 `null`（仅提示），`strict=true` 也只把「作者显式 `model-supporting` 边且目标非 `external:`（已映射锁定语料）且未被输入模型覆盖」的关联计入 `strictGapCount`（`strictOk = strictGapCount === 0`），法条引用与说明提及即使 `strict` 也只提示；`strictOk`/`strictGapCount` 按全部未截断缺口计算。任何文档、Skill 或回复都不得把查漏通过说成「法律要件无遗漏证明」。可选 `sqlite-fts5` 必须经一键安装（CLI `search-engine install` 在线/`--from-file` 离线包或网页一键按钮），禁止让用户手动复制索引文件；测试安装/卸载必须传临时 `--install-dir` 或隔离环境变量；
   - B4 复现字段与第④关口径：报告含只读 `reproducibility`（`upstreamCommit`、`corpusContentHash`、`modelOutputs`）与 `reportHash`（由 `lib/selfcheck/sha256.ts` 纯 TS 同步 SHA-256 对规范化载荷计算，载荷不得包含 `textDiagnostic` 或 `reportHash` 自身以防循环），只用于同版本同输入同实算结果的一致性核对；不擅自加 `evidenceType`/`executionStatus` 等改变报告结构的字段（`overall` 仍严格二态）。第④关 `help` 与审阅报告须写明「卷宗原话核对仅确认文字在卷宗出现，不等于事实已在法律上被证明为真」。
7. **不操作上游与他人检出**：绝不修改用户主检出仓库；绝不执行 `git worktree prune`；不擅自改动 LICENSE 版权行。

## 本地验证命令

完整测试分层、发行包跨平台验收清单、虚拟机与 CUA 实测方法见 [`docs/testing.md`](docs/testing.md)。

- `npm ci`：安装锁定依赖；
- `npm run fetch:artifacts`：下载 `config/artifacts.json` 锁定 Release 的预编译 WASM 与模型/语料数据（免登录，SHA-256 校验；兼容旧格式包自动转精简运行索引 + spec-packs，默认只装运行时资源，加 `-- --include-qa` 同时安装 `qa-data/` 供全量验收）；
- `npm run build:models`：全库分批补编缺失上游 `.olean`/`.c`、分片元程序提取（支持断点续跑）、编译原生桥接可执行 `.cache/bridge/bin/bridge_native` 并生成模型目录与预计算/全语料分包（仅本地/CI 构建产物，不进 git）；
- `EMSDK_ROOT=<emsdk目录> npm run build:wasm`：把可算模型编成按法律分组的懒加载 WASM 分包（复用 `.cache/wasm-build` 的 `libleanrt_wasm.a` 与带 `-DLEAN_EMSCRIPTEN` 编译缓存的 `libinit_wasm_leanems.a`；所有 Lean 生成的 `.c` 用 `emcc` 编译时必须带 `-DLEAN_EMSCRIPTEN`，否则 `LEAN_SCALAR_PTR_LITERAL` 在 32 位指针下截断标量字节；单包 >15MB 自动细分）并写 `wasm-packs.json`；
- `npm run verify`：提交或交付前必跑的总检查（隐私工作区与全历史检查、`tsc --noEmit`、`oxlint --deny-warnings`、全部 `node:test` 单测、桥接与逐字引文冒烟、原生/WASM 全量向量对拍与 Lean 公式求值对拍、CLI 通过与打回示例、Vite 静态构建检查）；
- `npm run test:e2e`：Playwright 浏览器端到端测试（独立端口 4185，含中文表单审阅卡、逻辑搭建器与 `serve` 本地服务用例）；
- `npm run build:exe` / `npm run package:local`：esbuild 静态打包 JS bundle（含静态 `glueRegistry` 与内嵌 `SKILL.md`）并构建 Node SEA 单文件二进制、小首包与全量离线包（输出 `release-dist/` 与 `.cache/sizhi-packages/`，均 gitignore，严禁把二进制/大资源包提交进 git）；
- `npm run verify:exe` / `npm run verify:cdn`：自动化实测打包二进制的干净无 Node 环境 CLI/stdio MCP/小首包 HTTP 按需缓存与篡改拒绝/`--offline` 复跑/全量离线包 `--offline`/`serve`/`install` 闭环，以及 Agent 免装 exe 远程客户端在干净目录下直用仅含运行时资源的静态 HTTP 源（磁盘缓存与纯内存模式）全流程；
- `./sizhi` 统一命令：`mcp`（stdio MCP）、`install`/`uninstall`（安全显式作用域接入：支持 `--scope user|project` 或显式 `--config`，不默认写全局；`--dry-run` 预览、非交互强制 `--yes`、时间戳备份保留、安装记录文件 `<配置>.sizhi-install.json` 记录归属与 SHA-256、同名冲突默认拒绝覆盖、卸载改动项「保留/清除」两档默认保留 `--force` 清除、原有配置文件不删；测试必须用临时 `--config`/`--skill-dir` 或隔离 `homeDir`/`projectDir` 并传 `--yes`，严禁写真实用户主目录配置）、`serve`（仅绑回环 `127.0.0.1`/`localhost`/`::1`，`/api/*` 与 `/mcp` 强制 token 401 鉴权，rejected 返回正常非错误）、`remote`（远程客户端 CLI），以及只读的 `search`（默认 `scan` 原文检索，可选 `--engine sqlite-fts5`）、`gaps`（图查漏，`--strict` 且 `strictOk=false` 退 1）与 `search-engine install|status|remove`（SQLite FTS5 引擎一键安装/离线包导入/状态/卸载，非交互强制 `--yes`、`--dry-run` 零写入预览、只删记录内文件）；桌面 `.pkg`/Inno 配置只作发行配置提供，不作本地硬验收；MCP 共 7 个只读工具（原 4 个 + `legal_search` + `legal_check_gaps` + `legal_read_report`）；
- Git 提交与 PR 纪律：严禁 `git add -A`/`git add .`（一律显式 `git add -- <路径>`），二进制、`.wasm`、大 JSON、`release-dist/`、`.cache/` 永不入 git；推分支/开 PR 前必须过 `npm run privacy:check`，commit 与 PR 正文零本机个人绝对路径、内网 IP、令牌，演示案情全虚构；未经授权不得合并 PR、发 Release、改 `config/artifacts.json` 或触发 `pages.yml`。
- `npm run privacy:check`：单独运行敏感信息扫描（工作区与历史）。
