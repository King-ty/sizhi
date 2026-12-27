---
name: legal-verifier
description: 法律/断案 Agent 的「论据自证」核验层。当你基于中国法律条文、许可/处罚期限、构成要件等事实向用户下法律结论时，先把「结论 C + 模型论据 + 三值连接公式 + 法条引文 + 卷宗原话」交给司直做硬核验（原版 Lean 模型真算、Lean 公式求值、全语料逐字核对、卷宗原话锚点与自动消元），被打回（rejected）时按每项 help 自主修正重试，通过后如实向用户说明关键前提。也适用于单独核对一段法条原文引用真伪或用上游 Lean 模型真算参数。
---

# legal-verifier —— 论据自证闭环（司直 sizhi）

你（调用方 Agent）负责理解自然语言案情、把中文事实翻译成模型参数、选择逻辑连接并决定如何向用户表达。司直**不做自然语言断案、不猜关键词**，只做确定性的机器核验：原版 Lean 模型真算、纯 Lean 三值公式代入求值、锁定全语料逐字核对、卷宗原话证据锚点与通过后参数消元。

## 一、铁律（必须遵守）

1. **先自证再答复，硬指标不过不能当通过**：结论报告 `overall` 只有 `"pass"`（验证通过）和 `"rejected"`（打回重写），没有中间模糊态。`rejected` 时严禁把该结论当作「已核验无误」发给用户。
2. **自证不过不要嘴硬，按 `help` 改**：每个失败项都带中文 `reason` 和具体 `help` 修改指令。读取后由**你自己决定**修正参数、期望值、连接公式或引文后重新提交（系统不做自动重试、不调用大模型）。多次尝试仍不过，就明确告诉用户哪些结论未能通过机器核验，不要隐瞒。
3. **参数与引文诚实**：
   - 不确定的事实参数显式填 `"undetermined"`（三值参数）或 `null`（`Option` 参数，如 `option-int`）。**禁止**把没查到的数值参数编造成 `0` 或随便一个数——非未知参数必须附卷宗原话证据！
   - 模型结果不必全是单个三值：若模型返回结构体/元组，在 `logic` 的 `var` 节点用 `extract: { "field": "字段名" }` 或 `{ "index": 0 }` 指明取哪个三值字段参与公式。
   - 引文必须逐字取自法条原文（`normWs` 去空白严格比对，标点不能改），并提供中文 `citation`（如 `《中华人民共和国行政许可法》第四十二条`）或 `lawTitle` + `article`（阿拉伯或中文条号均可）。支持上游全语料注册表内数百部法律，不限于可算模型所属法。
   - 模型自带 `quote` 若 `quoteVerbatim` 为 `false` 只是模型摘要，给用户展示条文原文时要以全语料核对器命中的原文为准。
4. **通过不等于「啥都不用管」——如实讲关键前提**：`pass` 后看 `keyFacts`：
   - `irrelevant`（无需核对）：这些参数改成未知后结论不变，不必再要求用户额外举证。
   - `critical`（关键前提）：改成未知后结论会变化，是结论成立的关键前提。给用户的回复里**必须**说明这些前提及其原话出处（`excerpt` / `materialId`），不得隐去前提打包票。
5. **重试归你，解释归你**：核验器不调外部大模型、不自动循环。把 `textDiagnostic` 展示给人看很直观（编译器诊断风格），`JSON` 报告供你机器读取。

## 二、论据包格式（输入 `request`）

```json
{
  "conclusion": "established",
  "claims": [
    {
      "id": "c1",
      "modelId": "<从 legal_list_models 查到的完整模型 id>",
      "args": [35, "negated"],
      "expectedResult": "established",
      "evidence": [
        { "argIndex": 0, "excerpt": "卷宗中连续原文片段（含数字35）", "materialId": "m1" },
        { "argIndex": 1, "excerpt": "卷宗中说明未批准延长的原话", "materialId": "m1" }
      ]
    }
  ],
  "logic": { "op": "var", "id": "c1" },
  "quotes": [
    { "citation": "《中华人民共和国行政许可法》第四十二条", "text": "逐字法条原文句子" }
  ],
  "caseMaterials": [
    { "id": "m1", "title": "受理与计期核查记录（虚构示例）", "text": "卷宗原文全文……核定计期已达 35 个工作日……未批准延长……" }
  ]
}
```

