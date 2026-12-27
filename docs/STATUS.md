# 当前状态与验收分层

本文件按「真实执行到哪一层」如实记录，不把编译通过或样本测试表述为全域保证。项目名 **sizhi（司直）**，许可证 MITNC-1.1（`Copyright (c) 2026 King-ty`）。v0.2.0 形态为「Agent 论据自证 + 草案对撞 + 全库模型目录/法条核对」。

## v0.2.0 已落地的架构与本地真跑结果

- **上游锁定与全库扫描**：submodule 固定 `config/upstream.json` 的 commit（`c1f95ab…`）。桥接扫描 `CnLaw`（含子目录）与 `CnLawNational` 共 3,647 个模块，全部编译出 `.olean`/`.c`（0 失败；`CnLawNormVerify` 下含顶层 `main` 的审查脚本目录不导入提取进程，但被引用的 `.c` 仍按闭包链接）。全库共提取到 **24,503** 个公开 `LegalModel` 常量，按类型递归规则初判可转换 9,525 个。
- **v0.4.0 全库 100% 可算桥接扩展（完整映射手册见 [`bridge-mapping.md`](bridge-mapping.md)）**：在 v0.3.0 基础上补齐证明/依赖字段（`PLift` 包装与显式实例 `checkPropWith`、顶层依赖分支打包 `packedDepD` 复用 `adt` schema、含证明字段结构体的 `sampleDomain`/`sampleFields` 合法样本池）、`Subtype` 提取期 `evalDecideBool` 合法子集筛选（`values`/`allowedNumbers`）、`autoParam` 剥离、`Fin` 动态上界、无限定义域函数公式 DSL（`fn-expr`，纯 Lean `evalDsl`/`parseFnExprDsl` 严格校验并构造真实闭包）、返回值字段级函数参数外提与 `Prop` 输出编译为纯 `FactStatus` 模板（`match`/消除子分支编译为 `Bool`、不可数学穷举子项用 K3 诚实处理，输出 `established`/`negated`/`undetermined`）。全库扫描 24,503 个 `LegalModel` 常量：静态 `typeSupported` 为 **24,503/24,503**，wrapper 首轮编译失败批 **0**、隔离剔除 **0**；8 组 schema 样本共 196,024 条向量连同预计算组合共 **709,411** 个任务在原生 `bridge_native` 上真跑全部 `ok:true`（样本/预计算排除 **0**），`manifest`/`catalog` 可算模型 **24,503/24,503（100%）**、`supported:false` 为 **0**，覆盖 **444** 个法律 ID。WASM 侧已编成 84 个懒加载分包（全部 ≤15MB，最大 7.21MB）并接入全部 24,503 个可算模型；`npm run verify` 退出码 0（全量 196,024 组 schema 向量现场原生 vs 现场 WASM 100% 一致、0 调用错误，预计算抽查 38,629 条一致，Lean 公式对拍 47 组一致，40 个单测全过，隐私全历史/tsc/oxlint/CLI/Vite 构建均过）；`npm run test:e2e` 10/10 全过（含新增 `fn-expr` 公式 WASM 试算与 Subtype/Prop/Candidate/fn-expr 四类自证闭环）。
- **v0.3.0 历史记录（已被 v0.4.0 取代）**：类型映射支持无参枚举、`adt`、`Fin`、`Sum`、`Subtype`（当时仅运行时判定）、`optParam`、`fun-table` 与顶层函数外提。全库 24,503 个中类型支持 24,002 个，wrapper 隔离剔除 1 个；生成样本连同预计算组合共 690,602 个任务在 `bridge_native` 真跑全部 `ok:true` 的可算模型为 23,984 个（97.9%，覆盖 439 个法律 ID），其余 519 个标 `supported: false`（v0.3.0 数据仅作演进历史留存）。更早 v0.2.0 构建为 4,965 个可算模型、覆盖 358 个法律 ID。
- **运行目录与开发验收数据分离**：`public/model-data/models-index.json` 为轻量检索索引（约 6.52MB，≤8MB 上限门禁，含 `id`/`lawId`/`lawTitle`/`article`/`paragraph`/`edition`/`supported`/`paramCount`/`specPackIndex`/`quoteVerbatim`），参数与模型说明按需从 123 个 `spec-packs/spec-pack-*.json` 懒加载（含完整 `params`/`result` 与模型说明原文 `conclusion`/`scopeNote`/`externalFacts`/`externalFactsArr`/`assumptions` 数组）。全量 `manifest.json`、`catalog.json`、`verification-vectors.json` 与 444 个 `precompute-*.json` 统一输出到独立 `qa-data/` 目录（gitignore，仅供开发者显式 `precompute` 调试与 CI/验收脚本读取），`dist-web` 与用户运行包不含任何 `qa-data` 文件。参数 `name` 为 `p0/p1` 位置名，逐参数提示不硬拆句子，模型说明以四段上游原文在表单上方完整呈现。
- **引文标记与锁定原文分离**：模型自带 `quote` 逐字命中语料的标 `quoteVerbatim: true`（记录 `quoteSourceFile` 与 `quoteFileSha256`，`smoke-bridge.mjs` 对每一条 `true` 做 SHA-256 与内容 fail-closed 复核）；非逐字 `quote` 标 `quoteVerbatim: false` 且只作摘要展示。全语料注册表覆盖 **428 个法律/规范实体、21,082 个 `.md` 文件**（`corpus-registry.json` + 428 个分包），构建期核对上游 `files_sha256`/`manifest` 哈希 fail-closed，合计约 101MB 数据目录。
- **Lean 原生与 WASM 执行底座**：`BridgeMeta.lean` 递归生成参数解析与结果序列化 wrapper（每 ≤50 个模型拆成独立小 wrapper 文件 `Batch_<shard>_w<i>.lean`，每个 wrapper 只 import 自身模型所在的上游模块，避免分片级闭包互相拖入；根模块用平衡数组字面量 + 纯 prelude 二分查找分发，避免 `Std.HashMap` 运行时初始化依赖）。`BridgeRuntime.lean` 含纯 prelude 三值逻辑 AST 求值器 `evalLogic`（K3 `and/or/not`、K3 语义 `implies`、三值序 `cmp`、论据字段 `extract` 提取）与模型调用统一 JSON 外壳。每个 WASM 分包与原生可执行均导出/支持公式求值入口。
- **WASM 分包懒加载**：`build:wasm` 复用 `.cache/wasm-build/lib` 的 `libleanrt_wasm.a` 与一次性带 `-DLEAN_EMSCRIPTEN` 编译缓存的 `libinit_wasm_leanems.a`（stamp 命中后不重编 runtime/Init）；所有模型/桥接/工具链 `.c` 统一带 `-DLEAN_EMSCRIPTEN` 交 `emcc`（该宏决定 `LEAN_SCALAR_PTR_LITERAL` 在 32 位指针数组中占两个 `uint32` 槽位，漏传会让标量字段超过 4 个的结构体字面量截断，曾导致 116 组结构体结果对拍不一致，修复后由对拍门禁把关）；分包按小 wrapper 粒度分组，产出多个懒加载分包（首包 `bridge_models.wasm`，其余 `bridge_models_pN.wasm`）并写 `wasm-packs.json`（含 `modelToPack` 索引），单包实测 >15MB 自动细分。链接阶段对 `Lean.Meta`/`Parser` 中跨模块内联出的纯特化 `_spec` 叶子函数（仅引用 `lean_*` 运行时 API、无静态数据依赖）按 `.c` 函数体闭包抽取成弱符号 `extractedSpecs.o` 补齐，elaborator 初始化器用弱桩隔离，构建末尾对每包真实样本与公式做冒烟自检（fail-closed）。CI 首轮自行在 Linux 构建原生桥接和 WASM 分包并做跨平台/现场原生与现场 WASM 对拍（不依赖尚未发布的 Release WASM 版本一致）。
- **论据自证内核 `lib/selfcheck/`（纯函数层）**：
  - 输入 `{ conclusion, claims, logic, quotes, caseMaterials }`；模型真值与消元重算调 `ModelBridge.run`（WASM 或原生），连接公式只交给注入的 `LogicEvalFn`（Lean `evalLogic` 编译代码）计算，TS 不自行算公式真值。
  - 只有 `pass` / `rejected` 两态；四类硬指标（`model-truth`、`logic-entailment`、`quote-verbatim`、`evidence-anchor`）任一不过给中文 `reason` 与 `help`，`undetermined` 结论永不通过。已移除旧 `verifyClaim`/`verifyAgentAnswer`/`presets`/`quick` 与关键词核验逻辑，MCP 移除 `legal_verify_answer_text`。
  - 通过后逐个把可未知参数改为未知（`tri`→`undetermined`、`option-int`/`option`→`null`）重跑模型与公式，产出 `keyFacts.irrelevant`（无需核对）与 `keyFacts.critical`（关键前提，附原话 `excerpt` 与 `materialId`）。
  - `textDiagnostic` 由 `formatDiagnosticText(report)` 纯函数从同一 `report` 生成（单测断言逐字相等及所有 `reason`/`help`/原话均出现在文本中）。
