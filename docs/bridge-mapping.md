# 司直上游 Lean 模型映射手册（Bridge Mapping Reference）

本文档完整记录司直（`sizhi`）把上游 `lean-cn-law` 的 `LegalModel` 映射为「JSON 参数进、JSON 结果出、原版 Lean 代码真算」的**全部类型与函数映射规则**、参数 Schema 结构、公式 DSL 语义、样本生成与校验规则、自证核验交互与诚实性边界。

适用代码版本：v0.4.0（桥接核心位于 `bridge/lean/BridgeMeta.lean` 与 `bridge/lean/BridgeRuntime.lean`；样本与校验位于 `scripts/schema-samples.mjs`；自证核验位于 `lib/selfcheck/engine.ts`）。上游固定在 `config/upstream.json` 的 commit 与 `third_party/lean-cn-law` submodule（gitlink），映射器绝不修改上游源文件。

---

## 0. 30 秒人话版（非工程师只看这段就够了）

把上游 `lean-cn-law` 里的 **24,503 个 `LegalModel`** 想象成 **24,503 台已经造好的法律计算器**：每台都能按中国法规则算出结果，但它们的「插口」长得五花八门——有的收枚举名，有的收两个互相制约的数字，有的构造器里还藏着一个「证明分母大于零」的证明项；还有的计算器本身要你传一个函数，或者它算完吐出来的是一个函数或一个命题（`Prop`）。网页、CLI 和 AI Agent 只会递普通的 JSON，插不上。

我们这轮做的「100% 接入」，就是造了一座**自动插头厂**（`BridgeMeta.lean` + `BridgeRuntime.lean`）：

1. **自动做插头**：读每个计算器的 Lean 类型签名，自动生成 JSON→Lean 的解析代码（`parse`）和 Lean→JSON 的输出代码（`ser`），再编译成原生程序和网页可加载的 WASM 分包。不靠人工手写白名单，所以 24,503 台全都能配出插头。
2. **四类「怪插口」的固定处理套路**（只改「怎么接」，绝不改「计算器内部怎么算」）：
   - **证明类字段/参数**：不让调用方传数学证明，只传普通数值。wrapper 在 Lean 里现场判断条件（用提前备好的判定器 `checkPropWith`），成立就自动生成证明项，不成立直接报错；同时用 Lean 预筛一批满足证明条件的字段组合放在 schema 的 `sampleDomain`/`sampleFields` 里，让测试样本不会瞎填。
   - **白名单子类型（`Subtype`）**：提取时用 Lean 逐个试候选值，把真正合法的枚举子集或整数清单写进 `params.values`/`allowedNumbers`；运行时 `parseSub` 照样再查一遍。
   - **让你传函数**：定义域能穷举的给一张「真值表」（`fun-table`）；定义域无限（比如任意自然数）就让你写一段小 JSON 公式（`fn-expr`，比如「输入小于 30 就给 established」），wrapper 在 Lean 里按公式算出真实函数值并调原版模型。
   - **吐出函数或命题（`Prop`）**：吐出函数就在参数列表末尾多问几个输入参数、按点把值算出来（外提/点求值）；吐出命题就在 Lean 里把命题拆成纯 `Bool` 判定（条件分支、`match` 分支都展开成真值计算）再转成 `established`/`negated`/`undetermined` 三值字符串。
3. **怎么证明 100% 不是吹的**：每台计算器自动生成至少 8 组 schema 合法样本，再加上预计算组合，在**原生 Lean 编译可执行文件**里全部跑出 `ok: true` 才标 `supported: true`（本轮实测 24,503/24,503、排除 0、wrapper 首轮编译失败 0）；然后把这些向量在原生程序和网页 WASM 里各跑一遍现场对拍，196,024 组 **100% 一致**。
4. **诚实的边界**：插头厂保证「调用的是原版 Lean 模型、返回值按规则转成 JSON」，不证明「上游模型的设定等价于现实全部法条语义」——后者仍由上游建模与法学审阅负责。极个别含无界全称量词（例如对任意函数的 `∀`）没法用纯计算穷举的子命题，按三值逻辑诚实输出 `undetermined`，绝不编造成立或否定。

下面第 1–7 节是给维护者看的「插头厂工程图纸」；只想看传参长什么样，直接看第 9 节的 6 个真实例子即可。

---

## 1. 核心原则与边界

1. **结果只来自原版 Lean 模型真算**：映射器只做「把 JSON 值还原为真正的 Lean 值 / 函数」和「把 Lean 计算结果转回 JSON 值」两件事。传给 `model.expected` 的论据和调用都发生在编译后的原版 Lean 代码里（原生可执行 `bridge_native` 或 WASM 分包中的 Lean 编译机器码），严禁在 TS/JS 里模拟模型真值、严禁用固定假值冒充函数参数的计算结果。
2. **全部可机械无损处理的类型自动映射**：使用 Lean 元程序在编译期读取真实类型（`whnf` 类型展开、`getStructureInfo?` 结构体信息、`inductInfo` 归纳类型信息、`forallTelescope` 局部变量上下文），生成对应的 Lean `parse` / `ser` 函数源码，再交给 Lean 编译器编译并链接进原生桥与 WASM。
3. **映射是可复现、随上游版本重新生成的**：没有手工维护的模型映射白名单或逐参数中文名表。上游升级时重跑 `npm run build:models` 与 `npm run build:wasm` 即全量重新生成。参数按位置（数组下标）与 Lean 显式参数对齐，不靠参数英文/中文变量名对齐。
4. **不混淆「函数本身」与「函数在点上的取值」**：对无限定义域函数，若作为外部参数传入则用公式 DSL 表达函数规则（无损）；若函数出现在模型**返回值/字段**里，则用「参数外提 / 点求值」在指定输入上求值，结果反映的是**给定输入参数下该函数的取值与命题真值**，不宣称穷举了函数在无限定义域上的全部取值。
5. **不冒充法律语义等价证明**：模型结果与中文法条的映射语义关系仍由上游作者和法学审阅保证；引文核对是锁定语料的文本逐字核验，不冒充 Lean 内核证明。

---

## 2. 构建与运行流水线

1. **扫描模块与模型**：扫描上游 `CnLaw*` 源码模块（非白名单，当前 3,647 个模块），按 100 模块分片用 `BridgeMeta.runBatchExtraction` 找出所有类型为 `CnLaw.LegalModel α` 的定义常量（当前共 **24,503** 个）。
2. **类型描述（`TDesc`）**：对每个模型的类型参数 `α`（即 `expected : α` 的类型）做顶层显式参数拆解（`describeTopPlan`，只收 `BinderInfo.default` 的显式参数，隐式/实例参数由 Lean 在应用 `m.expected` 时自动补全），得到顶层参数计划 `topPlan : List TDesc` 与返回类型描述 `origOutDesc : TDesc`。
3. **生成编译期源码**：收集需要共享的纯数据复合类型生成顶层 `parseX`/`serX` 函数表（`typeTable`，按后序排列保证子类型 `def` 在引用它的父类型 `def` 之前定义），并为每个模型生成 `run_<idx> : Array Val → Except String Val`。
4. **编译与自动隔离**：`run_i` 检查 `args.size == params.length`，解析参数、调用原版模型、返回 JSON `Val`。若某 wrapper 子批（≤50 模型）Lean 编译失败，构建脚本自动二分重生成子批 wrapper 并单独编译隔离问题模型；未通过隔离的模型会诚实标 `supported:false` 并写明原因（本版目标与实测均为 0 个隔离剔除）。
5. **根分发与防漏链**：原生 `GeneratedWrappers.lean` 与每个 WASM `PackRoot_*.lean` 的模型查找表**必须按与 Lean `String` `<` 一致的码元顺序**排序（禁止 JS `localeCompare`），二分查找定位 `modelId`，确保接入模型 100% 可找到、无漏链。根大数组编译开启 `maxHeartbeats 8000000`。
6. **原生样本与预计算真跑筛选**：对每个候选可算模型生成 8 组按 schema 构造的测试参数（`generateSchemaSamples`，要求 ≥5 组）以及预计算组合（全 `tri`/`bool` 且组合数 ≤512 时穷举，否则抽样至多 32 组，`generateInputCombinations`），在原生 `bridge_native` 上真跑。只有**全部样本和预计算组合返回 `ok:true` 且样本数 ≥5** 的模型才标 `supported:true` 进入 `manifest.json`、原生桥与 WASM 分包；若有失败则如实标 `supported:false` 附报错原因，不跳过失败向量凑数。
### 2.1 模型中文法名（`lawTitle`）解析、最小人工表与 fail loud

