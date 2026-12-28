# 当前状态与验收分层

本文件按「真实执行到哪一层」如实记录当前能力、验收口径与边界，不把编译通过或样本测试表述为全域保证。项目名 **sizhi（司直）**，定位是**给 AI 法律回答「验真」的规则核验器**，同时提供法律人直接使用的审阅、试算与逻辑搭建界面，并保留草案对撞预检。许可证为 MITNC-1.1（`Copyright (c) 2026 King-ty`）。

## 1. 上游锁定与全库可算桥接

- **上游版本锁定**：submodule `third_party/lean-cn-law` 固定在 `config/upstream.json` 记录的 commit（`c1f95ab18e9775a6a189ddd62268ea2aa8125e98`），源文件保持干净，只手动升级并生成差异报告。
- **全库扫描与模型规模**：桥接扫描 `CnLaw`（含子目录）与 `CnLawNational` 共 3,647 个源码模块，不按白名单裁剪；提取到 **24,503** 个公开 `LegalModel` 常量，覆盖 **444** 个法律 ID。
- **100% 可算桥接覆盖**：静态 `typeSupported` 为 **24,503/24,503**；wrapper 首轮编译失败批为 0、二分隔离剔除为 0。每个模型生成 8 组 schema 样本，共 **196,024** 条向量，连同预计算组合共 **709,411** 个任务在原生 `bridge_native` 上真跑全部 `ok:true`；`catalog.json` 中 `supported:true` 为 **24,503/24,503（100%）**，`supported:false` 为 0。完整类型映射类别、函数参数 DSL 与 `Prop` 命题处理规则见 [`bridge-mapping.md`](bridge-mapping.md)。
- **WASM 执行底座**：全库可算模型编入 **84 个懒加载 `.wasm` 分包**（全部 ≤15MB，最大约 7.21MB，配 `wasm-packs.json` 索引），每包导出 `bridge_call_c`（调用原版模型）与 `logic_eval_c`（纯 Lean 三值公式求值）。网页、CLI、MCP、`serve` 与单文件二进制默认全部走这套 WASM 分包，运行不需要安装 Lean；原生 `bridge_native` 只用于 CI/开发对拍与显式开发选项。

## 2. 运行资源与开发验收数据分离

- **运行时资源目录 `public/model-data/`**（gitignore，随构建生成或从 Release 产物包安装）：
  - `models-index.json`：精简检索索引，实测约 **6.52MB**（≤8MB 硬门禁，24,503 条记录）；
  - `spec-packs/`：**123 个**参数说明分包，按需懒加载，含完整 `params`/`result` 与模型级上游说明原文（`conclusion`、`scopeNote`、`externalFacts`/`externalFactsArr`、`assumptions`）；
  - 锁定全语料注册表 `corpus-registry.json` 与 **428 个语料分包**（覆盖上游 428 个法律/规范实体、21,082 个 `.md` 文件，构建期 SHA-256 锁定核对）；
  - `resource-hashes.json`：运行时资源哈希清单，供 HTTP/CDN 客户端下载后做 fail-closed 校验；
  - `search-packs/`：默认 `scan` 原文内存扫描包 `articles-text.json.gz`（约 2.79MB gzip，21,082 条）与 `models-text.json.gz`（约 3.04MB gzip，24,503 条）；
  - `law-basis.json`：上位法制定依据与规范层级映射包（约 42KB；上游 `admin_regulations_lock.json` `statutory_basis` 全量提取、零硬编码名单，精确对齐 39 个模型法名，其中 28 个法规法名含明文制定依据、覆盖 321 个模型、37 条依据均带经真语料验证非空的补查参数；供 `legal_search` 可选提示 `guidance` 使用，`includeGuidance=false` 可关且不改 `selfcheck`）；
  - `graph-pack-index.json` 与 `graph-packs/`：64+64 桶紧凑二进制关系图分包（codec v2，合计约 7.46MB，按需拉取分片并做 SHA-256 校验；主法条精确连接 22,179/24,503 模型（90.5%）；supporting 映射语料边 6,520 条、外部提示边 1,109 条、多角色合并保留 27 边；法条引用精确到条号共 1,894 边，其中跨法律引用 435 边（含官方简称裸法名引用补充）、同文件跨条引用 328 边）；
  - `search-sqlite/`：可选 `sqlite-fts5` 引擎资源（`sqlite3.wasm` 约 0.87MB 与两个 FTS5 `contentless` 索引库 `.sqlite.gz` 分别约 10.86MB / 11.05MB，默认不自动下载，经 CLI/网页一键安装）。
