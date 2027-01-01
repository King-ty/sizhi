---
name: legal-verifier
description: 法律/断案 Agent 的「论据自证」核验层。当你基于中国法律条文、许可/处罚期限、构成要件等事实向用户下法律结论时，先把「结论 C + 模型论据 + 三值连接公式 + 法条引文 + 卷宗原话」交给司直做硬核验（原版 Lean 模型真算、Lean 公式求值、全语料逐字核对、卷宗原话锚点与自动消元），被打回（rejected）时按每项 help 自主修正重试，通过后如实向用户说明关键前提。也适用于先用全文检索找法条与候选模型、用图查漏提示遗漏的关联条文，再单独核对一段法条原文引用真伪或用上游 Lean 模型真算参数。
---

# legal-verifier —— 论据自证闭环（司直 sizhi）

你（调用方 Agent）负责理解自然语言案情、把中文事实翻译成模型参数、选择逻辑连接并决定如何向用户表达。司直**不做自然语言断案、不猜关键词**，只做确定性的机器核验：原版 Lean 模型真算、纯 Lean 三值公式代入求值、锁定全语料逐字核对、卷宗原话证据锚点与通过后参数消元。

## 需要联网授权时

默认 `online` 先用本机有效文件，缺少所需程序资源才获取。`sizhi config set network offline` 持久设置先询问，`--offline` 只覆盖本次启动。调用方不要擅自更改该设置。

收到 `authorization_required` 或 HTTP 428 时，本次核验尚无结论。向用户说明 `request.component`、`request.file`、`purpose`、`source`、字节数（未知须说明）以及下载范围。没有明确许可时不得授权。可选择只同意当前文件，或明确授权本次任务按需补齐同源基础资源（总量按需，不含扩展）。只向资源端发送资源路径，绝不上传案卷、查询或核验内容。

仅在得到同意后，原参数重试原工具一次。单文件用 `resume.downloadGrant`，任务范围用 `taskScope.downloadGrant`，作为 MCP 参数 `downloadGrant` 或 HTTP 头 `X-Sizhi-Resource-Grant`。CLI 加上对应的 `cli` 两个参数。不要将授权保存在配置、后续对话或 Skill。若用户拒绝、返回 `download_declined` 或中断，则停止依赖该文件的操作，说明仍可使用已具备的资源，绝不能把等待或拒绝写成核验打回。

## 查找指定法条

向 `legal_search` 传入法名与条款号时，先看 `location`、`articleHits` 和 `modelHits`。若返回 `choose-law`，核对候选全称再查。核对版次，区分仅有原文、仅有候选模型与暂不可算。`related` 与 `crossArticleHints` 只提供线索，不能直接作为指定条文、模型归属或自证依据。

## 一、铁律（必须遵守）