- 桥接提取（`BridgeMeta.lean`）对每个模型额外输出 `lawRegKind`（`"registered"` 或 `"pending"`）与 `lawOfficialTitle`（仅 `.pending` 自带的 `officialTitle` 中文名，`.registered` 为 `""`）；`lawId` 原值保持不变（`.pending` 仍带 `pending:` 前缀），保证模型分组与兼容引用不变。
- 展示法名 `lawTitle` 由 `scripts/law-source-titles.mjs` 按以下优先级解析（全部为精确匹配，歧义 `law_id` 不任取）：
  - `.pending`：`officialTitle`（模型各自绑定值）→ 人工例外表；
  - `.registered`：`corpus/national/<lawId>/source.json` 的 `title_zh` → 上游 `corpus/catalog/sources.json` `law_identity_links` 对应 `national_law_id` 的 `title_zh` → 上游骨架表 `reports/national_300_skeleton_index.json` 的 `title_zh` → 上游 `reports/citation_index.json` `corpora` 精确 `key` 的 `title_zh`（其次唯一 `law_id` 的 `title_zh`）→ 上游 `corpus/catalog/admin_regulations_lock.json` `official_match.title` → 人工例外表。
- **合法判据与 fail loud**：最终 `lawTitle` 必须非空、含中文汉字且不含 `pending:`。任何非空 `lawId` 模型在走完上述来源与 `config/upstream.json` 的 `lawTitles` 后仍无法得到合法中文名，构建立即汇总全部未识别 `lawId`（附 `lawRegKind`、影响模型数、示例模型与引文片段）抛错并以非零退出，绝不回退把编号写进 `lawTitle`。上游登记表文件缺失或格式损坏同样 fail-closed 报错。
- **人工映射表最小化**：`config/upstream.json` 的 `lawTitles` 仅作人工 override 兜底（当前为 `{}`，0 条）。单元测试强制要求：表中每个键若去掉人工映射后能被上游自动来源解析，即判定冗余并让测试失败，促使维护者及时清理。
- **`quoteVerbatim` 不放宽**：模型自带 `quote` 核对依次尝试候选语料目录（`lawId` 直配目录 → `law_identity_links` 对应目录 → 非 `pending` 模型按 `lawTitle` 唯一匹配的 `national` 目录），仍须在该上游目录真实 `.md` 文件中逐字（去空白）命中才标 `quoteVerbatim: true` 并记录 `quoteSourceFile`/`quoteFileSha256`；`.pending` 或找不到原文的模型继续标 `false`。

7. **分发产物**：
   - 原生桥：`.cache/bridge/bin/bridge_native`（CLI `--engine native` 使用）。
   - WASM 分包：`public/wasm/bridge_models*.wasm`（按模型组分包，单包 ≤15MB，含 `bridge_call_c` 模型执行和 `logic_eval_c` 公式求值导出），网页与 CLI/MCP 默认用 WASM 现场真算。
   - 模型清单：完整 `manifest.json`（含全部 supported 模型完整 `params`/`result`，供 Node 脚本与对拍使用）；轻量 `summary.json` + `spec-packs/spec-pack-N.json`（每包 200 个模型的 `{params, result}`），网页 `StaticRunner` 先读 `summary.json`，需要单个模型参数时按需拉取对应 spec 分包并缓存。
   - 运行缓存保护：Node 端 `wasm-packs.json` 索引按进程缓存（避免每次模型调用重复解析），Node 与浏览器 WASM 分包实例缓存均有 LRU 上限。

---

## 3. 参数 Schema（`params` 数组元素）通用字段

原始 JSON 的每个对象内，字段名解码后必须唯一。即使两次填入的值相同，也请只保留一个。报错路径从本次提交的 JSON 根开始，例如 `$.claims[1].args[0].value`。两个不同对象可以使用同名字段。网页单项与整组编辑、命令行、远程客户端、MCP 和底层 Lean 入口都在原始文本上检查。直接调用对象 API 的调用方若先把文本解析成普通对象，被覆盖的字段无法还原，应在解析前保留并检查原文。


`ModelSpec.params` 是按位置排列的数组，`args[i]` 对应 `params[i]`（`index === i`）。通用字段：

| 字段 | 含义 |
| --- | --- |
| `index` / `name` | 参数位置下标与内部名（如 `p0`） |
| `kind` | 映射类别标识（决定 JSON 格式，见下表全量枚举） |
| `typeLabel` | 展示用类型标签（如 `Nat`、`FactStatus`、枚举短名等） |
| `unit` | 数值单位提示（`day`/`workday`/`hour`/`month`/`yuan`/`fen`/`none`），由字段名/法条引文关键词推断 |

模型级上游说明原文统一放在 `ModelSpec` 顶层（网页表单上方与 `legal_get_model_spec` 均完整返回）：`conclusion`（结论口径）、`scopeNote`（适用范围）、`externalFacts`（需认定事实拼接文本）与 `externalFactsArr`（原始字符串数组）、`assumptions`（建模约定字符串数组）。参数名 `name` 为位置名 `p0/p1`；说明文字为模型级原文，不拆句、不按顿号切分贴到单个参数上。

---

## 4. 输入参数（及纯数据位置）映射全表

下表中的「Lean 解析」都在编译生成的 wrapper 代码中执行，类型不匹配或取值非法返回 `Except.error`（自证中导致该次运行失败，CLI 退出码非 0 或自证打回）。

