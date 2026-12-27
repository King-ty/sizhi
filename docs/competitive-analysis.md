# 竞品与相关工作分析：规则即代码、法律形式化与 Agent 输出核验

> 定位：面向项目维护者与潜在合作者的横向研究参考。
> 核对时间：2026-12。方法说明：优先引用官方文档、官方仓库 README、正式标准文本与同行评审论文/预印本原文；第三方横向分析只作线索并在引用处注明。商业闭源产品的内部实现未公开处不作臆测。各项目版本与状态随时间变化，引用时以链接原文为准。

---

## TL;DR（先读这一页）

1. **有相关工作，而且分布在四个原本不相通的赛道**：① 法律形式化语言与编译器（Catala、L4、Blawx、Ergo、LegalRuleML/DMN）；② 规则即代码与政策模拟平台（OpenFisca、PolicyEngine、荷兰 RegelRecht PoC）；③ 商业法律 AI 检索/生成（Lexis+ AI、Westlaw AI 等 RAG 路线）；④ 给 LLM/Agent 输出做「确定性核验/拒绝层」的新赛道（QWED、QWED-Legal，以及更早的 Logic-LM 神经符号研究范式）。
2. **和司直定位最像的不是 Catala 或 OpenFisca，而是 QWED-Legal**——两者都主张「LLM 的话不可信、证明不了就拒绝（fail-closed）」，都提供 SDK/本地运行和 MCP/工具集成。但能力边界差别明显：
   - QWED-Legal 自我定位为「确定性拒绝层，**不是法律推理引擎、不是法律真值来源**」，只算日期、赔偿上限等窄类计算；它的 `CitationGuard` 只查引文格式、**没有案例库**，格式匹配也返回 `verified=False`；部分约束用 Z3 或查表。
   - 司直直接调用上游 **24,503 个原版 Lean 法律模型**（本仓库已完成 **24,503/24,503 = 100%** 自动 JSON/WASM 接入，覆盖 444 个法律 ID）算模型真值，用纯 Lean 的 K3 三值求值器算连接公式，并对 **SHA-256 锁定的官方法条语料（428 个法律/规范实体、21,082 个 `.md` 文件）** 做逐字存在核验与法名/条号/版次核对，外加卷宗原话证据锚点和**反事实消元（区分无需核对与关键前提）**。司直同样没有判例法权威数据库，判例推理不在其边界内。
3. **Catala / L4 / OpenFisca 与司直更多是上下游互补，不是正面替代**：它们解决「怎么把法条写成机器能跑的形式规则」，面向建模者/律师/立法技术部门；司直解决「已经形式化的规则模型怎样被 Agent 无损调用，以及 Agent 给出的法律判断怎样被机器验真」。Catala 的**默认逻辑（条件-例外覆盖）与律师可读文学编程 PDF**、L4 的**道义逻辑（义务/禁止/许可）、时间状态机与元规则优先级**、OpenFisca/PolicyEngine 的**人口级微观模拟与时间参数树**，都是司直刻意不做或不如它们专门的领域。反过来，把已有形式化模型自动封装成 WASM + JSON Schema 并以「论据包自证 + 证据分级 + 关键前提消元」交付给 Agent，是司直最鲜明的差异点。
4. **Agent-native 不是司直独有口号**：L4 官网已提供 API/MCP 部署与 skill 市场；荷兰政府 MinBZK 的 RegelRecht PoC 已经实现了 MCP Server（`execute_law` 等工具）和跨法条 YAML 规则执行；QWED 生态也有 MCP 与 Agent 工具调用护栏。司直的差异在于 **MCP 工具返回的不是单次计算结果或 LLM 解释，而是「四道机器硬指标裁决 + 编译器风诊断 + 关键前提清单」的可证伪闭环**。
5. **共同的根本难题谁都没完全解决：自然语言到形式化的转换 gap**。QWED README 坦承其自然语言/逻辑路由用 LLM 做形式化翻译且翻译本身未被验证；RegelRecht PoC README 也写明目前规则多由程序员借助 LLM 翻译。司直的诚实做法是：把「中文→参数/公式/卷宗定位」交给调用方 Agent（Skill 引导），机器侧绝不用关键词或概率猜真伪，只认原版模型真算、Lean 公式求值与原文逐字比对——**机器保证「若按这些参数与模型，结论确实成立且引文确实是法条原文」，不保证「Agent 选参数时就没理解错你的案情」**（后者由消元报告把关键前提显式交给人核对）。

---

## 1. 先把司直自己放在正确的位置上

为避免拿不同层级的产品硬比，先明确司直的三层结构：