1. **先自证再答复，硬指标不过不能当通过**：结论报告 `overall` 只有 `"pass"`（验证通过）和 `"rejected"`（打回重写），没有中间模糊态。`rejected` 时严禁把该结论当作「已核验无误」发给用户。
2. **自证不过不要嘴硬，按 `help` 改**：每个失败项都带中文 `reason` 和具体 `help` 修改指令。读取后由**你自己决定**修正参数、期望值、连接公式或引文后重新提交（系统不做自动重试、不调用大模型）。多次尝试仍不过，就明确告诉用户哪些结论未能通过机器核验，不要隐瞒。
3. **参数与引文诚实**：
   - 仅当二元组的两个位置均标有 `unitSource.inputRule = filingClock` 时，允许把原分钟数组替换成 `{"format":"sizhi-clock-v1","submittedAt":"11:00","deadlineAt":"24:00"}`。这表示 660 分钟提交，1440 分钟截止。核对报告的 `clockConversions` 及原文，不补默认截止时刻，不把 `[11,0]` 当成十一点。原始试算如有 `inputWarnings`，先核对日期再自证。
   - 遇到 `calendarOrWorkday` 或 `calendarOrWorkdayIndex` 的已知值，在对应 evidence 增加 `"period":{"unit":"workday","basis":{"materialId":"规则","excerpt":"本次期限按工作日计算。"}}`。自然日用 `day`。basis 和实际天数原话均须能在材料中定位，先独立确认该规则适用于本案。日序须明示如“工作日序号为10”。同次核验混用自然日和工作日时，每条可选口径的 period 都须填 periodId。同一期限的标识和口径须一致，独立期限用不同标识。同组位置口径须一致。没有依据、只有日期或泛称“天”时请补充材料，不换算、不猜测。固定单位保持原格式。
   - 同一句原话有多处有效匹配时，请补长摘录，或在 `evidence` 或 `period.basis` 提供 `materialId` 和 `"span":{"start":8,"end":17}`。按原文 UTF-16 位置从 0 计，含 start、不含 end，首尾对准非空白字符。指定位置仍须核对完整数字和单位。
   - 每份 `caseMaterials` 材料的 `id` 必须非空、唯一。每条 `evidence` 都要能逐字定位到指定材料，`argIndex` 从 0 起且不得越界。未知参数可以免附原话，主动附上的摘录也逐条核对。任一条不实即打回。关键前提中的 `evidence[]` 保存所有已核对的原文、材料 ID 和位置，旧 `excerpt` 与 `materialId` 对应第一条已核实摘录。卷宗原话核对仅确认文字在卷宗出现，不等于事实已在法律上被证明为真。
   - 多个论据明确引用同一项事实时，在顶层 `variables` 数组提交一次 `{"id":"fee","unit":"fen","value":20000,"evidence":[{"materialId":"m","excerpt":"记录中金额为200元。"}]}`。也可把 `value` 换成 `"interval":{"gte":18000,"lte":22000}` 并引用对应完整原话。在相应的 `args` 位置只写 `{"ref":"fee"}`。禁止根据相同参数名、数值或范围自行合并不同事实。独立事实分别声明或直接填写。多个论据仍需分别核对适用性、引用与实际输出。
   - 共享数值按来源的整数精度写 `unit`。模型实参单位由规格确定，共用换算关系可精确表示时自动换算。不能把以分记录的区间改成整元来消除零头，也不能给变量自行加系数。检查 `reproducibility.sharedBindings` 的每处引用、单位比和模型实参。口径不明时保留未核实状态并核对来源。
   - 单项在区间内确有多种结果，且分段证明已覆盖全区间时，用 `"expectedResult":{"possible":["established","negated"]}` 声明实际输出全集，不能再声称某个确定结果。检查 `reproducibility.intervalLogic` 和每项的 `modelOutputs`。只有所有合法组合给出同一确定结论且其他检查通过，才可报告组合结论。不得据此把单项说成已经确定。
   - 只有区间时，在对应的一个整数参数上明确写 `{"interval":{"unit":"fen","gte":18000,"lte":19000}}`，表示 180 至 190 元。按模型的单位填整数，其他参数保持固定。引用同一个区间的完整原话。大于用 `gt`，小于用 `lt`，含边界用 `gte` 或 `lte`。单边界只写原文给出的那一端，不补上限，不把“超过200元”当作恰好200元。检查 `reproducibility.intervals`。不同取值产生不同结果或证明未覆盖时，不得拿某个端点代表全区间。
   - 请核对原件中金额的完整写法，尤其是从 PDF、表格复制的内容。证据保留原文和原始位置，提交参数时按模型要求的单位精确换算。原文“200元 5角”对应 20050 分，不能漏掉 5 角。遇到疑似跨栏、跨单元格或归属不清的金额，请先核实，无法确认时按未知值或缺少依据处理。不要为通过核验改写原文。
   - 数值摘录保留整个数字及单位。比如 `1,035 元` 不能作为 35 的依据，`1.5 万元` 对应 15000 元。金额在元、分间仅作精确换算。读取模型给出的单位，不按字段名猜测。结构、元组、列表和函数表达式中的实际数值也要核对。沿用顶层 `argIndex`，按报告路径查具体字段。数字和单位匹配后，仍由你核对它描述的是哪一项事实。
   - 三值未核实用 `"undetermined"`。可选参数仅在模型语义允许无值时填 `null`。必填数值、布尔值和结构体没有通用的未知标记。材料不足时说明缺少的事实，不得用 0、false、示例值或其他占位值拼出一份能运行的输入。
   - 模型结果不必全是单个三值：若模型返回结构体/元组，在 `logic` 的 `var` 节点用 `extract: { "field": "字段名" }` 或 `{ "index": 0 }` 指明取哪个三值字段参与公式。
   - 如果同时提供 `citation`、`lawId`、`lawTitle`、`article`、`paragraph` 或 `edition`，每个字段都必须与同一处锁定原文一致。`第十七条之一` 与 `第十七条` 分开核对。`actual.conflicts[]` 列出冲突字段、提交值和原文定位。登记版次与生效日仅在同一部法律、同一精确条文和同一来源文件摘要下可用作同版日期。
   - 主法条由司直按模型法名、条号和版次自动定位并核验，允许省略 `quotes` 或传 `[]`。报告中的 `origin=automatic` 列出锁定原文及对应模型，`origin=submitted` 标明每条提交引文与索引。先读列表与详情的 `primarySource`，按 `next` 操作，勿从 `quoteVerbatim` 推断主条可核验。遇到 `origin=required` 时仅在 `kind=needs-quote` 下补交同版引文。缺法源、缺同版、空正文或来源有歧义时仅能独立试算并说明缺口，不能换用其他版次。历史重建稿须披露底本、修正材料及独立整合本核对状态。语料包缺失按执行故障处理。
   - 提交的引文必须逐字取自法条原文（`normWs` 去空白严格比对，标点不能改），并提供中文 `citation`（如 `《中华人民共和国行政许可法》第四十二条`）或 `lawTitle` + `article`（阿拉伯或中文条号均可）。支持上游全语料注册表内数百部法律，不限于可算模型所属法。
   - 模型自带 `quote` 若 `quoteVerbatim` 为 `false` 只是模型摘要，给用户展示条文原文时要以全语料核对器命中的原文为准。