| Lean 类型形态 | `kind` | JSON 值格式 | Lean 解析（JSON → Lean） | Lean 序列化（Lean → JSON） |
| --- | --- | --- | --- | --- |
| `Nat` | `int`（`leanType: "Nat"`） | 非负整数 JSON 数字 | `parseNat`：检查 `.num n` 且 `n ≥ 0` 转 `Nat` | `serNat`：`Val.num (Int.ofNat n)` |
| `Int` | `int`（`leanType: "Int"`） | 整数 JSON 数字（可负） | `parseInt`：要求整数 `.num n` | `serInt`：`Val.num n` |
| `FactStatus`（三值） | `tri` | `"established"` / `"negated"` / `"undetermined"` | `parseTri`：三值字符串（运行时亦兼容 JSON 布尔 `true→established`、`false→negated`） | `serTri`：三值字符串 |
| `Bool` | `bool` | `true` / `false` | `parseBool`：仅接受 `.bool` | `serBool`：`.bool` |
| `String` | `string` | JSON 字符串 | `parseString` | `serString` |
| `Unit` / `PUnit`（宇宙多态单元） | `enum`（`values: ["unit"]`） | 字符串 `"unit"` | `parseEnum`：`"unit"` 映射 `Unit.unit`（类型统一标注为 `Unit` 消除宇宙约束） | `serEnum`：`Unit.unit` 映射 `"unit"` |
| `Option T`（非 `Option Nat`） | `option`（`item` 描述 `T`） | `null` 或 `item` 对应 JSON | `parseOpt`：`null → none`，否则递归解析包 `some` | `serOpt`：`none → null`，`some` 递归序列化 |
| `Option Nat` | `option-int`（`item` 为 `Nat`） | `null` 或非负整数 | `parseOpt parseNat`（`null` 参与自证消元） | `serOpt serNat` |
| `List T` | `list`（`element` 描述 `T`） | JSON 数组 | `parseList`：数组逐元素递归解析成 `List` | `serList`：映射成 JSON 数组 |
| `α × β`（`Prod`） | `tuple`（`items: [A, B]`） | 长度恰好为 2 的 JSON 数组 | `parseProd`：长度必须为 2，分别解析两元素 | `serProd`：输出 2 元素数组 |
| `Sum α β`（`α ⊕ β`） | `sum`（`left`/`right`） | `{"tag":"inl","value":...}` 或 `{"tag":"inr","value":...}` | `parseSum`：按 `tag` 为 `inl`/`inr` 解析 `value` 构造 `Sum.inl`/`Sum.inr` | `serSum`：输出对应 `tag` 与 `value` |
| 无参枚举 `inductive`（所有构造器无字段） | `enum`（`values: string[]`） | 字符串（须属于 `values`，即构造器短名） | `parseEnum`：生成 `if s == "<tag>" then .ok (<全构造器名>) else ...`，未匹配报错；非 ASCII 标识符段用 `«»` 转义（支持中文枚举构造器） | `serEnum`：`match v with \| <全构造器名> => Val.str "<tag>"` |
| 多分支 `inductive`（至少 1 个构造器带字段） | `adt`（`cases: [{tag, fields: [...]}]`） | 对象 `{"tag": "<分支tag>", "fields": {字段键: 值}}` | 先读 `tag`，匹配对应分支后逐字段从 `fields` 对象按键读取解析，应用构造器；无字段分支无需 `fields` | `serAdt`：`match` 各构造器分支，输出 `tag` 与含非证明字段的 `fields` 对象 |
| 普通 `structure`（字段类型均可映射） | `struct`（`fields: [...]`） | 对象 `{ "<字段名>": 值, ... }` | 按结构体字段顺序逐字段 `objField` 读取解析，传给构造器 | 按字段访问器取值序列化为同名字段对象 |
| 带类型参数的 `structure` / `inductive` 实例 | 同其展开后的 `struct`/`enum`/`adt` | 同上 | 提取时用 `forallTelescope` 打开构造器，用 `Expr.replace` 把前 `numParams` 个类型参数 fvar 替换为实际类型实参 `tyArgs` 后再递归解析字段类型；完整类型字符串 `appTypeStr` 带实参并加括号，`typeKey` 按实例区分 | 同对应类别（同一类型不同实例各有独立顶层编解码函数） |
| `Fin n`（常量正整数上界 `n`） | `fin`（`size: n`） | 整数 `0 ≤ v < n` | `parseFin`：先解析非负整数再检查 `< n` 生成 `⟨v, h⟩` | `serFin`：输出 `f.val` 非负整数 |
| `Subtype p`（如 `{x // p x}`，不依赖前字段） | 枚举基类型筛出 `allowedTags` 时为 `enum`（`values = allowedTags`）；数值基类型筛出合法数时为 `int` 附 `allowedNumbers`；其余同 `base` 的 `kind` | 基础值本身的 JSON（如枚举字符串或整数） | 生成 `parseSub`：先按 `base` 解析出值 `v`，再执行 `if h : (<predStr>) v then .ok ⟨v, h⟩ else .error`——**运行时判定谓词由 Lean 自动合成 `Decidable` 并提供证明项 `h`** | `serSub`：取 `v.val` 按基础类型序列化 |

### 4.1 `Subtype` 样本合法值筛选（`values` 子集 / `allowedNumbers`）

- **统一判定辅助 `evalDecideBool`**：对命题应用表达式 `applied`，在 MetaM 中以 `.all` 透明度 `synthInstance?` 合成显式 `Decidable` 实例 `inst`，构造完整 `decide` 应用 `mkAppN (Expr.const ``decide []) #[applied, inst]`，再 `withTransparency .all (whnf ...)` 判断是否归约为 `Bool.true` 构造器（不能用未应用 `self` 的 `mkAppM ``decide` 加默认透明度 `whnf`，否则得到未归约函数而全筛成空集）。
- **枚举基类型的 `Subtype`**（如 `{e // e ∈ 职务白名单}`）：提取时用 `filterEnumAllowedTags` 对每个枚举构造器调用 `evalDecideBool (p ctor)`，筛出**满足谓词的枚举子集**写入 schema `values`（`kind: "enum"`, `typeLabel: "SubtypeEnum"`）。样本生成器和 Agent 看到的可选值直接就是合法子集，运行时 `parseSub` 仍做最终判定。
- **数值基类型的 `Subtype`**（如 `{d : Nat // 0 < d}`、`{d : Int // d ≠ 0}`）：`filterNumericAllowedTags` 从非负候选池 `[0,1,2,3,4,5,6,7,8,9,10,12,15,16,20,24,25,28,30,31,60,90,100,180,365,1000,5000,10000]`（`Int` 基类型另加负数候选 `-1,-2,-5,-10,-100`）用 `evalDecideBool` 筛出满足谓词的数，以 `allowedNumbers`（数字数组）连同正确的 `leanType`（`"Nat"` 或 `"Int"`，保证负数 `allowedNumbers` 过 schema 非负检查）写入 `int` schema。`domainForParam` 的 `int` 分支检测到非空 `allowedNumbers` 时直接以它为样本域（`generateSchemaSamples` 会把样本池循环填充到 ≥5 组，保证每组都满足谓词）。
- **嵌套 `Subtype`**（位于 `Option`、`Prod`、`List`、结构体或分支字段内的 `subD`）：`describeTypeCore` 递归构造 `TDesc` 时对每个 `subD` 都做上述筛选，`paramFieldJson` 递归写入对应子 schema（如 `option` 的 `item`、`tuple` 的 `items[i]`、结构体 `fields` 元素），`domainForParam` 通过 `item`/`items`/`fields` 递归读取子域，因此嵌套 `Subtype` 同样只生成合法值。
- 若 `allowed` 为空（谓词在候选池中无解）则回退基础类型 schema，由运行时 `parseSub` 如实把关。

### 4.2 证明字段与证明参数自动构造（`proofFieldD`）

上游大量结构体/枚举构造器含「**证明字段**」（类型是命题 `Prop` 且依赖前面的字段值），例如：

- 有理数结构体的 `denPos : 0 < den`（证明分母为正）；
- `ArticleExtension.inserted (number : Nat) (positive : 0 < number)`（插入条号必须为正）；
- `ArticleExtension.dotted (digits : String) (valid : validArticleDigits digits = true)`（后缀字符串须合法）。

映射规则：

