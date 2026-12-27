# sizhi（司直）— Agent 法律论据自证与规则对撞工作台

> **许可证与边界（先读）**
> - 许可证为 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，源码可见许可，非 OSI 开源定义），版权 `Copyright (c) 2026 King-ty`，详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。上游模型库 `lean-cn-law` 以 git submodule 固定版本引用并保持其 Apache-2.0 授权，不把上游源码复制进本仓库。
> - 司直**不是断案大模型**，也不靠关键词猜中文。它让法律 Agent 交论据包自证，并用**原版 Lean 模型编译代码、纯 Lean 三值公式求值器与哈希锁定全语料**独立核验。它不替代律师、法官或立法审查人员的专业判断。
> - 证据边界：模型真值、参数改未知后的消元重算、连接公式代入求值全部由 Lean 代码执行；**法条引文核对属于文本逐字核验**（去空白严格比对锁定语料并核对法名/条号/版次），不冒充 Lean 内核数学证明。本工具不证明「上游 Lean 模型与中文条文现实语义完全等价」，法条映射仍需法学专家审阅。

## 核心用法

### 1. Agent 论据自证（主打能力，Skill / MCP / CLI / Web 共用内核）

场景：人和 Agent 聊法律问题，Agent 给结论可能算错或引错法条。Agent 把「结论 `C` + 模型论据 `claims` + 三值连接公式 `logic` + 引文 `quotes` + 卷宗原话 `caseMaterials`」提交给司直：

- **四项硬指标（任一不过即整体 `rejected` 打回重写，每项附中文 `reason` 与可执行 `help`，没有 `partial` 模糊态）**：
  1. **模型真值一致**：每条论据用原版 Lean 模型真算，输出与 `expectedResult`/`expectedConclusion` 一致（公式代入也只使用模型实算值）。
  2. **Lean 公式代入**：`logic` 由纯 Lean 实现的 `evalLogic`（编译进 WASM 与原生程序）代入各论据实算值求值，结果 `== conclusion` 且不为 `undetermined`（未定不算成立）。
  3. **法条引文逐字**：`quotes` 逐字命中锁定全语料，中文 `citation` 或 `lawTitle`+`article` 定位与真实条号、版次一致。
  4. **卷宗证据锚点**：非 `undetermined`/`null` 参数必须有证据摘录在卷宗原文去空白逐字存在（≥6 字），数值参数的值须出现在摘录数字（含中文数字解析）中。证据不足的参数显式标 `undetermined`/`null` 可豁免原话并进入消元。
- **通过后自动消元**：把每个可标未知的参数逐个改为未知重跑原版模型与公式，把参数分成 `keyFacts.irrelevant`（无需核对：改未知后结论不变）与 `keyFacts.critical`（关键前提：改未知后结论变化，附原话与出处）。
- **双格式输出**：机器可读 JSON 报告（含 `checks`、`keyFacts`、`help`）+ 预排版编译器风文本 `textDiagnostic`（含 `↳` 定位、`^` 标记、`help`、`note` 关键前提区），MCP/CLI 原样返回。
- **完整 Agent 闭环**：查模型目录/spec → 组装论据包 → 自证被打回按 `help` 自主修正重试（验证器不做自动重试、不调外部大模型）→ 通过后向用户给准确回答并如实说明关键前提。详见 `skills/legal-verifier/SKILL.md`。