4. **通过后向用户说明关键前提。** 逐项检查 `keyFacts`。
   - `irrelevant` 仅表示其余输入不变时，单独缺少这一项不影响结论。不得把这些项目一起省略。
   - `keyFacts.joint.groups` 将已核实的同一事实对应到所有论据参数。按 `requireOneOf` 说明哪些组合至少需要一项，按 `alternatives` 选择一份实际重算过的保留集合。不得合并多个集合中的可省略项。`attempts` 给出实算记录，`stop=budget` 表示还有未测组合，`excluded` 中不支持改未知的参数仍需单独复核。
   - 对不能直接填未知的参数查看 `keyFacts.dependence`。同一事实在不同位置共用一组变量。默认在 128 组取值的总预算内检查签名明确声明的完整有限域，检查多项时按所有合法组合核算。每个结果只适用于当前报告、固定条件和该行 `varying` 指明的组合。
   - `exhausted` 代表全面实算后结论不变，`proved` 代表 Lean 内核已核对该命题。这两类允许在说明本次结论的必要前提时省略这一行涉及的事实。输入仍要满足类型和证据要求。不得擅自合并多行，也不得和 `joint` 结果合并。参数、公式或证据发生变化就重新核验。
   - `counterexample` 给出实算能改变结论的值和新结论。`unproved`、`unsupported`、`budget`、`fault` 分别表示未证明、未覆盖、超出预算、执行故障。以上均保留事实。没有反例时不能声称事实一定影响结论。
   - 检查 `joint.unavailable` 和 `dependence.checks[].unavailable`。替换后违反模型约束（`constraint`）或原提取方式无法得到唯一三值（`no-tri`）时，保留相关事实。不要把缺少输出当成“未确定”或程序故障。有限域后续取值仍可能给出反例。
   - 需要尝试证明未穷尽的参数时，在 MCP `legal_selfcheck` 或 HTTP `/api/selfcheck` 的 `request` **同级**传 `"proveDependence": true`。传 `false` 可单次关闭。CLI 用 `--prove-dependence` 或 `--no-prove-dependence`，宿主可设 `SIZHI_DEPENDENCE_PROOF=auto`。不要求用户提供 Lean。遵守上面的下载授权流程。
   - 启用消元证明后首批最多 32 个单项或联合命题。从摘要和待处理清单核对各项，需要原始记录时读取完整报告的 `keyFacts.dependence.proofBatch.items` 和 `checks`，告知已尝试、复用、未证出、跳过、停止、故障、超限和尚未尝试的项目。单项通过且联合命题待证时，不得合并省略。用户明确要求全部才用 `proofMode: "all"` 或 CLI `--prove-dependence=all`，无需逐批再问。续跑提交相同输入，在 `request` 同级传 `proofResume`，值取同一会话上次摘要的 `proofBatch.continuation`。用户明确要求继续全部剩余项时，CLI 可用 `sizhi selfcheck 原输入.json --resume-dependence 报告文件.json --summary`。同一台机器上已导出的摘要、完整或去重 JSON 均可，无需开启报告自动保存。若 `proofBatch.status` 为 `invalid-resume`，说明凭据无效或输入、模型或环境不符，不得声称续跑成功。保留原下载授权约束，未经明确要求不保存材料或报告。
   - `critical`（关键前提）：改成未知后结论会变化，是结论成立的关键前提。给用户的回复里**必须**说明这些前提及其原话出处（`excerpt` / `materialId`），不得隐去前提打包票。