1. **JSON 中不出现证明键**：`params` schema 的 `fields`（或 `adt` 的 `cases[].fields`）会过滤掉 `proofFieldD` 字段，样本生成器和 Agent 只需要提供普通数据字段的值；输出序列化时同样跳过证明字段，保持往返 JSON 结构一致。
2. **Lean 端自动生成证明（`BridgeRuntime.checkPropWith` + 显式实例模板）**：因为 Lean 的 `Except String α` 要求 `α : Type` 而证明类型 `P` 属于 `Prop`（`Sort 0`），不能直接写 `Except String P`；而手写 `if h : P` 又要求 wrapper 编译期重新合成 `Decidable P` 实例（遇到 `Int` 别名实参或 `Bool.rec` 分支命题时实例搜索会失败）。为此 `BridgeRuntime.lean` 提供纯 Lean 函数：
   `def checkPropWith (p : Prop) (inst : Decidable p) (errMsg : String) : Except String (PLift p)`（内部 `letI : Decidable p := inst`，再做 `if h : p then .ok (PLift.up h) else .error errMsg`）。
   提取期在 MetaM 中对 `ftSub` 用 `.all` 透明度 `synthInstance?` 预先合成好实例 `inst`（确认无元变量），直接构造普通函数调用 AST `RuleSandbox.Bridge.checkPropWith ftSub inst errMsg`（`inst` 作为**普通显式实参**传给函数，打印时不会被 `if` 语法糖省略），再用 `substFvarsToMarkers`（纯 AST 替换）把前序字段/参数 fvar 换成带引号的唯一字符串字面量标记，经 `ppSafeOneLine`（私有常量 AST 展开避免 `_private` 名不可见、`pp.fullNames`、`pp.funBinderTypes`、`pp.fieldNotation false`、`pp.beta true` 单行化）打印并把带引号标记字符串替换成占位符 `phMark j`（生成代码时替换为 `(v<j>)`）。生成解析语句为两行：
   `let pv<pos> ← (RuleSandbox.Bridge.checkPropWith (<代入后命题>) (<显式实例表达式>) "...")`
   `let v<pos> := (PLift.down pv<pos>)`
   得到的 `v<pos>` 就是合法的命题证明项 `h`，按原位置传给构造器。若运行时条件不满足则该次调用返回 `Except.error`（不会伪造证明）。若某证明字段的命题连 `.all` 透明度都无法合成 `Decidable` 实例，则该模型如实标 `typeSupported:false`（不伪造）。
3. **顶层证明参数同理**：若模型顶层显式参数本身是证明类型，它也不占 JSON `args` 位置，生成同样两行 `pv<seq>`/`v<seq>` 现场判定后与其他参数一起按原顺序传给 `m.expected`（`seq` 为 `topPlan` 原始位置序号，`jsonIdx` 只对非证明参数递增，保证变量编号与参数位置严格对应）。

#### 4.2.1 含证明字段结构体的合法样本域（`sampleDomain` / `sampleFields`）

因为运行时 `checkPropWith` 会真实检查命题（如 `ExactRat` 的 `0 < den`、`purchaseBasis` 字段对 `Option` 值的约束、`v0 ≤ v1`、`Nat.Coprime`、`validArticleDigits` 等），如果样本生成器对字段各自独立取通用域值，会产生不满足证明条件的组合使原生真跑返回 `Except.error`。为让样本与预计算组合全部落在真实合法域内（**不放宽运行时检查、不伪造证明**）：

- 输入侧 `describeCtorFields`（`isOut == false`）发现某结构体（或 `adt` 某构造器分支）含 `proofFieldD` 字段时，在 `forallTelescope` 局部上下文中为每个非证明字段构造小型候选 `(Lean Expr, Json)` 列表（`Nat` 正数优先含 `0`、`Int` 正负候选、`Bool`、`FactStatus` 三值、常用数字字符串与短中文/字母串、枚举全部构造器、`Option` 含 `none` 与若干 `some`、小列表含 `[]` 与单元素表）；
- 按字段顺序做**带回溯的 DFS 搜索**：每遇到一个 `proofFieldD` 位置就把前面已选定的具体值通过 `Expr.replace` 代入该命题表达式并调用 `evalDecideBool` 真实判定，不满足立即剪枝，最多收集 24 组满足**全部**证明条件的字段值组合；再把这些组合的 `(字段下标, JSON值)` 按对外字段键（`makeUniqueKeys` 处理后的键）编码成 JSON 字符串列表存入 `TDesc`（`structD` 第 5 字段、`adtD` 第 4 字段）；
- `paramFieldJson` 在含非空合法池时向 `struct` schema 写入 `"sampleDomain": [字段对象, ...]`，向 `adt` 对应 `cases[i]` 写入 `"sampleFields": [字段fields对象, ...]`（普通无证明字段类型不写这两个键，完全走原默认域）；
- `schema-samples.mjs` 的 `domainForParam` 对 `struct` 优先返回 `sampleDomain` 深拷贝列表，对 `adt` 优先把 `c.sampleFields` 包成 `{ tag, fields }`；由于 `proofFieldD` 只依赖本结构体/分支内前序字段而不依赖其它顶层参数，`generateSchemaSamples` 与 `generateInputCombinations` 组合出的所有参数天然满足这些内部证明条件，同时仍逐一通过 `validateArgsAgainstSchema` 结构校验与运行时 `checkPropWith`/`parse` 真实检查。若 DFS 找不到合法组合则该池为空并回退默认域（仍由运行时如实把关）。

### 4.3 依赖字段（`finDepD` / `subDepD`）与 `optParam` 剥离

- **`optParam` / `autoParam` 默认与自动参数剥离**：类型形如 `optParam T defaultExpr`（默认值参数 `(x : T := default)` 在 Lean 内部表示）或 `autoParam T defaultExpr` 本质就是类型 `T`。提取前用纯结构 `Expr.replace`（`stripOptParamsExpr`）把 `optParam T _` / `autoParam T _` 替换为 `T`——即使 `defaultExpr` 引用了前面的参数变量，也不会造成假「类型依赖」或松散变量残留。wrapper 始终显式传入参数值，不依赖默认值。
- **`Subtype` 完整类型字符串写法**：`subD`/`subDepD` 的完整类型不使用省略基类型标注的 `{ x // p }` 简写（简写会把谓词数字字面量默认推成 `Nat` 从而与 `Int` 基类型混淆），统一构造显式 `(@Subtype <基类型字符串> <带 binder 类型标注的谓词 lambda>)`（`Subtype` 的基类型参数在 Lean 中是隐式 `{α}`，用 `@` 使其显式），保证与结构体字段类型定义相等。`finDepD`/`subDepD` 与 `proofFieldD` 读取纯数组下标的 `args[i]!` 时使用纯 `let x :=`（不写成 `← args[i]!`，因为 `args[i]!` 已是 `Val` 而非 `Except`），`markify` 同样走 fvar AST 标记替换，杜绝打印变量名不一致。
- **`finDepD`（动态上界 `Fin`）**：上界含前序字段/参数变量时，JSON 传普通整数，`parse` 在运行时检查 `rawN < (<代入前序变量后的上界表达式>)` 后构造 `Fin`。
- **`subDepD`（谓词依赖前序变量的 `Subtype`）**：谓词与类型模板中的前序变量引用替换为已绑定局部变量 `(v<j>)`，运行时同样用 `if h : ...` 判定生成 `Subtype` 值与证明。

### 4.4 依赖枚举参数的分支打包（`packedDepD`，schema 复用 `adt`）

当后续参数的类型本身是依赖前置枚举参数值计算的类型族时（典型如黑土处罚模型 `fineBand : (e : Sanction) → Basis e → Nat → Bool`，其中 `Basis .soilAndProceedsPerVolume` 是元组而 `Basis .soilPerValue` 是 `Nat`）：

- 提取时检测到参数类型含前序枚举参数 fvar，则将「前置枚举参数 `e`」与「依赖它的参数」**合并为顶层 `params` 中的一个参数项**（`TDesc` 为 `packedDepD`），JSON Schema 输出为与 `adt` **完全相同的格式**：`kind: "adt"`，`cases: [{ tag: "<枚举tag>", fields: [{ name: "p0", ... }] }]`（若连续多个参数都依赖同一个 `e`，依次追加为 `p0, p1...`）。
- JSON 传参：`args` 在该位置传 `{ "tag": "<e 的分支tag>", "fields": { "p0": <对应分支类型的值> } }`。
- wrapper 生成：先用纯函数 `tagFieldStr` 读取该参数的 `"tag"`，然后生成标准多行 `match`（`match` 与 `|` 列对齐），每个分支 `do` 块里解析 `before` 参数、当前分支 `fields` 中的各依赖参数、`after` 参数与外提参数，最后把 **`e` 对应的具体枚举构造器值** 与解析出的依赖参数值按原顺序传给原版 `m.expected`，并序列化计算结果。
- 复用 `adt` Schema 使样本生成（`domainForParam` 遍历 `cases` 生成分支对象）与 `validateArgsAgainstSchema`（按 `tag` 检查对应分支字段）无需任何特殊分支即可 100% 支持。

