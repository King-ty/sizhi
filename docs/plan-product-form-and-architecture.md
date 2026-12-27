# 司直产品形态与技术架构升级：实施计划与 Checklist（拍板定稿，待开 Goal）

> 状态：**全部关键方案与竞品借鉴项已由用户逐项拍板（见第 0 节），尚未开始实施**。本文是开 Goal 的直接依据，包含已对齐的产品定位、技术分层设计、分阶段实施步骤、风险与回退方案、可机器验证的完成判据和逐项 Checklist。
> 前提基线：本仓库本地工作区已完成「上游 24,503 个 `LegalModel` 100% 接入（100% `supported:true`、隔离剔除 0、样本排除 0、196,024 组向量原生/WASM 100% 对拍一致、`npm run verify` 与 `npm run test:e2e` 全绿）」，以及 `docs/bridge-mapping.md`、`docs/competitive-analysis.md`（含第 9 节竞品可借鉴储备清单 B1–B9）。上述改动当前**尚未 commit、未对外发布**；按第 0 节 Git 方案作为新分支第 1 个基线 commit 保存。

---

## 0. 开 Goal 前用户拍板定稿（最终结论，优先级高于下文任何旧表述）

1. **Goal 范围（Q1）**：完整本地闭环——分层与数据剥离 + 人类中文表单/审阅报告 + 可视化逻辑搭建器 + 本地可执行 + `sizhi install` 自动配 MCP/Skill + `sizhi serve` 本地服务 + Agent 免装 exe 用公网 WASM。桌面图形安装器只给打包配置/脚本，不作为本地硬验收。全部本地 `verify`/`e2e` 通过后按第 5 点 PR 流程交付（只开 PR、不自动合并、不发版）。
2. **参数说明元数据（Q2，全自动、零人工标签表、不拆句不做匹配）**：
   - 参数名保持 `p0/p1` 不变。
   - **彻底删除 `factHint`**（原按 `extArr.size == topJsonDs.length` 位置硬贴的逻辑）：从 `bridge/lean/BridgeMeta.lean`、`lib/bridge/types.ts`、`web/components/ModelCorpusPage.tsx`、`cli/mcp-server.mjs`（`legal_get_model_spec` 描述）、`skills/legal-verifier/SKILL.md`、`docs/bridge-mapping.md`、`docs/STATUS.md`、`docs/competitive-analysis.md`（提及处）全部移除；`SKILL.md` 改为指导 Agent 结合 `externalFacts`/`assumptions` 完整原文、参数类型/单位与结构体字段名理解参数。
   - **补提取模型级完整说明数组**：`metaJsonOfModel` 与 `extractOneModel` 输出模型 JSON 补上 `assumptions`（字符串数组）和 `externalFactsArr`（字符串数组），保留 `externalFacts` 拼接字符串兼容；`lib/bridge/types.ts` 同步类型；确保 `spec-packs` 含 `conclusion`、`scopeNote`、`externalFacts`、`externalFactsArr`、`assumptions` 完整原文，`cli`/Web `getModelSpec` 与 MCP `legal_get_model_spec` 全部返回。
   - **网页表单上方完整展示上游四段原文**：结论口径 `conclusion`、需外部认定的事实 `externalFactsArr`（逐条列表）、建模约定 `assumptions`（逐条列表，空则不显示该项）、适用范围 `scopeNote`。此改动只动元数据 JSON，不改 `p0` 参数名与 wrapper `run_i` 计算逻辑；改后重跑 `npm run build:models` 并用 `build:wasm` 确认 WASM 与 24,503 `supported` 不回退。
3. **人类界面范围（Q3）**：**方案 A（中文表单 + 审阅报告）+ 可视化逻辑搭建器**（见 2.4 节具体设计与验收约束，复用方案 A 参数控件与纯 Lean `evalLogic`，不引重型图形库）。
4. **本地打包兜底（Q4）**：首选单文件 exe（限时 PoC 对比 Bun `--compile` 与 Node SEA，以干净无 Node 环境 WASM 真跑模型与 stdio MCP 握手通过为准）；若两者都不行，退到**内置 Node 运行时的便携包 + 一键安装脚本**（用户同样免装 Node，`sizhi install` 自动配 MCP/Skill，安装体验不变），npm 全局安装作为辅助渠道写入文档。便携包满足与单文件相同的干净环境功能验收。
5. **Git、PR 与脱敏（Q5，已获明确授权的范围）**：
   - 从当前 `main` 切新分支 `feat/product-architecture-upgrade`。第 1 个 commit 存当前已验证全绿的 100% 接入基线（含三份 docs），后续本轮实现分阶段 commit。用户已授权在本分支 `git commit`（一律显式 `git add -- <路径>`，严禁 `git add -A`/`git add .`）。
   - 本地全部验收门禁达标后，用户已授权 `git push -u origin feat/product-architecture-upgrade` 到公开仓 `https://github.com/King-ty/sizhi` 并用 `gh pr create` 向 `main` 创建 **1 个 PR**。**PR 只开不合**（不 merge 进 `main`）。
   - **脱敏硬要求**：commit、代码、文档与 PR 标题/正文严禁包含本机用户目录绝对路径、局域网/内网 IP、任何令牌或私钥；演示案情全部虚构；push 与开 PR 前必须通过 `npm run privacy:check` 与工作区敏感信息复查；大 JSON、`.wasm`、二进制、`.cache`、submodule 变更一律不进 commit。
   - **仍未授权、严禁擅自执行**：合并 PR、发布 Release、修改 `config/artifacts.json` 指向新版本、手动触发 `pages.yml` 部署 Pages。已核实 `pages.yml` 仅 `workflow_dispatch` 手动触发，仓库无 push 触发 Release 的工作流，推特性分支与开 PR 只跑 `ci.yml`。
6. **报告字段与竞品借鉴取舍（Q6 + 逐项竞品拍板汇总，B1–B9 全部有明确归属）**：
   - **不加 `factHint`（见第 2 条）、不加 B1 `evidenceType`、不加 B2 `executionStatus` 字段**：用户判定属过度防御；经核实请求/格式错误已走 CLI 退出码 `2` 与 MCP `isError: true`，司直四关也全是确定性检查无启发式混入。只补一句诚实文案：第④关 `help` 与审阅报告相关说明写明「卷宗原话核对仅确认该文字在卷宗中出现，不等于该事实已在法律上被证明为真」（保持原有 `reason`/`help` 包含断言与 `textDiagnostic === formatDiagnosticText(report)` 一致），`SKILL.md` 同步提醒不得宣称「系统已证明事实为真」。
   - **B3（法条原文 ↔ 参数要件 ↔ 试算结论对照审阅卡）**：已包含在方案 A 的审阅报告卡中（结合 Q2 完整四段原文展示）。
   - **B4（报告内容指纹与复现信息，无签名版）：纳入本期**。报告顶层新增只读字段 `reproducibility`（含 `upstreamCommit`、锁定语料内容哈希 `corpusContentHash`、模型实算输出 `modelOutputs`）与 `reportHash`（64 位小写十六进制 SHA-256），详见 2.5 节。
   - **B5（数值临界点暴力二分探测）：明确不做**。用户指出暴力探测粗糙、多档分段/非单调规则试出来的单点阈值可能是假象。现有 unknown 反事实消元（区分 `irrelevant`/`critical` 并附卷宗原话 `excerpt` 与 `materialId`）已足够指出关键事实供人类/Agent 自行核实取值；除非未来能做基于模型结构的符号化精确约束推导，否则不做阈值猜测。
   - **B6 后半（`SKILL.md`「常见打回原因 → 对应改法」速查表）：纳入本期**（纯文档改动，内容按引擎真实 `reason`/`help` 核对编写）。**B6 前半（MCP Resources `model://`/`corpus://`）：不做**，保持 4 个 MCP 工具不变。
   - **B7（草案冲突位阶/优先级结构化）、B8（接 Catala 外部后端）、B9（数字签名/审计账本）：本期不做**（B7 非本轮主线且上游无现成位阶元数据；B8/B9 属条件触发型，等真实外部需求另立任务）。

---

## 1. 已对齐的产品定位与形态（方案共识摘要）

### 1.1 产品定位（一句话）
**司直是法律规则的确定性执行与验真工作台**：
- 主要形态：**给 AI 法律回答「验真」的规则核验器**（Agent 提交论据包 → 原版 Lean 模型真算 + 纯 Lean 公式求值 + 锁定法条原文逐字核验 + 卷宗证据核对 → `pass` / `rejected` 与关键前提消元）；
- 并列的人类形态：**给专业法律人直接使用的规则计算与论证审阅工具**（绕过 Agent，法律人自己在网页上按中文表单填事实参数、阅读上游完整原文说明、试算模型、核对法条原文与结论、用可视化逻辑搭建器组合多条规则、导出审阅报告，本地内网也能用）。

