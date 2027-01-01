# sizhi（司直）— 给 AI 法律回答「验真」的规则核验器

> **本地接入** · 首次运行 `sizhi install` 时选择用户级或项目级，默认使用 CLI 和 [通用 Skill](docs/agent-installation.md)（`.agents/skills/legal-verifier/`）。升级沿用已登记的位置。需要 MCP 时选择具体客户端，`--no-skill` 可单独管理 MCP。交互环境可分步选择，脚本环境需指定范围并使用 `--yes`。分级报告可经 `--summary` 与 `sizhi report` 在本机授权范围内回查，详见[报告读取和清理](docs/report-reading.md)。

> **许可证与边界（先读）**
> - 许可证为 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，源码可见许可，非 OSI 开源定义），版权 `Copyright (c) 2026 King-ty`，详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。上游模型库 `lean-cn-law` 以 git submodule 固定版本引用并保持其 Apache-2.0 授权，不把上游源码复制进本仓库。
> - 司直**不是断案大模型**，也不靠关键词猜中文。它让法律 Agent 交论据包自证，也让人类法律工作者绕过 Agent 直接审阅、试算与搭建规则组合（另保留草案对撞预检），全部用**原版 Lean 模型编译代码、纯 Lean 三值公式求值器与哈希锁定全语料**独立核验。它不替代律师、法官或立法审查人员的专业判断。
> - 证据边界：模型真值、参数改未知后的消元重算、连接公式代入求值全部由 Lean 代码执行；**法条引文核对属于文本逐字核验**（去空白严格比对锁定语料并核对法名/条号/版次），不冒充 Lean 内核数学证明。本工具不证明「上游 Lean 模型与中文条文现实语义完全等价」，法条映射仍需法学专家审阅。

## 核心用法

### 1. Agent 论据自证（主打能力，Skill / MCP / CLI / Web 共用内核）

场景：人和 Agent 聊法律问题，Agent 给结论可能算错或引错法条。Agent 把「结论 `C` + 模型论据 `claims` + 三值连接公式 `logic` + 可选引文 `quotes` + 卷宗原话 `caseMaterials`」提交给司直：

- **四项硬指标（任一不过即整体 `rejected` 打回重写，每项附中文 `reason` 与可执行 `help`，没有 `partial` 模糊态）**：
  1. **模型真值一致**：每条论据用原版 Lean 模型真算，输出与 `expectedResult`/`expectedConclusion` 一致（公式代入也只使用模型实算值）。
  2. **Lean 公式代入**：`logic` 由纯 Lean 实现的 `evalLogic`（编译进 WASM 与原生程序）代入各论据实算值求值，结果 `== conclusion` 且不为 `undetermined`（未定不算成立）。
  3. **主法条与引文**。按模型声明自动读取唯一匹配的锁定条文并核对摘要。能自动定位时可省略 `quotes` 或传 `[]`。选模型时先看 `primarySource` 给出的状态和下一步。`quoteVerbatim` 只记录模型原有的逐字比对。仅在 `needs-quote` 时补交同版引文，缺原文、缺同版或正文为空时可独立试算，自证须待补齐重验。历史重建稿列明底本、修正材料和摘要，并注明尚未与独立整合本核对。另附的引文逐条核对，不能替代缺失的主条。报告以 `origin` 分开标明自动来源、提交来源与待补主条。
  4. **卷宗证据锚点**：非 `undetermined`/`null` 参数必须有证据摘录在卷宗原文去空白逐字存在（≥6 字），数值参数的值须出现在摘录数字（含中文数字解析）中。证据不足的参数显式标 `undetermined`/`null` 可豁免原话并进入消元。
- **通过后自动消元**。`keyFacts.critical` 列出关键前提和原话。`irrelevant` 仅表示其余输入不变时，单独缺少这一项不影响结论。`joint` 按来源位置、值和参数语义识别重复事实，记录已重算的组合、替代方案和未覆盖范围。验证完每个单项后，默认另算最多 128 个联合组合。可以选择一个实算方案，不可合并多个方案中的可省略项。
- **双格式输出**：机器可读 JSON 报告（含 `checks`、`keyFacts`、`help`）+ 预排版编译器风文本 `textDiagnostic`（含 `↳` 定位、`^` 标记、`help`、`note` 关键前提区），CLI 默认返回完整结果，MCP 默认提供摘要和按需读取。
- **完整 Agent 闭环**：查模型目录/spec → 组装论据包 → 自证被打回按 `help` 自主修正重试（验证器不做自动重试、不调外部大模型）→ 通过后向用户给准确回答并如实说明关键前提。详见 `skills/legal-verifier/SKILL.md`。

