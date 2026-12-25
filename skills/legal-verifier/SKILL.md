---
name: legal-verifier
description: 核验断案或法律分析 Agent 的判断是否忠实于原版 Lean 法律模型与锁定法条原文。当你要给出中国法律条文引用、认定法律要件事实、判断许可/处罚期限是否超期、作出违法或责任成立结论，或需要复核其他 Agent 给出的法律结论时使用。通过本地 CLI 或 MCP 工具核验法条引文与版次、原版模型真值、卷宗证据原文锚点和结论稳健性（反例证伪），并依据 feedbackForAgent 修正自己的错误。
---

# legal-verifier —— 断案 Agent 的可信核验层

你（调用本 Skill 的 Agent）负责理解案情、检索材料、提炼事实参数和作出法律判断。本 Skill 不替你断案，只用**原版 Lean 模型真算**和**SHA-256 锁定的法条原文**独立核验你的判断。

## 一、铁律（使用本 Skill 时必须遵守）

1. **不凭记忆写原文、不猜模型 ID**：引用法条原文 `quote` 和 `modelId` 前，先调 `spec`/`list`（或 MCP `legal_get_model_spec`/`legal_list_models`）查准再填。
2. **不确定的事实标未定，不要编证据**：模型参数里三值事实不确定就填 `"undetermined"`，`Option Nat` 天数/金额未查明就填 `null`。不要为了显得肯定而编造 `evidence` 摘录；可以改做 `robustness`（稳健性）核验，看结论在该事实未知时是否依然成立。
3. **核验被打回（`rejected`）必须处理**：读取 `feedbackForAgent` 修正判断后复检。是否重试、重试几次、何时向用户说明「无法通过核验」由你决定——验证器本身不会替你重试，也不会调用任何大模型。
4. **诚实转述核验结论**：只对 `overall: "verified"` 的检查项说「已通过核验」；`partial`（部分通过/有未核验项）必须向用户说明哪些没核验或只做了抽样；不得把工具核验包装成「法院必然这么判」或「已获得正式法律意见」。

## 二、调用方式（二选一，结果完全一致）

前提：在 `sizhi`（司直）仓库中已有模型数据与模型 WASM——最简单是在仓库根目录执行 `npm run fetch:artifacts` 一键下载锁定 Release 的预编译产物（无需 Lean 或 `gh` 登录；也可自行 `npm run build:models` / `build:wasm`）。下文 `<REPO>` 指 `sizhi` 仓库根目录（自行解析为实际路径，不要写死他人电脑路径）。另外注意这是早期预览版：只接入 4 部法律的 28 个核验模型与 23 个锁定语料文件，且证据锚点只验证原文存在性、稳健性以提交的 `vary` 集合为准——向用户转述结果时必须带上这些限制。

### 方式 A：CLI（任何能执行命令的 Agent 都能用）

从**任意当前目录**都可以调用（CLI 内部按自身位置定位模型与语料）：

```sh
# 1. 搜索可用模型（输出 JSON 数组）
node --experimental-strip-types <REPO>/cli/verify.mjs list 行政许可法 --compact

# 2. 读取模型参数签名、逐字 quote、版次与适用范围说明
node --experimental-strip-types <REPO>/cli/verify.mjs spec <modelId> --compact

# 3. 单独真跑一次模型（参数 JSON 数组）
node --experimental-strip-types <REPO>/cli/verify.mjs run <modelId> '[25,"negated"]' --compact

# 4. 完整判断核验（文件输入；加 --stdin 则从标准输入读 JSON）
node --experimental-strip-types <REPO>/cli/verify.mjs verify claim.json --compact
```

也可在 `<REPO>` 目录下用 `npm run verify:claim -- verify claim.json --compact`。

**CLI 退出码（很重要，别误读）**：
- `0`：报告为 `verified` 或 `partial`（没有 fail 项）——仍要打开 JSON 看 `overall` 确认是不是 `partial`。
- `1`：报告为 `rejected`（存在核验失败项）——**这是正常核验结论，不是程序崩溃**，读 stdout 里的 `VerificationReport.feedbackForAgent`。
- `2`：请求 JSON 格式错误或缺少构建产物——读 stderr 的 `{"ok":false,"error":"..."}` 修正请求结构。

### 方式 B：MCP Server（支持 MCP 的客户端）

在本仓库根目录启动 stdio 服务（命令：`npm run mcp`，等价于 `node --experimental-strip-types cli/mcp-server.mjs`）。提供 4 个工具（均为只读、离线）：

- `legal_list_models`（参数 `{ query?, limit? }`）：找模型。
- `legal_get_model_spec`（参数 `{ modelId }`）：看参数签名、类型、单位、`quote`、`conclusion`、`scopeNote`。
- `legal_run_model`（参数 `{ modelId, args }`）：原版模型真算一次。
- `legal_verify_claim`（参数 `{ request }`）：完整四类核验，返回 `VerificationReport`（`rejected` 属于正常报告，不会标 `isError`；只有请求格式错误才标 `isError`）。