### 1.2 一个内核、多种交付形态（统一用 WASM 作为跨端执行内核）
- **唯一模型运行时**：所有面向用户的形态（公网网页、本地可执行 CLI/MCP、本地 `serve`、Agent 沙箱直接拉公网 WASM）**全部运行同一套 `.wasm` 模型分包**（导出的 `bridge_call_c` 与 `logic_eval_c`），不再向用户分发原生 `bridge_native`。原生 `bridge_native` 只保留在 CI/开发验收中做基准对拍。
- **五种使用入口（对应不同用户场景）**：
  1. **公网静态演示站（GitHub Pages）**：给法律人看的故事演示、中文表单手动试算、粘贴 Agent 论据包手动自证、下载安装包与复制 MCP 配置；模型与公式在**访问者自己的浏览器**里用 WASM 真算，无需后端服务器。
  2. **本地可执行程序 `sizhi`（Windows 为 `sizhi.exe`）**：
     - `sizhi mcp`：stdio MCP（本地 Agent 主力接入方式，4 个只读工具保持不变）；
     - `sizhi <子命令>`：CLI（CI/脚本调用，退出码 `0/1/2` 不变）；
     - `sizhi serve`：本地 HTTP 服务（默认只绑 `localhost`/回环地址），**同时**伺服同一份 Web UI 供人浏览，并暴露本地 HTTP JSON API（以及用官方 MCP SDK 实现的 Streamable HTTP MCP 端点）供 Agent 调用——让「人看网页」和「Agent 走本地 HTTP 调用」合一且数据不出本机。
  3. **官方安装体验（不做「让用户手动解压 zip」的野路子）**：
     - 软件安装：`install.sh` / `install.ps1` 一键脚本（安装二进制与基础资源到标准目录并配 PATH）、npm 全局包安装、以及 OS 桌面安装器（macOS `.pkg` / `.dmg`、Windows `.exe` 安装向导——作为发行渠道分层提供）；
     - Agent 插件安装：**`sizhi install`** 自动检测并写入本机 Agent 的 MCP 配置（绝对路径 command + `["mcp"]`）和 Skill 文件（写前备份、合并而非覆盖用户其他配置、可重复执行幂等），配套 `sizhi uninstall` 干净卸载还原。
  4. **资源两种获取模式（小首包按需缓存 + 全量离线）**：
     - **小首包 + 按需拉取缓存**：首包小（可执行程序 + 精简模型搜索索引 + 全部 14MB 法条原文分包 + 参数分包或按需拉参数分包），首次调用某模型时自动从公网静态资源地址下载对应 `.wasm` 分包到本地缓存目录并做 SHA-256 校验，后续离线缓存命中；支持 `--offline` 强制只用本地缓存。
     - **全量离线包**：预置全部 84 个 `.wasm` 分包与全部参数分包，供律所/司法内网隔离环境一次导入、全程零联网。
  5. **Agent 不装 exe、直接用公网静态站 WASM（CDN 模式）**：提供轻量客户端入口与 `SKILL.md` 说明，让有执行沙箱的 Agent（或脚本）直接从公网静态站 URL 拉取 `.wasm`、索引、参数分包与法条分包，在 **Agent 自己的沙箱/本机环境**里实例化执行并缓存——公网静态站只出静态文件，无服务器也能支撑。

---

## 2. 技术架构与分层设计（必须遵守的依赖规则）

### 2.1 五层结构与依赖方向（只允许上层依赖下层，禁止反向）

| 层 | 名称与职责 | 允许出现的代码/依赖 | 严禁事项 |
| --- | --- | --- | --- |
| **L4 宿主接口层** | 三种互不知晓对方存在的接入外壳：① Web（React 页面与组件）；② CLI（参数解析、退出码、stdout 文本/JSON）；③ MCP（stdio 与可选 Streamable HTTP 传输、zod schema 校验） | `web/`（前端宿主）、`cli/`（Node 宿主）、React、MCP SDK、`zod` | 在宿主里重复实现核验规则、真值计算或 JSON 编解码业务逻辑 |
| **L3 用例编排层** | `lib/app/`（新增）：把 `listModels/getModelSpec/run/verifyQuote/selfcheck` 的查询与调用编排收敛成共享用例函数；现有 `lib/selfcheck/`、`lib/collide/`、`lib/verify/` 的核验流程 | 纯 TS 编排，只调 L2 端口与 L2 纯函数 | `import 'node:*'`、直接 `fetch`、访问浏览器全局对象、import `web/` |
| **L2 核心端口与纯函数层** | `lib/bridge/types.ts` 扩展端口：`ModelBridge`、`LogicEvalFn`、新增 **`ResourceSource`**（统一资源字节/JSON 读取接口）；纯函数工具（`canonicalKey`、数字解析、摘录比对、诊断格式化、`models-index` 解析与过滤、schema 样本校验逻辑纯部分） | 纯 TypeScript、类型定义、纯函数 | `node:fs`/`node:crypto`/`node:path`、浏览器 `window`/`document`；哈希若需异步或 `crypto.subtle`，通过参数注入 |
| **L1 基础设施适配层** | `adapters/`（新增目录，跨宿主共享）：① `ResourceSource` 三种实现（`LocalFsSource`（Node 本地磁盘）、`CachedHttpSource`（HTTP 拉取 + 本地磁盘缓存 + SHA-256 校验）、`BrowserFetchSource`（浏览器 fetch））；② 统一 **`WasmModelBridge` / `WasmLogicEval` 实现**（根据 `ResourceSource` 取分包数据实例化 WASM、LRU 缓存、调 `bridge_call_c` / `logic_eval_c`）；③ 统一语料 `corpusResolver`（基于 `ResourceSource` 读注册表与分包） | 允许碰 I/O；Node 专属部分放 `adapters/node-*`，浏览器专属放 `adapters/web-*`，共享纯适配逻辑放通用文件 | 在共享 WASM Bridge 里写死某宿主的 `fetch` 或 `fs`；为每个宿主各写一份模型加载循环 |
| **L0 原生计算底座** | 构建期与编译产物：`bridge/lean/BridgeRuntime.lean`（`parse*`/`ser*`/`evalLogic`/`evalDsl`/`checkPropWith`）、`bridge/lean/BridgeMeta.lean`（提取与 wrapper 生成，仅构建期）、各 WASM 分包（包 0 常驻供公式求值） | Lean 4 编译产物与 `bridge/lean/` 源码 | 把 CI 测试向量、全量预计算表或原生 `bridge_native` 混入用户运行时底座 |

### 2.2 关键实现机制约定

1. **统一 `ResourceSource` 接口（支撑 CDN 模式的核心抽象）**：
   ```ts
   export interface ResourceSource {
     readonly name: string;
     readJson(relPath: string): Promise<unknown>;
     readBytes(relPath: string): Promise<Uint8Array>;
   }
   ```
   - `relPath` 相对资源根目录（如 `model-data/models-index.json`、`model-data/spec-packs/spec-pack-0.json`、`model-data/corpus-packs/...`、`wasm/bridge_models_p12.wasm` 等；构建产物可保持现有目录结构以减少引用改名成本）。
   - `CachedHttpSource` 缓存策略：按 `upstreamCommit` + 资源相对路径 + 预期大小/SHA-256（写入索引元数据 `sha256` 映射）做本地磁盘缓存键；首次拉取写临时文件后原子改名防半文件缓存；`--offline` 时只允许读缓存，缓存未命中返回明确错误与「联网拉取或导入全量离线包」的中文提示。
2. **WASM 加载摆脱运行时动态 `import()` 外部 `.mjs` 的文件路径依赖**：
   - 目标：`WasmModelBridge` 通过 `ResourceSource` 拿到 `.wasm` 字节与对应 Emscripten glue 代码，实例化时给工厂传 `{ wasmBinary: bytes, locateFile }`（Emscripten 支持显式 `wasmBinary`）。
   - 打包兼容性细节：当前各分包 `.mjs` 是 Emscripten `MODULARIZE` 工厂模块。若 esbuild 静态打包全部 84 个 `.mjs` 会让 JS bundle 膨胀（84 × ~68KB ≈ 5.5MB，其实可接受，也可只内嵌 glue 文本由 `new Function`/`data:` URL 加载——但优先避免 `eval` 类动态执行以保持安全）。**推荐做法**：在 esbuild 打包入口时把各分包工厂 `import` 映射写成静态 registry（`{ 0: () => import('.../bridge_models.mjs'), ... }` 由 esbuild 代码分割或单 bundle 内联，工厂产出的实例按 `packIndex` 缓存），而 `.wasm` 字节一律由 `ResourceSource`（本地或 HTTP 缓存）提供并传 `wasmBinary` 给工厂。这样无论本地文件、单 exe 还是 HTTP 拉取，glue 与 `.wasm` 加载方式都统一可靠，且运行时不需要动态 `import()` 网络 URL（Node 原生不支持 HTTPS ESM `import`）。
   - 若 PoC 发现 esbuild 内联 84 个 glue 导致 bundle 过大或构建慢，回退方案为：glue `.mjs` 也随 `ResourceSource` 下载缓存为本地临时 `.mjs` 文件后从缓存绝对路径 `import()`（仅 `CachedHttpSource`/`LocalFsSource` 用，浏览器端照常 URL `import()`）。PoC 用数据说话后选定一种写进 `AGENTS.md`。
