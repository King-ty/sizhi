# sizhi（司直）架构设计文档

> 本文描述司直当前的正式产品定位与技术架构，与 [`README.md`](../README.md) 及根目录 `AGENTS.md` 的工程红线保持一致。上游类型映射的全部细节见 [`bridge-mapping.md`](bridge-mapping.md)，当前实测状态见 [`STATUS.md`](STATUS.md)，部署操作见 [`DEPLOY.md`](DEPLOY.md)。

## 1. 定位与设计目标

司直是**给 AI 法律回答「验真」的规则核验器**，同时是一套让人类法律工作者绕过 Agent 也能直接使用的法律规则审阅、试算与组合工作台（另保留草案对撞预检能力）。

- **主场景（Agent-native）**：法律 Agent 与人对话给出法律结论时，可能引错法条、算错条件或忽略关键前提。Agent 把「结论 + 模型论据 + 连接公式 + 法条引文 + 卷宗原话」打包提交司直自证；司直用确定性代码执行给出 `pass` 或 `rejected`，Agent 按 `help` 修正后重试，通过后向人给出可核对的回答与关键前提。
- **人类专家场景**：法律人可以直接在网页里查全库模型、对照锁定法条原文与模型说明原文、用中文表单试算参数、导出审阅报告卡，或用可视化逻辑搭建器组合多个规则/命题查看联合真值。
- **不是断案大模型**：司直不接收一段自由中文就「猜结论」，不靠关键词计数或 LLM-as-judge 裁决。自然语言到结构化论据包（选模型、填参数、写连接公式）的映射由调用方 Agent 或人类完成；司直只负责可复现的确定性核验。

## 2. 核心设计原则（诚实红线）

1. **模型真值只来自原版 Lean 代码**：上游模型结果必须来自真实编译执行的原版 Lean 模型（运行时 WASM 现场执行，或构建期/CI 原生编译执行），严禁手写伪造或用 mock 冒充。
2. **连接公式真值只来自 Lean**：三值连接公式（K3 `and`/`or`/`not`/`implies` 及 `cmp`/`extract`）统一由 `bridge/lean/BridgeRuntime.lean` 的 `evalLogic` 求值（编进 WASM `logic_eval_c` 与原生程序），TS/JS 只负责构造 JSON AST 与传参，不自行算公式真值。
3. **法条原文只取锁定语料**：全语料注册表与分包在构建期做 SHA-256 锁定；引文核验是去空白逐字文本核对 + 法名/条号/版次核对，属于文本核验，不冒充 Lean 内核定理证明。上游非逐字 `quote` 只作摘要，标 `quoteVerbatim: false`，不当条文原文展示。
4. **结论二态，证据分级**：论据自证 `overall` 只有 `'pass'` 和 `'rejected'`，不设 `partial`；草案对撞报告严格区分「已穷举全域（限当前输入组合域）」「反例已确认（非全域无冲突证明）」「本轮未发现冲突」，不把 Z3/SMT `unsat` 称为内核证明。
5. **分工清晰**：验证器只裁决一次，不做自动重试循环，不调用外部大模型 API；重试与改写决策属于调用方 Agent。第④关卷宗原话核对只证明「文字在卷宗出现」，不等于事实证明。
6. **隐私与开源卫生**：计算默认在本地浏览器 WASM 或本机进程内完成；源码无个人绝对路径/令牌；生成的大 JSON、`.wasm`、语料分包与二进制不进 git 历史，经 GitHub Release 产物包分发。

## 3. 产品形态与交付矩阵（一个内核、多种宿主）

所有形态共享同一套 `lib/` 纯函数核心与 WASM 计算底座，区别只在宿主外壳和资源来源：