5. **重试归你，解释归你**：核验器不调外部大模型、不自动循环。把 `textDiagnostic` 展示给人看很直观（编译器诊断风格），`JSON` 报告供你机器读取。
6. **上位法核对义务（强流程义务，允许如实声明例外）**：当你的答复依据包含行政法规、部门规章、地方性规定等非全国人大法律层模型时，**必须先**用 `legal_search` 查看返回的 `guidance`（优先 `[statutory-basis]` 明文制定依据原句指引，其次 `[scenario]` 场景通用建议）补查相关上位法，并把查到的相关上位法模型与下位法模型**放进同一个 `legal_selfcheck` 论据包**一起自证。若确实查不到相关上位法模型，或你判断本案不适用该上位法，**允许不纳入**，但你必须在给用户的最终答复里**明确声明「未核验适用上位法」**（并说明原因），严禁硬凑模型或硬写公式刷 `pass`。注意：`selfcheck` 的 `pass` 只代表包内论据自洽为真；`guidance` 只是核对线索，不代表上位法必然适用，也不改变 `pass`/`rejected` 判定与 `reportHash`。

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
- 正式自证单独给出 `logic-validity` 检查。每个引用必须能提取三值，`and` 与 `or` 不能为空。常量可用于构造公式，`A OR true`、`A AND false` 等脱离模型仍能确定结论的公式会被打回。`redundantClaims` 只报告未引用或已确认不影响公式的论据，它们仍需通过其他核验。三值比较先检查取值能否改变结论，检查预算不足时须拆分公式。搭建器自由试算不受此限制。
- `logic` 三值逻辑 AST（Kleene K3 语义，由 Lean `evalLogic` 执行）：
  - `{"op":"var","id":"c1"}`（或 `"op":"claim"`；可选 `"extract":{"field":"violated"}` 或 `{"index":0}`）
  - `{"op":"lit","value":"established"}`（`value` 可为三值字符串或 bool）
  - `{"op":"not","arg":<节点>}`
  - `{"op":"and","args":[...]}`、`{"op":"or","args":[...]}`（K3 强三值真值表）
  - `{"op":"implies","a":<节点>,"b":<节点>}`（按 `¬a ∨ b`）
  - `{"op":"cmp","cmpOp":"<=","a":<节点>,"b":<节点>}`（`cmpOp` 支持 `== != < <= > >=`，对论据三值序 `negated=0, undetermined=1, established=2` 比较）

### 参数 `kind` 与 `args` JSON 格式速查

先读取完整的 `conclusion`、`externalFacts`、`assumptions` 和 `scopeNote`，结合 Lean 参数顺序、原名、原类型、单位和嵌套字段理解含义。不要从整体说明拆出片段硬配给参数。`name` 仍是兼容标签（如 `p0`），`originalName` 与 `originalType` 来自 Lean 签名。仅当所有参数的 `nameStatus` 均为 `original` 时，`args` 也可以按原名写成对象，键顺序任意，不可缺键、重复、混用位置或自行改名。匿名、重复、不可可靠映射或旧包无原名时使用位置数组。`evidence[].argIndex` 一直按原位置从零开始。

先用 `legal_get_model_spec` 读 `params` 数组（按 `index` 顺序对应 `args` 位置）。各 `kind` 的 JSON 值写法：

| `kind` | `args` 元素格式 | 说明 |
| --- | --- | --- |
| `tri` | `"established"` / `"negated"` / `"undetermined"` | 三值参数；未核实事实填 `"undetermined"` 参与消元 |
| `int` / `fin` | 整数（`fin` 须 `0 ≤ v < size`） | `Nat` 不可为负 |
| `option-int` | 按签名填写整数或 `null` | `null` 表示无值，核对其在模型中的含义 |
| `bool` | `true` / `false` | |
| `string` | 字符串 | |
| `option` | `null` 或 `item` 描述的合法值 | 无值时按模型语义处理 |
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

## 三、调用方式（三种路径，按场景选）

源码仓库开发调试时可在仓库根目录运行 `npm run fetch:artifacts`（默认只拉运行时资源到 `public/`；加 `-- --include-qa` 额外拉取开发/CI 验收资源到独立 `qa-data/`）或自行 `npm run build:models` / `npm run build:wasm`。给终端用户/Agent 使用推荐下面三条路径：

### 接入优先级

本机能执行命令时优先用下文 CLI 方式。首次 `sizhi install` 选择用户级或项目级，默认安装通用 Skill 到 `.agents/skills/legal-verifier/`。已有安装按记录升级。单次 CLI 关闭报告保存时退出即无法按 ID 回查。优先读取已有报告，只有原输入与授权齐备时才重算。不得擅自写入卷宗、开启持久化或追加全量证明。

已保存的报告可用 `sizhi report show <id> --summary` 按编号读取。用户自行导出的报告可用 `sizhi report show --file report.json --full` 还原。仅在用户要求清理时先用 `sizhi report clean --dry-run` 预览，确认范围后再用 `sizhi report clean --yes`。不要公开报告、卷宗原话或续跑凭据。

通用 Skill 用 `--agent universal`。需要独立注册客户端 MCP 时可用 `sizhi install --scope project --agent cursor --no-skill`，先核对范围并取得用户同意。Claude 的共享 Skill 使用 `--agent claude`。只有选装或单独卸载 MCP 才需要区分 `claude-code` 和 `claude-desktop`。

### 方式一：本地已装 MCP（可选接入）