### 4.5 有限定义域函数参数（`fun-table` 真值表映射）

当输入参数或字段是函数类型 `d → ret`，且定义域 `d` 的 `TDesc` 属于**有限可枚举集合**（无参枚举 `enum`、`FactStatus` 三值、`Bool`、它们的 `Option` 包装或笛卡尔积不超过 64 的 `Prod`）时，使用真值表映射：

- `Schema`：`kind: "fun-table"`，`domainKeys`（所有合法键名字符串数组），`ret`（函数返回值的基础参数 Schema）。
  - 枚举定义域：键名 = 构造器 `tag`；
  - 三值定义域：键名 = `"established"` / `"negated"` / `"undetermined"`；
  - 布尔定义域：键名 = `"true"` / `"false"`；
  - `Option` 定义域：额外含键 `"__none"` 对应 `none`，其余同内层；
  - 元组定义域：键名为 `"长度:左键|右键"` 编码，所有键都在 `domainKeys` 中列出。
- **JSON 传参**：完整真值表对象 `{ "<domainKey>": <ret 对应 JSON 值>, ... }`，必须包含 `domainKeys` 全部键（缺键解析报错）。
- **Lean 端还原**：顶层 `parseFunTable_<idx>` 逐个键解析出返回值 Lean 变量 `r0..r{k-1}`，然后生成真正的 Lean 闭包函数：
  `fun (x : <DomType>) => match x with | <模式0> => r0 | <模式1> => r1 ...`
  这个闭包作为**真实的 Lean 函数值**传给原版模型调用，模型怎么用它就怎么执行。
- **柯里化多参函数**：若函数有多个参数，按第一参数生成 `funTable`，返回类型递归仍为 `funTable`，自然形成嵌套真值表对象。
- **对称序列化**：`serFunTable` 把函数在每个定义域代表值上各应用一次，输出完整 JSON 对象（有限集合上无损）。

### 4.6 无限定义域函数参数（`fn-expr` 公式 DSL 映射）

当函数参数的定义域**不可穷举**（如任意机构 `OrgId`、自然数天数 `Nat` 等无限集合）时，无法列真值表。此时用**公式 DSL** 表达函数规则（`TDesc` 节点 `funExprD domDescs ret`，把柯里化函数的全部显式参数收集为 `doms: List TDesc`）：

- **Schema**：`kind: "fn-expr"`，`args`（各定义域参数的 Schema 数组）、`ret`（函数返回值 Schema）。
- **JSON 传参**：一个 JSON 公式对象（见下节 DSL 语法），通过 `{"op":"arg","index":i}` 引用第 `i` 个函数参数。
- **解析期严格校验**：`parseFunExpr_<idx>` 先调用 `BridgeRuntime.parseFnExprDsl dslJ numArgs`（内部运行 `validateDslLoop`），检查：
  - 节点必须是含 `op` 字符串的对象，`op` 必须在支持白名单内；
  - `arg` 的 `index` 必须为非负整数且 `< numArgs`（函数实参个数）；
  - `var` 引用的变量名必须在当前词法作用域已绑定变量列表中（`let` 的 `body` 内新增绑定）；
  - `cmp` 的 `cmpOp` 必须是六种合法比较符之一且 `args` 长度恰为 2；各算子必需的子表达式字段齐全。
  校验失败直接返回 `Except.error`，不会生成函数值。
- **生成真实闭包调用模型**：校验通过后生成多参数闭包：
  `fun (x0 : D0) (x1 : D1) ... => runDslInto (<fallback>) (<parseRet>) validDsl #[<ser0 x0>, <ser1 x1>, ...]`
  其中：
  1. 各输入参数用其类型对应的 `genSerFnRef` 序列化成 JSON 值数组；
  2. `BridgeRuntime.evalDsl`（**纯 Lean 代码**，编译进原生与 WASM）在词法环境中对公式求值得到结果 JSON 值 `resJ`；
  3. 用返回类型的原解析器 `parseRet`（`genParseFnRef ret`）把 `resJ` 解析回**真正的 Lean 返回值类型**（如 `FactStatus`、`Bool`、`Nat` 或 `Scale` 枚举构造器等），传给原版模型使用。
- **关于兜底值的诚实说明**：`evalDsl` 与 `parseRet` 在 `runDslInto` 内若发生运行期错误会返回 `fallback`（`tri` 的 fallback 是 `undetermined`）。由于解析阶段已通过严格静态结构与变量校验、样本生成器只生成合法类型匹配的公式，正常合法公式不会触发失败；若确实出现 `undetermined` 兜底，自证第②关会因结论为 `undetermined` 直接打回，不会把异常洗成确定结论。对返回 `Prop` 的函数参数（`ret` 为 `propD`），闭包调用 `evalDslPropVal` 把求值三值是否为 `established` 映射为 `True` / `False` 命题值。

#### DSL 完整算子语义表（`BridgeRuntime.lean` 的 `evalDsl` / `validateDslLoop`）

求值返回 `BJson.Val`（JSON 值），三值用字符串 `"established"`/`"negated"`/`"undetermined"` 表示（与 `FactStatus` 对应），整数用 `Val.num`（`Int`），布尔用 `Val.bool`。`fuel` 预算充足防深嵌套。

| `op` | 必需字段 | 语义与结果 |
| --- | --- | --- |
| `lit` | `value`（任意 JSON） | 原样返回 `value`（三值字符串、数字、布尔、枚举字符串等） |
| `arg` | `index`（非负整数） | 返回当前函数第 `index` 个实参对应的 JSON 值（由 `0` 起计） |
| `var` | `name`（字符串） | 查找当前词法环境中该变量名绑定的值 |
| `let` | `name`、`value`、`body` | 先求 `value`，把 `(name, 值)` 压入词法环境后求 `body`（支持嵌套遮蔽） |
| `field` | `field`（字段名字符串）、`arg` | 对 `arg` 求值；若为 JSON 对象则取该字段值，若为 `null` 则传播 `null`，其他类型报错 |
| `not` | `arg` | 对 `arg` 结果按 K3 取反（`triNot`），返回三值字符串 |
| `toBool` | `arg` | 输入布尔原样返回；三值中 `established` 转 `true`、其余转 `false`（`Val.bool`） |
| `toTri` | `arg` | 输入布尔 `true/false` 转 `"established"`/`"negated"`；三值字符串原样规范化返回 |
| `and` | `args`（JSON 数组） | 各子项求三值后按 K3 `triAnd` 从左到右折叠（初值 `established`；空数组合法，结果为 `established`） |
| `or` | `args`（JSON 数组） | 各子项求三值后按 K3 `triOr` 折叠（初值 `negated`；空数组合法，结果为 `negated`） |
| `implies` | `a`、`b` | K3 语义 `¬a ∨ b`（`triOr (triNot a) b`），返回三值字符串 |
| `cmp` | `cmpOp`、`args`（长度 2 数组） | `cmpOp` 为 `==`/`!=` 时按 JSON 结构递归比较两值是否相等；`<`/`<=`/`>`/`>=` 用 `parseInt` 取整数比较。结果均返回三值 `"established"` 或 `"negated"` |
| `if` | `cond`、`then`、`else` | `cond` 为 `established`（或 `true`）求 `then`；为 `negated`（或 `false`）求 `else`；为 `undetermined` 时分别求两支，若两值按结构相等则返回该值，否则返回 `"undetermined"`（K3 条件语义） |
| `add`/`sub`/`mul`/`div` | `args`（取前两个操作数） | 各操作数经 `parseInt` 转 `Int` 做整数加减乘除，返回 `Val.num`（`div` 用 Lean `Int` 除法，除零不抛异常返回 0，由后续 `parseRet` 决定类型是否接受） |