- **接入端**：MCP 只有 4 个只读工具（`legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck`）；CLI `selfcheck`（别名 `verify`）支持 `--stdin`、`--compact`、`--text`（输出纯文本诊断）与退出码 `0/1/2`；Skill `skills/legal-verifier/SKILL.md` 教「自证→按 help 改→复检→说明关键前提」闭环。
- **网页 3 个画面**：默认首页「Agent 自证演示」（2 个由 `gen-demo-stories.mjs` 实跑生成并验证的故事脚本、5 步状态机与一键播放、手动 JSON 自证通过/打回）；「草案对撞」（原工作台含 Z3 帮出题，报告导出内嵌同页）；「法条与模型库」（全库目录搜索、锁定真实原文、手动 WASM 试算、单句全语料核对）。

## 证据等级定义（草案对撞）

- `已穷举全域（该输入域全部组合均已验证）`：仅当对撞输入模式为全组合穷举且未超出采样上限；这里的「全域」指当前映射后的输入参数组合域，不等于条文在现实世界的全部事实情形。
- `反例已确认（非全域无冲突证明）`：找到了至少一组让草案与模型结论冲突的具体输入并由真实模型执行确认。
- `本轮未发现冲突`：本轮测试范围内未发现冲突组合，不构成无冲突数学证明。