- 本机有 `sizhi` 单文件可执行程序时：选择安装专用 Skill 和 MCP 时，例如执行 `sizhi install --scope project --agent cursor --with-mcp`，将 MCP 配置（`command` 为可执行绝对路径、`args: ["mcp"]`）和本 Skill 文件写入目标 Agent（写前备份 `<配置>.sizhi-bak`、合并保留其他 MCP 条目、幂等；`sizhi uninstall` 精准移除并还原）。支持 `--agent`（`claude-code`/`cursor`/`claude-desktop`/`vscode`/`auto`）、`--config <路径>`、`--skill-dir <目录>`、`--executable <路径>`。
- 手动配置 stdio MCP 时命令就是 `<sizhi可执行绝对路径>`，参数 `["mcp"]`（在源码仓库内也可 `npm run mcp` 或 `node --experimental-strip-types cli/mcp-server.mjs`）。
- 7 个只读工具：
  1. `legal_search` `{ query, scope?, engine?, lawTitle?, exactLawTitle?, includeGuidance?, limit?, offset? }`：全文检索找法条正文与候选模型（案情口语/概念第一步线索来源，不判结论对错）。`engine` 默认 `"scan"`（原文内存精确子串扫描、中文条号数字归一化如「第四十二条」↔「第42条」、空格分词 AND、透明打分与 `matchReason`，零安装开箱即用）；`scope` 默认 `"all"`（可 `"articles"` 仅法条或 `"models"` 仅模型说明）。`lawTitle` 默认子串匹配（传 `"档案法"` 会同时匹配「档案法实施条例」）；要只查母法本身须同时传 `lawTitle: "中华人民共和国档案法"` 和 `exactLawTitle: true`（规范化后全称精确匹配）。`engine: "sqlite-fts5"` 为可选 BM25 索引，须先用 `sizhi search-engine install sqlite` 一键安装（或网页一键安装按钮）；若报未安装错误，按错误提示运行安装命令或改用 `scan`，不要反复盲试。默认返回 `guidance` 上位法核对提示数组（传 `includeGuidance: false` 关闭，关闭时响应不含 `guidance` 键）：`kind: "statutory-basis"` 为上游行政法规库锁表登记的本法第一条明文制定依据（附 `clause` 原句与 `sourceLawTitle`），`kind: "scenario"` 为处罚/许可/强制场景通用建议，`kind: "non-law-level"` 为来源规范层级非法律提醒；带 `suggestedCall` 的项可直接 `legal_search({ ...item.suggestedCall })` 再查一次目标母法范围内的候选条文与模型。
  2. `legal_list_models` 可传 `query`、`limit`、`offset`、`includeUnsupported` 和 `detail`。定位字段可用 `lawId`、`lawTitle`、`edition`、`article`、`paragraph`、`modelId`。目录没有直接结果才补查 `conclusion`，按 `matchMode` 与 `matchedFields` 区分命中原因。范围更广的说明或原文检索用 `legal_search`。只定位模型用 `basic`，默认 `summary` 同时返回上游结论原文 `conclusion`。这两档只读目录。核对模型引文时选 `full` 按需取引文和来源，只有 `sourceStatus=verified` 表示版次、条号也一致。查询暂不可算项传 `includeUnsupported: true`。执行前用 `legal_get_model_spec` 查完整参数。
     - `models` 是当前页。用返回的 `nextCall` 原样续查，页长不足上限也可能还有下一页。`splitGroup` 表示同条被拆页。未翻完不得声称“没有其他模型”。版本冲突须从头查，禁止拼接旧页。
     - `relatedModels` 是本页同法同版同条的其他线索。按 `relatedNextCall` 单独续查，先查同款。不要把关联项当成直接匹配或自动选作论据。
     - 保留模型的 `edition` 与 `canonicalEdition`。检查 `editionPolicy`，不能根据日期大小推断效力。遇历史案件先核实行为时间和法律的时间适用，必要时用 `edition: "all"` 或 `allEditionsCall` 查看历史记录，再用指定日期定位。
  3. `legal_get_model_spec` `{ modelId }`：读取 `params`（`index`、`name`（通常为 `p0/p1`）、`kind`、`typeLabel`、`leanType`、`unit`、结构体 `fields` / `item` / `element` / `items`）、`result`（`triField` 提示等）、完整上游说明原文 `conclusion`、`scopeNote`、`externalFacts` / `externalFactsArr`（需外部认定的事实数组）、`assumptions`（建模约定数组）、`quote` 与 `quoteVerbatim`。
  4. `legal_run_model` `{ modelId, args }`：用原版 Lean WASM 模型真算一次参数。
  5. `legal_check_gaps` `{ modelIds?, bundle?, strict?, maxDepth?, limit?, perGapModelLimit? }`：关系图查漏（提示可能遗漏的关联条文与候选补充模型）。`modelIds` 与 `bundle.claims[].modelId` 合并去重（为空或超 200 个报 `isError: true`）。**默认 `strict: false` 仅返回提示报告，`strictOk` 为 `null`（未作严格判定），不判失败**；`strict: true` 时也只把「作者显式 `supporting`（`model-supporting` 边）且目标已映射到锁定语料法条节点」的未覆盖关联计入 `strictGapCount`，只有 `complete=true` 且 `strictGapCount=0` 才严格通过。出现 `invalidModelIds` 时，`checkedModelIds` 仅列有效模型，查漏未完成，请更正后重查全部模型，法条引用与说明提及即使 strict 也只提示。`strictOk: false` 属正常业务结果（不标 `isError`）。
  6. `legal_selfcheck` 默认传 `{ request }`。先看摘要 `overall`、`computedConclusion`、`counts`、`dependence.joint` 和 `proofBatch`。需要整份旧格式时显式传 `reportView: "full"`。`reportHash` 只用于同上游版本、同语料、同输入与同模型实算输出的复现一致性核对。`rejected` 是正常业务结果（不标 `isError`）；请求非法或执行失败返回 `isError: true`，没有 `overall`。按 `stage`、`resource` 与 `help` 修复后重新提交。已完成的 `completedChecks` 仅供定位，不能作为通过证据。
  7. `legal_read_report` 先传摘要的 `nextCall`，后续按返回的 `nextCall` 翻页至空。按需传 `{ reportId, view: "items", category: "critical" }` 逐一查关键前提，`attention` 查待处理项，`failed` 查失败，`alternatives` 查可选组合，`joint` 查联合项。要看原因、原话和位置，用 `{ reportId, view: "detail", itemId: "p1" }`，编号取自清单。命题用 `view: "proof"`，原报告用 `view: "full"`。摘要未列出的证据不可猜测。只使用当前会话最新的报告 ID，续跑后重新取摘要。读明细不会追加计算或保存快照。