模型覆盖口径：
- 桥接扫描上游全库 `CnLaw` 与 `CnLawNational` 源码模块（非白名单、按 100 模块分片提取、支持断点续跑），用 Lean 元程序读取真实类型并自动生成 JSON 编解码与调用 wrapper：支持 `FactStatus`/`Bool`/`Nat`/`Int`/`String`/`Option`/`List`/元组/结构体、无参枚举（`enum` 字符串）、多分支带字段类型（`adt` `{tag,fields}`）、带类型参数结构体/归纳类型实例化、`Fin n`（`fin`）、`Sum`（`sum`）、`Subtype`（筛出合法枚举/数值子集，运行时 `parseSub` 仍把关）、`optParam`/`autoParam` 默认参数剥离、证明字段自动生成（`checkPropWith` 携带提取期合成的显式 `Decidable` 实例）与依赖字段/顶层依赖分支打包；支持有限可枚举定义域函数真值表（`fun-table`）与无限定义域函数公式 DSL（`fn-expr`，纯 Lean `evalDsl` 求值还原真实 Lean 闭包）、返回值函数参数外提与字段点求值、`Prop` 命题输出判定为三值（`kind:"tri"`, `fromProp:true`）；参数总数上限 64（含外提参数），隐式参数由 Lean 推断，0 参常量模型支持。全部映射类别、DSL 算子语义、Prop 判定与样本合法域规则详见 [`docs/bridge-mapping.md`](docs/bridge-mapping.md)；同类规则即代码、法律形式化语言与 Agent 核验工具横向对比见 [`docs/competitive-analysis.md`](docs/competitive-analysis.md)。
- 模型自带 `quote` 是否逐字不再作为能否接入的条件，统一标 `quoteVerbatim`；给用户看的原文一律由全语料核验器查锁定语料。所有类型可转换模型必须通过通用 schema 样本与预计算组合的原生真跑才标 `supported: true`；wrapper 编译失败子批会自动二分隔离重生成兜底，隔离仍失败或样本运行报错的模型会如实标 `supported: false` 并写明具体原因，不靠跳过失败对拍样本凑数。
- 网页读取轻量摘要 `summary.json`（不含完整参数嵌套 schema），单个模型的完整 `params`/`result` 由 `StaticRunner` 按 `spec-packs/` 分包懒加载；`manifest.json` 保持完整模型清单供 Node 脚本、CLI/MCP 与对拍使用。
- 当前构建实测（上游锁定 `c1f95ab18…`，本轮原生 `build:models` 与映射提取实测）可算模型为 **24,503 个**、占全库扫描到的 24,503 个公开 `LegalModel` 常量的 **100%**（`catalog.json` 中 `supported:false` 数量为 **0**，wrapper 首轮编译失败批 0、隔离剔除 0，样本/预计算原生真跑排除 0；每模型 8 组 schema 样本共 196,024 条向量连同预计算组合在 `bridge_native` 上全部 `ok:true`），覆盖 **444** 个法律 ID。法条逐字核对语料覆盖上游 428 个法律/规范实体、21,082 个语料 `.md` 文件。

### 2. 草案对撞（立法预检演示）

把规则草案（IR 编辑器）映射到上游 Lean 模型参数，真跑模型找两边结论冲突的具体反例；支持 Z3 单线程 WASM 在 Web Worker 里帮出题（不把 SMT `unsat` 称为 Lean 内核证明）、反例最小化、Markdown/JSON 报告下载与 JSON 备份导入导出。报告明确区分「已穷举全域（当前输入组合域）」「反例已确认」「本轮未发现冲突」。

## 网页三个画面（纯静态、本地优先，无后端 API）

在线地址（手动触发 `pages.yml` 部署）：`https://king-ty.github.io/sizhi/`

1. **Agent 自证演示**（默认首页）：两个真实脚本化演示故事——①「Agent 答错期限 → 打回重写 → 按 help 修正 → 再次自证验证通过 → 给用户准确回答」；②「前提消元：无需核对 vs 关键前提，改未知后仍通过」。支持「下一步」逐步或「一键播放」走完 5 步，旁边可直接粘贴/编辑真实论据包 JSON 现场自证。
2. **草案对撞**：原对撞工作台（含 Z3 帮出题）与同页内嵌报告导出区。
3. **法条与模型库**：全库目录检索（含可算与暂不可算项及原因）、锁定语料真实条文原文展示（非逐字 `quote` 单独标注不冒充原文）、手动填参 WASM 真值试算、单句法条中文原文核对。

