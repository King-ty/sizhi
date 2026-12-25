---
name: legal-verifier
description: 用上游锁定法条语料与原版 Lean 法律模型独立核验法律/断案 Agent 的判断。当你要给出中国法律条文引用、认定法律要件事实、判断许可/处罚期限是否超期、作出违法或责任成立结论，或准备向用户提交一段完整法律分析回答时使用。通过本地 MCP（推荐 legal_verify_answer_text 直接核验整段回答原文）或 CLI 核对引文真伪与条号、原版模型真值、证据锚点与稳健性，并如实区分 verified / partial / rejected。
---

# legal-verifier —— 法律判断的独立核验层（司直 sizhi）

你负责理解案情、检索材料、提炼事实和作出法律判断；本 Skill 只做**用锁定法条原文与原版 Lean 模型真算**的独立核验。它不替你写结论，也不替大模型背书。

## 一、铁律（必须遵守）

1. **先核验再下结论，优先交原文核验**：准备把一段完整法律/断案分析发给用户前，优先调 MCP `legal_verify_answer_text`（或 CLI `verify-text`）把**完整回答原文**交上去，避免自己只挑一段好话刷绿。如果核验报告 `overall` 是 `partial`（有未机器核验的结论句或弱关联项），**在给用户的回复里必须如实说明哪些部分未机器核验**，不得写成「已验证无误」。
2. **不凭记忆写法条原文**：引号里的原文要逐字核对。核验支持中文法名与中文条号（如 `citation: "《劳动合同法》第十条"`），法条引文覆盖上游全语料分包；但**模型真值计算只接入 4 部法律、28 个模型**（先用 `legal_list_models` / `legal_get_model_spec` 查有没有）。
3. **诚实处理参数未知与证据**：三值事实不确定填 `"undetermined"`，`Option Nat` 数值未知填 `null`。注意核验器的抗刷绿规则：
   - 证据摘录只有在「逐字在卷宗里」**且**「数值参数的数值出现在摘录数字里（含中文数字，如二十五→25）」时才算强通过（`pass`）；其它只找到原文的一律算 `partial`（弱关联）。不要指望贴一句无关卷宗原话混过核验。
   - 稳健性核验对三值参数会自动补全三种三值状态做完整测试；数值参数只算有限点集（全对也只给 `partial`）。要拿到真正的 `verified`，必须每项都是硬检查。
4. **重试是你自己的事**：验证器不调用大模型、不自动重试。看到 `rejected` 读取 `feedbackForAgent` 修正后决定是否重新提交；多次无法通过就明确告诉用户「该结论未通过本地核验」，不要隐瞒。

## 二、调用方式

前提：`sizhi` 仓库里已有构建产物——最简单在仓库根目录跑 `npm run fetch:artifacts` 一键下载预编译模型与全语料分包（无需 Lean、无需 `gh` 登录；也可自行 `npm run build:models`）。下文 `<REPO>` 指 `sizhi` 仓库根目录的实际路径（自行解析，不写死他人机器路径）。

### 方式 A：MCP（5 个工具，均只读离线）

在 `<REPO>` 启动 stdio 服务：`npm run mcp`（即 `node --experimental-strip-types cli/mcp-server.mjs`）。

- `legal_list_models` `{ query?, limit? }`：查哪些法律有 Lean 模型可做真值核验。
- `legal_get_model_spec` `{ modelId }`：查模型参数签名、类型、单位、`quote`、`conclusion`、`scopeNote`。
- `legal_run_model` `{ modelId, args }`：用原版模型真算一次。
- `legal_verify_answer_text` `{ answerText }`：**推荐优先用**。直接传完整自然语言回答原文，自动抽引文对照上游全语料逐字核对（附近带《法名》第X条时核对条号），并给出 `answerSummary`（识别引文数、通过/失败数、未机器核验结论句估算数与预览）。返回 `overall` 上限规则见下文。
- `legal_verify_claim` `{ request }`：传结构化核验 JSON（格式见下），适合同时核验模型真值、证据锚点、稳健性的场景。

### 方式 B：CLI（任何会执行 shell 的 Agent 可用）