模型覆盖口径：
- 桥接扫描上游全库 `CnLaw` 与 `CnLawNational` 源码模块（非白名单、按 100 模块分片提取、支持断点续跑），用 Lean 元程序读取真实类型并自动生成 JSON 编解码与调用 wrapper：支持 `FactStatus`/`Bool`/`Nat`/`Int`/`String`/`Option`/`List`/元组/结构体、无参枚举（`enum` 字符串）、多分支带字段类型（`adt` `{tag,fields}`）、带类型参数结构体/归纳类型实例化、`Fin n`（`fin`）、`Sum`（`sum`）、`Subtype`（筛出合法枚举/数值子集，运行时 `parseSub` 仍把关）、`optParam`/`autoParam` 默认参数剥离、证明字段自动生成（`checkPropWith` 携带提取期合成的显式 `Decidable` 实例）与依赖字段/顶层依赖分支打包；支持有限可枚举定义域函数真值表（`fun-table`）与无限定义域函数公式 DSL（`fn-expr`，纯 Lean `evalDsl` 求值还原真实 Lean 闭包）、返回值函数参数外提与字段点求值、`Prop` 命题输出判定为三值（`kind:"tri"`, `fromProp:true`）；参数总数上限 64（含外提参数），隐式参数由 Lean 推断，0 参常量模型支持。全部映射类别、DSL 算子语义、Prop 判定与样本合法域规则详见 [`docs/bridge-mapping.md`](docs/bridge-mapping.md)；同类规则即代码、法律形式化语言与 Agent 核验工具横向对比见 [`docs/competitive-analysis.md`](docs/competitive-analysis.md)。
- 模型自带 `quote` 是否逐字不再作为能否接入的条件，统一标 `quoteVerbatim`；给用户看的原文一律由全语料核验器查锁定语料。所有类型可转换模型必须通过通用 schema 样本与预计算组合的原生真跑才标 `supported: true`；wrapper 编译失败子批会自动二分隔离重生成兜底，隔离仍失败或样本运行报错的模型会如实标 `supported: false` 并写明具体原因，不靠跳过失败对拍样本凑数。
- 运行目录与开发验收数据严格分离：`public/model-data/` 只放运行时资源——精简检索索引 `models-index.json`（v2 按法名、版次及模块建字典，含上游结论和日期依据约 4.16 MiB，gzip 约 1.33 MiB，上限 8 MiB）与 123 个 `spec-packs/spec-pack-*.json`（含完整 `params`/`result` 与上游说明原文 `conclusion`/`scopeNote`/`externalFacts`/`externalFactsArr`/`assumptions`），外加锁定语料注册表与分包。参数 `name` 为位置名 `p0/p1`，网页表单上方与 `legal_get_model_spec` 完整展示模型说明原文（不做逐参数位置硬贴）。全量 `manifest.json`、`catalog.json`、`verification-vectors.json` 与 `precompute-*.json` 统一放在根目录独立 `qa-data/`（gitignore，仅供开发者显式 `precompute` 调试与 CI/验收脚本读取）；`dist-web` 与用户运行包**不含任何 `qa-data` 或胖清单文件**（由 `npm run verify` 反向断言把关）。
- 当前构建实测（上游锁定 `c1f95ab18…`，本轮原生 `build:models` 与映射提取实测）可算模型为 **24,503 个**、占全库扫描到的 24,503 个公开 `LegalModel` 常量的 **100%**（`catalog.json` 中 `supported:false` 数量为 **0**，wrapper 首轮编译失败批 0、隔离剔除 0，样本/预计算原生真跑排除 0；每模型 8 组 schema 样本共 196,024 条向量连同预计算组合在 `bridge_native` 上全部 `ok:true`），覆盖 **444** 个法律 ID。当前锁定版本有 23,400 个模型可自动定位主条，另有 1,073 个缺对应原文、29 个缺同版原文及 1 个仅有条文标题。构建阶段与实际提交分别核对。

### 2. 草案对撞与自动证明

工作台的“证明当前草案”与 `sizhi prove workspace.json` 先用 Lean 检查明确的形式化命题，未完成时再实算候选。可使用表单或带辅助函数的 Lean 纯函数模板。数值变量须确认其定义域。浏览器和本地程序使用按需加载的可选组件。详情见[证明范围、输入模板、重放和退出码](docs/collision-proof.md)。

把规则草案（IR 编辑器）映射到上游 Lean 模型参数，真跑模型找两边结论冲突的具体反例；支持 Z3 单线程 WASM 在 Web Worker 里帮出题（不把 SMT `unsat` 称为 Lean 内核证明）、反例最小化、Markdown/JSON 报告下载与 JSON 备份导入导出。默认将成立与不成立互换计作冲突，草案更确定或更不确定的输入单列。严格等价检查把这三类差异都计为冲突，与图谱的 `strict` 校验独立。运行按不同输入计数，整数采用阶梯和阈值邻点抽样。同一次比较可以同时属于有效比较、含未确定值和差异统计，不能相加。取消后可导出已完成部分，简化失败保留原始反例。报告分别记录模型自带引文或说明与声明条款的锁定原文。原文不可得时列明原因，仍可导出，正式自证仍须核实主条。报告明确区分「已穷举全域（当前输入组合域）」「反例已确认」「本轮未发现冲突」。

### 单模型、逐模型和整体组合

工作台默认对照单个模型。选择「逐模型对撞」，可复制同一模型，或从目录添加其他模型。不同节点独立选择固定值、绑定的草案变量、单位和结果转换。每组场景只生成一次。逐模型模式按节点分别记录冲突。

选择「整体组合对撞」后，请明确选取全部满足或任一满足。更复杂的关系可从「逻辑搭建」载入，或粘贴导出的画布 JSON。导入的参数先按固定值保留，检查是否需要改绑变量。每个节点的转换结果传给 Lean 的 `evalLogic` 求根。仅根结论计入组合冲突，任何必要节点失败都会使对应场景的组合比较无法完成。场景中的实际三值未确定仍是有效结果。切换模式保留两套配置，单模型与多模型之间不会互相覆盖。

模型来源、参数映射与组合关系随草案备份保存。多模型报告 JSON 的 `scenes[].values` 对应 `targets.models` 的顺序，`root` 为组合结论。`execution`、`extraction`、`uncovered`、`not-run` 分别表示执行或核对失败、转换失败、未覆盖和未执行。Markdown 展示前 50 个场景以及各比较的差异示例。工作台读入报告时只恢复输入并重新核对模型版本。备份和报告包含场景信息，请妥善保管。

本地可运行 `sizhi collide workspace.json --offline`，源码方式用 `node cli/sizhi.mjs collide workspace.json`。也可将文件名换成 `--stdin`。输入为工作台备份或多模型 JSON 报告。默认按明确相反判冲突，加 `--strict-equivalence` 将所有三值差异计入冲突。默认预算 20000 组，用 `--limit 300` 等下调。默认输出 JSON，`--markdown` 输出可读报告。退出 0 表示本轮已测范围未发现冲突，1 表示确认冲突，2 表示有未完成项或输入错误。2 优先于 1，仍需核对已完成的节点。抽样或穷举结果不提供 Lean 定理证明。

### 嵌套条件与共享引用