---

公式中的 `==`、`!=` 和未确定条件下的分支合并都按结构比较。对象字段可以换序，内部字段按同一规则递归。数组和元组各位置必须一一对应。数字 1、字符串 "1" 和布尔值 true 互不相等，缺少字段也不同于明确填入 null。日期仅调整键的排列不会改变计算结果。

## 5. 返回值映射与函数/命题处理

### 5.1 纯数据返回值

对不含函数与 `Prop` 的返回类型 `TDesc`，直接用 `ser` 顶层函数（`genSerFnRef`）序列化为 JSON，与上表「Lean 序列化」列完全一致（`struct`/`adt` 输出中不含证明字段）。

### 5.2 输出侧参数外提与字段点求值（`funOutD`）

模型返回值 `origOutDesc`（用 `describeTypeCore true` 递归构造）中，函数类型节点（无论位于顶层返回值、`Prod`/`Option`/`List` 包装层，还是 `struct`/`adt` 的字段内，如 `Candidate.applies`、`Candidate.holds`）一律表示为 `funOutD params ret`：

1. **外提参数收集顺序**：`outExtraParams` 按确定顺序收集所有 `funOutD` 的 `params`（`struct` 按字段顺序、`adt` 按分支顺序再按字段顺序、`funOutD` 先本函数 `args` 再 `ret` 内嵌套外提参数）。这些外提参数类型通过输入侧 `describeTypeCore false` 描述（必须是普通可 JSON 传递的数据类型），并入 `params` 尾部（位于所有顶层 JSON 参数之后），在 `run_i` 中解析为局部变量 `ev0, ev1, ...`。
2. **按点求值并直接生成结果 JSON（`buildFlatJsonVal`）**：`run_i` 先算出模型原始返回 `rawOut`，然后直接生成返回 `BJson.Val` 的 Lean 表达式（**不重新构造含函数的原 Lean 结构体**，避免原结构体字段类型固定不能填结果值的问题）：
   - 纯数据子树：直接调用对应的顶层 `ser` 函数（`genSerFnRef`）得到 JSON `Val`；
   - `funOutD`：从 `paramVars` 取出属于本函数的 `used` 参数变量，形成调用表达式 `(val applied to used)`，对 `ret` 递归生成 JSON `Val`；剩余 `paramVars` 传给内层；
   - `prodD`：输出二元素 JSON 数组 `#[jsonLeft, jsonRight]`（各用对应段的外提参数）；
   - `optD`/`listD`：用 `serOpt`/`serList` 包裹映射函数，对每个元素递归生成 JSON（共享同一组外提输入参数，逐点求值）；
   - `structD`（含函数字段）：用原结构体字段访问器从 `rawOut` 取出各字段值，递归生成各字段的 JSON 值，组装成 `Val.obj`（键名与原字段名一致，跳过证明字段）；
   - `adtD`（含函数字段分支）：生成 `match` 分支，每个分支输出 `tag` 和递归求值后的 `fields` 对象；
   - `propD`：见 5.3。

### 5.3 `Prop` 命题输出判定为三值（`propD`）

当返回类型（或字段、或外提函数返回值）是 `Prop` 命题类型本身（Lean 中 `Sort 0`）时，用 `propD boolTmpl` 表示（字段存的是 **`FactStatus` 表达式模板字符串**，不是裸命题字符串——因为 Lean 的 `Prop` 值在编译期擦除，且大量命题展开后头部是 `Bool.rec`/`match_N` 消除子，直接写 `if h : <命题>` 会让 Lean 类型类搜索在 `Bool.rec`/`Reflects` 分支上找不到 `Decidable` 实例而编译失败）。

**提取期编译：命题 `Expr` → `FactStatus` 表达式模板（`propToTriExpr`）**：

1. **可判定快路径（`propToBoolExpr`）**：先在 MetaM 中把命题递归编译成纯 `Bool` 表达式 AST（所有 `Decidable` 实例在提取期通过 `synthInstance?` / 原节点自带实例合成好并内嵌，运行期只做纯函数计算）：
   - `True` → `true`、`False` → `false`；`And`/`Or`/`Not`/`Iff` → `Bool.and`/`Bool.or`/`Bool.not`/K3 等价组合；
   - `ite`（含其条件实例 `inst` 直接构造 `decide` 条件值）、`dite`（绑定假设变量检查不泄漏到结果 AST）→ `cond` 选择；
   - **`Bool.rec` 专用分支**（含 Lean 4.36 `if` 在 `Bool` 上展开的 `motive := fun x => Reflects x c → Prop` 五参数形态）：把条件取为 `bCond : Bool`，真假分支各经 `forallTelescopeReducing` 打开其分支类型绑定变量、应用分支并递归编译成 `Bool`（检查分支结果不引用该假设变量），最后用普通函数 `cond bCond bT bE` 选择——**不输出裸 `Bool.rec` 函数调用**（避免 Lean 代码生成器报 `code generator does not support recursor Bool.rec`）；
   - **非 `Bool.rec` 的归纳类型 `.rec`/`.match_N` 匹配器**（如 `TimeOutcome.match_1` 的 `motive, majors..., minors...` 排布、带 `Unit` 哑参数的 `match` 子句）：通过 `elimMinorLayout`（CPS 保证消除子 binder fvar 在作用域内使用）按消除子自身 binder 类型识别子句位置（子句应用类型/返回类型为 `Prop` 即 `Sort 0` 或头部为 `motive` fvar），在 `act` 内把子句 binder 域 `dom` 中的 `motive` 替换为新 `bMotive`（返回 `Bool` 的 `motive`）得到期望子句类型并展开其绑定变量 `xsNew`，用 `mkAppN mArg xsNew` 求原分支后递归编译成 `Bool`、经 `mkLambdaFVars xsNew` 包回精确匹配的 Lambda，重建同一消除子调用（主参数与索引原样保留，超出消除子本身参数个数的尾随证明参数丢弃），并要求结果通过 `inferType` 类型检查且无元变量、无残留内部 binder fvar；
   - `forall` 作用于 `Unit`/`PUnit`/`Bool` 有限域直接展开（`Unit` 代入 `.unit`，`Bool` 两支 `Bool.and`）；
   - `Nat.le`/`Nat.lt` 直接翻成纯 `Bool` 函数 `Nat.ble`/`Nat.blt`（绕开 `Nat.le` 归纳关系与 `≤` 记号实例不匹配的已知实例搜索问题）；其余叶子命题用 `tryDecide`（先默认透明度再 `.all` 透明度合成 `Decidable`）构造 `decide` 表达式；
   - 得到的 `Bool` 表达式包装成 `cond b FactStatus.established FactStatus.negated`（纯 `Bool` 条件，零实例要求）。