| 形态 | 入口 | 适用对象与场景 | 资源来源 |
| --- | --- | --- | --- |
| 纯静态网页 | `dist-web/`（GitHub Pages 或任意静态托管） | 法律人直接使用、演示、临时手动核验；也可被 Agent 访问 | 浏览器内 WASM + 同源 `model-data/`，无需后端 API |
| 本地单文件可执行 `sizhi` | Node SEA 二进制（`cli/sizhi.mjs` 打包） | 用户本机 Agent（stdio MCP）、命令行脚本、离线/内网环境 | 小首包在线按需缓存，或全量离线包内置 `resources/` |
| Agent 一键接入 | `./sizhi install` / `uninstall` | Claude Code / Cursor 等支持 MCP 配置的 Agent | 显式作用域写配置并安装 `SKILL.md` 与示例，带时间戳备份与安装记录（SHA-256）防误覆盖误删 |
| 本地一体化服务 | `./sizhi serve` | 本机同时开网页 + HTTP JSON API + MCP Streamable HTTP | 仅绑回环地址，token 鉴权，浏览器端仍用 WASM |
| 免装 exe CDN 客户端 | `client/index.mjs` 或 `./sizhi remote` | 有 Node ≥22.13 但不想下载二进制的 Agent 沙箱 | 直接连静态资源站 URL 拉 WASM，磁盘缓存或纯内存模式 |
| 源码开发/CI 模式 | `npm run verify:claim` / `npm run mcp` | 开发者、CI 全量验收 | 本地 `public/model-data/` + 现场 WASM（对拍用原生） |

## 4. 五层技术架构与依赖方向

只允许上层依赖下层（L4 → L3 → L2 → L1 → L0），严禁反向依赖，由 `tests/unit/architecture.test.mjs` 常驻把关：

```
┌──────────────────────────────────────────────────────────────────────┐
│ L4 宿主层：web/（React 四页） · cli/（CLI、stdio MCP、serve、install）   │
│            · client/（CDN 客户端入口）                                 │
├──────────────────────────────────────────────────────────────────────┤
│ L3 用例编排层：lib/app/（usecases） · lib/selfcheck/（自证流程编排）     │
│                · lib/collide/（对撞流程编排）                          │
├──────────────────────────────────────────────────────────────────────┤
│ L2 纯函数端口与领域核心：lib/bridge/（ModelBridge、ResourceSource、     │
│    IndexModelBridge 端口） · lib/ir/ · lib/verify/ · lib/logic-builder/ │
├──────────────────────────────────────────────────────────────────────┤
│ L1 适配器层：adapters/（WasmModelBridge、ResourceSource 各实现、        │
│    语料解析；Node 专属实现放 adapters/node-*.ts）                      │
├──────────────────────────────────────────────────────────────────────┤
│ L0 Lean / WASM 计算产物：bridge/lean/ 编译出的原生 bridge_native、      │
│    按包懒加载 .wasm 分包（bridge_call_c / logic_eval_c）、Z3 WASM       │
└──────────────────────────────────────────────────────────────────────┘
```

关键依赖约束：

- `lib/` 全部为纯函数/纯逻辑模块：禁止 import `node:*` 内置模块、`web/`、`adapters/` 或访问浏览器 DOM 全局；模型执行通过 `ModelBridge` 接口注入，公式求值通过 `LogicEvalFn` 注入，语料文本通过 `corpusResolver` 注入，资源字节通过 `ResourceSource` 注入。
- `adapters/` 下的共享文件（非 `node-` 前缀）同样不得 import `node:*`；文件系统与磁盘缓存实现放在 `adapters/node-resource-sources.ts` 等 Node 专属文件中。
- 官方 MCP SDK（`@modelcontextprotocol/sdk`）与 `zod` 只允许出现在 `cli/` 侧，不进入 `lib/`、共享 `adapters/` 或 `web/`。
- 只有 `bridge/lean/` 与 `scripts/build-*.mjs` 中的构建期代码直接接触上游 Lean 模块与 Lean 元编程。
- CLI、MCP 与 `serve` 通过 `cli/node-runtime.ts` 共用同一套模型和资源加载逻辑。`web/wasm-loader.ts` 负责浏览器端组装。原有 `.mjs` 路径保留为启动入口或转发模块。
- `cli/contracts.ts` 定义宿主、版本、资源与输入输出类型。`cli/request-schema.ts` 在命令行、HTTP 与 MCP 的输入边界检查外部参数。`cli/install-cli.ts` 负责解析安装命令，`cli/install.ts` 负责安装操作。

### 目录结构（当前真实布局）