在草案「分组表单」中对会员卡选择「外加一层 → 或」，将第二项改成邀请函。再对整个或组选择「外加一层 → 且」，将第二项改成已预约。支持非、蕴含和左右两个整数或变量之间的比较。多条适用条件用且连接，多条例外用或连接。例外优先。

切换到「条件画布」查看箭头。选中使用条件的节点，可引用已有条件或替换某一路输入。新建内容相同的两个条件保持独立，只有明确连接才会共享。修改共享内容时可只改当前引用。模型结果在目标端用参数映射与结果转换取得，独立于草案条件。

旧稿的表达式树可直接读取。开始编辑后 `rule.conditionGraph` 保存节点和端口，`when` 与 `unless` 同步保存供外部工具使用的表达式。二者不一致时拒绝导入。只提供树的外部工具应省略 `conditionGraph`，这样无法保留共享关系。含有效旧扩展字段的条件按只读展示。支持最多 64 层、展开后 4096 项。

### 规则的三种结果

新建草案在 `then`、`else`、`exception` 分别保存适用条件满足、明确不满足、例外命中的结论。三者均可选成立、不成立或未确定。先判例外，再判适用条件。判断未知时仅在可能的分支结果一致时采用共同结果。例外未知且例外输出与一般规则输出不同，结论也保留未确定。反转按钮只翻转 `then` 的成立与不成立。

新备份采用 `version: 2`。旧备份 `version: 1` 不自动升级，保留原先的未确定语义。要比较新规则的效果，可另建三分支副本，独立保存后再试算。

## 网页入口与常用任务

在线地址（手动触发 `pages.yml` 部署）：`https://king-ty.github.io/sizhi/`

首次访问显示产品介绍，回访进入工作台，可直接审阅论据包、检索法条或打开模型试算。通过「默认首页」选择固定页面，改回「自动」即可清除设置。`#start`、`#home`、`#trial` 和其他直达链接始终优先。浏览器禁用存储时仍可手动切换或收藏直达链接。工作台的审阅输入和报告仅在当前页面内存中，刷新即清除，与虚构演示分开。

介绍页提供产品说明、任务入口及安装命令。停留在这里不会预取模型目录、语料、检索包或计算引擎。进入模型库后先读目录，选中模型再请求相应详情和法条，真正试算时加载所需 WASM。模型库、草案对撞和逻辑搭建共用内存目录，按法条分页，每页至多 40 项。用模型全名或 ID 搜索后选中目标，翻页或改关键词会保留选择。静态网页与 `sizhi serve` 都支持通过 `#selfcheck`、`#library`、`#builder`、`#workbench` 直达。

1. **Agent 自证演示**提供两个真实脚本化演示故事——①「Agent 答错期限 → 打回重写 → 按 help 修正 → 再次自证验证通过 → 给用户准确回答」；②「前提消元：单项缺失不影响结论 vs 关键前提，改未知后仍通过」。支持「下一步」逐步或「一键播放」走完 5 步，旁边可直接粘贴/编辑真实论据包 JSON 现场自证。
2. **草案对撞**：原对撞工作台（含 Z3 帮出题）与同页内嵌报告导出区。
3. **法条与模型库**：全库目录检索（精简 `models-index.json` 索引）、锁定语料真实条文原文展示（非逐字 `quote` 单独标注不冒充原文）、表单上方展示四段上游说明原文、**中文友好参数控件**手动试算（覆盖所有 `ParamKind`，支持内联结构校验提示与 `fn-expr` 公式预设下拉）与**审阅报告卡**（区分逐字原文、一键复制 Markdown 审阅单、打印样式），以及单句法条中文原文核对。
4. **逻辑搭建**：可视化逻辑组合搭建器——支持模型节点（复用中文参数控件）、常量节点、且/或/非/蕴含（如果 A 则 B）节点增删连线，自动防回路；所有模型值来自 WASM 原版模型实算，所有逻辑节点角标与根总结论全部交给纯 Lean `evalLogic` 求值（页面脚本不自行算逻辑真值），支持虚构案情预置组合、导出/导入画布 JSON、复制 Markdown 组合审阅单。本页是组合试算，不冒充论据包四关自证 `pass`。

**计算方式**　逻辑搭建器默认在最后一次编辑 300 毫秒后计算，适合连续输入。切到手动后，用「立即计算」触发。刷新视图只将画布滚回起点。模型版本、参数和依赖未变化时复用当前图的有效结果，仅改提取字段会复用原始模型输出。角标显示的每个三值结果均由 Lean 计算。停止后不再安排后续节点，已经进入底层的一次调用可能仍会完成，其输出会被丢弃。待重算、参数未确认或根节点失败时，不能导出当前结论。可随时下载已提交到图中的输入。

**共享条件**　在逻辑搭建器里，节点表单和画布使用同一张图。修改公共节点、增加或移除其输入时，可选择全部修改或仅修改某一处。后者复制从共享位置到本次编辑节点之间的必要路径，保留其余引用。离开搭建器再返回仍保留本页修改。刷新前可显式保存到本机或导出画布 JSON，文件包含模型输入，请妥善保管。用于 Lean 求值的展开公式不替代画布备份。

在窄屏选择模型后，可返回选择位置或直接跳到试算参数。报告的哈希和模型 ID 可按原值复制。画布、宽表和 JSON 在各自区域内滚动，连接节点也可使用起点、终点和端口控件。浏览器回归覆盖 320、390 及 1440 像素三种宽度，运行 `npm run test:e2e -- narrow.spec.ts` 复核。

**核验错误**　`selfcheck` 只有通过与打回两种正式报告。请求非法或执行失败时 CLI 退出 2，错误 JSON 写到标准错误。MCP 返回 `isError: true`，HTTP 对应 400 或 503。错误包含 `stage`、`resource`、`help` 和不带案卷原文的 `completedChecks`，没有 `overall`。修复输入或恢复同版资源后再由调用方提交。资源齐备而论据不符时仍为正常打回。