3. **数据产物目录与分发分层（把测试数据彻底剥离运行时）**：
   - 构建输出分为两套目录（`scripts/build-model-data.mjs` 同时产出，`scripts/fetch-artifacts.mjs` 按参数拉取）：
     - **运行时资源**（进入 Pages 与用户包）：`model-data/models-index.json`（精简搜索索引）、`model-data/spec-packs/*.json`（完整 `params`/`result`）、`model-data/corpus-registry.json`、`model-data/corpus-packs/*.json`、`model-data/demo-vectors.json`（小体积演示抽样向量，供网页对拍演示使用）以及 `wasm/*`。
     - **开发者/CI 验收资源**（不进 Pages `dist-web` 与用户安装包）：`manifest.json`、`catalog.json`、`verification-vectors.json`、`precompute-*.json`（仅保留给显式开发者 `precompute` 调试模式与验收脚本读取，或评估退役 `precompute` 运行引擎——见第 4 节风险 R1），统一放到独立目录（如 `qa-data/` 或 `.cache/bridge/qa-data/`，以 Release 压缩包内的 `qa-data/` 目录分发供 CI `fetch:artifacts` 拉取）。
   - **必须同步改的现有消费者**（已逐一查证）：
     - 运行期消费者：`cli/node-runtime.mjs`（改为经共享 `WasmModelBridge` + `models-index.json` + `spec-packs`，不再整读 `manifest.json`/`catalog.json`）、`web/App.tsx`（`manifestUrl` 改指精简索引或改造 `StaticRunner` 数据源接口）、`web/components/WorkbenchPage.tsx`（`summary.json` 改精简索引）、`web/components/ModelCorpusPage.tsx`（`catalog.json` 改精简索引 + 按需 `spec-packs`）。
     - 打包/断言消费者：`scripts/prepare-vendor.mjs`（目前把 `manifest.json`/`catalog.json` 列入打包检查）、`scripts/verify.mjs`（目前硬编码断言 `dist-web/model-data/{manifest,summary,catalog}.json` 存在，需改为断言新精简运行文件且**断言胖清单与 `verification-vectors.json`/`precompute-*` 不在 `dist-web` 中**）、`scripts/fetch-artifacts.mjs`（目前断言压缩包含 `model-data/manifest.json`，需适配新包目录结构并支持 `--include-qa` 给 CI/本地验收拉取验收资源）。
     - CI/验收脚本：`scripts/check-wasm-native.mjs`（全量对拍继续读完整 `manifest.json` 和 `verification-vectors.json`，只是改从 `qa-data/` 目录读，**全量 196,024 组对拍能力不削弱**）、`scripts/build-wasm.mjs`（第 719 行冒烟读取向量路径同步改）、`scripts/smoke-bridge.mjs`（改读 `qa-data/manifest.json` 或参数指定路径，且全量冒烟逻辑不缩水）、`scripts/gen-demo-stories.mjs`、`scripts/sync-upstream.mjs`。
     - 单测：`tests/unit/selfcheck.test.mjs`、`tests/unit/static-runner-spec.test.mjs`（单测直接读文件处改指 `qa-data/`；`StaticRunner` 若重构为基于精简索引则同步更新单测语义为「listModels 只拉精简索引、getModelSpec 只拉对应 spec-pack」）。
   - `summary.json` 与旧 `StaticRunner` 的处理：推荐**让 `StaticRunner` 退化为纯开发者 `precompute` 模式**（放 `adapters/node-precompute.ts` 或直接内聚于验收/开发工具，不进浏览器主路径与默认 CLI 路径）；新建精简 `IndexModelBridge`（实现 `ModelBridge` 的 `listModels`/`getModelSpec`，底层走 `models-index.json` + `spec-packs` 懒加载缓存，浏览器与 Node 共用）。这样 `listModels` 网络请求只需拉几 MB 的索引，`getModelSpec` 只拉对应 `spec-pack`。

### 2.3 人类接口（本期 = 参数说明原文补全 + 方案 A 中文表单/审阅报告；搭建器见 2.4）

- **模型说明原文与参数元数据（Q2 定稿）**：按第 0 节第 2 条删除 `factHint`、补 `externalFactsArr`/`assumptions` 数组并保证 `spec-packs` 与 `getModelSpec`（Web、CLI、MCP `legal_get_model_spec`）全部带全。参数名保持 `p0/p1`。表单上方固定渲染四段上游原文卡（`conclusion`、`externalFactsArr` 逐条、`assumptions` 逐条、`scopeNote`）。

- 新增递归参数控件组件（建议 `web/components/ParamValueInput.tsx`），按 `ParamFieldSpec.kind` 渲染并受控同步为 JSON 值：
  - `tri`：三选一单选按钮「成立（established）/ 不成立（negated）/ 未知（undetermined）」；
  - `bool`：「是 / 否」单选；`int`：数字输入框（显示 `unit` 中文单位；若有非空 `allowedNumbers` 则渲染成下拉候选，直接锁死合法 `Subtype` 白名单值）；`fin`：`0..size-1` 数字/下拉；`string`：文本框；
  - `enum`：下拉框（选项来自 `values`）；`option-int` / `option`：提供「空值（null）」勾选，未勾选时渲染内层控件；
  - `list`：可增删元素的列表控件（每个元素递归控件，默认预填合法元素）；`tuple`：定长子项控件；`struct`：按 `fields` 展开子卡片（证明字段不在 schema 里自然不显示）；`adt`（含 `packedDepD`）：先选 `tag` 下拉，再渲染该 `case` 的字段子表单；`sum`：`inl/inr` 切换 + 对应 `value` 子控件；
  - `fun-table`：按 `domainKeys` 生成键 → 返回值的表单行（每行用 `ret` 子控件，自动保证键齐全）；
  - `fn-expr`：**默认给常用公式预设下拉**（如「恒定成立」「恒定不成立」「第 1 个数值参数 ≥ 阈值」等带阈值输入的小表单，转成标准 DSL JSON），另提供可折叠的「高级 JSON 公式编辑」供专业用户/调试；绝不让普通用户面对一片空白 JSON 无从下手。
- 初始值使用 `lib/bridge/param-defaults.ts` 的合法样本预填；每次输入用 `validateArgsAgainstSchema` 做结构校验（注意它当前对部分深层语义只做基础检查，解析失败由后端如实返回 error），不合法时在字段下方显示中文错误并禁用/提示运行按钮。
- 人类审阅报告视图：展示「规则出处（法名/条号/版次）+ 锁定法条原文（显式标注是否逐字 `quoteVerbatim`）+ 参数中文说明与填入值摘要 + 模型实算结论」；若用户填了多组模型结果或论据包，也可走 `runSelfCheck` 展示四关报告。导出提供「复制 Markdown 审阅单」与浏览器打印（配 `@media print` 样式），不引入重型 PDF 生成依赖。

### 2.4 可视化逻辑搭建器（本期必做；所有真值来自 Lean，不引重型图形库）

- **图模型与 `evalLogic` JSON AST 精确对齐**（已核对 `bridge/lean/BridgeRuntime.lean` `evalLogicNode` 第 213–287 行支持的节点格式）：
  - 模型节点：`{ id, kind: 'model', modelId, args }`。模型原始返回值通过 `ModelBridge.run(modelId, args)`（WASM 原版 Lean 模型）真算得到，放进 `results` 字典的 `results[id]`；在逻辑 AST 中表示为 `{ op: "var", id }`（若模型返回结构体/元组需提取三值字段，用 `evalLogic` 原生支持的 `extract` 字段：`{ op: "var", id, extract: ... }`，具体 `extract` 格式严格复用 `BridgeRuntime.lean` 的 `extractOneField` 既有契约，实施时读 `extractOneField` 确认支持的对象/索引格式并写单测）。**只有输出本身可被 `evalLogic` 解析为三值的模型输出端口，才允许连入逻辑节点输入**（无可用三值字段时禁止连入并中文提示）。
  - 常量节点：`{ op: "lit", value: "established" | "negated" | "undetermined" }`，界面单选「成立 / 不成立 / 不确定」。
  - 逻辑节点：`and` → `{ op:"and", args:[子AST...] }`；`or` → `{ op:"or", args:[子AST...] }`；`not` → `{ op:"not", arg:子AST }`；`implies` → `{ op:"implies", a:子AST, b:子AST }`（界面文案「如果 A 则 B」）。逻辑子节点在 AST 中**直接内联子树**（模型叶子用 `var` 引用 `results` 字典），不发明私有 DSL。