2. **不可计算部分的诚实 K3 处理（仅在快路径无法覆盖时逐层分解）**：对含无界全称量词（如任意函数参数上的 `∀ cost a b : Nat`）或运行期 `Candidate.applies` 闭包内部命题这类**数学上无法用纯计算穷举判定**的子命题，用纯 Lean `BridgeRuntime` 的 K3 组合子 `triAnd`/`triOr`/`triNot`/`triIf` 组合各子项的三值结果，不可判定的原子项给 `FactStatus.undetermined`。K3 规则保证只要可计算部分足以定出真假（如 `negated ∧ undetermined = negated`、`established ∨ undetermined = established`），结果依然是**确定的 `established`/`negated` 且绝不伪造真假**；只有确实无法判定的情形才输出 `"undetermined"`（而自证第②关本来就要求结论非 `undetermined`，不会拿不确定结果通过自证）。
3. **生成代码与模板安全处理**：提取期把 `FactStatus` 表达式经 `ppSafeOneLine`（私有常量 AST 展开、`pp.fullNames`、`pp.funBinderTypes`、`pp.fieldNotation false`、`pp.beta`、去空白单行化、替换可能的 `✝` 卫生后缀字符为 `_`）转成字符串模板：顶层参数 fvar 用 `topMark j` 标记，wrapper 生成时按当前路径的实参变量列表 `topArgs`（普通路径为 `v0..v{n-1}`，`packedDepD` 分支为该分支实际调用实参列表）替换为对应变量表达式；外提参数用 `(ev<k>)`、列表/选项元素用 `(elm<depth>)`、`adt` 分支字段用 `(cv<depth>_<i>)`（`attachPropBool` 与 `buildFlatJsonVal` 的递归深度和参数分配严格镜像一致）。若极端情况下替换后仍残留内部占位标记则退化为 `undetermined` 常量。
4. **运行时序列化**：`buildFlatJsonVal` 对 `propD` 直接输出 `RuleSandbox.Bridge.serTri (<上述 FactStatus 表达式>)`，得到 `Val.str "established" | "negated" | "undetermined"`。`result` Schema 对应位置为 `kind: "tri"` 并带 `fromProp: true`（`typeLabel: "Prop(按输入事实判定为三值)"`）。

- 若模型类型形如 `Nat → Nat → Prop`（例如电影处罚区间模型 `art50Model`），顶层参数 `g`、`n` 是两个普通整数输入，输出就是区间命题是否成立的三值结论（实测不同输入可产出 `established` 与 `negated`）——可直接接入自证 `logic` 和 `expectedConclusion`。
- 若 `Candidate` 的 `holds`/`applies` 被点求值，输出 JSON 对象里对应字段是给定输入事实下的三值结果。`resultSpecJson` 会把这些字段计入 `triFields`，`triField` 提示优先取 `violated` / `holds` / `applies`（或唯一三值字段），方便自证 `logic` 的 `var.extract.field` 直接提取。

### 5.4 返回类型描述 `result`（`resultSpecJson`）字段结构

`ModelSpec.result`（以及 `catalog`/`manifest` 中每个模型的 `result`）由 `resultSpecJson` 生成，描述的是**点求值与 Prop 判定之后**最终输出的 JSON 结构：

| 返回类别（`TDesc`） | `result.kind` | 附加字段与最终 JSON 形态 |
| --- | --- | --- |
| `tri` | `tri` | `{typeLabel:"FactStatus", kind:"tri"}`，值为 `"established"/"negated"/"undetermined"` |
| `propD` | `tri` | `{kind:"tri", fromProp:true, typeLabel:"Prop(按输入事实判定为三值)"}`，值为三值字符串 |
| `funOutD` | 取内层 `ret` 的 `result.kind` | 外提参数并入 `params` 尾部后，返回值就是内层结果按点求值后的 JSON |
| `bool` / `nat` / `int` / `stringD` | `bool` / `nat` / `int` / `string` | 对应 JSON 布尔/整数/字符串（注意返回侧 `Nat` 的 `result.kind` 是 `"nat"`，输入侧参数是 `"int"`） |
| `optD .nat` / 其它 `optD` | `option-int` / `option` | 值为 `null` 或内层结果 JSON；`option` 附 `item` 子 `result` 描述 |
| `listD` | `list` | 值为 JSON 数组，附 `element` 子 `result` 描述 |
| `prodD` | `tuple` | 值为 2 元素 JSON 数组，附 `items: [r0, r1]` |
| `structD` | `struct` | 值为字段名→结果 JSON 的对象（跳过证明字段）；附 `fields`（**字段名字符串数组**，不是嵌套 schema）、`triFields`（结果为三值的字段名数组）、`triField`（优先 `violated`/`holds`/`applies` 或唯一三值字段名，无则 `null`） |
| `enumD` | `enum` | `{kind:"enum", typeLabel, values}`，值为构造器 tag 字符串 |
| `adtD` | `adt` | 值为 `{tag, fields:{...}}`（`adtD` 的 `result` 只标 `kind:"adt"`，具体分支字段以实算输出为准） |
| `finD` | `nat` | 值为非负整数 `f.val` |
| `sumD` | `sum` | 值为 `{tag:"inl"/"inr", value:...}` |
| `subD` | 同 `base` | 取基础值的序列化结果 |
| `funTableD` | `fun-table` | 理论上按定义域键序列化函数值对象（`ret` 子 `result` 描述）；当前全库 `manifest` 实测 `result.kind` 分布为 `list` 10,406、`tri` 6,954、`tuple` 3,130、`struct` 2,541、`bool` 591、`option` 343、`enum` 233、`adt` 110、`option-int` 108、`nat` 77、`string` 7、`int` 3（合计 24,503） |

---

## 6. 样本生成与 Schema 校验（`scripts/schema-samples.mjs`）

`domainForParam(p)` 给出每个参数 Schema 的合法值域，`generateInputCombinations` 用有界笛卡尔积生成预计算组合，`generateSchemaSamples(modelSpec, 8)` 生成 ≥5 组测试参数。`validateArgsAgainstSchema(params, args)` 对每个值做递归结构检查（`check-wasm-native.mjs` 对全部对拍向量逐条调用此校验）。

各类别样本域要点：

- `tri`：`["negated", "undetermined", "established"]`；`bool`：`[false, true]`；`int`：非负整数集合（`Int` 含负数；有 `allowedNumbers` 时直接用 `allowedNumbers`）；`option-int`：`[null, 0, 1, 2, 5, ...]`；`string`：`['', '甲', '虚构事项', '测试']`。
- `option`：`null` 加 `item` 域前 6 项（`item` 若是带 `allowedNumbers` 的受约束数值 `Subtype`，自动只取合法数）；`list`：`[]` 及含 1~3 个合法元素的小数组（元素 schema 若为带 `sampleDomain` 的 `struct` 或带 `allowedNumbers` 的类型亦递归合法）；`tuple`：各 `items` 域笛卡尔积（限 24 组，`items` 内嵌 `subD` 的 `allowedNumbers` 同样生效）；`struct`：若有非空 `sampleDomain` 直接取其深拷贝列表，否则取字段域笛卡尔积（限 32 组）逐行组装为**按字段名命名的 JSON 对象**。
- `enum`：直接取 `p.values`（含 `Subtype` 筛出的合法子集）。
- `fin`：`[0, 1, 2, ...]` 中 `< size` 的值（保底含 `0`）。
- `adt`：若 `case` 带非空 `sampleFields` 直接取各 `fields` 对象包成 `{ tag: c.tag, fields }`，否则取字段域组合（限 4 组），去重后最多保留 64 个代表值（`packedDepD` 复用同一 `adt` schema 与逻辑）。
- `sum`：`left`/`right` 前 4 个值分别包成 `{tag:"inl",value}` / `{tag:"inr",value}`。
- `fun-table`：对 `domainKeys` 生成多个真值表对象（不同统一返回值组合、错位循环取值组合等 5~8 个变体），校验时要求 `domainKeys` 每键存在且值通过 `ret` 校验。
- `fn-expr`：生成多种合法公式（`lit` 常量函数覆盖返回值域代表值、`not`/`and`/`or` 组合常量公式、`if` 分支公式；当首定义域为数值类型时追加 `arg` 数值比较条件公式），保证每个公式通过 `validateDslJson` 与 Lean `validateDslLoop` 双重结构检查。校验器拒绝未知 `op`、越界 `arg.index`、未绑定 `var`、非法 `cmpOp` 等。

---

## 7. 自证核验（四项硬指标与消元）如何与映射交互

映射完成后，所有 `supported:true` 模型通过同一个 `ModelBridge.run` 执行并进入 `runSelfCheck`（`lib/selfcheck/engine.ts`）：