**网页外观**　顶部的显示器、太阳、月亮按钮分别表示跟随系统（默认）、浅色和暗色。选择保存在当前站点并在同源标签页之间同步。浏览器禁用存储时切换仅在当前页面生效。打印报告自动使用浅色，返回后恢复屏幕外观。

试算与对撞在本机执行。草案工作区用浏览器 IndexedDB 独立保存多份草案。新建、复制、切换模型、重新生成示例或导入备份都会创建一份独立草案，同一模型可以保留多个版本。切换草案时按标题选取，删除须确认。旧版 `rule-sandbox-workspace-v1` 仅在迁移时读取，原数据保留。自证输入和案件快照不随草案自动保存。

每份新草案同时记录上游提交、目标法源、版次、模型说明、参数签名与返回结构。遇到旧稿目标下架、签名或说明变化时，先核对差异，再明确确认迁移副本。只按同一版条款中唯一的 Lean 原名、完整类型与单位建议复用映射。缺少旧签名、字段变化或无法确定时需重新绑定，原稿保留。旧稿不自动替换为默认示例。

另一标签页已保存或删除同一份草案时，先另存本页副本或明确加载另一版本。若浏览器禁止存储、空间不足或正在提示“未保存”，离开页面前可导出当前单份 JSON 备份。备份未加密，请自行妥善保管。

## 联网与离线使用

默认 `online` 优先使用有效本地文件，缺少必需资源时才下载。`sizhi config get` 查看偏好，`sizhi config set network offline` 改为联网前询问，`sizhi config set network online` 恢复默认。`--offline` 只影响这次启动。两种策略都不会把查询、论据或报告发送给资源端。

资源缺失时，终端显示用途、来源和可知大小。输入 `y` 仅同意当前文件，`a` 同意这次命令所需的同源基础文件，默认取消。授权不启用可选扩展。本地网页在请求缺失文件时询问。无人值守时返回 `authorization_required`，CLI 退出 2，HTTP 返回 428，MCP 返回可转达的授权请求。拒绝或等待没有核验结论。见 [Agent 授权流程](skills/legal-verifier/SKILL.md)。