- **独立验收目录 `qa-data/`**（gitignore）：只存放 `manifest.json`、`catalog.json`、`verification-vectors.json` 与 `precompute-*.json`，仅供 CI/验收脚本与开发者显式 `precompute` 调试使用。`dist-web/`、小首包与全量离线包均反向断言**不包含任何 `qa-data` 或胖清单文件**。
- **参数与模型说明展示口径**：参数 `name` 保持 `p0`/`p1` 位置名；上游说明作为模型级原文在参数表单上方、`ModelSpec` 与 `legal_get_model_spec` 完整返回，旧逐参数位置硬贴字段已从桥接、类型、网页、MCP 描述与文档中移除。
- **引文标记诚实**：上游模型自带 `quote` 逐字（去空白）命中锁定语料的标 `quoteVerbatim: true` 并记录来源文件与 SHA-256；非逐字 `quote` 标 `quoteVerbatim: false` 仅作摘要参考。给用户展示的法条原文与引文核验统一走锁定全语料核验器。

## 3. 论据自证内核与接入端

- **纯函数自证内核 `lib/selfcheck/`**：输入 `{ conclusion, claims, logic, quotes, caseMaterials }`。模型真值与消元重算调注入的 `ModelBridge.run`，连接公式交注入的 `LogicEvalFn`（Lean `evalLogic` 编译代码）求值，TS 不自行计算逻辑真值，也不做关键词句子匹配。
- **四项硬指标（只有 `pass` / `rejected` 两态）**：① 原版模型实算值与声称预期一致；② Lean 公式代入结果等于 `conclusion` 且非 `undetermined`；③ 引文逐字命中锁定语料且法名/条号/版次一致；④ 非 `undetermined`/`null` 参数的证据摘录在卷宗原文去空白逐字存在（≥6 字）且数值出现在摘录数字中。任一不过即 `rejected`，附中文 `reason` 与可执行 `help`。
- **通过后自动消元**：逐个把可标未知的参数改为未知（`tri`→`undetermined`，`option-int`/`option`→`null`）重跑模型与公式，产出 `keyFacts.irrelevant`（无需核对）与 `keyFacts.critical`（关键前提，附原话与出处）。
- **报告与复现字段**：机器可读 JSON 报告 + 同对象生成的编译器风纯文本 `textDiagnostic`；含只读 `reproducibility`（上游 commit、语料内容哈希、模型实算输出）与 `reportHash`（纯 TS 同步 SHA-256，载荷不含 `textDiagnostic` 与 `reportHash` 自身）。
- **Agent 接口**：MCP 共 6 个只读工具（原 4 个 `legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck` 不变，新增 `legal_search` 全文检索与 `legal_check_gaps` 关系图查漏，详见 [`search-and-graph.md`](search-and-graph.md)）；`selfcheck` 的 `rejected` 与 `legal_check_gaps` 的 `strictOk=false` 作为正常结果返回（不标 `isError`）；`legal_check_gaps` 默认 `strict=false` 时 `strictOk=null` 仅提示，`strict=true` 只把已映射锁定语料且未覆盖的作者显式 `supporting` 计入 `strictGapCount`，不证明法律要件无遗漏；CLI `selfcheck`（别名 `verify`）退出码为 `0`（pass）/`1`（rejected）/`2`（请求格式或运行错误），支持 `--stdin`/`--compact`/`--text`；Skill `skills/legal-verifier/SKILL.md` 写明「自证 → 按 help 修正重试 → 如实说明关键前提」闭环与常见打回速查。核验器自身不做自动重试、不调用外部大模型 API。