- **求值诚实红线**：
  - TS 只负责把图转成 `evalLogic` 认识的 AST 和收集 `results` 字典；**绝不在 TS 里计算 `and/or/not/implies` 真值**。
  - 根节点总三值结论 = 调共享 `logicEval`（WASM `logic_eval_c`）传入 `rootAst` 与 `results`；画布上各逻辑节点/模型节点角标显示的三值也全部来自对该节点子树 AST 调 `logicEval`（按子树 AST 规范化键 + 相关 `results` 缓存，参数或图变更时失效重算）。
  - 模型节点 `run` 返回 `error` 或抛异常时，该节点角标如实显示「模型运行失败」与错误信息；`logicEval` 返回错误或缺值时不给猜测结论，界面显示中文错误提示。
- **图约束与交互**：
  - 有向无环图（DAG）：新增连线前做目标到源的可达性检测，成环拒绝并给出中文提示；`not` 限 1 个输入、`implies` 限 2 个输入（`a`、`b`），`and`/`or` 至少连 1 个上游输入才给出判定角标（防止空 `and` 恒真误导）。
  - 纯函数辅助模块（放 `lib/` 下纯函数文件，零 DOM/Node 依赖，方便 `node:test` 单测）：图转 `evalLogic` AST、环检测、拓扑分层布局坐标计算、画布 JSON 导入校验（带 `version: 1` 字段，坏数据拒绝导入）。
  - 渲染与操作：`web/components/LogicBuilderPage.tsx`（必要时拆子组件），HTML 绝对定位节点卡片 + 底层 `<svg>` 画连线，按拓扑深度自动分列排版；**不新增 React Flow 等重型依赖**。连线方式简单可靠：点击源节点「输出」再点目标节点「输入」（同时提供下拉选源节点的「添加连线」控件保证键盘/e2e 易操作），带稳定 `data-testid`。
- **预置演示模板**：内置 2 个一键加载的虚构案情组合模板（使用 100% 可算目录中真实存在、输出三值或带明确三值字段的模型 id，测试断言其存在且 `supported:true`；参数与案情全部虚构），便于法律人一键看懂「单条规则 → 多条件组合裁决」。
- **导出与入口**：
  - 支持「复制组合审阅单 Markdown」与打印（含各模型节点法名/条号/版次、法条原文与 `quoteVerbatim` 标识、参数填入值、模型实算值、组合 `logic` JSON 与 Lean 求出的总结论），支持导出/导入画布 JSON 文件、复制底层 `logic` AST JSON。画布试算**不冒充** `selfcheck` 论据包 `pass`（论据包仍需引文与卷宗证据四关全过）。
  - 在 `web/App.tsx` 导航与页面路由中加入「逻辑搭建」页，公网 Pages 与本地 `sizhi serve` 共用同一份前端与浏览器内 WASM，纯静态可用。

### 2.5 报告改动：B4 复现信息与 `reportHash` 纳入；B1/B2 不加；补第④关诚实文案

- **B4（已拍板纳入）**：
  - `SelfCheckReport` 新增两个只读字段（`lib/selfcheck/types.ts`、`engine.ts` 同步，`lib/` 内纯函数、零 I/O）：
    - `reproducibility: { upstreamCommit: string; corpusContentHash: string; modelOutputs: Record<string, JsonValue> }`：
      - `upstreamCommit` 复用报告顶层同一值（`deps.upstreamCommit || deps.corpus.upstreamCommit`）；
      - `corpusContentHash` = 对 `deps.corpus.files` 按 `file` 字典序排序后取 `[{ file, sha256 }]` 列表做规范化 JSON 序列化再算 SHA-256（纯由 `CorpusBundle` 现有字段算出，不额外读文件）；
      - `modelOutputs` = 模型真值核对段得到的 `actualResults` 字典（各论据 id 对应的原版 Lean 模型实算原始输出）。
    - `reportHash: string`（64 位小写十六进制 SHA-256）：对规范化载荷 `payload = { upstreamCommit: report.upstreamCommit, corpusContentHash, input: <请求规范化核心字段：conclusion, claims, logic, quotes, caseMaterials>, modelOutputs: report.reproducibility.modelOutputs, overall: report.overall, computedConclusion: report.computedConclusion }` 计算。规范化 JSON 规则：对象键按码元字典序递归排序、无多余空白、数组顺序保留。
  - **防循环依赖**：哈希载荷**不包含** `textDiagnostic`、`reportHash`、`stats` 或 `checks` 文本字段；在 `engine.ts` 先算好 `reproducibility` 与 `reportHash` 挂到报告对象上，再由 `formatDiagnosticText(report)` 在末尾 `note:` 区统一输出一行简短指纹说明（如 `note: reportHash=<hash>（仅证明同版本同输入同实算结果一致，不证明法律解释本身正确）`），天然满足单测 `assertConsistency` 的 `report.textDiagnostic === formatDiagnosticText(report)`。
  - **纯 TS SHA-256 实现**：新增 `lib/selfcheck/sha256.ts`（纯同步位运算实现 SHA-256 与 `canonicalJson`，不 import `node:crypto`、不依赖 `crypto.subtle` 异步，浏览器/Node/打包器通用），单测直接用 `node:crypto.createHash('sha256')` 对拍空串、中文长串、边界长度（55/56/63/64/65 字节等）及上千组伪随机串确保字节级一致。
  - **测试要求**：新增单测验证 ① 同一请求连跑两次 `reportHash` 与 `reproducibility` 完全相同；② 改任一参数或预期结论后 `reportHash` 改变；③ `reportHash` 与独立用 `node:crypto` 计算的载荷哈希完全一致；④ 更新 `assertConsistency` 断言 `reportHash` 匹配 64 位小写十六进制且 `reproducibility.upstreamCommit === report.upstreamCommit`；⑤ `textDiagnostic` 包含 `reportHash` 且不破坏原有 `reason`/`help` 包含断言。MCP 与 CLI JSON 输出自动携带新字段，`textDiagnostic` 及审阅卡/组合审阅单同步展示指纹与上游 commit。
- **不加的字段**：不加 `evidenceType`、`executionStatus`；`overall` 仍仅 `pass`/`rejected`，MCP `rejected` 不标 `isError`、CLI 退出码 `0/1/2` 全部不变。
- **第④关诚实文案与 SKILL 速查表**：第④关 `help` 补充「卷宗原话核对仅确认该文字在卷宗原文中出现，不等于该事实已在法律上被证明为真」含义（保持现有单测关键子串包含断言通过），审阅报告卡附注此句；`skills/legal-verifier/SKILL.md` 强调 `pass` 后不得把卷宗原话核对夸大为「事实已被法律证明」，并加入已拍板的「常见打回原因 → 对应改法」速查表（内容对照 `lib/selfcheck/engine.ts` 实际 `reason`/`help` 编写，覆盖模型实算不符、`logic` 为 `undetermined` 或与结论不符、引文非逐字/法名条号版次不符、卷宗原话不足或缺数值、参数顺序与单位误读等）。

---

## 3. 分阶段实施计划

### 阶段 0：前置基线 commit 与新分支（按 Q5 拍板执行，用户已授权）
- 确认本计划已写入全部拍板结论；先跑 `node scripts/check-source-privacy.mjs` 并人工 grep 待提交改动确认无本机用户目录绝对路径/内网 IP/密钥。
- 从当前 `main` 切新分支：`git switch -c feat/product-architecture-upgrade`。
- 用显式路径 `git add -- <当前已修改/新增源码与 docs 路径的显式列表>`（执行前 `git status --short` 逐一核对，严禁 `git add -A` 或 `git add .`，不 add `third_party`、`public/`、`.cache/`、任何 `.wasm` 或大 JSON）后 `git commit`，作为「24,503 100% 接入 + 映射/竞品/计划文档」独立基线 commit（此时已更新的计划与竞品状态说明文档一并纳入）。
- `.cache/type-audit/` 下一次性探针文件位于已 gitignore 的 `.cache/` 内，不进 git、无需清理。
- 后续各阶段实现分逻辑 commit（均显式 add 具体文件），**在全部本地验收通过前不 push**。