- `conclusion`：`"established"` 或 `"negated"`（填 `"undetermined"` 一定被打回，因为未定结论不算成立）。
- `claims[].expectedResult` 或 `expectedConclusion`：至少给一个（建议都给或给 `expectedResult`，结构体结果配合可选 `extract`）。也可用 `legal_run_model` 先真算一次确认参数含义，但 `logic` 代入求值系统始终使用模型现场实算值而非你声称的值。
- `logic` 三值逻辑 AST（Kleene K3 语义，由 Lean `evalLogic` 执行）：
  - `{"op":"var","id":"c1"}`（或 `"op":"claim"`；可选 `"extract":{"field":"violated"}` 或 `{"index":0}`）
  - `{"op":"lit","value":"established"}`（`value` 可为三值字符串或 bool）
  - `{"op":"not","arg":<节点>}`
  - `{"op":"and","args":[...]}`、`{"op":"or","args":[...]}`（K3 强三值真值表）
  - `{"op":"implies","a":<节点>,"b":<节点>}`（按 `¬a ∨ b`）
  - `{"op":"cmp","cmpOp":"<=","a":<节点>,"b":<节点>}`（`cmpOp` 支持 `== != < <= > >=`，对论据三值序 `negated=0, undetermined=1, established=2` 比较）

### 参数 `kind` 与 `args` JSON 格式速查

先用 `legal_get_model_spec` 读 `params` 数组（按 `index` 顺序对应 `args` 位置）。各 `kind` 的 JSON 值写法：

| `kind` | `args` 元素格式 | 说明 |
| --- | --- | --- |
| `tri` | `"established"` / `"negated"` / `"undetermined"` | 三值参数；未核实事实填 `"undetermined"` 参与消元 |
| `int` / `fin` | 整数（`fin` 须 `0 ≤ v < size`） | `Nat` 不可为负 |
| `option-int` | 非负整数或 `null` | `null` 表示未知并参与消元 |
| `bool` | `true` / `false` | |
| `string` | 字符串 | |
| `option` | `null` 或 `item` 描述的合法值 | `null` 参与消元 |
| `list` | JSON 数组（元素符合 `element`） | |
| `tuple` | JSON 数组（依次符合 `items`） | |
| `struct` | `{ "字段名": 值, ... }` | 字段定义见 `fields` |
| `enum` | 字符串，取 `values` 中某一个（如 `"platoon"`） | 枚举分支值；非三值，自证须附卷宗原话 `evidence` |
| `adt` | `{ "tag": "<cases 中的 tag>", "fields": { ... } }` | 多分支类型，每个分支字段见 `cases[].fields` |
| `sum` | `{ "tag": "inl", "value": ... }` 或 `{ "tag": "inr", "value": ... }` | 左/右二选一 |
| `fun-table` | 完整真值表对象（键须含 `domainKeys` 全部键名） | 例 `{"alpha":"established","beta":"negated"}`；系统会把它还原为真实 Lean 函数传入原版模型，缺键会被拒 |
| `fn-expr` | JSON 公式对象（含 `op` 字段） | 用于无限定义域函数参数：支持 `lit`/`arg`/`var`/`let`/`field`/`not`/`and`/`or`/`implies`/`cmp`/`if`/`add`/`sub`/`mul`/`div`/`toBool`/`toTri`；系统经 Lean 求值器生成真实函数传入原版模型 |
| `adt`（依赖分支打包） | 同 `adt`：`{"tag":"<枚举分支>","fields":{"p0":...}}` | 当后续参数类型依赖前置枚举值时合并为单参数（如 `Basis e`），按 `tag` 分支传对应字段值 |

注意（外提、点求值与命题判定）：部分模型返回函数或含 `Candidate` 等带函数字段的结构体，构建器会做「参数外提/点求值」——`params` 末尾追加的参数就是这些函数所需的普通输入参数；运行时系统会把这些参数传给对应函数，并在 Lean 端把返回的 `Prop` 命题编译为纯计算判定与 K3 三值组合后填入 `"established"`/`"negated"`/`"undetermined"` 三值字符串。若模型本身直接返回 `Prop`（如区间罚款判定），输出同样为判定后的三值字符串（schema `result.fromProp` 标记；无法数学穷举的子项诚实为 `"undetermined"`，自证结论须为确定的 `established`/`negated`）。你只需按 `params` 顺序传普通 JSON 值即可。详见仓库 `docs/bridge-mapping.md`。