## 三、请求 JSON 格式（`VerifyClaimRequest`）

```json
{
  "format": "rule-sandbox-verify",
  "caseDate": "2024-05-20",
  "caseMaterials": [
    { "id": "doc1", "title": "虚构受理回执", "text": "本机关于2024年4月10日受理该行政许可申请……（粘贴真实卷宗原文）" }
  ],
  "quotes": [
    { "text": "逐字粘贴的法条原文片段", "lawId": "可选，如 cn_04_043", "article": "可选，如 42", "edition": "可选，如 2019-04-23" }
  ],
  "claims": [
    {
      "modelId": "CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit",
      "args": [25, "negated"],
      "expectedConclusion": "established",
      "evidence": [
        { "argIndex": 0, "excerpt": "卷宗中的连续原文摘录" }
      ],
      "robustness": {
        "expectedResult": "established",
        "vary": [{ "argIndex": 1, "candidates": ["negated", "undetermined"] }],
        "maxCombos": 2000
      }
    }
  ]
}
```

### 字段规则速查

- `format` 必须是 `"rule-sandbox-verify"`。`quotes` 与 `claims` 至少一项非空（也可同时提供）。
- **参数 `args`**：顺序严格对应 `spec` 的 `params` 列表。
  - `tri`（FactStatus）：`"established"`（成立）/ `"negated"`（否定）/ `"undetermined"`（未定）。
  - `option-int`：整数或 `null`（未核实/未提供）。
  - `int`：整数。`bool`：`true`/`false`。`struct`：按键名为字段的对象（字段名见 `spec.params[i].fields`）。
- **结论核验二选一（也可都给）**：
  - `expectedResult`：模型的**完整输出 JSON**（精确比对，含结构体所有字段）。
  - `expectedConclusion`：三值结论 `"established" | "negated" | "undetermined"`；模型返回结构体或元组时，用 `resultExtract` 指定取哪一项（如 `{ "kind": "field", "field": "violated" }` 或 `{ "kind": "index", "index": 1 }`，省略则用模型默认提取方式）。
  - 两者都不填：只返回模型参考结果，该模型项记为 `skipped`（不计通过）。
- **证据锚点 `evidence`**：
  - `argIndex` 指向 `args` 下标；`excerpt` 是去空白后**至少 6 字**的卷宗连续原文；可选 `materialId` 限定某份材料。
  - 核验逻辑是「去空白（含全角空格）后逐字包含匹配」，标点必须一致。通过只说明**这句话真在卷宗里**，不证明法律上足够定案。
- **稳健性 `robustness`**：声称「把 `vary` 里列出的参数换成各自 `candidates` 的任意组合，其余参数固定在 `args`，模型完整输出都等于 `expectedResult`」。
  - `vary` 空数组表示只检查 `args` 这一组。`maxCombos` 默认 2000（硬上限 20000）。
  - 只要搜到一组让模型真算结果不同的输入，立即判 `fail` 并在 `counterexample` 给出该组真实输入和模型输出。
  - 全部组合都测过且一致才标 `pass-exhaustive`（仅在给定 vary 集合内全域成立）；超出上限未测完标 `partial`（抽样未发现反例，不是全域证明）。

## 四、返回报告怎么读（`VerifyReport`）

- `overall`：
  - `verified`：至少一项检查通过，且所有已提交检查全部通过（无 fail / skipped / partial）。
  - `partial`：没有 fail，但存在未核验项（如缺卷宗材料、预计算表未覆盖、只给了参考模型结果）或稳健性抽样未穷尽。**请据此收窄你对用户的表述**。
  - `rejected`：存在 fail 项（引文不符、结论与模型不符、证据未命中、找到稳健性反例）。
- `counts`：四类状态的计数 `{ pass, fail, skipped, partial }`。
- 分块明细：`quoteChecks`（含命中的锁定文件 `matchedFile`）、`modelChecks`（含 `actualResult` / `actualConclusion` 真值）、`evidenceChecks`、`robustnessChecks`（含反例）、`temporalWarnings`（案件日期早于模型版次时的提示，属提醒非判错）。
- `feedbackForAgent`：逐条中文修正提示（附正确锁定条文原文、模型实际输出、具体反例参数）。把它当作编译器报错：读懂 → 改你的判断或参数 → 决定是否再次提交核验。
- `boundaryNotes`：核验边界声明。对外引用核验结果时请保留其含义，不要删去边界后夸大成「已获法律背书」。

## 五、开箱示例

仓库内自带全虚构示例文件 `skills/legal-verifier/examples/claim.example.json`，可直接运行自检（预期退出码 0、`overall` 为 `verified`）：

```sh
node --experimental-strip-types <REPO>/cli/verify.mjs verify <REPO>/skills/legal-verifier/examples/claim.example.json
```