1. **第①关 模型真值核对**：每条 `claims` 的 `args` 喂给 WASM/原生桥接执行原版 Lean 模型。`expectedResult` 用键顺序无关的 `canonicalKey` 深比较完整输出 JSON（支持 `tri`、`bool`、数值、`struct`、`adt`、`enum`、`fun-table` 结果等）；`expectedConclusion` 用模型实算值（或 `extract.field`/`extract.index` 提取）提取三值核对。
2. **第②关 连接公式求值**：`logic` 公式只用模型实算值代入，由纯 Lean `evalLogic`（K3 三值语义）执行，结果必须等于 `conclusion` 且不为 `undetermined`。经 `Prop` 判定的模型输出或 `Candidate` 点求值后的三值字段（配合 `extract`）都作为标准三值参与 K3 求值。
3. **第③关 法条引文核对**：`quotes` 逐字命中 SHA-256 锁定全语料并核对法名、条号、版次（文本逐字核验）。
4. **第④关 卷宗证据锚点**：
   - `val === null` 或 `val === 'undetermined'` 的参数（`option`/`option-int` 的 `null`、三值的 `undetermined`）豁免原话要求并进入消元；
   - 其他非未知参数（包括 `int`、`enum`、`adt`、`fun-table`、`fn-expr` 等）都要求至少一条去空白 ≥6 字、在 `caseMaterials` 原文逐字存在的连续摘录；当参数值为数值（`typeof val === 'number'`）时额外要求该数值出现在摘录解析出的数字集合（含中文数字）中。
5. **通过后消元**：只对可映射为未知的参数做逐个单参数扰动（`tri` → `undetermined`，`option-int`/`option` → `null`，由 `unknownValueForKind` 判定）；其余 `kind`（如 `enum`、`int`、`struct`、`fn-expr` 等）无未知值语义，不参与消元扰动（`unknownValueForKind` 返回不可消元并跳过，不报错）。消元结论不变进 `keyFacts.irrelevant`（无需核对），变化进 `keyFacts.critical`（关键前提，附原话出处）。

---

## 8. 当前全库覆盖实测汇总

- 上游锁定 commit：`c1f95ab18e9775a6a189ddd62268ea2aa8125e98`（`config/upstream.json`）。
- 扫描 `LegalModel` 常量总数：**24,503**。
- 类型支持（`typeSupported`）：**24,503 / 24,503（100%）**；wrapper 首轮编译失败子批 **0**、隔离剔除 **0**。
- 原生样本/预计算真跑筛选：8 组 schema 样本共 196,024 条向量连同预计算组合共 **709,411** 个任务在原生 `bridge_native` 上全部 `ok:true`，样本/预计算排除 **0** 个。
- `manifest.json` / `catalog.json` 实测可算（`supported:true`）：**24,503 / 24,503 = 100%**（`catalog` 中 `supported:false` 数量为 **0**），覆盖 **444** 个法律 ID。
- WASM 接入：编成 **84** 个懒加载分包（全部 ≤15MB，最大 **7.21MB**），每包真实模型与公式冒烟自检通过，全部 **24,503** 个可算模型接入 `wasm-packs.json` 与原生根分发表。
- 全量门禁实测（`npm run verify` 退出码 0）：原生与 WASM 现场对拍 **196,024** 组 100% 一致、0 调用错误、0 跳过；预计算抽查 **38,629** 条一致；Lean 公式求值对拍 **47** 组一致；全部单测（40 个）通过（含 Subtype 白名单、`Prop` 罚款区间 `art50Model`、Candidate 点求值、`fn-expr` 公式四类模型各自的 `pass` 与打回 `rejected` 自证闭环，以及本文第 9 节 JSON 示例的 schema + WASM 真算校验）；`npm run test:e2e` **10/10** 通过（含 `fn-expr` 公式模型页面 WASM 试算）。

---

## 9. 实测 JSON 示例（已由单测自动校验 schema 与 WASM 真算）

下面每个 JSON 块形如 `{"modelId": ..., "args": [...]}`，均取自真实 `manifest.json` 中 `supported:true` 模型的合法样本参数。仓库单测 `tests/unit/selfcheck.test.mjs` 会自动抽取本区所有 `json` 代码块，逐一断言：①模型存在且 `supported:true`；②`validateArgsAgainstSchema(spec.params, args)` 返回 `null`；③用原版 WASM 桥 `bridge.run(modelId, args)` 现场执行返回 `status === "ok"`。

<!-- DOC_EXAMPLES_START -->
### 9.1 `Prop` 输出判定三值模型（`art50Model`，`result.kind: "tri"`、`fromProp: true`）

参数为两个普通 `int`（金额数值）；Lean 端把区间命题编译为 `Bool`/`FactStatus` 计算后输出三值字符串（本组实算为 `established`）。

```json
{
  "modelId": "CnLaw.Semantics.FilmIndustry.art50Model",
  "args": [
    6000000,
    20000000
  ]
}
```

### 9.2 `Subtype` 白名单参数模型（`p0` 为 `typeLabel: "SubtypeEnum"` 的合法枚举子集）

`p0` 的 `values` 已是提取期筛出的合法枚举子集；`args` 按下标位置传值即可通过运行时 `parseSub` 检查。

```json
{
  "modelId": "CnLaw.Semantics.Constitution.LocalOrgans.Personnel.judicialAuthorityBinding",
  "args": [
    "amended2004",
    "supervisionDirector",
    "elect",
    null,
    "negated",
    "negated"
  ]
}
```

### 9.3 `fn-expr` 无限定义域函数参数（JSON 公式 DSL）

函数参数位置传一个 DSL 公式对象（示例含 `lit` 常量公式及 `arg`/`cmp` 等算子，具体以样本 JSON 为准），wrapper 校验结构后构造真实 Lean 闭包调 `evalDsl` 求值。

```json
{
  "modelId": "CnLaw.Semantics.AirDefensePlanning.Evacuation.cityBasis",
  "args": [
    {
      "op": "lit",
      "value": "negated"
    }
  ]
}
```

### 9.4 顶层依赖参数分支打包（`packedDepD`，复用 `kind: "adt"` schema）

枚举参数与依赖它的参数类型合并成一个 `{tag, fields:{...}}` JSON 值，分支内字段名为 `p0` 等（依该参数 schema `cases[].fields` 而定）。

```json
{
  "modelId": "CnLaw.Semantics.BlackSoil.fineBand",
  "args": [
    {
      "tag": "soilAndProceedsPerVolume",
      "fields": {
        "p0": [
          0,
          1
        ]
      }
    },
    0
  ]
}
```

### 9.5 有限定义域函数参数（`fun-table` 真值表）

按 `domainKeys` 提供完整键的真值表对象，Lean 端还原为 `match` 真值表闭包传给原版模型。

```json
{
  "modelId": "CnLaw.Semantics.AdministrativePenalty.SettingAuthority.libertyExecutor",
  "args": [
    {
      "police": "negated",
      "statutoryOther": "negated"
    }
  ]
}
```

### 9.6 含字段级证明约束的结构体参数（`sampleDomain` 合法样本域）

JSON 只传普通数据字段（`option-int` 可传数值或 `null`，具体以样本为准），不含证明字段；schema 上的 `sampleDomain`（若存在）给出经提取期 `evalDecideBool` 筛选的合法字段组合池。

```json
{
  "modelId": "CnLaw.Semantics.FoodPurchaseBasis.purchaseBasis",
  "args": [
    {
      "knowledgeProven": "negated",
      "household": "negated",
      "separate": "negated",
      "limit": null
    },
    {
      "defendant": 1,
      "food": 1,
      "paidFen": null,
      "suit": 1,
      "units": 1
    },
    []
  ]
}
```

<!-- DOC_EXAMPLES_END -->