### 阶段 1：技术分层收敛（`ResourceSource` + 共享 WASM 适配器）与数据剥离瘦身
1. 定义 `ResourceSource` 端口与共享 `WasmModelBridge`/`WasmLogicEval`/语料 `resolver` 适配器，使 `cli/node-runtime.mjs` 与 `web/wasm-loader.ts` 改为薄包装（保持导出签名兼容现有调用方，内部委托给共享适配器，消除重复分包加载与 LRU 代码）。
2. 生成精简 `models-index.json`（保留 `id, name, lawId, lawTitle, article, paragraph, edition, supported, paramCount, specPackIndex` 等列表/搜索必需字段，**去掉 `quote/scopeNote/externalFacts/quoteFileSha256` 等大文本字段**；控制目标文件大小 ≤8MB；**`spec-packs` 内必须保留完整 `params`（不含 `factHint`）、`result`、`quote`/`quoteVerbatim`、`conclusion`、`scopeNote`、`externalFacts`、`externalFactsArr`、`assumptions`**，保证 `getModelSpec` 能渲染表单上方四段原文），新建支持精简索引 + `spec-packs` 的查询桥（供 web 列表/spec 查询与 CLI `list_models`/`get_model_spec` 共用），保证 `StaticRunner` 只留给显式 `precompute` 开发模式或完全迁移。
3. 修改 `build-model-data.mjs` 将 CI/验收文件输出到独立 `qa-data` 目录（Release 打包脚本同步分层打包运行时与 `qa-data`），并改造 `fetch-artifacts.mjs`（默认拉运行时资源，`--include-qa` 时连验收资源一起拉供本地 `npm run verify`/CI 用）。Pages CI 构建流程改为拉取运行时资源构建 `dist-web`（`pages.yml` 当前调 `npm run fetch:artifacts` 与 `npm run build`，同步更新 workflow 参数或默认行为，保证 Pages 产物不含 `qa-data`）。
4. 同步更新第 2.2 节列出的全部脚本与单测路径断言，`verify.mjs` 增加**反向断言**：`dist-web` 中**不得存在** `verification-vectors.json`、`catalog.json`（全量）、`manifest.json`（全量）和 `precompute-*.json`。
5. **本阶段验收**：`npm run verify`（用 `--include-qa` 本地数据）与 `npm run test:e2e` 全绿；实测网页首屏与模型库网络请求不含 >10MB 的 JSON 清单文件。

### 阶段 2：参数说明原文补全（去 `factHint`、补 `assumptions`）+ B4 报告指纹 + 中文表单（方案 A）与审阅卡
1. 按第 0 节第 2 条修改 `BridgeMeta.lean`（`metaJsonOfModel`/`extractOneModel`/`paramSpecJson` 去掉 `factHint`、输出 `externalFactsArr` 与 `assumptions` 数组）及全部引用 `factHint` 的 TS/MCP/SKILL/docs；跑 `npm run build:models` 重新生成模型元数据与 `spec-packs`，并用 `EMSDK_ROOT=/tmp/emsdk npm run build:wasm` 确认 WASM 分包与 24,503 `supported:true` 不回退（wrapper 计算源码未变，参数名仍 `p0`）。
2. 实现 2.5 节 B4：`lib/selfcheck/sha256.ts` 纯同步 SHA-256 + `canonicalJson`、报告新增 `reproducibility` 与 `reportHash`、`formatDiagnosticText` 输出指纹行、第④关 `help` 补诚实说明句；补 `node:crypto` 对拍与复现一致性单测并更新 `assertConsistency`；确认不加 `evidenceType`/`executionStatus`。
3. 实现 `ParamValueInput.tsx` 覆盖全部 `ParamKind`，替换 `ModelCorpusPage.tsx` 裸 `<input type="text">` 试算框（保留折叠的「JSON 模式查看」方便复制调试，默认展示中文表单控件）；`fn-expr` 提供常用预设下拉；表单上方渲染 `conclusion`、`externalFactsArr` 逐条、`assumptions` 逐条、`scopeNote` 四段上游原文卡（移除原 `{p.factHint && ...}` 渲染）。
4. 实现模型审阅报告卡（法条原文逐字标识、四段说明原文与参数填入值、实算结果、`reportHash` 与上游 commit、第④关诚实说明句）与「复制 Markdown」「打印」按钮及打印样式；非逐字 `quote` 明确提示非原文、不当原文展示。
5. **本阶段验收**：新增/更新单测与 e2e 用例（纯中文控件完成试算与结论翻转验证、四段原文与 `reportHash` 可见、审阅单文本核对、确认 JSON 中无 `factHint` 字段且 `getModelSpec` 返回 `externalFactsArr`/`assumptions`）；`npm run verify` 与 `npm run test:e2e` 全绿；既有 e2e 中针对 `param-input-N` 的操作同步适配（可让控件外层保留 `data-testid="param-input-N"` 并让 `fill()` 对兼容文本类参数仍可用，或同步改 e2e 选择器——优先让改造兼顾易测性且不破坏语义）。

### 阶段 2b：可视化逻辑搭建器（Q3 拍板并入本期）
1. 编写纯函数图模块（节点/边类型、`graphToLogicAst`、`hasCycle`/`canConnect`、`computeTopologicalLayout`、画布 JSON schema 校验），配齐 `node:test` 单测（含环拒绝、`not`/`implies` 元数、空 `and/or` 拦截、坏 JSON 拒绝、`extract` 格式合法）。
2. 实现 `LogicBuilderPage.tsx` 及导航接入：三类节点增删、参数面板复用 `ParamValueInput`、点击式与下拉式连线、自动排版、节点三值角标（全部来自 `logicEval` 子树求值）与根节点总结论、模型运行报错如实显示。
3. 接入 2 个虚构案情预置组合模板、「复制组合审阅单 Markdown」/打印、「导出/导入画布 JSON」、「复制 logic JSON」；公网静态构建与 `serve` 均走浏览器内 WASM，无后端依赖。
4. **本阶段验收**：新增不 skip 的 Playwright e2e（一键加载预置组合 → 断言 Lean 算出的节点角标与根结论 → 修改模型参数或常量后总结果由 Lean 重算翻转 → 导出 Markdown 文本包含预期结论与模型实算值 → 尝试连成环被拒绝并出现中文提示）；`npm run verify` 与 `npm run test:e2e` 全绿。

### 阶段 3：单可执行程序打包 PoC → CLI/MCP 单二进制与两种资源模式
1. **半天 PoC（限时验证，写实测结论）**：
   - 先用 esbuild 将 CLI/MCP 入口打包为纯 JS bundle（消除 `.ts` strip 和运行时多文件相对 import）；实现基于 `ResourceSource` 的 `wasmBinary` 字节实例化。
   - 分别试 **Bun `--compile`** 与 **Node SEA（postject 注入）**，测试：① 单文件可执行在干净目录（无 node_modules）运行 `--version`、`run`、`selfcheck` 示例 pass/rejected（退出码 0/1）；② 能正常实例化 `.wasm` 分包跑模型与 `logic_eval_c`；③ stdio MCP 用官方 Client `StdioClientTransport` 真实握手调通 4 个工具；④ 测量二进制大小和冷启动耗时。
   - 选型规则：哪个完整通过且冷启动/体积更合理选哪个；若两者都在限时 PoC 内无法让 WASM 在干净无 Node 环境下稳定跑通（Q4 拍板），启用**内置 Node 运行时的便携包兜底**：目录内自带 Node 运行时二进制、esbuild 打好的 JS bundle、启动器 `sizhi`（Windows 配对应启动脚本/启动器）与基础资源，用户同样**无需自行安装 Node**，`sizhi install` 写入的 `command` 为该便携启动器的绝对路径，`serve`/CLI/MCP 行为与验收口径完全不变。npm 全局安装包作为辅助渠道写入 README 与 SKILL。
2. 实现小首包 + `CachedHttpSource` 按需拉取 WASM/spec 分包并缓存（带 SHA-256 校验、缓存目录默认 `~/.cache/sizhi/<upstreamShortCommit>/` 或 OS 标准缓存目录）+ `--offline` 开关；实现全量离线包构建脚本（包含可执行文件、`resources/`、`skill/`、`LICENSE`、`THIRD_PARTY_NOTICES.md`）。
3. CI 新增三平台构建任务配置（写进 workflow 文件并随分支 push 按触发规则生效；注意不得因此触发 Pages 或 Release）。本地至少完整构建并实机验证 macOS arm64 包，如实汇报 Windows/Linux 是否经过实机运行验证——**未实机运行的平台不得宣称已实机验证通过**。
4. **本阶段验收**：本机实测在无 Node PATH 的干净 shell 中（`env -i PATH=/usr/bin:/bin ...`）运行编译产物的 CLI、stdio MCP 握手；干净缓存下首包按需拉取→断网缓存复跑通过；全量离线包 `--offline` 全过。

### 阶段 4：`sizhi install` Agent 插件安装 + `sizhi serve` 本地服务模式 + 安装器
1. **`sizhi install` / `sizhi uninstall`**：
   - 支持目标 Agent 配置发现（实施时查各 Agent 官方配置规范，可用 `--config <路径>` 或环境变量显式指定目标配置以便安全测试；不写死未经核实的配置路径）。命令 `command` 使用当前可执行文件的解析后绝对路径，`args: ["mcp"]`。
   - 写前备份 `<file>.sizhi-bak`、JSON 深度合并只动我方条目、重复执行幂等；复制 `SKILL.md` 与示例到对应 Agent skills 目录；卸载时精准移除我方条目并还原（无其他改动时）。