## 4. 网页、本地二进制与服务形态

- **网页四个画面**（纯静态 Vite 构建，浏览器本地 WASM 计算，无后端依赖）：
  1. `Agent 自证演示`（默认首页）：产品定位与本地安装/接入命令卡片、两个由真实 WASM 实跑生成并校验的演示故事、手动 JSON 论据包自证；
  2. `草案对撞`：草案 IR 映射上游模型找冲突反例（支持 Z3 单线程 WASM 在 Worker 中帮出题）与同页报告导出；
  3. `法条与模型库`：顶部新增全文检索卡片（默认 `scan`、网页一键安装 SQLite FTS5、旧资源自动回退）与关联查漏卡片，下方保留全库检索、锁定语料原文、中文友好参数控件（覆盖全部 `ParamKind`，含 `fn-expr` 公式预设与内联校验提示）、模型说明原文与审阅报告卡（复制 Markdown / 打印）、单句法条核对；
  4. `逻辑搭建`：可视化 DAG 组合搭建器（模型/常量/且/或/非/蕴含节点，防环与端口约束），所有逻辑角标与总结论只调 Lean `evalLogic`，支持画布 JSON 导入导出与 Markdown 组合审阅单，不冒充论据包自证 `pass`。
- **Node SEA 单文件可执行程序**：`scripts/build-exe.mjs` 用 esbuild 打单 bundle（约 4.35MB）并经 Node SEA + `postject` 生成单二进制（macOS arm64 实测约 120.6MB，内嵌全部 84 个分包 glue 工厂与 `SKILL.md`），在无系统 Node 的干净 `PATH` 下可运行 CLI、stdio MCP、`install`/`uninstall`、`serve` 与 `remote`。早期对比 PoC 中 Bun `--compile` 也可跑通，Node SEA 因体积更小约 19MB 且复用 Node 运行时入选；选型实测数据见 [`local-execution-and-cdn.md`](local-execution-and-cdn.md)。
- **两种资源包与双资源模式**：
  - 小首包（macOS arm64 实测 tar.gz 约 38.41MB，不含模型 WASM）：首次按需从静态资源站拉取分包，按 `resource-hashes.json` 做 SHA-256 校验后原子写入磁盘缓存，支持 `--offline` 缓存复跑；
  - 全量离线包（macOS arm64 实测 tar.gz 约 130.52MB，内置同级 `resources/` 运行时资源）：断网 `--offline` 可直接自证、引文核验和启动 `serve`，适合内网/离线环境。
- **`install` / `uninstall` / `serve`**：`install` 自动备份（`.sizhi-bak`）、合并 `mcpServers` 中的 `sizhi` 键并复制 Skill，卸载精准移除并保留用户其它条目；`serve` 强制绑定回环地址（`127.0.0.1`/`localhost`/`::1`），`/api/*` 与 `/mcp` 强制 token 鉴权（401），同时提供静态网页、HTTP JSON API 与 MCP Streamable HTTP 端点。
- **免装 exe CDN 模式**：`client/index.mjs`（或单文件二进制的 `sizhi remote`）支持在仅有 Node 的沙箱里直接连静态资源站 WASM，提供磁盘缓存模式与零落盘的纯内存模式（`data:` ESM URL 加载校验后的 glue）。公网使用前要求目标 Pages 已部署含 `model-data/models-index.json` 的新版运行时资源，否则客户端 fail-closed 报中文 404 提示。

## 5. 已执行的自动化验收与平台边界