## 三、调用方式

前提：`sizhi` 仓库根目录 `<REPO>` 已有构建产物。使用者最简方式是在 `<REPO>` 运行 `npm run fetch:artifacts` 从公开 Release 一键拉取预编译 WASM 分包与全语料分包（公开仓免登录、无需 Lean 或 `gh`）。也可自行 `npm run build:models` 与 `npm run build:wasm`。

### 方式 A：MCP（4 个只读本地工具）

在 `<REPO>` 启动 stdio 服务：`npm run mcp`（即 `node --experimental-strip-types cli/mcp-server.mjs`，默认 WASM 引擎，无需 Lean 环境）。

1. `legal_list_models` `{ query?, limit?, includeUnsupported? }`：默认列出可现场真算的模型（含 `id`、`lawTitle`、`article`、`quoteVerbatim`、`conclusion`）。设 `includeUnsupported: true` 可检索全库目录（含暂不可算项及 `skipReason`）。
2. `legal_get_model_spec` `{ modelId }`：读取 `params`（`index`、`kind`、`typeLabel`、`leanType`、`unit`、`factHint` 中文事实说明、结构体 `fields` / `item` / `element` / `items`）、`result`（`triField` 提示等）、`conclusion`、`scopeNote`、`quote` 与 `quoteVerbatim`。
3. `legal_run_model` `{ modelId, args }`：用原版 Lean WASM 模型真算一次参数。
4. `legal_selfcheck` `{ request }`：核心自证工具。返回完整报告 JSON（`overall: "pass"|"rejected"`、`checks[]`（`code/title/target/actual/expected/ok/reason/help`）、`keyFacts.irrelevant/critical`、`textDiagnostic`、`stats`、`boundaryNotes`）。`rejected` 是正常业务结果（不标 `isError`）；只有 schema 不合法才返回 `isError: true`。

### 方式 B：CLI（无需 MCP 客户端时）

在 `<REPO>` 下运行：

- `node --experimental-strip-types cli/verify.mjs selfcheck <bundle.json>`：输出报告 JSON；加 `--text` 直接打印编译器风诊断文本 `textDiagnostic`；加 `--engine native` 使用本地原生桥接二进制（需先 `npm run build:models`）。也支持 `--stdin` 从管道读 JSON。别名 `verify` 同义。
  - 退出码：`0` = pass；`1` = rejected（读 stdout 的 `checks[].help`）；`2` = JSON/schema 错误或运行异常（读 stderr）。
- `node --experimental-strip-types cli/verify.mjs list [关键词] [--all]`、`spec <modelId>`、`run <modelId> '<argsJson>'`：查目录、查参数签名、单跑模型。
- 仓库内置示例（真实通过 / 真实打回 / 消元样例）见 `skills/legal-verifier/examples/` 下的 `selfcheck.example.json`、`selfcheck.reject.example.json`、`selfcheck.elimination.example.json`。

## 四、推荐工作流

1. 听懂用户案情 → 用 `legal_list_models` / `legal_get_model_spec` 找合适 `modelId` 与参数口径（仔细看 `factHint` 和 `scopeNote`，注意单位是分/元、工作日/自然日、是否扣除法定不计入期间等）。
2. 把案情事实映射成 `args`；有原话依据的填实值并附 `evidence`（摘录卷宗连续原话、数值要对上），没把握的填 `undetermined`/`null`。
3. 组装 `conclusion`、`logic`、`quotes`、`caseMaterials` 调 `legal_selfcheck`。
4. 若 `rejected`：逐项读 `reason`/`help` 修正后由你决定是否再提交；不要为骗过检查而篡改模型输出含义或编造引文/原话。
5. 若 `pass`：用自然语言给用户准确回答，结合 `scopeNote` 说明适用边界，并如实列出 `keyFacts.critical` 关键前提及其原话依据，说明 `keyFacts.irrelevant` 中无需额外核对的事实。