- **底座（依赖的上游，不是竞品）**：[`lean-cn-law`](https://github.com/lean-cn-law/lean-cn-law)，Apache-2.0，中国法 Lean 4 形式化模型与定理库。`LegalModel` 是 Lean 中的结构体，包含法条出处、说明和原版计算函数 `expected`；上游作者为模型建立并证明了大量 Lean 定理，但**不是每一个 `LegalModel` 都附带一个单独的定理证明**，更不能说「跑一遍模型等于数学上证明了中国法全部语义」。司直通过 submodule 锁定上游 commit（当前 `c1f95ab…`）使用其原版编译代码。
- **桥与执行层（司直原创工程）**：用 Lean 元程序读取每个 `LegalModel` 的真实签名，自动生成 JSON 解析与序列化 wrapper；本轮实现全库扫描 24,503 个模型 **100% `supported:true`**（隔离剔除 0、样本/预计算原生真跑排除 0），编译为 **84 个懒加载 WASM 分包（最大 7.21MB）**与原生桥。连接公式与 JSON 公式 DSL 都在纯 Lean（`BridgeRuntime.lean`）里实现并编进 WASM/原生。映射规则详见 [`bridge-mapping.md`](bridge-mapping.md)。
- **应用与核验层**：两条主线——
  - **Agent 论据自证**：论据包（结论 C + 模型论据及声称输出 + 连接公式 `logic` + 法条引文 + 卷宗原话）→ 四项硬指标（①模型真值与声称一致；②纯 Lean `evalLogic` 结果等于 C 且非 `undetermined`；③引文逐字命中锁定语料且法名/条号/版次一致；④非未知参数有 ≥6 字卷宗逐字摘录、数值参数值与摘录数字一致）→ 只有 `pass` / `rejected` 两态；全过才做**反事实消元**（`tri`→`undetermined`、`option`→`null` 重跑原版模型和 Lean 公式），输出 `keyFacts`（无需核对/关键前提）与编译器风 `textDiagnostic` 和逐项 `help`。提供 stdio MCP（4 个只读工具）、CLI（退出码 0/1/2）与纯静态网页（无需后端服务器）。
  - **草案对撞工作台**：用上游模型对草案 IR 做真值对撞，并用 Z3 WASM 辅助出题；报告明确区分三类证据（已穷举全域/反例已确认（非全域无冲突证明）/本轮未发现冲突），不把 Z3 的 `unsat` 称为 Lean 内核证明。
- 司直自身许可证：`MITNC-1.1`（`Copyright (c) 2026 King-ty`，见 `LICENSE`）。

---

## 2. 全景地图：四类相关工作与司直的关系

| 赛道 | 代表项目 | 一句话定位 | 与司直的关系 |
| --- | --- | --- | --- |
| A. 法律规则形式化语言与交换标准 | **Catala**、**L4**、**Blawx**、**Ergo (Accord Project)**、**LegalRuleML**、**DMN** | 给法律专家/建模者一套比自然语言更精确、能被机器执行或推理的语言/格式 | 多为**上游互补**（生产规则模型）；司直消费的是 Lean 模型，不另造立法 DSL |
| B. 规则即代码与政策模拟平台 | **OpenFisca**、**PolicyEngine**、**RegelRecht PoC（荷兰 MinBZK）** | 把税法、社保、补贴等写成可执行公式/规则包，做模拟、测算或跨法执行 | 部分互补（模拟测算 vs 单案论断核验）；RegelRecht 与司直在「法律规则 + MCP」上方向相近 |
| C. 商业法律检索 AI（RAG 派） | **Lexis+ AI**、**Westlaw AI-Assisted Research**、**Ask Practical Law AI**、Casetext 等 | 在私有法律数据库上检索 + 生成带引用的法律研究答案 | 相邻而非替代：它们强在判例库与广域检索，司直强在计算型规则与证据链的确定性核验 |
| D. LLM/Agent 输出确定性核验层与神经符号验证 | **QWED / QWED-Legal**、Logic-LM 类研究、Guardrails AI / NeMo Guardrails（护栏类） | 在 Agent/LLM 输出交给下游或用户之前，用求解器/代码引擎/规则做检查与拦截 | **赛道最接近**；其中 QWED/QWED-Legal 是最直接的对照对象 |
| （上游底座） | **上游 `lean-cn-law`**（Lean 4 法律模型库） | 用定理证明器构建可复用的法律规则模型与定理 | 司直直接依赖的上游，不属竞品 |

---

## 3. 第一类：法律规则形式化语言与交换标准

### 3.1 Catala（INRIA / 法国规则即代码学术旗舰）

- **基本信息**：法国国家计算机科学研究院（Inria）发起的法律领域专用语言（DSL），Apache-2.0（见 [GitHub 仓库](https://github.com/CatalaLang/catala)）。已进入 1.x 版本阶段（见 [opam 包页](https://opam.ocaml.org/packages/catala/)），有 `clerk` 构建系统、VS Code 扩展、LSP、格式化工具与测试工作流（[Catala Book](https://book.catala-lang.org/)）。
- **他们是怎么做的**：
  - **文学编程（literate programming）**：文件里既有官方法条自然语言原文段落，也穿插对应的代码块；编译后可生成**给律师看的 PDF**，让法学专家直接按法条顺序审阅代码与条文的对应（[仓库 README Concepts](https://github.com/CatalaLang/catala)）。
  - **默认逻辑（default logic）作为一等特性**：核心是 Lawsky 的 *A Logic for Statutes* 中的「条件定义（definition-under-conditions）」——先给一般定义，再写条件、再给例外覆盖（exceptions / priority）。这正好对应法律「原则—但书—例外」的结构（同上 README）。
  - **Scope（作用域）与状态化变量**：以 `scope` 组织一组输入/输出和局部规则，支持变量多状态、动态作用域调用、模块系统等（[Catala Book 目录](https://book.catala-lang.org/)）。
  - **多后端代码生成**：通过 `clerk.toml` 的 `backends` 配置生成 **OCaml、Python、C、Java** 源码库并附对应运行时 `libcatala`，由使用方把生成代码集成进自己的应用（官方向导示例明确展示 `backends = ["ocaml", "c", "java", "python"]`，见 [Project building and deployment](https://book.catala-lang.org/en/3-2-compilation-deployment.html)）。
  - **形式验证边界要说清**：Catala 编译器强调「按构造忠实（faithful-by-construction）」的文学对应，并提供测试套件；README 链接了「编译器部分认证的形式化证明」审计入口，1.0.0 包说明提到包含向证明后端生成验证条件（verification conditions）的 verification 插件（见 [ocaml.org/p/catala/1.0.0](https://ocaml.org/p/catala/1.0.0)）。这属于**编译器认证与验证条件生成的持续工程**，不等于每个用 Catala 写的法律命题都自动获得 Lean 内核定理证明。
- **强项**：法条原文与代码并排可审阅，在「规则建模者和律师如何对齐法条与代码」上做得最细；默认逻辑与「原则—但书—例外」结构贴合；多后端产物易于嵌入传统系统。
- **局限/边界**：本身是一种**建模 DSL 和编译器**，交付物是目标语言源码库（需要用户自己写胶水代码集成，官方文档也明确说明）；领域上最擅长社会法/税法这类算法化程度高的规范，不内建判例检索库或卷宗事实抽取；不提供「给定 Agent 的论据包，按模型+公式+原文+证据四关判 pass/rejected 并消元」的核验协议。
- **与司直的核心差异**：Catala 面向「**写规则的人**」，司直面向「**用已有规则模型的 Agent 与使用者**」。司直不生产新的立法 DSL，而是把上游 Lean 模型自动包装成 JSON/WASM 并加一层自证核验。未来若要扩模型源，理论上可以把 Catala 编译出的确定性模块作为额外后端封装到 `ModelBridge` 接口后面，但参数类型桥接与来源标记需要单独适配，且要如实标明模型来自 Catala 而非上游 Lean。

### 3.2 L4（Legalese / 新加坡 SMU 计算法研究谱系）

- **基本信息**：L4 最初源于 Legalese 与新加坡管理大学计算法中心（CCLAW）等合作的研究谱系（见 [Legalese 介绍](https://legalese.com/posts/2021-09-01-legalese-smu-cclaw-research-programme)），现由 Legalese 推进工具化与生态，官方页面声明 **Apache-2.0 开源**（[legalese.com/l4](https://legalese.com/l4)）。早期 IDE/核心实现可见 Haskell + TypeScript 技术栈（[smucclaw/l4-ide](https://github.com/smucclaw/l4-ide)）。
- **他们是怎么做的**：
  - 官方把 L4 定位为一种**规范/建模语言**（类似 Alloy、TLA+ 的定位），把合同与法律看作状态转换系统与决策规则：规则受优先级等**元规则（meta-rules）**支配，承认自然语言中义务、未知项与解释空间的存在，讨论过三值逻辑（ternary logic）处理未知/未定义值以及用 SAT 求解做静态分析（[L4 设计哲学文档](https://l4-documentation.readthedocs.io/en/latest/docs/returning-L4-and-law.html)）。官方文档亦有义务/禁止/许可（道义逻辑）与时间逻辑示例入口（[L4 文档站](https://l4-documentation.readthedocs.io/en/latest/)）。
  - 当前官网强调「L4 是一种法律编程语言与神经符号工具集」：可以用电脑**检查、运行、求解、解释**规则；提供 VS Code 扩展（内置 `l4` CLI 与 Legalese AI 自动形式化）、浏览器编辑器，并把规则一键部署为「Chat with rules」、**API 或 MCP**；还提供面向 Claude、Codex 等 AI 的 **skill 市场**以及共享规则编码社区 **Legalese Commons**（[legalese.com/l4](https://legalese.com/l4)）。
- **强项**：对法律里「道义模态（应当/可以/不得）、时间、规范冲突优先级与元规则」的建模意识比纯 if-else 更贴近法教义学；已经把 AI 辅助形式化（auto-formalization）、MCP 部署和 Agent skill 纳入产品形态。
- **局限/边界**：规则仍需法律专家编写或 AI 辅助自动形式化后再审阅；官网并未声称「规则天然等于法条真义」——自动形式化工具产出仍须使用场景校正；没有看到其以「Lean 内核 + 原版 Lean 法律模型大规模自动编解码」为执行底座的公开架构。
- **与司直的核心差异**：L4 在往「**写规则 + AI 帮你写 L4 规则 + 规则 API/MCP**」的平台方向走；司直在往「**上游已有 Lean 模型的全量消费 + 对 Agent 给出的论据包做确定性自证与前提消元**」走。两者在 Agent 接口形态（MCP、skill）上相似，在模型来源、证明内核和「论据包四关核验」机制上不同。**L4 是最值得持续跟踪的「规则 DSL + Agent-native」对手/合作方。**

### 3.3 Blawx（可视化声明式规则积木 + s(CASP)）

- **基本信息**：由 Jason Morris 开发的网页端 Rules as Code 工具，MIT 许可证（见 [Lexpedite/blawx GitHub](https://github.com/Lexpedite/blawx)；[论文 *Blawx: Web-based user-friendly Rules as Code* (CEUR 2022)](https://ceur-ws.org/Vol-3193/paper4GDE.pdf)）。
- **做法与特点**：用户通过拖拽可视化积木把法律规则写成声明式逻辑，后台转成 **s(CASP)**（一种支持目标导向推理、否定即失败与非单调推理的回答集编程变体）执行，输出能回溯到具体规则的推理路径解释，并支持假设性场景探索（hypothetical reasoning）。优势是对非程序员相对友好、解释链清晰、适合规则知识表示实验（如加拿大养老金法 OAS 片段示例）；论文与项目自身定位为**原型/实验平台**，在性能规模、工程成熟度、与 Lean 这种定理证明内核的关系上与司直不同——s(CASP) 给出的是逻辑程序推演及解释，不是 Lean 内核证明项检查，也不直接挂接 24,503 个上游 Lean 模型或哈希锁定官方法条原文库。

### 3.4 Accord Project / Ergo（智能合同模板，Linux Foundation）

- **基本信息**：Linux Foundation 托管的开源智能法律合同框架，含 **Cicero**（合同自然语言模板）、**Concerto**（数据模型，`.cto`）与 **Ergo**（合同可执行逻辑），Apache-2.0（[accordproject/ergo](https://github.com/accordproject/ergo)）。
- **做法与特点**：合同被建模为「模板文本 + 类型模型 + 触发请求→响应/新状态/事件（state/request/response/emit）」的状态机。一个很有特色的点是 **Ergo 编译器本身用 Coq 定理证明器编写**（解析用 OCaml），并大量使用 **Q\*cert** 做类型检查与代码生成，默认编译到 JavaScript 在 Node.js 引擎中执行（以上均见 [ergo README](https://github.com/accordproject/ergo)；论文见 [arXiv:2112.07064](https://arxiv.org/pdf/2112.07064)）。
- **与司直的差异**：Ergo 面向**商事合同条款的执行与状态变更**（如体积折扣合同按累计采购量触发折扣），核心强在模板与合同生命周期；司直面向**成文法规则模型的单案参数求值与 Agent 论据核验**。Ergo 的 Coq/Q\*cert 编译器路线值得尊重（编译器实现本身的证明工具背景很强），但它与司直一样，真正要面对的仍是「自然语言条款到形式化模板/参数的映射是否忠实」这一人工与方法论问题。

### 3.5 LegalRuleML 与 DMN（标准/交换格式，不是完整证明系统）

- **LegalRuleML**：OASIS 于 2021 年 9 月正式批准的 Core V1.0 标准（[OASIS 正式文本](https://docs.oasis-open.org/legalruleml/legalruleml-core-spec/v1.0/os/legalruleml-core-spec-v1.0-os.html)、[批准公告](https://www.einpresswire.com/article/552506614/oasis-open-approves-legalruleml-core-v1-0-standard-for-legislation-contracts-and-case-law)，[TC 仓库](https://github.com/oasis-tcs/legalruleml)）。它扩展 RuleML（XML Schema / Relax NG），专门表达法律规范的**义务/许可/禁止（deontic）、可废止性与优先级（defeasibility）、时间维度和法条来源元数据**。定位是**跨系统交换法律规则的形式化标记语言**：XML 本身不自带执行引擎，要推理还需外接逻辑推理系统（研究文献如 [*Enabling Reasoning with LegalRuleML*, arXiv:1711.06128](https://arxiv.org/html/1711.06128v2)）。与司直区别：司直的参数/公式 JSON 是**桥接运行时协议**，不是公开立法交换标准；若未来需要与政务规则库互操作，LegalRuleML 更像可对接的「上游交换格式」而不是司直的直接竞品。
- **DMN（Decision Model and Notation，OMG 标准）**：OMG 制定的通用决策建模标准，提供决策需求图（DRD）、**决策表**与表达式语言 **FEEL**，定位是业务决策设计与实现之间的标准化桥梁（[OMG DMN 官网](https://www.omg.org/dmn/)、[DMN 规范页](https://www.omg.org/spec/DMN/1.5/About-DMN)）。Drools、Camunda 等提供可执行实现（工业界用于审批、核保、风控）。DMN 强在决策表标准化与业务可视化，但不是专门处理法条冲突/宪法位阶/可废止规范体系的语言，也不带定理证明内核。

---

## 4. 第二类：规则即代码与政策模拟平台

### 4.1 OpenFisca（法国政府起源的微观模拟标杆）

- **基本信息**：2011 年由法国政府发起，用于把法国社保/税收规则编码成可计算模型；核心引擎 `openfisca-core` 开源许可证为 **AGPL-3.0**（[GitHub 仓库](https://github.com/openfisca/openfisca-core)、[LICENSE 原文](https://github.com/openfisca/openfisca-core/blob/master/LICENSE)）。官方文档在 [openfisca.org/doc](https://openfisca.org/doc/)。
- **他们是怎么做的**：
  - **公式即 Python + 参数即 YAML**：每种规则写成带类型的变量（input/output variable）和 Python 公式（基于 NumPy 做向量化）；税率、档位、门槛等放在 YAML **parameters 树**里，按日期轴（instant/period）记录历史取值与税率档位（`ParameterScale` 等，见 [Parameters 文档](https://openfisca.org/doc/coding-the-legislation/legislation_parameters.html)）。
  - **实体与关系**：围绕「个人—家庭/税收单元—家庭户」等实体建模，公式在实体间聚合（这也是它比单点函数模型更贴近家庭福利计算的地方）。
  - **测试与改革模拟**：用 **YAML tests** 写测试用例和期望输出（[OpenFisca test 文档](https://openfisca.org/doc/openfisca-python-api/openfisca_test.html)），支持 **Reform（改革包）** 在不覆盖现行规则的前提下替换部分公式或参数来测算改革效果；提供 **Web API**（`openfisca serve`，默认端口 5000）做远程计算与参数查询，也支持在调查人口数据上做大规模**微观模拟**（microsimulation）。
- **正确性靠什么保证**：靠 Python 类型/Mypy 检查、YAML 测试用例、人工审阅与社区国家包维护——属于「测试驱动 + 工程审查」路线，不是 Lean/Coq 定理证明内核逐次验证。
- **与司直的差异**：OpenFisca 的目标是「**税法福利模拟与改革测算**」，强在时间维度参数、实体聚合、人口微观模拟和成熟国家生态；司直的目标是「**判断一个具体法律论断能否在规则模型和法条原文上被证明成立**」。两者在「把法律算成数字」上有交集，但 OpenFisca 不做 Agent 论据包核验、不做四关 pass/rejected、不做反事实消元；技术上 OpenFisca 以 Python 服务端运行且核心许可证为强 copyleft 的 AGPL-3.0，司直模型与桥可离线编译进浏览器本地 WASM 分包（上游 Apache-2.0、桥 MITNC-1.1）。

### 4.2 PolicyEngine（面向公众与政策研究的微观模拟产品）

- **基本信息**：基于 OpenFisca 技术栈发展起来的税收与福利政策模拟平台；2022 年把 `openfisca-core` fork 成 [`policyengine-core`](https://github.com/PolicyEngine/policyengine-core)（见官方说明 [*From OpenFisca to PolicyEngine*](https://www.policyengine.org/uk/research/from-openfisca-to-policyengine)）。国家模型包覆盖英、美、加、以、尼日利亚等（README 列出 `policyengine-uk`、`policyengine-us`、`policyengine-canada`、`policyengine-il`、`policyengine-ng`），PyPI 标注 AGPL 许可证（[policyengine-core PyPI](https://pypi.org/project/policyengine-core/)）。
- **做法与差异**：在 OpenFisca 式参数/变量引擎上叠加估算微观数据集、统一的改革参数 API、Python 包与 REST API 和面向普通用户/研究者的**网页政策模拟器**，用来测算「某项减税/补贴改革让财政多花多少钱、各收入组受影响多少」。与司直几乎不冲突：它是宏观/政策测算工具，司直是单案法律规则与 Agent 输出核验工具。它对司直的启示是「参数有日期版本与单位语义、模型有统一国家包接口」的工程价值——司直目前参数单位只做启发式标注（`unit`），模型主要按锁定单一上游 commit 提供，时间版本由上游多版本模型各自建模。

### 4.3 RegelRecht PoC / 荷兰「机器法」（MinBZK/poc-machine-law）

- **基本信息**：荷兰内政及王国关系部（MinBZK）开展的机器可读法规概念验证（Proof of Concept）。README 顶部明确说明**该 PoC 仓库即将归档**，代码保留可读，后续新版本在 RegelRecht 生态与新演示站点推进（[MinBZK/poc-machine-law](https://github.com/MinBZK/poc-machine-law)）。
- **他们是怎么做的**（均来自该仓库 README）：
  - **Machine law 规范**：把法律中的计算与流程规则（如养老金 AOW 累积公式、医疗补贴、房租补贴、社会救济法参与法、行政复议/诉讼程序 AWB、选举法、刑法部分条文等）写成结构化的机器可读规范（`/laws` 下的规范文件），同时提供 **Python 引擎和 Go 引擎**（Go 后端为默认选项之一，可切换）。
  - **测试与界面**：带行为测试（behaviour tests）、Playwright UI 测试、模拟脚本、面向市民的解释网页与管理后台，并接入 LLM（默认 Claude 或荷兰政务 LLM VLAM.ai）生成解释/问答。
  - **MCP Server（重要：和司直思路重合）**：通过 Streamable HTTP 暴露 MCP（遵循 2025-03-26 规范），提供工具 **`execute_law`**（按参数执行法律）、**`check_eligibility`**（资格判断）、**`calculate_benefit_amount`**（补贴金额计算），资源 `laws://list`、`law://{service}/{law}/spec`、`profile://{bsn}`，以及 `check_all_benefits`、`explain_calculation`、`compare_scenarios` 等 prompts，供 AI Agent 直接调用。
- **诚实边界（他们自己写明的）**：README 在「Het Probleem」一节明确写着：**目前库里的法律大多由程序员（借助 LLM 帮助）转写成 `machine law`**，理想状态是这些机器法解释作为法学家审阅的起点；跨规则系统执行、质量验证仍是持续目标，路线图里还列着「法律死锁/循环检测」等未竟项。也就是说，它有 MCP 与跨法执行，但底层正确性主要靠规范解释器与测试，**不是 Lean 内核模型执行，也不是定理证明级保证**。
- **与司直对比**：在「让 AI Agent 通过 MCP 查/算法律」这一点上和司直高度同频，且跨法程序流程（行政救济 AWB 等）和市民可读解释界面值得参考。司直的不同在于：①模型直接来自原版 Lean 编译代码并编进 WASM/原生执行，接口 schema 全自动从类型提取；②Agent 不只是「调法律拿结果再让 LLM 写解释」，而是要**拿一组声称结论与证据回来交司直裁决 pass/rejected**，裁决过程不再让 LLM 参与；③法条引文直接对哈希锁定的官方文本逐字核验，而不是信任 LLM 转述。

---

## 5. 第三类：商业法律 AI（RAG 路线）与实证可靠性证据

- **代表与做法**：LexisNexis 的 **Lexis+ AI**、Thomson Reuters 的 **Westlaw AI-Assisted Research / Ask Practical Law AI**，以及 Casetext 等，主流路线是**检索增强生成（RAG）**：从庞大的判例、法规与实务资料库检索片段，喂给大模型生成法律研究结论并附上来源链接。优势是**判例法覆盖、多法域覆盖、检索广度与工程成熟度**——这是任何纯形式化规则库（包括上游 `lean-cn-law` 与司直）都不具备的。
- **为什么不能只靠 RAG + 引文链接保证正确**：斯坦福 RegLab/HAI 的预注册实证研究 [*Hallucination-Free? Assessing the Reliability of Leading AI Legal Research Tools*](https://arxiv.org/abs/2405.20362)（Magesh, Surani, Dahl, Suzgun, Manning, Ho；正式发表于 *Journal of Empirical Legal Studies* 22(2), 216–242, 2025，DOI [`10.1111/jels.12413`](https://doi.org/10.1111/jels.12413)）用预注册的 202 个法律查询实测了三家商业工具，论文摘要结论是：
  - 各商业法律 AI 工具的**幻觉率在 17% 到 33% 之间**（各工具间存在差异）；
  - 虽然幻觉相比通用聊天模型有所减少，但厂商宣称 RAG「消除」或「避免」幻觉甚至保证「hallucination-free 引文」的说法被证明是**夸大的**；
  - 论文还指出 closed-source 系统给系统性评估带来的困难，并强调法律职业者**监督与核验 AI 输出**的责任仍是开放问题。
  更直观地说：RAG 能保证「给你一段真法条/真判例链接」，却保证不了「模型解释这段文字时用对了条件、算术和逻辑推导没错、引文真的支持这句结论」。司直的四关里第③关（逐字核验）单独看也只做文本核对，但和①②关（原版模型真算 + Lean 公式代入求值）叠起来，堵的正是「引文是真的、但结论不是从这条推出来的」这类 RAG 常见失败。
- **与司直的关系**：不是非此即彼。现实中最合理的架构是 **RAG/检索库负责找材料与判例 + 司直这类核验层负责可计算规则与引文文本的确定性把关 + 律师负责最终裁量**。商业 RAG 工具也有做简单计算器或日期小工具，但没有把「上游 2.45 万个形式化法律模型 + 三值连接逻辑 + 锁定语料逐字核验 + 反事实消元」统一进一套开放的本地协议。

---

## 6. 第四类：给 LLM/Agent 输出做确定性核验的层（赛道最重叠）

### 6.1 QWED 核心（通用确定性核验层）

- **基本信息**：QWED（Query With Evidence & Determinism），Apache-2.0，由 Rahul Dass 等维护（README 明确写着目前只有一位核心维护者）。以 Python 库（`pip install qwed`）、CLI、自托管 FastAPI 服务（Docker 镜像）提供，带 TypeScript / Go / Rust SDK（[QWED-AI/qwed-verification](https://github.com/QWED-AI/qwed-verification)）。
- **核心做法（均据官方 README）**：
  - **确定性引擎矩阵**：Math（SymPy 符号计算）、Logic（Z3，对 QWED 约束 DSL 做证明/找反例）、SQL（SQLGlot 解析查注入/破坏性语句/模式）、Code（Python AST 白名单模块与内建名检查；其他语言只查危险模式且永不 admit）、Schema（JSON Schema）、Symbolic（CrossHair 在断网只读 Docker 沙箱里跑反例搜索，只给反例不给证明）。外加 Stats/SecureCode 沙箱执行（明确声明「代码跑通不等于验证通过」）。
  - **Fail-closed 原则与「证明了什么 ≠ 应该放行什么」分离**：返回 `DiagnosticResult`，把 `status`（`VERIFIED` / `UNVERIFIABLE` / `BLOCKED`，`VERIFIED` 带证据承诺哈希 `proof_ref`）和 `admission`（`ADMIT` / `BLOCKED`，在验证记录里为 `ADMIT`/`DENY`）**分开**：例如 `DELETE FROM users WHERE id=1 OR 1=1` 能被 SQL 引擎确定性证明「含破坏性/永真注入结构」，于是 `status=VERIFIED` 但 `admission=BLOCKED`。这种区分非常清晰，值得肯定。
  - **证据记录与签名**：定义 `Verification Context v1.0/v1.1` 结果记录格式，`v1.1` 带服务端签名，配套审计链与 Dashboard；GitHub Action 支持 SARIF 输出。
  - **Agent 安全护栏**：9 个 policy guards（shell 命令与路径 `SystemGuard`、配置密钥、检索上下文、MCP 工具定义投毒扫描 `MCPPoisonGuard`、数据外泄与驻留等）以及 `qwed-mcp` 等集成包。README 同时诚实提醒：策略护栏匹配不到规则不等于「命令是安全的」。
  - **README 公开承认的边界与已知缺陷（很重要）**：
    - 证明的是给定或提取出来的形式命题，**不检查用户真实意图（intent）**；
    - **自然语言检查（`/verify/natural_language`、`/verify/logic`）靠配置的 LLM 把文本翻译成形式语句，该翻译本身不被验证**；自然语言/逻辑结果在语义未确认（`query_semantics_verified`，issue #585 尚未实现）时不予 ADMIT；
    - README 还公开记录了一处 logic 路由把「按模型翻译出的约束证明为真」标为 `VERIFIED` 但不予 admit 的已知不一致（issue #320、#581），以及历史上引擎曾出现过把假命题判为 `VERIFIED` 的可靠性 bug（已在安全公告和每次发版运行的 soundness eval 中回归测试）——这体现了「把求解器接给 LLM」路线真实的工程复杂度，也说明坦率标注边界比宣传「100% 防幻觉」重要得多。

### 6.2 QWED-Legal（法律子项目——与司直最像的对手）

- **基本信息**：独立包 [`qwed-legal`](https://github.com/QWED-AI/qwed-legal)（Python `qwed-legal`、TypeScript `@qwed-ai/legal`），Apache-2.0，另有 GitHub Action 及 QWED 家族 MCP 集成（[官方概览文档](https://docs.qwedai.com/legal/overview)）。
- **官方自我定位（原文要点）**：「Deterministic rejection layer（确定性拒绝层），**不是** legal reasoning engine / source of legal truth / 律师替代品 / 法律研究助手」。放在 LLM 或工作流输出与下游法律行动之间，`LLM -> QWED-Legal -> 只放行通过核验的窄类计算声明`。
- **10 个 Guard 的真实分工与证据分级**（官方 README 表格原文数据）：

  | Guard | 官方标注等级 | 实际做什么 | 关键限制（官方写明） |
  | --- | --- | --- | --- |
  | `DeadlineGuard` | `DETERMINISTIC` | 结构化起算日 + 期限（如 `"30 business days"`）的日期/工作日/节假日运算，支持美欧英澳等部分国家/州节假日表 | 必须结构化、无歧义；锚点不是签约日等无法推出基准日时返回 `UNVERIFIABLE`；支持某些期限解析，不等于证明适用法域规则正确 |
  | `LiabilityGuard` | `DETERMINISTIC` | 赔偿上限百分比、分层金额等数值计算 | 仅限支持的数值输入 |
  | `StatuteOfLimitationsGuard` | `MIXED` | 对内置「各法域时效年限查找表」（如加州合同违约 4 年等）做日期算术比对 | 查找表本身标 `PARSED`（查表解析），**不是权威法条证明** |
  | `ContradictionGuard` | `MIXED` | 对已建模的少数条款类别做确定性 **Z3 SAT/UNSAT** 矛盾检查 | 未建模输入 fail-closed |
  | `ClauseGuard` | `PARTIAL / HEURISTIC` | 有限文本条款一致性/矛盾检查（显式走 Z3 的路径才是确定性） | 有限启发式，部分非完整形式证明 |
  | `CitationGuard` | `PARTIAL / HEURISTIC` | 检查判例引文格式是否符合支持的 reporter 模式 | **没有判例数据库**，格式合法也只返回 `format_valid=True`、`status="unverifiable_authority"`、`verified=False` |
  | `JurisdictionGuard` | `PARTIAL / HEURISTIC` | 管辖法律/法院地选择的结构化组合检查 | 启发式/结构化规则 |
  | `IRACGuard` | `PARTIAL / HEURISTIC` | IRAC 论证结构（事实/规则/分析/结论环节）检查 | 只核论证结构形式，不证明法律推理正确 |
  | `FairnessGuard` | `HEURISTIC / FAIL-CLOSED` | 反事实替换的公平性信号（依赖外部 LLM 客户端） | **永不返回 `verified=True`** |
  | `ProvenanceGuard` | `DETERMINISTIC` | 内容哈希完整性、AI 披露元数据、模型白名单与时间戳策略 | 查来源标记与哈希，不查法律内容 |

  每次检查返回 `verification_trace`，每一步标 `evidence_type`：`DETERMINISTIC`（只有它的 `is_proven()` 为 True）、`PARSED`、`INFERRED`、`HEURISTIC`、`UNSUPPORTED`，可导出 JSON 供审计。**这套「只把确定性步骤算作证明、其余显式降级」的分级设计，和司直区分 `quoteVerbatim`、`keyFacts`、对撞三类证据的理念非常接近，属于值得互相学习的共识设计。**

### 6.3 司直 vs QWED / QWED-Legal：逐项硬对比

| 维度 | QWED 核心 / QWED-Legal | 司直（sizhi） |
| --- | --- | --- |
| 核心哲学 | Fail-closed：证明不了的不放行；`status`（验证是否成立）与 `admission`（是否放行）分离 | `pass` / `rejected` 两态，无 `partial` 模糊态；打回给中文 `reason` 与可执行 `help` 由调用方 Agent 决定是否重试 |
| 主要核验对象 | 通用数学、Z3 逻辑、SQL、代码 AST、JSON schema、Agent shell/MCP 安全护栏；法律侧限日期、赔偿额上限、少量条款矛盾与时效查表 | 成文法规则模型（上游 24,503 个 `LegalModel`，本轮 100% 接入、444 个法律 ID）+ 三值连接逻辑 + 法条原文 + 卷宗事实摘录；另有草案规则冲突对撞 |
| 「法律规则真值」从哪来 | 通用引擎（SymPy/Z3/日期库）或内置小查表；README 明确说**不是法律推理引擎、不是法律真值来源** | 直接运行**原版上游 Lean 模型的 `expected` 函数编译机器码**（WASM 或原生），不让 Z3/SymPy 替代模型真值（Z3 只在草案对撞里辅助出题并明确证据分级） |
| 多前提连接逻辑怎么算 | Z3 逻辑（SAT/UNSAT）等求解器；README 公开记录了 logic 路由已知问题 #320/#581 与安全公告历史 | **纯 Lean `evalLogic`（K3 Kleene 三值语义）编译代码执行**，TS 只传 JSON 不自行算公式；第②关要求结果 `== conclusion` 且非 `undetermined` |
| 法条引文/判例核验 | `CitationGuard` 只查格式，无判例库，权威 `verified` 恒为 `False` | 有**成文法哈希锁定官方语料**：428 个法律/规范实体、21,082 个 `.md` 文件；引文去空白逐字命中 + 法名/条号/版次核对；模型自带非逐字 `quote` 诚实标 `quoteVerbatim: false` 只供参考（本轮实测恰有 19,350 个模型 `quote` 逐字核验通过）。**判例法权威库同样没有** |
| 证据链与审计 trace | `verification_trace` 每步标 `evidence_type`（仅 `DETERMINISTIC` 算证明）+ 可签名 `Verification Context`、`proof_ref` 哈希承诺 | 结构化 `checks`（四关各自 `actual/expected/reason/help`）+ 纯函数生成的编译器风 `textDiagnostic`（`↳` 定位、`^` 标记、`note` 前提区）+ `keyFacts`；目前无服务端密码学签名 |
| 反事实消元 / 关键前提区分 | 法律包里有 `FairnessGuard` 做反事实文本替换但只作启发信号；核心层无「逐个把参数改未知重算原版规则模型判断前提是否关键」的机制 | **硬指标全过后自动做参数消元**：逐个把 `tri`→`undetermined`、`option`→`null` 重跑原版 Lean 模型与 Lean 公式，分 `irrelevant`（无需核对）与 `critical`（关键前提，附原话出处），并在通过报告里提醒必须如实告知用户 |
| 中文/自然语言→参数谁负责 | 提供自然语言路由，由配置的 LLM 做形式化翻译且承认翻译未被验证、语义未确认不 admit | **不内置自动断案翻译器**：由调用方 Agent 在 Skill 指导下生成 `args`/`logic`/`quotes`/`evidence`，然后必须拿这四关的确定性结果说话。与 QWED 一样不解决「语义理解全自动正确」，但输出裁决完全可复算、不靠 LLM 互评 |
| Agent 接入形态 | Python SDK、LangChain 工具封装、自托管 HTTP API、GitHub Action、`qwed-mcp` 等生态包 | stdio **MCP**（4 个只读工具 `legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck`，`rejected` 作正常结果不标 `isError`）、CLI（退出码 0/1/2）、SKILL.md、纯静态网页模型库手动试算 |
| 部署形态与依赖 | 核心确定性 guard 本地 Python 运行；服务端/沙箱路线需 Python/FastAPI/Docker（CrossHair 沙箱需 Docker），完整协议服务带 API key/签名密钥等配置 | 模型与求值器编译为**浏览器可直接加载的 WASM 分包**（懒加载 LRU 缓存），纯静态托管（如 GitHub Pages）即可完整自证与试算，**零后端服务器**；Node CLI/MCP 也直接加载同一 `.wasm`，使用方机器无需安装 Lean |
| 许可证 | Apache-2.0（核心及 `qwed-legal`） | 自身 `MITNC-1.1`；上游模型库 Apache-2.0 |

**一句话总结这组对比**：QWED 强在「跨行业确定性引擎与策略护栏的总成 + 密码学签名证据格式 + `status`/`admission` 分离」，并且对自身未解决的形式化翻译问题非常诚实；司直强在「**真正调用大规模上游形式化法律模型本体，并把模型真值、K3 逻辑、官方成文法逐字原文、卷宗数值证据和关键前提消元拧成一次闭环**」。在司直更看重的成文法计算型论断核验上，司直核验得更深；在通用代码/SQL/工具调用安全护栏和密码学证明记录上，QWED 覆盖得更宽。

### 6.4 神经符号研究范式与通用 LLM 护栏（邻近参照）

- **Logic-LM（Pan et al., 2023）**：研究论文 [*Logic-LM: Empowering Large Language Models with Symbolic Solvers for Faithful Logical Reasoning*](https://arxiv.org/abs/2305.12295)（逻辑推理基准上的经典神经符号框架）。做法是 LLM 把自然语言题面转成一阶逻辑、逻辑编程、SMT 或约束满足格式，交给相应求解器推理解答，失败时利用求解器反馈做自我修正。它是「LLM 提议、符号引擎裁决」范式的代表，验证了**如果形式化正确，符号求解可避免大量推理幻觉**；但形式化那一步仍由 LLM 生成，与 QWED 和司直面对的是同一个 NL→formal gap。司直与该范式的区别是：求解器算的是用户当下写的问题公式，而司直跑的是**上游预先形式化并通过法学/工程审阅的成文法模型库**，不让 Agent 每次临时现编法律规则本身。
- **Guardrails AI**（[guardrails-ai/guardrails](https://github.com/guardrails-ai/guardrails)）与 **NVIDIA NeMo Guardrails**（[NVIDIA-NeMo/Guardrails](https://github.com/NVIDIA-NeMo/Guardrails)、[官方文档](https://docs.nvidia.com/nemo/guardrails/about-nemo-guardrails-library/overview)）：前者侧重给 LLM 输出套结构化数据约束与字段级验证器（失败可重问/reask 模型），后者侧重对话与智能体安全护栏（话题控制、越狱/内容安全、输入输出护栏与对话流程编排）。它们解决的是「模型输出格式对不对、话题/安全越不越界」，**不证明成文法规则适用后的法律结论为真**。对司直的启发是交互层可复用「失败时把结构化错误信息喂回 Agent」——司直已经通过 `rejected` + 逐项 `help` + `textDiagnostic` 实现了这一闭环，并且 `legal_selfcheck` 遇到 `rejected` 不标 `isError` 正是为了让 Agent 能读到正常核验报告继续修正。

---

## 7. 横向能力总表（一屏对比）

说明：✅ = 官方明确支持的核心能力；◐ = 部分支持/有边界（看备注）；— = 未见官方提供该能力。各列只比较公开定位，不代表某工具在所有输入上都更正确。

| 项目（类型） | 规则载体与建模者 | 执行/判定机制 | 定理证明内核参与 | 法条原文核验 | Agent 论据自证（模型+逻辑+原文+证据多关卡） | 反事实前提消元 | Agent 接口 | 浏览器纯前端免服务器执行 | 许可证 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **司直 sizhi** | 消费上游 Lean 4 成文法模型（24,503 个全接入） | 原版 Lean `expected` 编译码 + 纯 Lean K3 `evalLogic` | Lean 编译模型执行；上游定理在模型库侧；公式求值走纯 Lean 编译码 | **有**：SHA-256 锁定官方法条语料逐字命中 + 法名/条号/版次 | **核心即此**（四硬指标，`pass`/`rejected`） | **有**（`tri`/`option` 改未知重跑，分无需核对/关键前提） | MCP(stdio)、CLI、Skill、Web | **支持**（84 个懒加载 WASM 分包） | 桥 `MITNC-1.1`；上游 `Apache-2.0` |
| **QWED / QWED-Legal**（D） | 手写/解析出的窄类约束、日期/金额公式、小查表 | SymPy、Z3、日期库、SQLGlot、AST、规则表 | 无（SMT 求解器非 Lean 内核；引擎有历史 soundness 公告回归测试） | 仅引文格式检查（无案例库，权威恒 `verified=False`） | ◐（按 guard 单点核验并出 trace，不是「模型+连接公式+原文+卷宗四关」协议） | —（`FairnessGuard` 反事实文本替换永不判 proven） | Python/TS SDK、HTTP API、Action、生态 MCP | —（核心本地 Python 为主；TS 包覆盖部分 verifier） | `Apache-2.0` |
| **Catala**（A） | 法学专家/程序员写文学编程 DSL（默认逻辑、scope） | 编译成 OCaml/Python/C/Java 代码执行 | ◐（编译器部分认证证明与验证条件生成插件；非逐案内核定理） | **文学编程把法条原文嵌在源码里**，生成律师可读 PDF | —（面向生成规则库，不带 Agent 论据核验协议） | — | 源码库集成（需写胶水层），LSP/CLI | —（生成 C/Java/OCaml/Python，无官方 JS/WASM 后端说明） | `Apache-2.0` |
| **L4**（A） | 法律专家写规则，或 Legalese AI 辅助自动形式化 | 规则检查/运行/求解/解释，道义与时间规则、元规则优先级 | ◐（含求解器与静态分析工具链；非 Lean 内核） | 规则与文档关联建模，未见哈希锁定语料逐字核验内核 | —（强调「Chat with rules」与规则执行） | — | API、MCP、`l4` CLI、skill 市场、Web 编辑器 | —（有浏览器编辑器；规则推理后端为服务端/CLI 工具链） | `Apache-2.0` |
| **Blawx**（A） | 非程序员拖拽可视化积木（声明式逻辑） | s(CASP) 回答集编程推演并输出解释 | —（ASP 求解推理） | 规则块对应法条概念展示 | —（输出规则推演解释） | — | Web UI（原型） | —（原型 Web 应用，推理依赖 s(CASP) 逻辑引擎） | `MIT` |
| **Ergo / Accord Project**（A） | 合同模板 Cicero + Concerto 模型 + Ergo 条款逻辑 | Ergo 编译到 JavaScript 在 Node 引擎执行（编译器用 Coq 写、Q\*cert  codegen/typecheck） | ◐（编译器实现用 Coq/Q\*cert，非每次调用产生合同定理） | 模板文本与条款对应 | — | — | npm CLI / JS API | ◐（编译产物为 JS，可在 Node 执行） | `Apache-2.0` |
| **OpenFisca**（B） | 国家包维护者写 Python 公式 + YAML 参数树 + YAML 测试 | Python + NumPy 微观模拟/公式计算 | —（Mypy 与测试） | 代码/参数附文档来源说明 | — | — | Python API、REST Web API | —（Python 服务端） | `AGPL-3.0` |
| **PolicyEngine**（B） | 各国模型维护者（fork 自 OpenFisca） | `policyengine-core` Python 微观模拟与改革测算 | — | 规则说明与参数来源链接 | — | — | Python 包、API、Web 模拟器 | —（Python 模拟引擎） | `AGPL` |
| **RegelRecht PoC**（B） | 程序员借助 LLM 把法律转成机器可读规范 | Python / Go 规范引擎执行，Web 界面与 LLM 解释 | —（行为测试与规范测试） | 规范关联条文标识，靠测试核验 | —（MCP 执行法律/查资格/算补贴，再由 LLM 生成解释） | — | **MCP**（Streamable HTTP）、Web | —（Python/Go 服务） | 见仓库许可证文件（PoC 仓库标注将归档） |
| **商业法律 AI（RAG）**（C） | 私有判例/法规数据库 + 检索索引 | LLM 生成 + RAG 引用链接 | — | 链接到真实数据库条目（存在性较强，是否支持结论另说） | —（靠用户人工监督核验） | — | 闭源 SaaS / 企业 API | — | 闭源商业 |
| **Logic-LM / Guardrails 类**（D） | 临时 LLM 生成的逻辑式，或 schema/对话护栏规则 | 逻辑求解器（Logic-LM）或 schema/验证器/话题轨（护栏） | — | — | —（Logic-LM 验逻辑题；护栏验格式与安全策略） | — | Python 库 / 框架中间件 | —（Python 框架为主） | 各项目不同（见各自仓库） |

> 表中对 L4、Blawx 等「浏览器纯前端」标 ◐/— 是因为其推理依赖后端逻辑引擎或特定运行时，未见像司直这样把 2.4 万个规则模型本体编成可直接在静态网页加载的 WASM 分包的公开说明。

---

## 8. 客观看司直的护城河与短板

### 8.1 司直真正独特的地方（别人目前没有同时做到的组合）

1. **大规模 Lean 法律模型的自动无损接入（不是手工包几个示例）**：24,503 个模型、444 个法律 ID 100% 通过类型映射与原生真跑、再经 196,024 组向量原生 vs WASM 现场 100% 对拍。手工写 JSON 接口（QWED-Legal、RegelRecht 都是手工/半自动建模少量规则）很难在短期内铺到这个模型密度；而模型来自 Lean 原版代码执行，参数解析与结果序列化由类型自动导出。
2. **把「可证伪的论据包」而不是「一段回答」作为核验对象**：让 Agent 交出 `args + expectedResult + logic + conclusion + quotes + evidence`，四关独立机器裁决。模型输出由 Lean 算、公式由纯 Lean `evalLogic` 算、引文对哈希锁定原文比——**TS/JS 与 LLM 都不参与真值计算**（这与 QWED 靠 SymPy/Z3 算用户临时约束、RegelRecht 执行后再让 LLM 写解释都不同）。
3. **反事实消元回答「哪些事实其实不用人核、哪些是关键前提」**：形式化工具（Catala/L4）和法律 RAG 都很少把「把每个前提改成未知再算一遍原版模型，看结论翻不翻」做成自证报告的标配。它在法律实务上很有用——律师时间最贵，报告直接告诉人「这 3 个前提缺了结论照样成立，那 1 个前提改了结论就翻，请核这句卷宗原话」。
4. **纯前端 WASM 就能完整跑**：84 个懒加载分包、单包 ≤7.21MB，纯静态 GitHub Pages 即可运行完整自证、引文核验和模型试算；同时同一批 `.wasm` 被 CLI 和 stdio MCP 直接复用。相比 QWED 的 Docker/Python 服务部署、OpenFisca/RegelRecht 的服务端部署，隐私（案情不出本机）和零运维门槛是实在优势。

### 8.2 司直的短板与不能吹的牛（同样重要）

1. **只管「已被形式化的计算型规则」，不管判例法推理与自由裁量**：商业 RAG 法律 AI 有几千万判例和实务文章支撑；QWED-Legal 没有判例库，司直也没有判例语义库，更没有自然语言判例类比推理。司直不适合用来回答「法官在类似案件中通常怎么判」。
2. **法文→Lean 语义 gap 在桥之外**：司直保证「参数喂进原版模型后结论确实如此、引文确实是这条法条原文」，不证明「上游的 Lean 定义准确完整翻译了中文法条」，也不保证 Agent 把用户案情映射成 `args` 时没漏掉例外条件。我们的 `keyFacts` 和 `externalFacts`/`assumptions` 完整原文展示只能缓解、不能消灭这个问题。Catala 用律师可读 PDF 与文学编程直接对着法条审代码，在这一点上对「人审建模」更直接友好。
3. **法律专用模态表达不在桥这层**：义务/禁止/许可（应当/可以/不得）的主体-行为区分、时间区间状态机、规范位阶与默认优先级的元规则，更多体现在上游 Lean 模型怎么编码和 L4/Catala/LegalRuleML 的语言设计里；司直的 `logic` 是 K3 三值逻辑（`and/or/not/implies/cmp`），本身不是道义逻辑求解器。
4. **证据级「原文逐字」不等于「语义关联」**：第④关数值只检查值出现在摘录数字中（含中文数字解析），机器不判断摘录这句话是不是在讲同一个法律要件——所以司直自己在边界声明里也写明「不替代人对语义证明力的判断」。QWED 的 `evidence_type` 把 `PARSED`/`INFERRED` 显式标为非证明，在这一点上两家都清醒。
5. **纯 Lean 证明/运行成本与少数 `undetermined`**：`Prop` 在 Lean 运行期证明擦除，桥用提取期合成的 `Decidable` 实例把可判定命题编译成 `Bool` 真算；少数含无界全称量词或不可判定闭包的子命题按 K3 诚实给 `undetermined`（自证不允许 `undetermined` 结论通过）。这意味着 `supported:true` 表示「接口可桥接、规定样本和组合全部真跑通过」，不表示对任意极端输入模型自身都不会报错或返回 `undetermined`（这一点在 `STATUS.md` 诚实边界中也已写明）。

---

## 9. 可借鉴点储备清单（含本轮拍板结果，2026-12-27）

> **本轮产品架构 Goal 的逐项拍板结果（以此为准）**：
> - **B3**：纳入本轮——即方案 A 的「法条原文 ↔ 参数说明 ↔ 试算结论」审阅报告卡与 Markdown 导出（参数区上方与审阅卡完整展示 `externalFacts`/`assumptions` 等四段上游原文）。
> - **B4**：纳入本轮——报告新增 `reproducibility`（上游 commit、语料内容哈希、`modelOutputs` 模型实算输出）与 `reportHash`（纯 TS 同步 SHA-256、无签名、规范化 JSON 载荷不含 `textDiagnostic`），用于复现一致性核对。
> - **B6 后半（SKILL 常见打回原因速查表）**：纳入本轮（纯文档）。**B6 前半（MCP Resources）**：本轮不做，保持 4 个 MCP 工具。
> - **B1 / B2**：本轮**不加** `evidenceType`/`executionStatus` 字段（用户判定属过度防御；请求/格式错误已有 CLI 退出码 2 与 MCP `isError` 区分，司直四关全为确定性检查）。仅补第④关「卷宗原话核对仅确认文字出现、不等于事实证明」文案。
> - **B5**：本轮**不做暴力二分探测阈值**。用户拍板：多档分段/非单调规则下暴力试出的单点临界值可能是假象，试不准反而误导；现有 unknown 反事实消元（`irrelevant`/`critical` + 卷宗原话）已足够让人类/Agent 判断关键事实应如何取值。未来除非能做基于模型结构的符号化精确约束分析，否则不做。
> - **B7 / B8 / B9**：本轮均不做（B7 非本轮主线且缺上游位阶数据；B8/B9 维持条件触发）。
>
> 以下为原储备记录明细（各条优先级与工作量粗估为当时评估值，排期以上述拍板结论为准）。

> 状态说明：下表为储备明细记录（采纳状态见上方本轮拍板块）。每条写清出处、具体改哪里、解决什么痛点、优先级与工作量粗估、以及不能碰的边界。后续要做某条时，以本节为入口再单独评估接口兼容性与测试。工作量按熟悉本仓库的开发者/Agent 粗估（S ≈ 半天内，M ≈ 1–2 天，L ≈ 3 天以上或需重编模型/WASM）。

### 9.1 第一批候选（性价比高、不触碰核心红线，建议优先从这里挑）

| 编号 | 借鉴自 | 要做什么 | 具体落地位置（预估） | 解决的痛点 / 价值 | 优先级 · 粗估 | 边界与注意事项 |
| --- | --- | --- | --- | --- | --- | --- |
| **B1** | QWED 的 `evidence_type` 与 `is_proven()` 分级（每步标明是证明、查表还是启发） | 给自证报告增加结构化**证据类型标签**：如 `model_code_executed`（原版 Lean 模型真跑）、`lean_logic_evaluated`（纯 Lean `evalLogic` 真算）、`corpus_verbatim_verified`（SHA 锁定语料逐字核验）、`dossier_text_matched`（仅证明摘录字在卷宗里、不证明语义证明力）。在 `textDiagnostic` 和导出的 Markdown/JSON 摘要里也同步显示 | `lib/selfcheck/types.ts`、`lib/selfcheck/engine.ts`、`lib/selfcheck/diagnostic.ts`；补单测 | 防止使用者把「第④关原话找到了」误读成「卷宗已经证明了该事实为真」；方便下游机器审计每一关证明到了哪一层 | **P0 · S** | **只加信息字段，不改四项硬指标的通过条件**；`overall` 仍只允许 `pass`/`rejected`；TS 纯函数层不引入 I/O |
| **B2** | QWED 的 `status`（验证结果状态）与 `admission`（是否放行）分离 | 区分**「核验流程有没有正常跑完」**与**「结论是否通过」**：在报告顶层增加 `executionStatus`（如 `completed` / `engine_error` 等，具体取值设计时再定）。让 CI 门禁一眼分清「模型真算出来和声称不符而打回」与「模型运行报错/参数解析失败根本没算出真值」 | `lib/selfcheck/types.ts`、`lib/selfcheck/engine.ts`、`cli/verify.mjs`、`cli/mcp-server.mjs`；单测与 e2e 补断言 | 避免把「模型内部报错导致 check 失败」和「逻辑确实被推翻」混为一谈；CI 集成时可区分是否重试环境故障 | **P0 · S** | 保持现有契约不变：`overall` 仍二态；MCP `legal_selfcheck` 遇 `rejected` **不标 `isError`**；CLI 退出码 `0/1/2` 含义不变 |
| **B3** | Catala 的律师可读文学编程对照（让法学专家看原文与代码对应，不用读代码） | 做**「法条原文 ↔ 参数要件 ↔ 试算结论」对照审阅卡/导出单**：在模型详情页并排展示锁定语料原文（标 `quoteVerbatim` 与来源文件哈希）、参数名/类型/单位与 `externalFacts`/`assumptions` 原文、上游 `conclusion` 与 `scopeNote`、以及本次填入的参数和实算结果，支持一键复制 Markdown 审阅单 | `web/components/ModelCorpusPage.tsx`（及可选导出纯函数，放 `lib/` 保持纯函数）；前端测试/e2e 断言 | 正面缓解「法文 → Lean 模型」语义 gap：法学审阅者能直接核对「上游把条文里的哪个要件变成了哪个参数、方向反没反」，而不用去 GitHub 搜 Lean 源码 | **P0 · S/M** | 原文展示继续遵守铁律：只展示锁定语料逐字原文；非逐字 `quote` 仍标 `quoteVerbatim: false` 不作原文展示 |

### 9.2 第二批候选（中等投入，等对第一批或外部场景有需求后再做）

| 编号 | 借鉴自 | 要做什么 | 具体落地位置（预估） | 解决的痛点 / 价值 | 优先级 · 粗估 | 边界与注意事项 |
| --- | --- | --- | --- | --- | --- | --- |
| **B4** | QWED 的 `proof_ref` / Verification Context（结果记录哈希承诺与可追溯来源） | 做**内容寻址的报告指纹与完整输入快照**：报告里附规范化 JSON 的 `reportHash`（把 `upstreamCommit`、模型版本、`args` 规范化哈希、模型实算输出哈希、锁定语料清单哈希、桥版本一起算进去），他人拿到同一报告可在本地复跑比对哈希是否一致 | `lib/selfcheck/` 纯函数哈希工具（哈希计算需纯同步实现或注入，注意 `lib/` 不能用 `node:crypto`——可注入哈希函数或写纯 TS 哈希，遵守分层红线） | 跨会话/跨人传自证报告时，能验证「这就是同一组参数在同一上游版本和同一语料上跑出来的同一份报告」 | **P1 · M** | **先只做内容哈希，不做服务端私钥签名**（单机阶段引入密钥基础设施成本高，且签名只证明谁签的、不证明法律对）；若必须异步哈希在接口层注入 |
| **B5** | Blawx 的「解释回溯到具体规则」和通俗可读解释 | 做**由 Lean 实算支撑的「关键数值余量 / 翻转阈值」说明**：在不改上游模型的前提下，对数值型关键前提用二分探测找结论翻转临界点（复用现有模型 `run`），在报告中给出例如「法定上限 30 日，本案实算 35 日，超出 5 日；把天数降到 ≤30 时结论翻转」 | `lib/selfcheck/engine.ts` 消元/前提分析段（可选模块，控制调用次数预算）；`diagnostic.ts` 输出 | 比只说「这是关键前提」更有解释力：直接告诉人差多少、边界在哪；所有数字都来自原版模型实跑，不靠 LLM 编解释 | **P1 · M** | 只对**单调/数值敏感且经小探测确认方向一致**的参数展示阈值；非单调或探测次数超预算时只给原始消元结果并如实说明，**绝不强行拟合一条假单调线**；控制额外模型调用次数上限 |
| **B6** | RegelRecht MCP 的 Resources / Prompts 设计与 L4 的 skill 引导 | 评估为 MCP 增加少量**只读 Resources**（例如 `model://{id}/spec` 取模型完整参数 schema、`corpus://article/...` 取锁定法条原文），减少 Agent 来回拼 tool 参数的开销；同时继续精简 `SKILL.md` 的「常见打回原因 → 对应改法」速查表 | `cli/mcp-server.mjs`（资源注册）；`skills/legal-verifier/SKILL.md` | 降低 Agent 首次接入时的工具调用轮数和拼错参数率；让 Agent 更容易直接取到带哈希保证的法条原文 | **P1 · M** | **工具数保持克制**（目前 4 个只读工具很精简，不盲目加第 5/6 个工具）；新增 MCP Resources 属于对外接口变化，做之前先和用户拍板 |
| **B7** | LegalRuleML / DMN 的规范元数据（位阶、效力优先级、时间效力、规则间 `overrides` 关系） | 在草案对撞的「跨规范冲突报告」里，把冲突双方的**位阶依据、生效时间、时效状态**显式结构化列出；若未来展示优先级，只展示有明确条文/法条依据的优先级，并标明依据来源 | 草案 IR 与对撞报告类型（`lib/ir/`、`lib/collide/`） | 解决「两条规则结论冲突时，哪条优先适用」比单纯列冲突更可读；让报告具备法学意义上的可追溯层级说明 | **P1 · M/L** | **严禁模型自己编优先级**（没有上位法/新法/特别法明确依据时不自动判哪条赢）；不引入 LegalRuleML XML 格式作为内部存储，只借概念 |

### 9.3 第三批 / 有明确外部需求再启动（条件触发型）

| 编号 | 借鉴自 | 要做什么 | 价值场景 | 优先级 | 启动前提与红线隔离 |
| --- | --- | --- | --- | --- | --- |
| **B8** | Catala 多后端产物（OCaml/Python/C/Java）可嵌入传统系统的做法 | **外部规则引擎后端适配**：把 Catala 编译出的外部规则模块包成独立执行适配器，实现司直统一的 `ModelBridge` 接口，接入自证闭环 | 当有真实用户已经用 Catala 写了高质量税法/福利规则，希望借司直的论据包核验界面使用时 | **P2 · L** | 必须满足：①报告中模型来源显式标 `engine: "catala-external"`，配合 B1 的证据标签与「原版 Lean 模型」严格区分（AGENTS 红线「模型结果必须来自原版 Lean 编译代码」是针对上游模型而言，外部后端绝不能混称 Lean 结果）；②执行外部生成代码需沙箱/隔离，不直接在无防护主进程里跑不可信生成代码 |
| **B9** | QWED 的签名 Verification Context（v1.1 服务端签名、跨节点验证记录） | 给自证报告增加可选数字签名与审计账本导出 | 跨机构流转、司法/审计存证场景，需要证明「这份报告确实由某核验节点出具且事后未篡改」 | **P2 · M/L** | 只在出现明确跨组织存证需求时再做；界面文案必须写清「签名只证明文件来源与完整性，不证明法律解释正确」；不能为了签名在纯静态网页版里强塞后端密钥服务（可用调用方本地密钥签名） |

### 9.4 明确「不借鉴 / 不做」的清单（防止借鉴时被带偏）

- **不学 OpenFisca / PolicyEngine 做人口微观模拟与宏观财政测算**：它们有数十年微观数据集、抽样权重与人口分层积累，和司直的单案论据自证完全是两种产品。
- **不另造面向立法者的通用法律 DSL 或照搬 LegalRuleML XML**：Catala、L4 已经在语言层深耕；司直的强项在消费 Lean 模型与核验输出，不在发明新的立法写作语言（最多像 B3 那样生成给人看的审阅视图）。
- **不引入 QWED 式 Advisory/Consensus 类概率信号参与放行**：QWED 自己把 Fact/Consensus 等标为 advisory、永不返回 `VERIFIED`；司直更严格——连「作为自证第⑤关参考分」都不加，避免给「刷绿关键词」「多模型投票多数决」开口子（坚守 AGENTS 红线：禁关键词计数、禁 LLM-as-judge 定结论）。
- **不把 Z3/SMT 的 `unsat` 包装成内核定理证明**：即使在 B5 或草案对撞中用 Z3 加速搜索反例或临界区间，文案仍须按现有三类证据如实写「Z3 辅助出题/约束求解，反例已由原版模型实算确认」，不写「Lean 内核证明」。
- **不加自动死循环重试或后台自动调外部大模型**：保留「验证器只裁决一次、重试决策归调用方 Agent」的清晰分工（与 QWED/Guardrails 的自动 reask 不同——它们的自动 reask 适合通用 JSON 填表，不适合高风险法律结论）。

### 9.5 本轮排期结论（原「下次只做 3 件事」建议已被本轮拍板取代）

本轮最终认领：**B3**（并入方案 A 审阅卡，含 Q2 完整原文展示）、**B4**（`reproducibility` + `reportHash` 复现指纹）、**B6 后半**（SKILL 打回速查表），外加 Q6 拍板的第④关诚实文案。B1/B2/B5/B6 前半/B7/B8/B9 均不进入本轮实施。下一轮新任务排期时从剩余储备项重新评估，不再沿用原「B1+B2 优先」的旧建议。

---

## 10. 参考来源清单

### 一手官方仓库、官方文档与标准文本
- 司直上游模型库：[`lean-cn-law/lean-cn-law`](https://github.com/lean-cn-law/lean-cn-law)
- Catala：[`CatalaLang/catala` GitHub README](https://github.com/CatalaLang/catala)、[Catala Book](https://book.catala-lang.org/)、[项目构建与多后端部署（C/OCaml/Java/Python）](https://book.catala-lang.org/en/3-2-compilation-deployment.html)、[opam 包列表](https://opam.ocaml.org/packages/catala/)、[`catala` 1.0.0 包说明（含验证条件插件说明）](https://ocaml.org/p/catala/1.0.0)
- Catala 学术论文：Merigoux, Chataing, Protzenko, [*Catala: A Programming Language for the Law*](https://arxiv.org/abs/2103.03198)（ACM OOPSLA 2021）
- L4：[`legalese.com/l4` 官方页](https://legalese.com/l4)、[L4 设计哲学文档（规范语言、状态机、元规则、三值与 SAT 分析）](https://l4-documentation.readthedocs.io/en/latest/docs/returning-L4-and-law.html)、[L4 文档站](https://l4-documentation.readthedocs.io/en/latest/)、[`smucclaw/l4-ide`](https://github.com/smucclaw/l4-ide)、[Legalese 与 SMU CCLAW 合作说明](https://legalese.com/posts/2021-09-01-legalese-smu-cclaw-research-programme)
- Blawx：[`Lexpedite/blawx`](https://github.com/Lexpedite/blawx)、Morris, [*Blawx: Web-based user-friendly Rules as Code* (CEUR Vol-3193)](https://ceur-ws.org/Vol-3193/paper4GDE.pdf)、[作者主页](https://gauntlet173.github.io/)
- Accord Project / Ergo：[`accordproject/ergo` GitHub README](https://github.com/accordproject/ergo)、Roche et al., [*Ergo — a programming language for Smart Legal Contracts*](https://arxiv.org/pdf/2112.07064)
- LegalRuleML：[OASIS Core V1.0 正式规范文本](https://docs.oasis-open.org/legalruleml/legalruleml-core-spec/v1.0/os/legalruleml-core-spec-v1.0-os.html)、[OASIS 批准公告（2021-09-28）](https://www.einpresswire.com/article/552506614/oasis-open-approves-legalruleml-core-v1-0-standard-for-legislation-contracts-and-case-law)、[OASIS TC 仓库](https://github.com/oasis-tcs/legalruleml)、[推理对接研究 arXiv:1711.06128](https://arxiv.org/html/1711.06128v2)
- DMN：[OMG DMN 官网](https://www.omg.org/dmn/)、[OMG DMN 规范说明](https://www.omg.org/spec/DMN/1.5/About-DMN)、[`omg-dmn-spec` 仓库](https://github.com/omg-dmn-taskforce/omg-dmn-spec)
- OpenFisca：[`openfisca/openfisca-core`](https://github.com/openfisca/openfisca-core)、[AGPL-3.0 LICENSE](https://github.com/openfisca/openfisca-core/blob/master/LICENSE)、[OpenFisca 文档入口](https://openfisca.org/doc/)、[Parameters 文档](https://openfisca.org/doc/coding-the-legislation/legislation_parameters.html)、[YAML 测试文档](https://openfisca.org/doc/openfisca-python-api/openfisca_test.html)
- PolicyEngine：[`PolicyEngine/policyengine-core`](https://github.com/PolicyEngine/policyengine-core)、[官方说明 *From OpenFisca to PolicyEngine*](https://www.policyengine.org/uk/research/from-openfisca-to-policyengine)、[`policyengine-core` PyPI](https://pypi.org/project/policyengine-core/)
- RegelRecht PoC：[`MinBZK/poc-machine-law` README（含归档说明、双引擎与 MCP 工具清单）](https://github.com/MinBZK/poc-machine-law)

### LLM/Agent 核验与法律 AI 可靠性来源
- QWED 核心：[`QWED-AI/qwed-verification` README](https://github.com/QWED-AI/qwed-verification)（含引擎表、`status`/`admission` 分离、已知 issue #320/#581/#585 说明与 soundness 回归策略）
- QWED-Legal：[`QWED-AI/qwed-legal` README](https://github.com/QWED-AI/qwed-legal)、[官方 Legal Overview 文档](https://docs.qwedai.com/legal/overview)（10 个 Guard 等级表、`evidence_type` 分类、`CitationGuard` 无案例库说明）
- Logic-LM：Pan et al., [*Logic-LM: Empowering Large Language Models with Symbolic Solvers for Faithful Logical Reasoning*](https://arxiv.org/abs/2305.12295)（2023）
- 商业法律 AI 幻觉实证：Magesh et al., [*Hallucination-Free? Assessing the Reliability of Leading AI Legal Research Tools*](https://arxiv.org/abs/2405.20362)（arXiv 预印本 2024-05-30；正式发表于 *Journal of Empirical Legal Studies* 22(2), 216–242, 2025，DOI [`10.1111/jels.12413`](https://doi.org/10.1111/jels.12413)）
- Guardrails：[guardrails-ai/guardrails](https://github.com/guardrails-ai/guardrails)、[Guardrails Hub](https://guardrailsai.com/hub)
- NeMo Guardrails：[NVIDIA-NeMo/Guardrails GitHub](https://github.com/NVIDIA-NeMo/Guardrails)、[NVIDIA 官方开发指南概览](https://docs.nvidia.com/nemo/guardrails/about-nemo-guardrails-library/overview)

### 第三方横向参考资料（仅作线索，具体参数均以各项目官方文档核对）
- [*Policy Rules Engine Landscape Analysis*（Cosilico 文档）](https://docs.cosilico.ai/LANDSCAPE.html)——对 OpenFisca、EUROMOD、Tax-Calculator、TRIM3、Catala、Blawx、DMN/Drools 等做了较早梳理；其中个别参数（如 Catala 后端范围、Catala 参数时间模型评价）本文已用 Catala 官方 Book 与仓库信息覆盖修正。