- `npm run verify`：在本地全量构建资源下实测退出码 0，覆盖隐私工作区与全历史扫描、`tsc --noEmit`、`oxlint --deny-warnings`、全部单元测试（含双引擎检索、图编解码与查漏、新分包真实产物断言、6 个 MCP 工具与 serve 新端点断言、架构分层断言、运行时元数据检查、CDN 客户端测试与搭建器真实 WASM/Lean 求值测试）、引文哈希冒烟、原生 vs 现场 WASM 全量 196,024 组向量 100% 一致对拍、Lean 公式对拍、CLI 通过/打回示例与 Vite 静态构建检查。
- `npm run test:e2e`：Playwright 浏览器端到端 20/20 通过（无 skip，含新增全文检索、关联查漏、网页一键安装 SQLite FTS5 与旧资源回退 5 个用例），覆盖自证演示、中文表单与审阅卡、法条核对、逻辑搭建器防环与 Lean 真值、`serve` 本地服务等路径。
- `npm run verify:exe` / `npm run verify:cdn`：均实测通过（无 Node PATH 二进制自证与 MCP、`install`→MCP→`uninstall` 闭环、按需只下载实际用到的 WASM 分包、SHA-256 篡改拒绝、断网 `--offline` 复跑；CDN 磁盘缓存与纯内存模式全流程及零 `qa-data` 访问）。
- **平台验证边界与跨平台实机覆盖**：日常本地数字以 macOS arm64（Node 24）为主；GitHub Actions `CI` 工作流在 PR 与 `main` 上于 Linux（ubuntu-24.04 x64）从源码构建原生桥接与 WASM 并独立跑完整 `npm run verify` 与 Playwright e2e；`.github/workflows/build-exe.yml`（`workflow_dispatch` 手动触发）在 Linux x64 / Windows x64 / macOS arm64 三平台原生 runner 打包后、上传前各自运行 `npm run verify:exe`。`v0.4.1` 起另完成了三平台本地/虚拟机实机交叉复测（Windows 11 UTM `--disposable` 虚拟机、macOS arm64 本机、Ubuntu 24.04 ARM64 Linux 虚拟机），具体口径、Windows Session 0 GUI 限制与实测矩阵记录见 [`docs/testing.md`](testing.md)。

## 6. 证据等级定义（草案对撞）

- `已穷举全域（该输入域全部组合均已验证）`：仅当对撞输入模式为全组合穷举且未超出采样上限；这里的「全域」指当前映射后的输入参数组合域，不等于条文在现实世界的全部事实情形。
- `反例已确认（非全域无冲突证明）`：找到至少一组让草案与模型结论冲突的具体输入，并由原版模型真实执行确认。
- `本轮未发现冲突`：本轮测试范围内未发现冲突组合，不构成无冲突的数学证明。Z3/SMT 的 `unsat` 只作辅助搜索信息，绝不称为「Lean 内核证明」。

## 7. 诚实边界

- **法文 ↔ Lean 语义 gap 不自动消失**：本工具不证明上游 Lean 模型等价于中文法条的现实法律语义，不构成正式法律意见。审阅卡、模型说明原文与关键前提展示是为了帮助法学专家审阅这一映射，而不是替代专家判断。
- **卷宗原话核对 ≠ 事实证明**：第④关只确认摘录文字逐字出现在卷宗材料中、数值一致，机器不判断该段文字是否真正证明了该法律要件为真；`textDiagnostic` 与审阅报告均显式写明这一点。
- **模型输入边界与未知值**：`supported: true` 表示类型可桥接且全部规定 schema 样本与预计算组合在原生真跑通过，不保证任意极端构造输入下模型自身都不会 panic；`Prop` 输出中不可数学穷举或不可判定的子项按 K3 诚实返回 `undetermined`（而自证结论为 `undetermined` 一律不通过）。消元只处理可标未知的参数类型（`tri`、`Option` 系列），非 Option 的纯数值/bool 参数无未知表示、不参与改未知。
- **复现指纹不是法律正确性证明**：`reportHash` 只用于核对「同一上游版本、同一语料、同一输入实算出同一报告」，不含私钥签名，也不证明模型法律解释正确。