```text
sizhi/
├── third_party/lean-cn-law/    # 上游 Lean 法律模型库 git submodule（固定 commit，Apache-2.0，不改源文件）
├── bridge/lean/                # 自有 Lean 桥接源码（import 上游模块，不复制上游源码进仓库）
│                               #   BridgeMeta.lean：元程序签名解析/wrapper 生成；BridgeRuntime.lean：纯 Lean 运行时与 evalLogic
├── lib/                        # L2/L3 纯函数核心（bridge / selfcheck / ir / collide / verify / logic-builder / app）
├── adapters/                   # L1 适配器（共享 WASM 桥、ResourceSource 实现、语料解析、node-* Node 专属适配）
├── web/                        # L4 React 网页宿主（四个页面组件、WASM 加载薄适配、样式）
├── cli/                        # L4 命令行宿主（sizhi.mjs 统一入口，TypeScript 实现在同名 .ts 文件中）
├── client/                     # 免装 exe 的 Node CDN 远程客户端入口
├── skills/legal-verifier/      # Agent Skill（SKILL.md 与虚构示例论据包，打包时随包分发）
├── scripts/                    # 构建、提取、WASM 编译、打包、冒烟与全量验收脚本
├── tests/                      # node:test 单元测试与 Playwright e2e
├── config/                     # upstream.json（上游锁定）与 artifacts.json（Release 产物包锁定）
├── docs/                       # 正式文档（设计、部署、映射手册、状态、竞品分析）
├── public/model-data/          # [gitignore] 构建生成的运行时资源（models-index、spec-packs、语料、哈希清单）
├── public/wasm/                # [gitignore] 构建生成的 .wasm 分包、glue .mjs 与 wasm-packs.json
└── qa-data/                    # [gitignore] 构建生成的开发/CI 验收数据（manifest、catalog、向量、预计算表）
```

## 5. 上游桥接与 Lean/WASM 计算底座

### 5.1 上游版本管理

- 上游 `lean-cn-law` 以 git submodule 放在 `third_party/lean-cn-law`，并在 `config/upstream.json` 记录精确 commit、仓库 URL 与采样组合上限。
- 上游源文件保持干净（只允许 `.lake/` 构建产物变化），不直接改上游源码。升级用 `npm run upstream:sync -- --to <commit>` 手动执行并审阅差异报告。

### 5.2 元程序生成 wrapper（`BridgeMeta.lean`）

构建期用 Lean 元程序扫描全库 `LegalModel` 常量（不按白名单裁剪），读取真实 Lean 类型并递归生成 JSON 解码（输入参数）与编码（返回值）wrapper：

- 覆盖基础类型、结构体/元组、无参枚举、多分支 ADT、带类型参数类型、`Fin`、`Sum`、`Subtype`（合法子集）、`Option`/默认参数剥离、证明字段与依赖字段构造/分支打包、有限真值表函数参数（`fun-table`）与无限定义域函数公式 DSL（`fn-expr`）、返回值函数外提与 `Prop` 命题输出编译为三值 `FactStatus` 模板。
- 参数 `name` 统一为 `p0`…`pN` 位置名；模型级说明原文（`conclusion`/`scopeNote`/`externalFacts`/`externalFactsArr`/`assumptions`）作为数组/字段整体保留，不拆句硬贴到单个参数。
- wrapper 按 ≤50 个模型拆成小文件生成，每个 wrapper 只 import 自身模型所在的上游模块；根模块按 Lean `String` 码元顺序排序做纯 prelude 二分查找分发。编译失败子批自动二分隔离重生成，仍失败或真跑报错的模型如实标 `supported: false` 与原因。完整映射规则见 [`bridge-mapping.md`](bridge-mapping.md)。

### 5.3 运行时与 WASM 分包

- `BridgeRuntime.lean` 只依赖 prelude/基础类型（不引入 `Lean` 元编程依赖），提供参数解析外壳与三值逻辑 AST 求值器 `evalLogic`。
- WASM 构建（`npm run build:wasm`）用 Emscripten 交叉编译，所有 Lean 生成的 `.c` 必须带 `-DLEAN_EMSCRIPTEN`（否则 32 位指针下标量字面量截断），复用 `.cache/wasm-build` 的 runtime/Init 静态库缓存。
- 产物按法律/小 wrapper 粒度组成懒加载分包（首包 `bridge_models.wasm`，其余 `bridge_models_pN.wasm`，单包 >15MB 自动细分），配 `wasm-packs.json`（含 `modelToPack` 映射）与每包 glue `.mjs`。每包导出 `bridge_call_c` 与 `logic_eval_c`，构建末尾对每包做真实样本与公式冒烟自检。
- Z3 单线程 WASM 单独构建，仅在草案对撞 Web Worker 中辅助出题/约束搜索，反例必须回到原版 Lean 模型实算确认。