```sh
# 列模型 / 查签名 / 单次真跑模型
node --experimental-strip-types <REPO>/cli/verify.mjs list 行政许可法 --compact
node --experimental-strip-types <REPO>/cli/verify.mjs spec <modelId> --compact
node --experimental-strip-types <REPO>/cli/verify.mjs run <modelId> '[35,"negated"]' --compact

# 结构化核验（文件或 --stdin JSON）
node --experimental-strip-types <REPO>/cli/verify.mjs verify claim.json --compact
# 整段自然语言回答核验（文件或 --stdin 纯文本，无需 JSON）
node --experimental-strip-types <REPO>/cli/verify.mjs verify-text answer.txt --compact
cat answer.txt | node --experimental-strip-types <REPO>/cli/verify.mjs verify-text --stdin --compact
```

**退出码**：
- `0`：报告 `verified` 或 `partial`（**无 fail 项，但仍要看 `overall` 是不是 partial！**）。
- `1`：报告 `rejected`（有 fail 项）——正常核验打回，读 stdout 的 `feedbackForAgent`。
- `2`：请求 JSON/schema 格式错误或缺产物——读 stderr 的 `{"ok":false,"error":"..."}`。

## 三、结构化请求 JSON（`legal_verify_claim` / CLI `verify`）

```json
{
  "format": "rule-sandbox-verify",
  "caseDate": "2024-05-20",
  "caseMaterials": [
    { "id": "doc1", "title": "虚构办理记录", "text": "自受理之日起已办理三十五个工作日，未提供批准延长材料。" }
  ],
  "quotes": [
    { "citation": "《行政许可法》第四十二条", "text": "行政机关应当自受理行政许可申请之日起二十日内作出行政许可决定" },
    { "lawTitle": "劳动合同法", "article": "第十条", "text": "建立劳动关系，应当订立书面劳动合同" }
  ],
  "claims": [
    {
      "modelId": "CnLaw.Semantics.Administrative.Licensing.DecisionAndTimeLimits.art42GeneralTimeLimit",
      "args": [35, "negated"],
      "expectedConclusion": "established",
      "evidence": [{ "argIndex": 0, "excerpt": "已办理三十五个工作日" }],
      "robustness": { "expectedResult": "established", "vary": [{ "argIndex": 1, "candidates": ["negated"] }] }
    }
  ]
}
```

- `format` 必须为 `"rule-sandbox-verify"`，`quotes` 与 `claims` 至少一项非空。
- **引文定位**：`text` 放引文原文（去空白逐字比对，标点严格）；法名与条号可用 `citation: "《法名》第X条"`（支持中文数字「第四十二条」、简称「《劳动合同法》」自动匹配全称），或 `lawTitle` + `article`（`article` 同样支持 `"第十条"`）。不给法名时 Node CLI/MCP 会做全语料库深度检索，浏览器端只查默认快查包（会提示补法名）。
- **参数 `args`**：`tri` 填 `established/negated/undetermined`；`option-int` 填整数或 `null`；`struct` 填键名对应的对象。
- **结论比对**：`expectedResult` 比完整模型输出 JSON；`expectedConclusion` 比三值结论（结构/元组返回配 `resultExtract`）。
- **证据 `evidence`**：每项 `{ argIndex, excerpt, materialId? }`，`excerpt` 去空白后 ≥6 字。强通过（`pass`）要求原文在 `caseMaterials` 中逐字命中且数值参数的数值出现在摘录里；其它原文命中记 `partial`，原文未命中记 `fail`。无 `caseMaterials` 记 `skipped`。
- **稳健性 `robustness`**：`{ expectedResult, vary: [{ argIndex, candidates }], maxCombos? }`：三值参数 `candidates` 会被核验器自动扩成全三值；非三值 `candidates` 去重后需 ≥2 个。找到反例 `fail`；三值全组合通过才 `pass-exhaustive`；其它情况 `partial`。

## 四、报告三态与 `feedbackForAgent`

- `verified`：提交的核验项全过、无 partial/skipped，且（若为整段回答核验）未检出未机器核验的结论句。
- `partial`：有弱证据锚点、非全域稳健项、未提供材料/超出覆盖、或整段回答里还有未机器核验的结论句。**对用户必须说明边界，不能称为全部验证通过**。
- `rejected`：有引文造假/错条、模型真值不符、编造证据摘录或稳健性反例。按 `feedbackForAgent` 修改判断或参数后再决定是否复检。

仓库内置示例 `skills/legal-verifier/examples/claim.example.json` 可直接运行自检（预期退出码 0、`overall: "verified"`）。