2. **`sizhi serve`**：
   - 默认只监听回环地址（`localhost`/`127.0.0.1`），启动时生成随机本地 token（打印一次给终端用户/写入权限 600 的本地会话文件），Web 同源页面通过注入配置自动携带，外部 HTTP/MCP 请求必须带 token（否则 401/403）。
   - 同时伺服 `dist-web`（浏览器内照旧用本地 HTTP 提供的 `.wasm` 分包直接算模型，前端逻辑与公网版一致）+ HTTP JSON API（`/api/models`、`/api/run`、`/api/selfcheck`、`/api/quotes/verify` 等，直接调用 `lib/` 共享用例）+ MCP Streamable HTTP 端点（直接复用 `@modelcontextprotocol/sdk` 的 Streamable HTTP Server Transport，不自己手搓协议）。
3. 安装器与一键脚本：提供 `install.sh` / `install.ps1`（下载对应平台包、校验 SHA-256、安装到标准用户目录、可选 `--setup-agent` 调 `sizhi install`）；提供桌面安装器打包配置（macOS `.pkg`、Windows Inno Setup 脚本——在 CI/本机可验证范围内构建，无法在 macOS 上构建 Windows Inno 安装包时用 Wine 或留 CI Windows runner 执行并如实标注验证范围）。
4. **本阶段验收**：单测（用临时目录伪造各 Agent 配置文件，测备份/幂等/卸载还原/保留他人 MCP 条目）；自动化实测 `serve`：静态页面可访问且 Playwright 在 `serve` 源上完成试算与自证，HTTP API 带 token 正常/无 token 401，官方 MCP SDK Streamable HTTP Client 连接调通 `legal_selfcheck`；`npm run verify` 与 `npm run test:e2e` 全绿。

### 阶段 5：Agent 免装 exe 直用公网静态站 WASM（CDN 模式）+ 演示门面与文档同步
1. 提供面向 Node/沙箱 Agent 的轻量客户端入口（例如仓库内 `client/` 或 `npm` 子入口 `sizhi/remote`），用法就是 `createRemoteBridge("https://<静态站地址>/")`（底层就是 `CachedHttpSource` 或纯内存缓存 + 共享 `WasmModelBridge`），支持自定义缓存目录或纯内存模式（沙箱无持久盘时纯内存也能跑）。
2. 在 `skills/legal-verifier/SKILL.md` 增补「三种调用司直的方式」清晰小节：① 本地已装 MCP（优先，最省事）；② 沙箱可联网但没装本地 exe → 用客户端包指向公网资源 URL 直接算；③ 人类在网页手动核验。附带精简可执行示例代码。同时落实已拍板的「常见打回原因 → 对应改法」速查表与第④关诚实口径提醒（不恢复 `factHint` 引用，不夸大事实认定）。
3. 公网 Pages 门面按法律人视角微调：首屏 3 句话说明产品价值、默认演示故事入口、「下载本地版 / 一键安装 Agent 插件」卡片（提供命令一键复制）、保留专业用户入口。不加「输入自由中文直接断案」的伪智能框。
4. 同步文档与工程约定：`AGENTS.md`（更新目录分层、运行时数据 vs `qa-data` 分离、新增 `serve`/`install`/打包命令、红线补充如「运行时不允许依赖 `qa-data` 才能跑自证」）、`README.md`（新安装/使用说明）、`docs/STATUS.md`、`docs/CHECKLIST.md`（如适用）。
5. **最终门禁**：`npm run verify` 退出码 0、`npm run test:e2e` 全过；模拟 Pages 静态源实测 CDN 模式全流程（沙箱脚本在无本地资源目录下直接拉取计算通过）；用无头 Playwright 检查 Pages 同源新构建 `dist-web`（本地静态托管 `dist-web`）人类表单与审阅导出正常。
6. **按 Q5 拍板交付 PR（只开不合），其余发布动作留待另行授权**：
   - **已获授权的交付动作**：全部本地硬门禁达标且 `npm run privacy:check`（含全历史）通过后，将本轮分阶段 commit 推上 `git push -u origin feat/product-architecture-upgrade`（公开仓 `King-ty/sizhi`），并用 `gh pr create --base main --head feat/product-architecture-upgrade` 创建 **1 个 PR**。PR 标题与正文清晰列出产品架构改动、打包 PoC 实测数据与本地验收证据；正文用仓库相对路径与 `localhost`，**绝不出现本机用户目录绝对路径、内网 IP 或密钥**。
   - **只开不合与禁止触碰项**：PR 创建后**不 merge**（合并留给用户决定）；**不发布 Release、不改 `config/artifacts.json`、不手动触发 `pages.yml`**。开完 PR 后向用户汇报分支名、PR 链接、CI 运行状态链接与本地验收摘要（CI 若仍在后台运行则如实写「CI 运行中」，不伪称 CI 已绿）。

---

## 4. 风险与应对（预先写清，避免 Goal 中途卡壳）

- **R1：`precompute` 引擎与 `cli/sandbox.mjs` 依赖 `precompute-*`（约 90MB）和 `manifest.json`**：
  - `cli/sandbox.mjs` 是旧草案对撞沙箱包装（当前 CLI/MCP 主入口未直接引用，使用前在阶段 1 grep 确认引用方）。方案：把 `precompute` 模式明确降级为**仅开发者显式可用**（仅在 `qa-data` 存在时可用，报缺文件时提示拉取 `--include-qa`），用户默认自证/试算/对撞全部走 WASM 现场模型计算（这比查表覆盖范围更大，不会出现 `not-in-precompute` 无法计算的问题）。若决定彻底退役 `precompute` 运行模式，须同步清理 CLI `--engine precompute` 分支、类型枚举与对应单测并在 `AGENTS.md` 说明，不留死代码。
- **R2：打包后 Emscripten 多分包加载兼容性**：
  - 通过阶段 3 的限时 PoC 用真实三端加载路径验证（共享 `WasmModelBridge` + `wasmBinary` 或缓存文件 `import()`），且有「npm 包/捆绑 Node 运行时安装器」兜底，不会无限卡死在某一种单文件编译器上。
- **R3：e2e 既有测试对 `param-input-N` 文本框与胖清单文件名的依赖**：
  - 阶段 1 同步更新 `verify.mjs` 与单测清单断言；阶段 2 为表单控件设计稳定的 `data-testid`（保留 `param-input-N` 在外层容器、文本类输入直接可 `fill`），并同步更新受影响的 e2e 选择器，确保全量 e2e 不跳过（`test.skip` 仅限当前产物确实无某类模型的诚实场景，100% 接入后相关模型都存在，新增人类表单用例禁止 skip）。
- **R4：MCP 配置写入误伤用户已有配置或格式差异**：
  - `sizhi install` 只用单元测试在临时目录验证，真实写用户主目录配置必须由用户在本机主动运行命令触发（开发 Agent 在测试时不擅自改用户真实 Agent 配置）；写前备份、只合并自己 key、JSON 解析失败则不写入并报中文提示。
- **R5：跨平台二进制签名与 SmartScreen/Gatekeeper 提示**：
  - 首版无付费代码签名证书时，安装文档如实说明 macOS/Windows 首次打开的安全提示与官方校验 SHA-256 方法；绝不建议用户关闭系统安全策略作为默认教程。

---

## 5. 可直接用于开 Goal 的完成判据（Goal Completion Criteria 建议稿）

> 下面这 6 条为本地可验证的硬标准，作为 Goal 的 `completionCriterion`（按 Q5：push 本分支与开 1 个 PR 已授权，只开不合；合并 PR、发 Release、改 `config/artifacts.json`、部署 Pages 仍须另行授权，见第 6 条）：