### 仅用户明确要求保存这次核验时使用

- 平时完成核验即可。不要自动发起保存、记录案情或留存快照。只要求展示报告、引用或指纹不算授权保存。
- 已有用户明确要求时，带本次核验原输入和原始指纹调用独立工具 `legal_request_snapshot`，参数为 `{ userRequested: true, request, reportHash }`。它会请求本机确认，不属于上面七个只读工具。没有该工具时，可在用户本机将同一输入送入 `sizhi snapshot request --stdin --user-requested --report-hash <本次报告指纹>`。
- 范围、保存位置与加密均由用户在本机选择。默认只保存环境和摘要，需另存原输入。不得索要、读取、传递或保存密码。不得替用户选择路径、点击确认或通过其他方式写入。
- 拒绝、关闭、取消、超时、没有本机确认通道或请求失败时停止，不自动重试。`download_requested` 仅表示用户已请求保存，请用户核对实际下载并单独保管外部摘要。
- 检索未指定引擎时遵从用户偏好。检查 `engineFallback` 并说明本次使用的实际引擎。显式请求 SQLite 失败时报告诊断，不暗中换用 Scan。

### 方式二：免装本地 exe，直接用静态站 WASM（CDN 模式，适合可联网的沙箱 Agent）

Agent 在沙箱里没有本地 `sizhi` 二进制、但沙箱有 Node（≥22.13，Node 22 需加 `--experimental-strip-types`）且能访问静态资源站 URL 时，可以直接拉取公网静态站的 `.wasm` 分包、参数分包与法条语料在沙箱本地计算（静态站只出静态文件，无后端服务器）：

- 默认公网资源基 URL：`https://king-ty.github.io/sizhi/`（须该静态站已部署新版运行索引 `model-data/models-index.json`；若返回 `models-index.json` 404 属预期的 fail-closed 提示，请用 `--base-url` 指定已更新到新版资源的静态站地址或先用全量离线包）。
- CLI 用法（`<REPO>` 为含 `client/index.mjs` 的源码目录）：
  ```sh
  node --experimental-strip-types <REPO>/client/index.mjs list 行政许可法 --base-url https://king-ty.github.io/sizhi/
  node --experimental-strip-types <REPO>/client/index.mjs spec <modelId> --base-url https://king-ty.github.io/sizhi/
  node --experimental-strip-types <REPO>/client/index.mjs run <modelId> '[35,"negated"]' --base-url https://king-ty.github.io/sizhi/
  node --experimental-strip-types <REPO>/client/index.mjs selfcheck <bundle.json> --base-url https://king-ty.github.io/sizhi/
  ```
  - 缓存与离线：默认不加 `--cache-dir` 时使用**纯内存缓存 + SHA-256 校验**（不在当前目录写任何文件，沙箱无持久盘也能跑；单进程内分包自动复用，不跨进程保留）；加 `--cache-dir <目录>` 使用**磁盘缓存**（原子写入、SHA-256 校验、跨进程复用），再次运行时加 `--offline` 可完全断网命中缓存复跑。
  - `selfcheck` 退出码与本地一致：`0`=pass、`1`=rejected、`2`=格式/运行错误。也可执行 `sizhi remote ...`（单文件二进制内置同一入口）或 `npm run verify:cdn` 查看自动化实测。