## 6. 运行时资源、索引模型桥与共享 WASM 桥

### 6.1 `ResourceSource` 端口与实现

`ResourceSource` 抽象「按相对路径取资源字节/文本」的能力，使同一套模型桥能在浏览器、本地磁盘、HTTP 缓存、纯内存与离线包之间切换：

- 网页本地/HTTP 源、`LocalFsSource`（本地目录或全量离线包 `resources/`）；
- `CachedHttpSource`（HTTP 下载 + `resource-hashes.json` SHA-256 校验 + 原子写磁盘缓存 + `--offline` 只读缓存模式）；
- `FetchResourceSource` 与 `HashVerifyingMemorySource`（CDN 纯内存模式：内存算 SHA-256 校验后才缓存；glue `.mjs` 零外部 import，用 `data:text/javascript;base64,...` URL 在内存 `import()`，零文件落盘）。

所有远程/网络资源都 fail-closed：哈希不符直接抛错且不写入坏缓存。找不到新版 `models-index.json` 时报明确中文 404，不回退读旧格式胖清单。

### 6.2 `IndexModelBridge` 与运行时数据瘦身

- 运行时目录查询只走 `IndexModelBridge`：`listModels` 只读精简 `models-index.json`（≤8MB 门禁），`getModelSpec` 按 `specPackIndex` 只读对应 `spec-packs/spec-pack-*.json`。
- `public/model-data/` 只放运行时必需文件；`manifest.json`、`catalog.json`、`verification-vectors.json`、`precompute-*.json` 全部隔离到 `qa-data/`。`npm run verify` 反向断言 `dist-web` 与发行包不含任何 `qa-data`。

### 6.3 共享 `WasmModelBridge` 与 glue 加载

- 默认运行时统一使用 `adapters/wasm-model-bridge.ts` 的 `WasmModelBridge`：从 `ResourceSource` 取 `.wasm` 字节，以 `wasmBinary` 传给分包 glue 工厂实例化（glue 不自行按路径找 `.wasm`），按包 LRU 缓存实例（上限统一 8）；`logicEval` 固定走包 0 的 `logic_eval_c`。
- 三种宿主的 glue 加载差异收在薄适配层：网页用动态 URL `import()`；源码 Node 从本地/缓存路径 `import()`；Node SEA 单文件在构建期生成静态 `glueRegistry` 内嵌全部 84 个 glue 工厂（SEA 单文件无法从外部路径动态 import `.mjs`）。
- 原生 `bridge_native` 仅用于 CI/开发对拍（`getNodeBridge('native')`）和显式开发选项，不作为默认运行路径。

## 7. 核心子系统设计

### 7.1 论据自证（`lib/selfcheck/`）

1. **输入契约**：`conclusion`（`established`/`negated`）、`claims`（模型 id、参数 `args`、声称输出 `expectedResult`/`expectedConclusion`、可选参数证据 `evidence` 与 `excerpt`）、`logic`（连接论据结果的 AST）、`quotes`（法条引文）、`caseMaterials`（卷宗原文材料列表）。
2. **四项硬检查顺序执行、独立报告**：
   - `model-truth`：调 `ModelBridge.run` 实算每个 claim 的模型，核对与声称输出一致，并把**实算值**代入后续公式；
   - `logic-entailment`：把实算值代入 `logic` AST 交 `logicEval`（Lean `evalLogic`）求值，要求结果等于 `conclusion` 且不为 `undetermined`；
   - `quote-verbatim`：用锁定语料 `corpusResolver` 核对引文逐字存在，且法名/条号/版次定位一致；
   - `evidence-anchor`：非 `undetermined`/`null` 参数的证据摘录（≥6 字，去空白）在指定卷宗材料中逐字存在，数值参数的值出现在摘录数字中（支持中文数字解析）。参数显式标 `undetermined`/`null` 豁免原话并进入消元。
3. **通过后消元**：硬检查全过后，逐个把可标未知的参数改未知，重跑原版模型与 Lean 公式；结论不变记入 `irrelevant`，结论改变记入 `critical`（附 `excerpt` 与 `materialId`）。
4. **输出与复现指纹**：`formatDiagnosticText(report)` 纯函数把同一 `report` 渲染成编译器风文本，保证文本与 JSON 不漂移；`reproducibility` 与 `reportHash`（纯 TS 同步 SHA-256 `lib/selfcheck/sha256.ts`）提供同版本同输入的内容寻址核对。哈希载荷排除 `textDiagnostic` 与 `reportHash` 自身，防止循环依赖。