1. **分层与数据剥离**：`lib/` 与 `adapters/` 共享层中零 `node:*`/`web/` 依赖（`lib/`）且自证/试算运行只走共享 `WasmModelBridge`；运行资源与 `qa-data` 分离，Pages 构建产物 `dist-web` 与用户运行资源包内**不存在** `verification-vectors.json`、`precompute-*.json` 和全量胖 `manifest.json`/`catalog.json`；存在 `models-index.json`（≤8MB）与 `spec-packs`，实测模型列表查询只读 `models-index.json`、单模型 `getModelSpec` 只按需读对应 `spec-pack`（网络请求记录断言）；CI/验收仍能用全量向量在原生与 WASM 间完成全量对拍且 100% 一致。
2. **参数说明元数据、人类接口与报告**：`factHint` 已从 schema、桥接 JSON、网页、MCP 描述、`SKILL.md` 与相关文档中彻底移除；模型 spec/`getModelSpec`/`legal_get_model_spec` 返回完整 `externalFactsArr` 与 `assumptions` 数组（24,503 `supported:true` 不回退，参数名仍 `p0`）；模型库试算默认使用中文友好控件（覆盖所有参数 kind，`fn-expr` 有预设公式模板，`fun-table` 为键值表单，有 `allowedNumbers` 的整数渲染为下拉候选），支持参数结构校验提示，且表单上方完整展示 `conclusion`、`externalFacts`、`assumptions`、`scopeNote` 四段原文；审阅报告视图正确区分逐字原文与非逐字 `quote`，支持复制 Markdown 与打印样式；**B4 落地**：`SelfCheckReport` 带 `reproducibility`（`upstreamCommit`、`corpusContentHash`、`modelOutputs`）与 `reportHash`（纯 TS 同步 SHA-256，单测与 `node:crypto` 对拍一致、同输入同版本两次运行哈希一致、改参哈希改变），**不含 B1 `evidenceType`/B2 `executionStatus` 字段**；第④关诚实说明文案到位，`pass`/`rejected`、MCP `rejected` 非 `isError`、CLI `0/1/2` 契约不变。
2b. **可视化逻辑搭建器**：Web 新增「逻辑搭建」页（公网静态版与 `serve` 同源可用），支持模型节点（复用中文参数控件）、常量节点、且/或/非/蕴含逻辑节点的增删与连线，DAG 防环与端口约束生效，支持一键加载虚构预置组合、修改参数后重算、导出/导入画布 JSON 与复制 Markdown 组合审阅单；**所有模型值来自 WASM 原版模型 `ModelBridge.run`、所有逻辑节点与总结论三值均来自纯 Lean `evalLogic`（`logicEval`），TS 代码无任何 `and/or/not` 真值计算逻辑**；新增不 skip 的搭建器 e2e 用例通过。
3. **本地可执行与两种资源模式**：至少在本机平台（macOS arm64）完整产出无需用户预装 Node 即可运行的本地程序——**首选单文件可执行程序**（限时 PoC 对比 Bun `--compile` 与 Node SEA），若两者均跑不通 WASM 则按 Q4 用**内置 Node 运行时的便携包（含启动器 `sizhi`）**交付并附 PoC 实测记录；同时配置三平台构建脚本/CI。在无 Node PATH 的干净环境下实测 `--version`、CLI `selfcheck`（示例 pass 退出码 0、reject 退出码 1）、stdio MCP 用官方 Client 握手并调通 4 个工具；首包（不含全量 WASM）在干净缓存目录下实测首次按需拉取分包（SHA-256 校验）→ `--offline` 缓存复跑成功，全量离线包在 `--offline` 下完成自证和法条核验全通过。npm 全局安装渠道写入文档。
4. **`install` 与 `serve`**：在临时目录伪造配置测试 `sizhi install`/`uninstall`（自动备份、保留原有其他 MCP 条目、幂等、卸载还原、`command` 为可执行绝对路径）通过；`sizhi serve` 默认仅监听回环地址、API 校验 token（无 token 拒绝），实测同时完成：① Playwright 在 `serve` 页面用中文控件试算与自证成功；② HTTP API 调用 `run`/`selfcheck` 与本地 CLI 结果一致；③ 官方 MCP SDK Streamable HTTP Client 连接调通 `legal_selfcheck`（`rejected` 为正常结果）。
5. **Agent 免装 exe 用静态站 WASM（CDN 模式）**：客户端入口支持给定静态资源基 URL 直接加载运行；在没有任何本地 `public/model-data`/`resources` 的干净临时目录下，指向一个只含运行时资源的静态 HTTP 服务，实测完成模型搜索、取参数 spec、`run` 原版模型、`selfcheck` pass/rejected 与锁定法条引文核验，分包缓存复用且不访问 `qa-data`。
6. **总门禁、红线与 PR 交付**：`npm run verify` 退出码 0（含更新后的全部单测、全量原生/WASM 对拍、隐私工作区与全历史、`tsc`、`oxlint`、CLI 示例与 Vite 构建）与 `npm run test:e2e` 全过（含新增中文表单试算、逻辑搭建器、`serve` 本地页面用例，且不新增跳过）；上游 submodule 源文件与 gitlink 未改（commit 与 `config/upstream.json` 一致）、`LICENSE` 未改、`lib/` 无 Node/Web 依赖、生成的运行大 JSON 与 `.wasm` 及编译二进制均未入 git；`AGENTS.md`、`README.md`、`SKILL.md` 已同步为新架构和命令说明（含删除 `factHint` 后的参数说明指引与 SKILL 速查表）。**交付边界（按 Q5 已授权）**：全部本地达标且隐私全历史通过后，在分支 `feat/product-architecture-upgrade` 上完成本地 commit、push 到公开仓 `King-ty/sizhi` 并 `gh pr create` 开 **1 个 PR**（只开不合）；**合并 PR、发布 Release、更新 `config/artifacts.json`、部署 Pages 严禁擅自执行，须留待用户另行明确授权。**

---

## 6. 逐项 Checklist（实施跟踪用）

### 0. 开工前拍板（用户确认）
- [x] 确认产品定位与「共用 WASM 内核 + ResourceSource」技术分层方案
- [x] 确认参数说明方案：参数名保持 `p0/p1`，彻底删除 `factHint`，补 `assumptions`/`externalFactsArr` 数组并在表单上方完整展示四段原文（Q2）
- [x] 确认人类接口本期范围 = 方案 A（中文友好表单 + 审阅报告导出）+ 可视化逻辑搭建器（Q3）
- [x] 确认报告与竞品借鉴取舍（Q6 + 逐项拍板）：B1/B2 不加字段（只补第④关文案）、B3 已在方案 A、**B4 `reproducibility`+`reportHash` 纳入**、B5 暴力阈值探测不做、**B6 后半 SKILL 速查表纳入**、B6 前半 MCP Resources 不加（保持 4 工具）、B7/B8/B9 本期不做
- [x] 确认 Git/PR 流程：新分支 `feat/product-architecture-upgrade` 第 1 个 commit 存 100% 基线；本地全达标后 push 到公开仓 `King-ty/sizhi` 开 1 个 PR（只开不合、严格脱敏；合并/发版/改 `artifacts.json`/Pages 另需授权）（Q5）
- [x] 确认打包技术选型规则（先限时 PoC 对比 Bun `--compile` 与 Node SEA，通过标准不满足则走内置 Node 运行时的便携包兜底，用户免装 Node 安装体验不变）（Q4）

### 阶段 1：分层与数据瘦身
- [ ] 定义 `ResourceSource` 端口（`readJson`/`readBytes`）并实现 `LocalFsSource`、`BrowserFetchSource`、`CachedHttpSource`（含 SHA-256 校验与 `--offline`）
- [ ] 实现共享 `WasmModelBridge` / `WasmLogicEval` 与共享语料 resolver，消除 CLI/Web 重复分包加载代码（LRU 上限一致）
- [ ] 构建脚本输出精简 `models-index.json`（≤8MB），实现基于索引 + `spec-packs` 的统一查询桥并用于 Web 与 CLI（确保 `spec-packs` 含 `conclusion`/`scopeNote`/`externalFacts`/`externalFactsArr`/`assumptions` 完整原文与 `params`/`result`，不含 `factHint`）
- [ ] `build-model-data.mjs` 将 `manifest.json`/`catalog.json`/`verification-vectors.json`/`precompute-*` 输出到独立 `qa-data` 目录
- [ ] 打包脚本 / Release 压缩包结构调整（运行时资源与 `qa-data` 分层）
- [ ] 更新 `fetch-artifacts.mjs`（默认运行资源，`--include-qa` 拉全量供 CI/`verify`）及 `pages.yml`（Pages 只取运行资源）
- [ ] 更新 `scripts/prepare-vendor.mjs`、`scripts/verify.mjs`（含 `dist-web` 不含胖清单/测试数据的反向断言）、`scripts/check-wasm-native.mjs`、`scripts/smoke-bridge.mjs`、`scripts/build-wasm.mjs`、`scripts/gen-demo-stories.mjs`、`scripts/sync-upstream.mjs` 中的路径引用
- [ ] 处理 `StaticRunner` / `precompute` 模式与 `cli/sandbox.mjs`：限定为显式开发模式或干净退役（同步类型、CLI 参数与文档）
- [ ] 更新 `tests/unit/static-runner-spec.test.mjs` 与 `tests/unit/selfcheck.test.mjs` 等直读胖清单/向量的单测路径，新增「`listModels`/`getModelSpec` 网络请求只命中精简索引和对应 spec-pack」单测
- [ ] 实测 `dist-web` 体积与网络请求清单（无 >10MB 的索引类 JSON）；本地跑 `npm run verify` 与 `npm run test:e2e` 全绿