- 程序内 API（给沙箱脚本直接调用）：
  ```js
  import { createSizhiRemoteClient } from '<REPO>/client/index.mjs';
  const c = await createSizhiRemoteClient({ baseUrl: 'https://king-ty.github.io/sizhi/', useMemoryCache: true });
  // c.listModels({ text, limit }) / c.getModelSpec(modelId) / c.run(modelId, args) / c.selfCheck(bundle) / c.verifyQuote(quotes)
  ```

### 方式三：本地 CLI 与 人类直接使用（绕过 MCP）

- 本地 CLI（需本机有运行资源或配 `--base-url` 按需拉取；退出码 `0`=pass、`1`=rejected、`2`=格式/运行错误）：
  - 源码内：`node --experimental-strip-types cli/verify.mjs selfcheck <bundle.json>`（或单文件 `./sizhi selfcheck <bundle.json>`）。加 `--text` 打印 `textDiagnostic`，`--stdin` 从管道读，`--compact` 压缩 JSON，`--offline` / `--base-url` / `--cache-dir` 控制按需缓存。
  - 对撞时按来源填写数值变量单位，绑定只需指定变量和参数。不要新填 `factor`。旧系数与核定比例冲突时，保留原稿，先核对对应变量、参数和单位。报告中的 `firstConversion` 是首个有效数值输入的换算，具体场景再查 `conversions` 和 `modelArgs`。不能精确换算的场景属于未完成，不把它计为冲突或相同。
  - 已有结构化工作台备份时，可用 `sizhi collide <workspace.json>` 分析草案差异。使用用户选定的单模型、逐模型或组合关系，不能自行按相关度推定 AND 或 OR。默认比较明确相反，严格等价检查另加 `--strict-equivalence`。逐模型核对 `nodes[].summary`，组合以 `root` 为准。退出 2 或未完成时保留并披露已得到的部分结果。对撞报告不能替代自证，样本未发现冲突不能声称已证明。
  - 本地 CLI 批量核验用 `sizhi selfcheck a.json b.json --compact`。批次内复用只读资源，各份单独核验证据。按 `results[].index` 对回传入顺序，重名文件也不能只按 `source` 配对。退出 2 仍须读取完整标准输出，逐份处理 `error`、打回及通过报告。`--stdin` 仅适用于单份。
  - 其他子命令：`list [关键词] [--all]`、`spec <modelId>`、`run <modelId> '<argsJson>'`；检索与查漏 `./sizhi search <关键词> [--engine scan|sqlite-fts5] [--json]`、`./sizhi gaps --model <modelId> [--strict] [--json]`（非严格退 0，strict 下 `strictOk=false` 退 1），SQLite 引擎一键安装 `./sizhi search-engine install sqlite [--from-file <离线包.tar.gz>] --yes`（以及 `status` / `remove sqlite --yes`）。
  - 内置示例（真实通过 / 打回 / 消元）：`skills/legal-verifier/examples/` 下 `selfcheck.example.json`、`selfcheck.reject.example.json`、`selfcheck.elimination.example.json`。
- 人类专业用户直接上手：`sizhi serve`（只监听本机回环地址，API/MCP 需带 token，页面网址 `http://127.0.0.1:<端口>/?token=<启动打印的token>`）或公网静态网页：在「法条与模型库」用中文表单试算、导出 Markdown 审阅单，在「逻辑搭建」可视化组合多模型规则，或在本页手动粘贴论据包 JSON 自证。

## 四、推荐工作流

1. 听懂用户案情 → 先用 `legal_search`（默认 `engine: "scan"`）按案情关键词/法律概念搜锁定法条正文与候选模型（`legal_list_models` 按模型名/法名子串快筛作为补充）→ 必要时调 `legal_check_gaps` 查漏，对每条提示缺口核实是否需要补充模型或说明不涉及原因（记住：非严格模式 `strictOk` 为 `null` 仅代表未作判定，即使 `strict=true` 且 `strictOk=true` 也只说明图内已知显式 supporting 已覆盖，**绝不向用户宣称「法律要件已穷尽/绝无遗漏」**）→ 用 `legal_get_model_spec` 读候选 `modelId` 的参数口径（结合 `externalFacts`/`externalFactsArr` 原文清单、`assumptions`、`conclusion`、`scopeNote`、参数 `typeLabel`/`unit` 与结构体字段名综合理解每个参数填什么，不做逐参数位置硬猜；注意单位是分/元、工作日/自然日、是否扣除法定不计入期间等）。先在工具列表里选定 `modelId`，绝不凭印象拼 `modelId`。
2. 把案情事实映射成 `args`。实值附上逐字摘录 `evidence`。未核实的三值与允许无值的可选参数按类型填写，缺少必填事实时先补充材料。
3. 组装 `conclusion`、`logic`、`quotes`、`caseMaterials` 调 `legal_selfcheck`，按上述流程从摘要读到失败项或关键前提和证据。
4. 若 `rejected`：逐项读 `reason`/`help` 修正后由你决定是否再提交；不要为骗过检查而篡改模型输出含义或编造引文/原话。
5. 若 `pass`：用自然语言给用户准确回答，结合 `scopeNote` 说明适用边界，并如实列出 `keyFacts.critical` 关键前提及其原话依据，说明已验证的可替代组合及未覆盖范围。