`sizhi resources update` 按新清单更新本机用过的基础资源。换源后必须先核对目标清单，来源地址和缓存目录的指定方法见[资源更新](docs/resources.md#更新已用资源)。

## 从源码启动

构建模型运行时需安装与锁定上游兼容的 Lean 和 Emscripten。已有当前可信资源包时可按[交付物校验](docs/resources.md)导入，跳过本地编译。仓库锁定的 v0.4.0 归档缺少标准版的检索、图及上位法依据，不能直接用于本次标准版。

```sh
git clone --recurse-submodules https://github.com/King-ty/sizhi.git
cd sizhi
npm ci
npm run build:models
npm run build:wasm
npm run prepare:vendor -- --profile standard
npm run build && npm run preview:static
# 或 npm run dev 本地开发预览
```

## 本地单文件 `sizhi`、一键接入 Agent、`serve` 与离线包（无需预装 Node）

本轮将 Node SEA 单文件可执行程序作为正式打包路线（限时 PoC 同时实测了 Bun `--compile` 与 Node SEA，两者都通过了干净环境 WASM/CLI/MCP 测试，按体积与原生运行时稳定性选 Node SEA；PoC 数据见 [`docs/local-execution-and-cdn.md`](docs/local-execution-and-cdn.md)）。

### 下载或本地构建与安装

开发者可参考[性能回归与交付验收](docs/performance.md)。`npm run perf:smoke` 检查确定性指标，`npm run perf:compare` 交替比较两份检出，`npm run perf:release` 在本机打包后解开最终归档实跑。

```sh
# 已准备标准资源后本地打包
npm run package:local     # 小首包和标准离线包保存在 release-dist/packages/
# 已备齐三个扩展并校验后可选
npm run package:local -- --with-extensions    # 另提供 SQLite、Z3、Lean 证明三个独立包
npm run package:local -- --profile full      # 完整离线版

# 在解压后的发行包目录内安装（自动校验包内 SHA256SUMS）：
bash install.sh --prefix ~/.local --setup-agent --scope user
# Windows PowerShell
powershell -ExecutionPolicy Bypass -File .\install.ps1 -SetupAgent -Scope user
```

安装脚本只在指定 `--setup-agent`（PowerShell 用 `-SetupAgent`）时接入 Agent。首次接入默认只装通用 Skill。指定客户端可安装到专用目录，例如 `--agent cursor`（`-Agent cursor`）。加装对应 MCP 用 `--with-mcp`（`-WithMcp`），仅注册 MCP 用 `--no-skill`（`-NoSkill`）。首次交互会单独询问报告保存许可。脚本无人值守时显式指定范围并加 `--yes`（`-Yes`），这不会开启报告保存。取消接入不影响已安装的 CLI。只需预览接入计划时直接用 `sizhi install --dry-run` 并指定范围。

- 直接运行二进制：`./sizhi --version`、`./sizhi selfcheck <bundle.json>`（退出码 `0`/`1`/`2`）。
- 多份自证用 `./sizhi selfcheck a.json b.json c.json --compact`。按输入顺序返回 `sizhi-selfcheck-batch` v1，`results[]` 含从 0 起的 `index`、文件名 `source`、`status`、`exitCode` 和 `report` 或 `error`。任一读取、格式或运行错误退出 2，其余有打回退出 1，全通过退出 0。加 `--text` 分段看诊断。单份沿用原协议，`--stdin` 一次只读一份，不能与文件混用。
- [通用 Skill、Claude 共享目录、独立 MCP 和旧安装升级](docs/agent-installation.md)
- 安全接入 Agent（`install` / `uninstall`）：目标三选一——`--scope user`（全局用户级）或 `--scope project [--project-dir <目录>]`（项目级，Claude Code 写 `<项目>/.mcp.json`、Cursor 写 `.cursor/mcp.json`、VS Code 写 `.vscode/mcp.json`），或直接 `--config <配置文件> [--skill-dir <目录>]` 显式指定；不默认写全局，`--agent auto` 遇到多个候选不擅自多选。默认打印中文计划（含目标配置/Skill 路径、备份位置与重启 Agent 提醒），支持 `--dry-run` 零写入预览；交互终端询问确认，非交互环境必须显式传 `--yes` 才写盘，`--json` 输出纯 JSON。安装前做带时间戳的备份（不覆盖旧备份），并写安装记录文件 `<配置>.sizhi-install.json` 或共享目录旁的 `legal-verifier.sizhi-install.json`（记录写入条目与文件 SHA-256 哈希）：有记录且未改过的条目可直接升级（如换新版二进制路径）；来历不明或被改过的同名条目/Skill 文件默认拒绝覆盖（交互确认或 `--force` 才覆盖，覆盖前备份）。卸载只锁定单一目标：未改动项正常删除，被改过或无记录的项只给「保留 / 清除」两档（交互询问默认保留；非交互默认保留、`--force` 清除），逐项输出 `keptItems`；只清理记录内且未改动的 Skill 文件（含 `SKILL.md` 与 3 个示例），原有配置文件绝不删除，仅本次新建且清空后的配置文件会移除。写入 `command` 为二进制绝对路径、`args: ["mcp"]`，保留其他配置与 CRLF/缩进格式；测试只用临时目录。
- 桌面安装器配置：`packaging/windows/inno-setup.iss` 与 `scripts/build-macos-pkg.sh` 作为发行打包配置提供（桌面图形安装器不作为本地硬验收）。三平台二进制构建工作流 `.github/workflows/build-exe.yml` 仅支持 `workflow_dispatch` 手动触发，不会自动创建 Release 或部署 Pages。
- **npm 辅助渠道（如实说明）**：本仓库 `package.json` 当前保持 `"private": true`（防止误发 npm registry）且版本号为 `0.4.1`，npm registry 上目前没有可直接 `npm install -g sizhi` 的官方包；有 Node 环境的源码使用者在本地仓库执行 `npm link`（`package.json` 已配置 `"bin": { "sizhi": "cli/sizhi.mjs" }`）可链接出本地 `sizhi` 命令（Node 22 下可用 `NODE_OPTIONS=--experimental-strip-types`，或直接运行 `npm run sizhi -- ...`，Node 24 原生支持类型剥离）。若未来正式发布 npm 包，需所有者去掉 `private` 并另行授权发布。

### 两种资源获取模式（运行时资源与 `qa-data` 分离）

1. **小首包（实测约 38MB tar.gz，只含二进制与安装脚本，不含模型 WASM）**：首次调用时从静态资源基 URL 按需下载对应 `.wasm` 分包、参数分包或语料分包，下载时按 `resource-hashes.json` 做 **SHA-256 fail-closed 校验**并原子写入本地磁盘缓存；后续命中缓存直接复用，`--offline` 断网复跑。
   ```sh
   ./sizhi selfcheck bundle.json --base-url https://king-ty.github.io/sizhi/ --cache-dir ~/.cache/sizhi/http-cache
   ./sizhi selfcheck bundle.json --offline --cache-dir ~/.cache/sizhi/http-cache   # 断网缓存复跑
   ```
   （也可用环境变量 `SIZHI_BASE_URL`、`SIZHI_CACHE_DIR`、`SIZHI_OFFLINE=1`。）
2. **全量离线包**：内置同级 `resources/`（含 `model-data/` 精简索引、参数分包、全部锁定语料分包和全部 84 个 `.wasm` 分包；**不含任何 `qa-data`**），二进制放在任意目录都能自动找到同级 `resources/`，支持 `--offline` 强制离线自证、引文核验与本地服务，适合律所/司法内网隔离环境。

### `sizhi serve` 本地一体化服务

`./sizhi serve [--port 4321] [--dist-dir dist-web]` 默认只监听回环地址 `127.0.0.1`（拒绝非回环绑定如 `0.0.0.0`）：

- 启动时生成随机本地 token（写入权限 `600` 的会话文件并打印到终端）；所有 `/api/*` 与 `/mcp` 请求无 token 一律返回 `401`。
- 同时提供：① 同一份 Web UI 静态页面（浏览器访问 `http://127.0.0.1:<端口>/?token=<token>`，浏览器内 WASM 直接算模型；发行包内置纯前端 `web-ui/` 产物，二进制自动从同目录 `web-ui/` 加载，`--offline` 离线包直接读同级 `resources/`，小首包走本地缓存或 `--base-url` 指定资源源；若未带网页静态文件也不影响 API 与 MCP 启动）；② 本地 HTTP JSON API（`/api/models`、`/api/spec`、`/api/run`、`/api/selfcheck`、`/api/quotes/verify`，与本地 CLI 共用同一套 `WasmModelBridge` 与用例层）；③ 用官方 MCP SDK `StreamableHTTPServerTransport` 实现的 `/mcp` MCP Streamable HTTP 端点（无会话无状态模式，请求头 `Authorization: Bearer <token>`）。

本地 `GET /api/models` 默认只返回一页，最多 50 条。旧调用方请读取 `models` 并用 `nextCall` 作为下一次查询参数，直到其为 `null`。同条模型尽量放在一页，页长可能小于上限，不能以条数判断结束。参数 `query` 或 `text`、`lawId`、`includeUnsupported` 用于筛选，`limit` 取 1–200，`offset` 从 0 开始。`detail` 支持 `basic`、`summary`（默认）、`full`。例如 `GET /api/models?query=民法典&detail=basic&limit=30`。仅已鉴权的本地 HTTP 调用可显式传 `all=true` 读取筛选后的全部模型，此时不能指定 `offset` 或 `limit`。静态站点读取自己的目录资源。

### Agent 免装 exe：CDN 模式直接用静态站 WASM

有 Node 环境的 Agent 沙箱无需下载二进制，可直接从静态资源站 URL 加载运行：

```sh
# 纯内存缓存 + SHA-256 校验（不写当前目录文件，沙箱无持久盘也能跑）
node --experimental-strip-types client/index.mjs selfcheck <bundle.json> --base-url https://king-ty.github.io/sizhi/ --memory
# 磁盘缓存跨进程复用（也可用 sizhi remote ... 调用同一入口）
node --experimental-strip-types client/index.mjs selfcheck <bundle.json> --base-url <静态站URL> --cache-dir /tmp/sizhi-cache
```

注意：指向公网 `https://king-ty.github.io/sizhi/` 时，要求该站已部署新版运行索引 `model-data/models-index.json`；若线上 Pages 仍是旧部署，客户端会返回明确的中文 404 提示（fail-closed，不拿旧格式硬凑）。可在本地或自有镜像静态站指向已构建的运行时资源测试（`npm run verify:cdn` 即自动起仅含运行时资源的静态 HTTP 源完整实测）。

## 开发者从源码全量构建与验证

环境：Node.js ≥ 22.13（在 Node 24 上开发验证）、与上游一致的 Lean 4 工具链（`third_party/lean-cn-law/lean-toolchain`），历史原文重建需要 Python 3.10 或更新版本（可设置 `PYTHON` 指定解释器），交叉编译 WASM 还需 Emscripten。

```sh
git submodule update --init third_party/lean-cn-law
npm ci
npm run build:models     # 分批补编缺失上游模块 .olean/.c + 全库分片提取 + 原生桥接可执行（.cache/bridge/bin/bridge_native）+ 模型/语料数据
EMSDK_ROOT=/path/to/emsdk npm run build:wasm   # 复用 .cache 的 runtime/Init 静态库缓存，产出懒加载 WASM 分包（单包 ≤15MB）与 wasm-packs.json
EMSDK_ROOT=/path/to/emsdk npm run build:z3-wasm
EMSDK_ROOT=/path/to/emsdk npm run build:proof # 可选，锁定工具链和原版模型
npm run verify:proof                          # 需要已经构建证明组件
node scripts/gen-demo-stories.mjs              # 用真实 WASM 执行生成演示故事与 examples（会实跑校验通过/打回/消元预期）
npm run verify           # 隐私与全历史检查、tsc、oxlint、全部单测、引文哈希核对、原生/WASM 全量向量对拍与 Lean 公式对拍、CLI 示例与静态构建
npm test                 # 单元测试（node:test，tests/unit/*.test.mjs）
npm run test:e2e         # Playwright 浏览器端到端（端口 4185）
npm run verify:exe       # 打包后单文件二进制端到端验收
```

测试分层、CI 门禁、发行包跨平台验收清单与虚拟机/CUA 实测方法详见 [`docs/testing.md`](docs/testing.md)。

分层说明：
- **编译层**：`build:models` 生成原生桥接可执行与模型/语料数据（`BridgeMeta.lean` 只做元数据提取与包装生成；`BridgeRuntime.lean` 含纯 Lean 参数编解码与 K3 求值器）；`build:wasm` 把可算模型编成多个懒加载 `.wasm` 分包（首包为 `bridge_models.wasm`，其余 `bridge_models_pN.wasm`），每个分包导出 `bridge_call_c`（跑模型）与 `logic_eval_c`（跑 Lean 公式求值）；`build:z3-wasm` 编 Z3 WASM。
- **网页打包层**：`npm run build`（Vite）只把 `public/` 拷贝进 `dist-web/` 并打包前端代码，不编译 `.wasm`。
- **分层与运行时层**（L4 宿主 → L3 用例 → L2 纯函数端口 → L1 适配 → L0 Lean/WASM）：
  - `lib/`（L2/L3 纯函数核心）零 `node:*`、零浏览器 DOM 全局、零 `web/` 与 `adapters/` 反向依赖（含 `lib/search/` 双引擎检索纯函数与 `lib/graph/` 图分桶编解码与查漏纯函数）：`lib/bridge/` 定义 `ModelBridge`、`ResourceSource` 端口与 `IndexModelBridge`（只读 `models-index.json` + 按需读对应 `spec-pack`），`lib/selfcheck/` 为自证内核（报告新增只读 `reproducibility` 与 `reportHash` 复现指纹字段，由纯 TS 同步 SHA-256 `lib/selfcheck/sha256.ts` 计算；不证明法律解释本身正确），`lib/logic-builder/` 为搭建器纯函数图转 AST 模块，`lib/app/usecases.ts` 为 L3 共享用例编排。
  - `adapters/`（L1 适配层）实现 `ResourceSource`（`LocalFsSource`、`CachedHttpSource`（SHA-256 校验、原子写磁盘缓存、`--offline`）、`FetchResourceSource`、纯内存哈希校验源 `HashVerifyingMemorySource`），并提供跨端共享的 **`WasmModelBridge`**（通过 `ResourceSource` 取 `.wasm` 字节实例化模型分包，LRU 上限统一 8，`logicEval` 走包 0 的 `logic_eval_c`）与共享语料解析器。Node 专属实现放 `adapters/node-*.ts`。
  - 宿主薄适配：`web/wasm-loader.ts` 与 `cli/node-runtime.mjs` 只负责组装 `ResourceSource` 与加载环境对应的 glue 工厂（网页动态 URL `import()`；源码 Node 从本地/缓存路径加载；打包单文件通过构建期静态 `glueRegistry` 内嵌全部 84 个 glue 工厂，无需外部 `.mjs`）。因此网页、CLI、MCP、`serve` 与打包二进制运行同一套 `.wasm` 分包，均不需要安装 Lean。

上游版本固定在 `third_party/lean-cn-law` submodule，并记录在 `config/upstream.json`；升级用 `npm run upstream:sync -- --to <commit>` 手动执行并审阅差异，不直接改 submodule 内源文件。生成的模型 JSON、语料分包和 `.wasm` 不入 git，只通过 Release 产物包 `sizhi-artifacts-*.tar.gz` 分发。构建桥接与演示故事脚本见 `scripts/`，验收记录与实测状态见 `docs/STATUS.md`。

## CLI 与 MCP 速查

CLI（退出码 `0`=pass、`1`=rejected、`2`=格式/运行错误）：

```sh
npm run verify:claim -- list 行政许可法 --compact          # 默认列可算模型，--all 含全库目录不可算项
npm run verify:claim -- spec <modelId> --compact
npm run verify:claim -- run <modelId> '[35,"negated"]' --compact
npm run verify:claim -- selfcheck skills/legal-verifier/examples/selfcheck.example.json --compact
npm run verify:claim -- selfcheck <bundle.json> --text      # 直接打印编译器风 textDiagnostic
cat bundle.json | npm run verify:claim -- selfcheck --stdin --compact
```

全文检索、关系图查漏与可选 SQLite FTS5 引擎一键安装（详细设计与口径见 [`docs/search-and-graph.md`](docs/search-and-graph.md)）：

```sh
./sizhi search 哺乳 --limit 5                    # 默认 scan 原文精确扫描（支持中文条号归一化、--json、--scope、--law-title）
./sizhi gaps --model <modelId> --json           # 关系图查漏：默认 strict=false 仅提示（strictOk=null）
./sizhi gaps --model <modelId> --strict         # 无效 ID 使查漏未完成，只有全有效且无未覆盖的已映射 supporting 才严格通过（否则退 1）
./sizhi search-engine status                   # 查看默认 scan 包与可选 SQLite FTS5 引擎状态
./sizhi search-engine install sqlite --dry-run  # 预览在线一键安装计划；确认后加 --yes 执行（交互终端可直接确认）
./sizhi search-engine install sqlite --from-file release-dist/sizhi-sqlite-search-pack.tar.gz --yes  # 离线包一键导入（免手动解压/复制）
./sizhi search-engine remove sqlite --yes       # 卸载已安装 SQLite 索引（保留目录内其他文件）
```

MCP 调用 `legal_selfcheck` 时，传 `{ "request": { … } }` 默认只返回[本次摘要](docs/report-reading.md)，包含 `overall`、实算结论、失败项和关键前提计数、实际联合范围、`reportId` 与下一页参数 `nextCall`。把 `nextCall` 原样交给 `legal_read_report`。可直接按编号取单项证据或完整命题。读取不会重新核验。需要原格式时传 `reportView: "full"`。显式指定旧开关 `includeTextDiagnostic` 也兼容原格式，传 `false` 省略诊断正文。独立的 `POST /api/selfcheck` 保持原有完整输出。

#### 哪些事实可以从结论说明里省略

自证通过后，司直沿结构字段、列表下标和当前分支逐项重算。对能置为未知或无值的字段，`keyFacts.joint` 记录实际检查过的组合。对其他参数，`keyFacts.dependence` 默认在总计 128 组取值内检查完整的有限域。联合检查需要覆盖相应的笛卡尔积。遇到能改变总结论的值会报告实算反例。普通检查不读取证明组件。

对没有穷尽的字段，可以通过网页勾选 Lean 证明，或用以下命令。证明由本地组件执行。模型声明按需加载，离线缺资源时仍需单独授权。

```sh
sizhi selfcheck bundle.json --prove-dependence --proof-progress > first.json
sizhi selfcheck bundle.json --resume-dependence first.json
sizhi selfcheck bundle.json --prove-dependence=all
sizhi selfcheck bundle.json --no-prove-dependence
```

宿主设置 `SIZHI_DEPENDENCE_PROOF=auto` 后默认尝试证明。MCP 和 HTTP 可在 `request` 同级传 `proveDependence` 布尔值单次覆盖。只有穷尽且结论不变（`exhausted`）或内核证实不变（`proved`）的那一行允许从必要前提里省略。各行不能拼用，原有必填参数和证据仍须提交。未证明、未覆盖、预算不足和执行故障均保留该项。[证明组件与分包](docs/collision-proof.md)说明检查范围和资源限制。

**证明范围与进度**　启用证明后默认尝试最多 32 个命题。单项和联合命题各算一次，从交给内核时计数。获取、校验和准备资源不计数。未证出也算一次。消元证明不按耗时截断。网页可跳过当前项或停止，CLI 可用 Ctrl+C 中止证明并保留主报告。加 `--proof-progress` 时逐条进度以 JSON 写入标准错误。

核对 `keyFacts.dependence.proofBatch.items` 中的参数位置、尝试与复用标记、结果和原因。若 32 个单项已证明，最后一个联合命题尚未尝试，仍须保留联合条件。已有反例见 `dependence.checks`。主核验结果与 `reportHash` 独立于本轮进度。完整快照重算普通核验，不包含可选证明进度。

用户要求全做时，网页可选“尝试全部适用命题”或“继续全部剩余项”。MCP 和 HTTP 在 `request` 同级传 `"proofMode": "all"`。续跑仍需提交相同输入和 `proofResume`，取自摘要的 `proofBatch.continuation` 或完整报告的 `keyFacts.dependence.proofBatch.continuation`。MCP 请在同一会话内继续。CLI 可在同一台机器上用 `--resume-dependence` 读取完整或 `--deduplicate` 生成的去重报告。普通置未知和取值重算各保留 256 组限制，开启可选证明后按完整候选清单安排证明。联合证明按实际可纳入的组构造，仍会报告参数结构或表达式超限。

网页续跑凭据仅在当前标签页有效，最多保留最近 32 份。本机首次需要续跑时在配置目录生成随机密钥 `proof-receipt.key`，不自动保存材料或报告。只有同一密钥、相同材料、模型、上游、命题和证明环境才能复用已完成项。凭据失效时重新核验。报告和凭据仅交给受信任的接收者。

例如，空名单与未提供名单可能得到不同类型的输出。替换后的输入违反模型约束，或按原提取方式无法得到唯一三值时，相应记录进入 `joint.unavailable` 或 `dependence.checks[].unavailable`。这些组合不支持省略建议。已预留预算的有限域仍检查后续取值，发现真实反例便给出新结论。原始输入本身违反约束时仍会打回。

`legal_list_models` 和本地 `/api/models` 都先在指定法名、法律 ID、版次、条款和模型 ID 范围内查目录。没有直接结果才补查上游结论。例如“联合办理”会命中说明文字，返回 `matchMode=conclusion`、`matchedFields` 和补查原因。直接结果翻到末尾时不会切换检索方式。要检索锁定条文与说明其他字段，请使用 `legal_search`。

目录的 `models` 是直接查询结果，`relatedModels` 是同法、同版、同条的其他线索，优先同款。主列表使用 `nextCall`，关联列表使用 `relatedNextCall`，二者均应原样传回。若目录版本变化，重新从第一页开始。`edition` 为原始日期，`canonicalEdition` 为可核实的标准版次或原值。仅在有唯一、当日有效的明确状态依据时默认优先该版。没有此类依据时保留各版，检查 `editionPolicy`。指定 `edition=all` 查看全部，指定具体日期查匹配版。详见[目录与版次](docs/search-and-graph.md#目录与版次)。

`legal_list_models` 的 `detail` 有三档。只找模型位置用 `basic`，默认 `summary` 附上游结论原文。两档均仅读紧凑索引。`full` 按需取本页引文与来源，分包缺失会报告失败。旧版 v1 索引仍可用 `basic` 或 `full`，要读取默认摘要请重建或更新匹配的资源。查到模型后再用 `legal_get_model_spec` 看原始参数与完整说明。

MCP 启动：`npm run mcp`（stdio，默认 WASM 引擎）。共 7 个只读工具：`legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_read_report`（按需读报告）、`legal_selfcheck`（`rejected` 作为正常结果返回，不标 `isError`；schema 非法才标 `isError: true`）、`legal_search`（全文检索，默认 `scan`，可选 `sqlite-fts5`）、`legal_check_gaps`（关系图查漏，默认 `strict: false` 时 `strictOk` 为 `null`）。旧的 `legal_verify_answer_text` 与关键词/启发式整段核验已移除。

另有独立工具 `legal_request_snapshot`。仅用户明确要求保存该次核验时，Agent 才能发起请求。用户在本机决定是否包含材料、密码加密和保存位置。默认快照只保留运行环境与摘要，复算需另提供原输入。请将文件摘要另行保存，勿把密码交给 Agent。

#### 组件与跨平台快照

```sh
./sizhi component status
./sizhi component install sqlite --dry-run
./sizhi config set search-engine scan
./sizhi snapshot save input.json
./sizhi snapshot replay review.sizhi.zip --receipt review.sizhi.zip.sha256 --input input.json --offline
```

初始默认 Scan。按偏好选择的 SQLite 不可用会给出原因并改用同版 Scan。单次显式要求 SQLite 时直接报告缺件或版本错误。安装、更新、移除、快照范围与原环境复算见[组件和快照指南](docs/components-and-snapshots.md)。

#### 资源缺失时的行为

模型目录、参数、独立试算、核验、检索和图谱按需读取。独立试算返回 `sourceVerification: "not-checked"`，仅表示本次没有核验法源，不能把结果当成自证通过。语料登记表缺失时可继续试算，依赖原文的核验会报告错误。补齐同版文件后，在同一个 MCP 会话或本地服务中重新提交即可。网页可点击“重新读取语料”。并发操作共用加载，程序不会自动反复重试。更换发行版本时需切换整套资源。

#### 具名调用模型

`sizhi spec` 与 `legal_get_model_spec` 的 `params` 按原位置返回 `index`、兼容标签 `name`、上游原名 `originalName`、原类型 `originalType` 及可用性 `nameStatus`。当所有位置都标记为 `original` 时，网页 JSON、`run`、HTTP、MCP 和自证中的 `args` 可写成具名对象。参数识别区分大小写，不从注释猜参数名。

以本版 `art42GeneralTimeLimit` 为例，`{"flag":"negated","value":35}` 等价于 `[35,"negated"]`。`value` 的证据仍用 `argIndex: 0`。请始终按当前版本签名提供参数。上游更名、缺少可靠原名、同名、匿名或未带新元数据的旧版模型包，仍可按位置调用。更名验收可在 `npm run build:models` 后运行 `node scripts/check-source-binders.mjs`，只在临时目录编译样本。

#### 入口参数检查

CLI 使用 `--law-title`，MCP 与 HTTP JSON 使用 `lawTitle`。例如 `sizhi search 赔偿 --law-title 劳动合同法`。未知字段如 `law_title` 会返回错误和拼写提示，即使请求同时含有正确字段也不会自动更名或扩大查询。HTTP GET 另保留 `q` 作为 `query` 的别名，不得同时传两者。GET 和命令行布尔值只认 `true/false/1/0`，JSON 和 MCP 只接受真正的布尔值。检索 `limit` 在 1 到 200 之间，`offset` 在 0 到 1000000 之间，均为整数。模型的结构体字段逐字匹配。输入错误返回 HTTP 400、MCP 工具错误或 CLI 退出码 2。

### 对撞返回值的判断方式

在工作台选定希望比较的字段、元组位置或列表下标。三值可直接使用，布尔值默认将 true 映射为成立，可选择反转。整数需要指定草案里的数值变量、比较方向与一致的单位。例如 `direct3` 的第二行第二项对应路径 `[1, 1]`，将草案变量“实际年龄”与该值按年比较。返回结果的次序与含义以模型说明为准。多个条件可用全部成立或任一成立组合。

输入变量未知或可选返回值为空时保留未确定。列表下标越界、非法字段、执行错误与未覆盖输入单独计数。没有可比较的返回项时仍可在模型库试算。保存的映射与报告包含 `resultExtract` 对应的判断条件。