### 7.2 草案对撞（`lib/ir/` + `lib/collide/` + `lib/z3/`）

- 用户在 IR 编辑器编写规则草案（条件、例外、结论与效力类型），通过参数映射把草案变量映射到上游模型参数。
- 候选生成支持确定性采样/穷举与 Z3 帮出题（Web Worker 内跑 Z3 WASM 生成满足约束的候选点）；冲突候选经原版模型真跑确认后，可做反例最小化。
- 导出 Markdown/JSON 报告，导入导出 JSON 备份；报告严格按三类证据口径措辞。

### 7.3 可视化逻辑搭建器（`lib/logic-builder/` + `web/components/LogicBuilderPage.tsx`）

- 纯函数图结构描述模型节点、常量节点与逻辑门节点（`and`/`or`/`not`/`implies`），负责 DAG 防环检测、端口元数约束与图 → `evalLogic` JSON AST 转换。
- 页面用 SVG 连线 + 卡片渲染（不引重型图库），模型值只来自 `ModelBridge.run`（WASM 原版模型），每个逻辑节点角标与根结论只调 `logicEval`。界面明确标注这是组合试算，不冒充论据包自证 `pass`。

### 7.4 法条与引文核验（`lib/verify/` + 锁定全语料）

- 构建期扫描上游全语料目录生成 `corpus-registry.json` 与按法律拆分的语料分包，核对上游文件清单哈希。
- 运行时 `verifyQuote` 支持中文引文格式解析或结构化法名/条号/版次定位，去空白逐字比对锁定语料，返回命中来源文件与定位信息，全程本地完成。

## 8. 对外接口契约

### 8.1 MCP（stdio 与 `serve` Streamable HTTP 共用同一工具实现）

常规接口保留 7 个只读工具，另有仅用户明确要求才发起本机确认的 [`legal_request_snapshot`](components-and-snapshots.md)（设计细节见 [`search-and-graph.md`](search-and-graph.md)）：

| 工具 | 作用 | 错误语义 |
| --- | --- | --- |
| `legal_list_models` | 按关键词/法条检索模型（走 `models-index.json`） | 正常返回列表 |
| `legal_get_model_spec` | 取指定模型完整参数 schema 与四段上游说明原文 | 正常返回 spec |
| `legal_run_model` | 用给定参数直接跑原版 Lean 模型（WASM） | 模型实算返回；schema/参数解析失败标 `isError` |
| `legal_selfcheck` | 提交论据包做四关核验 + 消元 | **`rejected` 是正常业务结论，不标 `isError`**；只有请求 schema 非法或运行异常才标 `isError: true` |
| `legal_read_report` | 按[本次报告 ID](report-reading.md)读清单、单项、证明或全量 | 过期、跨会话、无效页和不存在的项目返回工具错误 |
| `legal_search` | 双引擎全文检索（初始 `scan` 原文精确扫描 + 中文条号归一化；可选 `sqlite-fts5` BM25 索引） | 正常（含 0 命中）返回结果；空查询、schema 非法、未安装却请求 `sqlite-fts5` 标 `isError: true` 并附安装指引 |
| `legal_check_gaps` | 基于图关系提示可能遗漏的关联条文与候选模型（`strict` 仅统计 mapped supporting） | 正常判定（含 `strictOk=false`）返回结果不标 `isError`；`modelIds`/`bundle` 为空或超 200 个等参数错误标 `isError: true` |

### 8.2 CLI 与统一二进制子命令