### 常见打回原因 → 对应改法速查表

以下 `code` 对应报告 `checks[].code`，优先按该项实际 `help` 修改，下表帮助你快速定位方向：

| 检查项 `code` / 典型 `reason` 特征 | 常见原因 | 对应改法 |
| --- | --- | --- |
| `model-truth`：「声称与原版模型真算结果不一致」 | `expectedResult`/`expectedConclusion` 填错，或 `extract` 取错字段 | 先用 `legal_run_model` 真算一次同参数，把实算输出原样填入 `expectedResult`（或字段三值填 `expectedConclusion`），再重交 |
| `model-truth`：`run` 报错 / `args` 解析失败 / 参数 schema 不符 | 参数顺序错位、`int` 传了字符串、`struct`/`adt` 字段名写错、`enum` 值不在 `values` 内、`fun-table` 缺键 | 重新读 `legal_get_model_spec` 的 `params`：按 `index` 位置对齐，严格按 `kind` 对应 JSON 类型传值；结合 `externalFactsArr`/`assumptions` 原文与 `fields` 字段名核对参数顺序与含义，不要把两个事实对调 |
| `logic-entailment`：`连接公式实算结果 established 与声称结论 C=negated 不一致` 或反向 | `logic` 的 `and/or/not/implies` 方向写反，或 `var.id` 指错论据 | 核对 `logic` AST 与 `claims[].id` 对应关系（`implies` 用 `a`/`b`），确认每条论据实算值后按法律推理方向重连；也可先把 `conclusion` 改为 `logic` 实算结果检查一致性，再回到论据本身找错误 |
| `logic-entailment`：公式结果为 `undetermined` 或 `conclusion` 填了 `undetermined` | 某条论据三值为未知（参数传了 `undetermined`）导致 K3 公式无法定真值，或结论未确定 | 找到哪些 `tri` 参数因缺证据被填了 `undetermined`，补充对应卷宗原话 `evidence` 后改为 `established`/`negated`；`conclusion` 只能是 `established` 或 `negated` |
| `quote-verbatim`：`未在锁定语料中找到` / `引文实际出自...而非标注的第 X 条` | 引文改写、标点被改、凭模型摘要当原文、法名或条号张冠李戴、版次不符 | 到锁定语料或官方文本复制逐字原文（仅空白差异可忽略，标点与字词不可改）；`citation`（如 `《中华人民共和国行政许可法》第四十二条`）或 `lawTitle`+`article`+`edition` 写真实出处；`quoteVerbatim: false` 的模型自带 `quote` 只作参考不作 `quotes` 原文 |
| `evidence-anchor`：摘录去空白 `<6` 字 | 摘录太短 | 摘抄卷宗里连续完整的一句原话（去空白后至少 6 字），不要只截两三个字 |
| `evidence-anchor`：`未在卷宗原文中逐字找到` / `caseMaterials 中不存在 materialId=...` | 凭记忆改写了引文、`materialId` 拼错或漏传 `caseMaterials` | 从 `caseMaterials[].text` 里原样复制连续片段作为 `excerpt`，确保 `evidence.materialId` 对应 `caseMaterials` 中存在的 `id`（不确定材料 id 时可省略 `materialId` 在全材料中找）；未提供卷宗则补 `caseMaterials` |
| `evidence-anchor` 提示数值未匹配 | 摘录缺少该数值、量词或换算单位有误 | 对照参数路径、单位和卷宗原句核实。必填数值无依据时说明缺口，禁止猜值 |
| `evidence-anchor` 提示实值缺少证据 | 填了实值却漏了 `evidence` | 有原话就补 `{ argIndex, materialId, excerpt }`。没有原话时先查清事实和参数类型 |

**通过后如实说明的底线**：`pass` 只说明「在你提交的模型参数、公式、引文与卷宗文本下四关全过」。其中第④关卷宗原话核对**仅确认该文字在卷宗材料中出现，不等于该事实已在法律上被证明为真**；回复用户时必须如实说明 `keyFacts.critical` 关键前提与原话出处，不得用「系统已证明事实为真」这类话术过度承诺。

### 区分文字与出处

`quoteVerbatim` 和兼容字段 `quoteVerified` 只说明文字逐字命中。另看 `sourceStatus`，`verified` 表示引文所在法律、版次和条号均与模型声明一致。`different-source` 时须提示“该版该条原文尚未核实”，保留原声明，另列 `quoteLocation`、`quoteSourceFile`、`quoteFileSha256` 供查阅。不得用同文异条替换原依据或推定法律效果相同。`unverified` 或缺字段时需另核出处。