### 阶段 2：参数说明原文（去 `factHint`、补 `assumptions`）+ B4 报告指纹 + 人类接口（方案 A）
- [ ] `BridgeMeta.lean` 移除 `factHint` 生成（`paramSpecJson`/`extractOneModel`），`metaJsonOfModel` 与模型 JSON 补 `assumptions` 与 `externalFactsArr` 数组；`types.ts` 同步（去掉 `factHint`，加新数组类型）
- [ ] 清理 `cli/mcp-server.mjs` 描述与 `skills/legal-verifier/SKILL.md`、`docs/bridge-mapping.md`、`docs/STATUS.md`、`docs/competitive-analysis.md` 中的 `factHint` 引用；`SKILL.md` 改为引导读完整原文数组与字段类型
- [ ] 重跑 `npm run build:models` 与 `build:wasm` 确认 24,503 `supported:true` 不回退，`spec-packs` 含完整说明数组，`getModelSpec` 与 `legal_get_model_spec` 原样返回
- [ ] 实现 B4 `reproducibility` 与 `reportHash`：`lib/selfcheck/sha256.ts` 纯同步 SHA-256 + `canonicalJson`（无 `node:crypto`）、`types.ts`/`engine.ts`/`diagnostic.ts` 接入（哈希载荷不含 `textDiagnostic`/`reportHash` 防循环），单测与 `node:crypto` 对拍、同输入两次一致/改参变哈希、`assertConsistency` 更新通过
- [ ] 第④关 `help` 与审阅说明补「卷宗原话核对仅确认文字在卷宗出现、不等于事实证明」文案（保持既有单测包含断言通过）；不加 `evidenceType`/`executionStatus` 字段
- [ ] 新建 `ParamValueInput.tsx` 递归控件覆盖全部 `ParamKind`（含 `allowedNumbers` 下拉、`fun-table` 键值表单、`fn-expr` 预设公式下拉 + 折叠 JSON）
- [ ] `ModelCorpusPage.tsx` 默认用中文表单替换裸文本试算框（保留折叠 JSON 预览），接入 schema 错误内联提示，删除 `{p.factHint && ...}` 并在表单上方展示 `conclusion`/`externalFacts`/`assumptions`/`scopeNote` 四段原文
- [ ] 新增人类审阅报告卡：展示锁定法条原文（标 `quoteVerbatim`/`quoteSourceFile`）、说明原文与参数填入值、模型实算结论、`reportHash` 与版本信息；支持复制 Markdown 与打印样式
- [ ] 更新受影响 e2e 选择器，新增「纯中文控件完成模型试算与结论翻转 + 四段原文可见 + 审阅单与指纹展示 + spec 无 `factHint` 含 `assumptions`」测试（不 skip）
- [ ] 跑 `npm run verify` 与 `npm run test:e2e` 全绿

### 阶段 2b：可视化逻辑搭建器
- [ ] 编写纯函数图模块（`graphToLogicAst` 对齐 `evalLogic` 的 `var`/`lit`/`and`/`or`/`not`/`implies` 与 `extractOneField` 的 `extract`、DAG 环检测、端口类型与元数校验、拓扑分层布局、画布 JSON 导入校验），补齐 `node:test` 单测
- [ ] 实现 `LogicBuilderPage.tsx` 并接入导航：三类节点增删、参数编辑复用 `ParamValueInput`、点击/下拉连线、自动排版、SVG 连线，不新增重型图形库依赖
- [ ] 节点角标与根结论 100% 调 `logicEval`（纯 Lean `evalLogic`）得出，模型值来自 `ModelBridge.run` WASM 原版模型；运行报错与 `logicEval` 错误如实中文展示，TS 不算逻辑真值
- [ ] 内置 2 个虚构案情预置组合模板（断言使用真实存在且三值可解析的模型 id）；实现复制 Markdown 组合审阅单、打印、导出/导入画布 JSON、复制 logic AST JSON
- [ ] 新增不 skip 的 Playwright e2e（预置加载 → Lean 角标与根结论断言 → 改参数/常量结论翻转 → 导出文本断言 → 成环连线被拒绝）；`npm run verify` 与 `npm run test:e2e` 全绿

### 阶段 3：单可执行程序（或便携包兜底）与两种资源模式
- [ ] 用 esbuild 将 CLI/MCP 入口打为纯 JS bundle（去除运行时 TS strip 与多文件相对 import）
- [ ] WASM 实例化统一支持从 `ResourceSource` 字节加载（`wasmBinary` 或缓存 glue 方案由 PoC 结果定）
- [ ] 限时 PoC 对比 Bun `--compile` 与 Node SEA，记录 4 项硬指标（干净环境 CLI/MCP 真跑、WASM 加载、官方 SDK stdio 握手、体积与冷启动）并选定路线（不满足则走回退渠道）
- [ ] 编写可执行构建脚本：优先本机构建出单文件 `sizhi`；若 PoC 判定两种单文件方案均跑不通 WASM，则产出内置 Node 运行时的便携包（启动器同名 `sizhi`），附 PoC 实测数据并在 PR 与文档说明
- [ ] 实现 `CachedHttpSource` 磁盘缓存目录结构（按 commit 分目录）、原子写入、`--offline` 开关与中文错误提示
- [ ] 编写全量离线包打包脚本（可执行 + 全量 WASM + 参数/语料资源 + `skill/` + `LICENSE` + `THIRD_PARTY_NOTICES.md`）与小首包打包脚本
- [ ] 编写 GitHub Actions 三平台二进制构建矩阵配置
- [ ] 本机实测：`env -i PATH=/usr/bin:/bin` 下 CLI pass/reject 退出码、官方 MCP Client stdio 握手与 4 工具调用；干净缓存按需下载→断网复跑；全量离线包 `--offline` 全流程

### 阶段 4：`install` 与 `serve`
- [ ] 核实目标 Agent 官方 MCP 配置路径与 skills 目录规范（实施时查官方文档，支持 `--config`/环境变量覆盖用于测试）
- [ ] 实现 `sizhi install`（备份、合并、幂等、写绝对路径 command）与 `sizhi uninstall`（精准卸载/还原）
- [ ] 在临时伪造 HOME/配置目录写单测覆盖备份、保留他人 MCP、重复执行、卸载还原、非法 JSON 拒绝写入
- [ ] 实现 `sizhi serve`：静态伺服同一份 `dist-web` + 本地 HTTP JSON API + MCP Streamable HTTP（用官方 SDK Transport）+ 回环绑定与 token 鉴权
- [ ] 测试 `serve`：无 token 401/403、官方 MCP Streamable HTTP Client 调通 `legal_selfcheck`（rejected 非错误）、Playwright 在 `serve` 页面完成中文表单试算与自证
- [ ] 提供 `install.sh` / `install.ps1`（含 SHA-256 校验与 `--setup-agent` 选项）与桌面安装器打包配置（记录各安装器实际构建与实机验证范围）
- [ ] 跑 `npm run verify` 与 `npm run test:e2e` 全绿

### 阶段 5：CDN 模式 Skill、演示门面与最终验收
- [ ] 提供静态资源基 URL 直接驱动的轻量客户端入口（本地/内存缓存可配），不依赖本地 `public/` 目录存在
- [ ] 在无本地资源的干净临时目录下，用只含运行时资源的静态 HTTP 服务实测 CDN 模式搜索/取 spec/`run`/`selfcheck` pass+rejected/引文核验全通
- [ ] 更新 `skills/legal-verifier/SKILL.md`：写清 MCP 本地、CDN 沙箱直用公网 WASM、人类网页三条路径及示例；补「常见打回原因 → 对应改法」速查表（按引擎真实 reason/help 核对编写）与第④关原话核对不等于事实证明的提醒
- [ ] 打磨公网 Pages 演示门面文案、下载/安装命令一键复制卡片（不加自由中文自动断案框）
- [ ] 同步 `AGENTS.md`（分层、运行时 vs `qa-data` 目录、新命令、`install`/`serve` 安全约定）、`README.md`、`docs/STATUS.md`
- [ ] 全量执行 `npm run verify`（退出码 0）与 `npm run test:e2e`（全过、含新增用例、无新增跳过）
- [ ] 红线终查：submodule 干净且 commit 匹配、`LICENSE` 无改动、隐私全历史零命中、`lib/` 无 Node/Web 依赖、大 JSON/`.wasm`/二进制未入 git、`git status` 无遗留临时产物
- [ ] 确认开工基线 commit 已建在 `feat/product-architecture-upgrade`（显式 add，未含大 JSON/`.wasm`/`.cache`/submodule 改动），本轮改动分阶段本地 commit 完成且工作区干净（或只剩明确忽略的构建产物）
- [ ] 推送前再次运行 `npm run privacy:check`（含全历史）并确认 PR 文案无本机绝对路径/内网 IP/密钥
- [ ] 执行已获授权交付：`git push -u origin feat/product-architecture-upgrade` 到公开仓 `King-ty/sizhi`，`gh pr create --base main` 开 **1 个 PR**（只开不合）
- [ ] 向用户汇报分支名、PR 链接、CI 运行状态链接与本地验收证据；**停止在合并前**——不 merge PR、不发 Release、不改 `config/artifacts.json`、不触发 Pages 部署（这些须用户另行授权）