- 核验 CLI（`cli/verify.mjs` / `npm run verify:claim`）：`list`、`spec`、`run`、`selfcheck`（别名 `verify`），支持 `--stdin`、`--compact`、`--text`、`--all`；退出码 `0` = pass，`1` = rejected，`2` = 请求格式或运行错误。
- 统一入口 `./sizhi`（源码 `cli/sizhi.mjs` 或 SEA 单文件）：包含上述核验子命令，以及 `mcp`、`install`、`uninstall`、`serve`、`remote`、`search`（全文检索）、`gaps`（图查漏）与 `search-engine install|status|remove`（SQLite FTS5 一键安装/离线包导入/状态/卸载）。
- `sizhi install` / `uninstall` 安全契约（详见 `cli/install.mjs`）：① 目标必须显式唯一：`--scope user|project [--project-dir]` 或 `--config <文件>`（互斥），不默认写全局；`--agent auto` 单候选才自动采用，多候选交互选择/非交互报错，0 候选不擅建；Claude Desktop 不支持 `--scope project`；Windows/Linux/macOS 配置路径按各 OS 标准目录解析。② 先出中文计划：`--dry-run` 零写入预览，交互终端询问确认（`--yes` 跳过），非交互必须显式 `--yes` 否则非零退出零写入；`--json` 时 stdout 输出纯 JSON。③ 安装安全：写入前做 `<配置>.sizhi-bak-<时间戳>` 唯一备份（保留不删），写伴随安装记录 `<配置>.sizhi-install.json`（记录 `configKey`、`serverEntry` 哈希、`skillFiles` 哈希、`createdConfigFile`）；有记录且条目未改则视为升级直接更新（沿用首次 `createdConfigFile`），无记录或已改动的同名项及已有 Skill 文件默认冲突拒绝（交互确认或 `--force` 覆盖并先备份旧文件）；`SKILL.md` 与全部 3 个示例（含 `selfcheck.elimination.example.json`）内嵌于二进制/从源码读取，fail-closed 不缺文件。④ 卸载安全：只处理单一目标与 `configKey` 下 `sizhi` 一键；未改动项正常清理，被改动或无记录项只给「保留/清除」两档（交互问默认保留，非交互默认保留、`--force` 清除），输出 `keptItems` 详情；只删回执内且哈希匹配的 Skill 文件，原有配置文件永不删除，仅回执标记 `createdConfigFile:true` 且卸载后整个配置为空 `{}` 的新建文件移除。⑤ 保留原配置缩进与 CRLF/LF 行尾、原子写盘。
- `sizhi serve` 安全契约：拒绝绑定非回环地址；启动生成随机 token（会话文件权限 `0600`）；`/api/*` 与 `/mcp` 必须携带有效 token（`Authorization: Bearer`、`x-sizhi-token` 或页面 URL `?token=`），否则返回 401；`/api/run` 与 `/api/selfcheck` 的 JSON 结果与本地 CLI 输出 `deepEqual` 一致。

### 8.3 Skill（`skills/legal-verifier/SKILL.md`）

- 教 Agent 标准工作流：`list` 找模型 → `get_model_spec` 读参数与上游说明原文 → 组装论据包 → `selfcheck` → 若 `rejected` 按各项 `help` 修正后重试 → 若 `pass` 如实引用结论并向用户说明 `critical` 关键前提。
- 内置常见打回原因与改法速查表；明确禁止把 `undetermined` 当通过、禁止伪造卷宗原话。`install` 与打包脚本直接把该文件复制进用户 Skill 目录与发行包。

## 9. 网页四个画面与本地数据边界

- 前端为 React 19 + Vite，页签状态同步到 URL hash（`#` 默认自证、`#workbench`、`#library`、`#builder`）。
- **Agent 自证演示**：展示定位与下载/接入命令卡片、两个经真实 WASM 实跑生成并校验的演示脚本（`scripts/gen-demo-stories.mjs` 生成），支持 5 步逐步/一键播放和手动 JSON 自证。
- **草案对撞**：IR 编辑、参数映射、Z3 帮出题开关、冲突结果与内嵌报告导出。
- **法条与模型库**：顶部提供全文检索卡片（默认 `scan`、一键安装 SQLite FTS5、旧站点缺原文包自动回退）与关联查漏卡片（默认 advisory 提示、可切 strict），下方保留全库模型 ID 快筛、锁定语料原文（区分 `quoteVerbatim`）、模型说明原文展示、覆盖全部 `ParamKind` 的中文参数控件与 `fn-expr` 预设、内联 schema 校验、审阅报告卡（Markdown 复制/打印）与单句法条核对。
- **逻辑搭建**：可视化画布、防环连线、Lean 真值角标、虚构预置组合、画布 JSON 导入导出与 Markdown 审阅单。
- **本地存储边界**：所有计算在本机浏览器 WASM 完成，不上传服务器；仅草案编辑草稿写入 `localStorage`（用户可自行导出备份），自证 JSON 输入框内容不写入 `localStorage`。