所有计算都在浏览器本地 WASM 与本地语料包内完成，不上传服务器；草案编辑草稿自动存本机 `localStorage`（可导出未加密 JSON 备份，自行保管）；自证 JSON 输入框内容不写入 `localStorage`。

## 快速开始（无需 Lean 或 Emscripten）

```sh
git clone https://github.com/King-ty/sizhi.git
cd sizhi
npm ci
npm run fetch:artifacts   # 免登录从锁定公开 Release 下载预编译 WASM 分包、模型与全语料分包（SHA-256 校验）
npm run build && npm run preview:static
# 或 npm run dev 本地开发预览
```

## 开发者从源码全量构建与验证

环境：Node.js ≥ 22.13（在 Node 24 上开发验证）、与上游一致的 Lean 4 工具链（`third_party/lean-cn-law/lean-toolchain`），交叉编译 WASM 还需 Emscripten。

```sh
git submodule update --init third_party/lean-cn-law
npm ci
npm run build:models     # 分批补编缺失上游模块 .olean/.c + 全库分片提取 + 原生桥接可执行（.cache/bridge/bin/bridge_native）+ 模型/语料数据
EMSDK_ROOT=/path/to/emsdk npm run build:wasm   # 复用 .cache 的 runtime/Init 静态库缓存，产出懒加载 WASM 分包（单包 ≤15MB）与 wasm-packs.json
EMSDK_ROOT=/path/to/emsdk npm run build:z3-wasm
node scripts/gen-demo-stories.mjs              # 用真实 WASM 执行生成演示故事与 examples（会实跑校验通过/打回/消元预期）
npm run verify           # 隐私与全历史检查、tsc、oxlint、全部单测、引文哈希核对、原生/WASM 全量向量对拍与 Lean 公式对拍、CLI 示例与静态构建
npm run test:e2e         # Playwright 浏览器端到端（端口 4185）
```

分层说明：
- **编译层**：`build:models` 生成原生桥接可执行与模型/语料数据（`BridgeMeta.lean` 只做元数据提取与包装生成；`BridgeRuntime.lean` 含纯 Lean 参数编解码与 K3 求值器）；`build:wasm` 把可算模型编成多个懒加载 `.wasm` 分包（首包为 `bridge_models.wasm`，其余 `bridge_models_pN.wasm`），每个分包导出 `bridge_call_c`（跑模型）与 `logic_eval_c`（跑 Lean 公式求值）；`build:z3-wasm` 编 Z3 WASM。
- **网页打包层**：`npm run build`（Vite）只把 `public/` 拷贝进 `dist-web/` 并打包前端代码，不编译 `.wasm`。
- **运行时层**：网页 `web/wasm-loader.ts` 按 `wasm-packs.json` 把模型路由到对应分包懒加载，并用包 0 的 `logic_eval_c` 算连接公式；Node 的 CLI/MCP（`cli/node-runtime.mjs`）直接加载同一份 `.wasm` 分包，因此运行 CLI/MCP/网页都不需要安装 Lean。

上游版本固定在 `third_party/lean-cn-law` submodule，并记录在 `config/upstream.json`；升级用 `npm run upstream:sync -- --to <commit>` 手动执行并审阅差异，不直接改 submodule 内源文件。生成的模型 JSON、语料分包和 `.wasm` 不入 git，只通过 Release 产物包 `sizhi-artifacts-*.tar.gz` 分发。构建桥接与演示故事脚本见 `scripts/`，验收记录见 `docs/STATUS.md` 与 `docs/CHECKLIST.md`。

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

MCP 启动：`npm run mcp`（stdio，默认 WASM 引擎）。仅 4 个只读工具：`legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck`（`rejected` 作为正常结果返回，不标 `isError`；schema 非法才标 `isError: true`）。旧的 `legal_verify_answer_text` 与关键词/启发式整段核验已移除。