## 诚实边界

- 参数改未知重算与公式代入虽由 Lean 实算，但「参数与卷宗事实的语义对应」机器只核「摘录逐字在卷宗且数值一致」，不替代人核对语义证明力；`keyFacts.critical` 必须如实告知用户。
- `supported` 模型只保证其参数/结果类型可转换且所列 schema 测试向量通过原生与 WASM 对拍，不保证任意极端构造输入下都没有模型自身的运行时 panic（合法类型输入超出模型预期边界的行为由模型代码决定）。消元只处理可标未知的参数类型（`tri`、`Option` 系列），非 Option 的纯数值/bool 参数无未知表示不参与改未知。
- 本工具不证明上游 Lean 模型等于中文法条现实语义，不构成正式法律意见；验证器不自动重试、不调用外部大模型 API。

---

## 本轮产品形态与技术架构升级实测记录（分支 feat/product-architecture-upgrade，本地已验，尚未发布）

> 诚实口径：以下数据均来自本机（macOS arm64，Node 24）现场真跑命令与自动化脚本结果；Windows / Linux 二进制只配置了 CI 构建矩阵，未在本机实机运行验证；本分支代码与产物尚未 push、未合并 PR、未发 Release、未改 `config/artifacts.json`、未触发 Pages 部署。

- **分层与数据瘦身**：`lib/` 零 `node:*`/DOM/`adapters/` 反向依赖（`architecture.test.mjs` 常驻断言）；共享 `WasmModelBridge` + `ResourceSource` + `IndexModelBridge` 供网页、CLI、MCP、`serve` 与打包二进制共用（LRU 统一 8）。`public/model-data/models-index.json` 实测 **6.52MB**（24,503 条，≤8MB 硬门禁），`spec-packs` **123 个**（含完整 `params`/`result` 与 `conclusion`/`scopeNote`/`externalFacts`/`externalFactsArr`/`assumptions`，非空 `externalFactsArr` 12,390 个、非空 `assumptions` 1,323 个），`public/model-data` 已无任何胖清单/预计算/向量文件；`qa-data/` 独立存放 `manifest.json`、`catalog.json`、`verification-vectors.json` 与 444 个 `precompute-*.json`。`IndexModelBridge` 网络请求记录单测断言 `listModels` 只读索引、`getModelSpec` 只按需读对应分包；`npm run build` 静态产物 `dist-web` 经反向断言不含任何 `qa-data` 或胖清单。
- **参数说明与报告**：参数名保持 `p0`…`pN`，旧逐参数位置硬贴字段已从桥接、类型、网页、MCP 描述、Skill 与相关文档彻底删除；网页表单上方完整展示四段上游说明原文；审阅报告卡支持区分逐字原文、复制 Markdown 与打印样式。自证报告新增 `reproducibility` 与 `reportHash`（纯 TS 同步 SHA-256，单测与 `node:crypto` 对拍一致、同输入两次哈希一致），未加 `evidenceType`/`executionStatus`；第④关补「原话核对不等于事实证明」说明。
- **可视化逻辑搭建器**：「逻辑搭建」页签上线（纯函数图模块 + SVG 连线卡片，无重型图库依赖），支持模型/常量/且/或/非/蕴含节点、DAG 防环与端口元数约束、虚构预置组合、画布 JSON 导入导出与 Markdown 组合审阅单；所有模型值来自 WASM 原版模型，所有角标与根结论来自 Lean `evalLogic`。新增图单测（含真实 WASM + Lean 求值翻转验证）与浏览器 e2e 通过。
- **单文件可执行与双资源模式（实测数字）**：esbuild bundle **4.35MB**；限时 PoC 实测 Bun `--compile`（139.55MB）与 Node SEA（**120.60MB**）均在 `PATH=/usr/bin:/bin` 无 Node 干净环境下通过 `--version`、`selfcheck`（pass 退出码 0、reject 退出码 1）与官方 MCP stdio Client 握手/4 工具/WASM 真算；正式选 **Node SEA 单文件**（体积更小约 19MB，原生 Node 运行时），未触发便携包兜底。小首包 tar.gz **38.41MB**（不含 WASM/资源），全量离线包 tar.gz **130.52MB**（内置 `resources/` 运行时资源）。`npm run verify:exe` 实测通过：在线按需只拉取并缓存 **2/84** 个 `.wasm` 分包且带 SHA-256 校验、篡改字节被 fail-closed 拒绝、关掉 HTTP 源后 `--offline` 复跑 pass、离线 stdio MCP 握手 4 工具自证 pass、真实二进制 `install`→按配置拉起 MCP 真算→`uninstall` 还原保留他人条目、全量离线包断网 `--offline` 自证与引文核验通过及 `serve` 鉴权正常。详细记录见 [`local-execution-and-cdn.md`](local-execution-and-cdn.md)。
- **`install` / `serve` / CDN 模式**：`install`/`uninstall` 备份、合并幂等、非法 JSON 拒绝写入、保留他人条目卸载单测与真实二进制测试全过；`serve` 单测（401 鉴权、HTTP `run`/`selfcheck` 与本地 CLI `deepEqual`、官方 MCP Streamable HTTP Client 握手且 `rejected` 非 `isError`）与 `serve` Playwright e2e（页面中文试算与自证通过/打回）全过。`npm run verify:cdn`（并纳入 `verify` 单测）在无任何本地资源文件的干净目录下实测磁盘缓存、纯内存（0 文件落盘）与远程 CLI 子进程三种入口的检索/spec/run/selfcheck pass 与 rejected/`verifyQuote` 正反核验全部通过，分包缓存复用零重复下载，全程零 `qa-data` 访问。