## 10. 构建、产物分发与 CI/CD

### 10.1 构建流水线

```text
上游 submodule (third_party/lean-cn-law, commit 锁定)
   │  npm run build:models（lake 编译 .olean/.c + BridgeMeta 分片提取 + 生成 wrapper + 编译 bridge_native + 真跑样本）
   ▼
public/model-data/（models-index、spec-packs、corpus-*、resource-hashes.json） + qa-data/（manifest、catalog、向量、预计算）
   │  EMSDK_ROOT=... npm run build:wasm（emcc -DLEAN_EMSCRIPTEN 编译并链接懒加载分包）
   ▼
public/wasm/（bridge_models*.wasm、glue .mjs、wasm-packs.json）
   │  npm run build（Vite 打包 web/ 并复制 public/ 运行时资源） → dist-web/
   │  npm run build:exe / package:local（esbuild bundle + Node SEA + 小首包/全量离线包 tar.gz） → release-dist/
```

`npm run fetch:artifacts` 面向不需要重新编译 Lean 的使用者：按 `config/artifacts.json` 中的 `releaseTag`、`assetName`、`sha256` 从 GitHub Release 免登录下载 `sizhi-artifacts-*.tar.gz`，SHA-256 校验后安装到 `public/model-data/` 与 `public/wasm/`（默认只装运行时资源，`--include-qa` 才额外安装 `qa-data/`）。兼容旧格式产物包时自动转换为精简运行索引 + `spec-packs`。

### 10.2 Git 与 Release 分工

- 进 git 的只有源码、Lean 桥接代码、脚本、测试、正式文档、Skill 与小配置；`public/model-data/`、`public/wasm/`、`qa-data/`、`dist-web/`、`release-dist/`、`.cache/`、`.wasm` 与二进制全部被 gitignore 排除。
- 大体积机器产物通过 GitHub Release 资产分发（`sizhi-artifacts-*.tar.gz` 及各平台 `sizhi-<platform>-small/offline` 包），`config/artifacts.json` 锁定默认拉取的 tag 与 SHA-256。

### 10.3 质量门禁与 GitHub Actions

- **本地/CI 总门禁 `npm run verify`**：隐私扫描（工作区 + git 全历史）→ `tsc --noEmit` → `oxlint --deny-warnings` → 全部单元测试 → 引文哈希冒烟 → 原生 vs WASM 全量 196,024 向量现场对拍 + Lean 公式对拍 → CLI 通过/打回示例 → Vite 构建与 `dist-web` 反向断言。
- **`npm run test:e2e`**：Playwright Chromium 端到端（独立端口 4185）。
- **`npm run verify:exe` / `npm run verify:cdn`**：分别验证打包二进制全流程与免装 exe 远程客户端全流程。
- **分支保护**：`main` 启用分支保护，要求 PR 的 `verify` 状态检查通过后方可合并。
- **工作流**：`.github/workflows/` 中 PR/`main` 触发 `verify` 检查；`pages.yml` 与 `build-exe.yml` 仅 `workflow_dispatch` 手动触发——前者部署 `dist-web` 到 GitHub Pages，后者在 Linux/Windows/macOS 矩阵构建二进制并上传 workflow artifacts（不自动建 Release）。

## 11. 许可与相关文档

- 本仓库自有代码与文档采用 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，`Copyright (c) 2026 King-ty`），详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`；上游 `lean-cn-law` 保持其 **Apache-2.0** 授权（源码通过 submodule 引用，不复制进本仓库源码树）。
- 相关正式文档索引：
  - [`README.md`](../README.md)：快速上手、使用方式与命令速查；
  - [`DEPLOY.md`](DEPLOY.md)：部署与发行手册；
  - [`bridge-mapping.md`](bridge-mapping.md)：上游 Lean 类型/命题/函数映射全表与 DSL 语义；
  - [`STATUS.md`](STATUS.md)：当前能力、实测数据与诚实边界；
  - [`competitive-analysis.md`](competitive-analysis.md)：相关工作对比与可借鉴储备清单；
  - [`local-execution-and-cdn.md`](local-execution-and-cdn.md)：单文件打包选型 PoC、双资源模式与 CDN 设计实测说明；
  - [`../CONTRIBUTING.md`](../CONTRIBUTING.md) 与 [`../AGENTS.md`](../AGENTS.md)：贡献流程与工程协作硬性约定。
