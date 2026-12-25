# 当前状态与验收分层

本文件按「真实执行到哪一层」如实记录，不将编译通过或样本测试表述为全域保证。项目正式名为 **sizhi（司直）**（原临时名 `rule-sandbox`，JSON 协议字段 `format` 标识为兼容保持不变）。当前为早期预览版。

## 已接入并实测

- 仓库治理：`LICENSE`（MITNC-1.1，版权 `Copyright (c) 2026 King-ty`）、`THIRD_PARTY_NOTICES.md`、`SECURITY.md`、`.gitignore`（排除 `node_modules`、`.cache`、构建产物与生成模型数据）与隐私检查脚本 `npm run privacy:check`（支持工作区与全部本地 git commit 历史扫描）。
- 上游锁定：git submodule 固定 commit（见 `config/upstream.json`），锚点语料文件 `SHA-256` 锁定。
- 构建期 Lean 桥接：自动提取上游 `LegalModel` 类型签名，生成参数 JSON 解析与结果编码包装，编译为原生可执行程序并真实执行上游 `m.expected`。
- 模型接入规模：4 部法律共 28 个逐字核对通过的 `LegalModel`（行政处罚法 7、监察法 7、行政许可法 11、人民警察法 3），其中 17 个为纯三值输入的全组合穷举模型，其余为含数值参数或结构体的明确标注边界样本模型。
- 逐字引文门禁：只有 `quote` 逐字命中上游语料文件（去空白、标点严格）且文件哈希匹配的模型才进入已核对目录；非逐字候选被自动排除并计数。
- 双模型桥接：`StaticRunner`（预计算表，按法律分包懒加载）与 `WasmRunner`（浏览器加载交叉编译的 `bridge_models.wasm` 现场直调原版模型函数）实现同一 `ModelBridge` 接口；`scripts/check-wasm-native.mjs` 对全部预计算条目、全部表外验证向量以及一批表外新数值与原生可执行程序做 0 不一致对拍。
- Z3 帮出题：单线程 Z3 WASM（官方 Z3 源码 `Z3_SINGLE_THREADED` + `Z3_POLLING_TIMER` 交叉编译，非共享内存）在 ES Web Worker 中运行，生成场景后经 `ModelBridge`（WASM 或预计算）真实执行上游模型做闭环对撞。
- Core IR 与对撞核心：Kleene 三值求值、例外优先、参数与单位映射、结果提取、对撞批处理（可取消）、反例最小化与 Markdown/JSON 报告生成；草稿 `localStorage` 持久化与带 `format: "rule-sandbox"` 标识的 JSON 备份导入导出。
- 本地隐私：无账号、无数据库、无服务端计算 API，所有草案数据只在浏览器本地处理；`localStorage` 不上传任何服务器；「判断核验」页的卷宗与打字输入只存页面内存。
- Agent 判断核验（Skill / MCP / CLI / Web 四端共用 `lib/verify/engine.ts` 纯函数核心）：
  - 四类核验：法条引文与版次（逐字命中 `SHA-256` 锁定语料包 `corpus-bundle.json`）、原版模型真值核对（默认在 Node/浏览器中通过 `bridge_models.wasm` 真跑原版模型）、卷宗证据原文锚点核对（≥6 字去空白逐字包含）、稳健性反例核验（指定 vary 参数集合内真跑模型找反例，全组合一致才标 `pass-exhaustive`）。
  - CLI（`npm run verify:claim`）：实测退出码 `0`（verified/partial）、`1`（rejected）、`2`（请求非法），JSON 报告含 `feedbackForAgent`。
  - MCP Server（`npm run mcp`）：基于官方 `@modelcontextprotocol/sdk` stdio 服务，4 个只读工具；已通过官方 SDK `Client` + `StdioClientTransport` 在 `node:test` 中真实握手、列出工具并完成通过与打回调用。
  - Skill：`skills/legal-verifier/SKILL.md` + 全虚构示例 JSON（示例已纳入 `npm run verify` 实跑验证为 `verified`）。
  - Web「判断核验」页：打字填表核验、法条打字速查（字符级 LCS 差异高亮）、中文段落自动挑引文核对、Agent JSON 粘贴/导入与一键复制修正反馈；全部跑在无后端 API 的纯静态服务器 e2e 下通过。

## 证据等级定义

- `已穷举全域（该输入域全部组合均已验证）`：仅当对撞输入模式为全组合穷举（`exhaustive`）且未超出采样上限时使用。注意这里的「全域」指**当前映射后的输入参数组合域**，不等于该法律条文在现实世界的全部事实情形。
- `反例已确认（非全域无冲突证明）`：找到了至少一组让草案与上游模型结论冲突的具体输入，且该输入已由真实模型执行确认；找不到反例时不代表不存在反例。
- `本轮未发现冲突`：本轮测试输入范围内未发现满足当前冲突口径的组合，**不构成「无冲突」的数学证明**。

## 边界说明

- 预计算模式下的含数值参数模型为「边界样本表」，超出表范围的输入在预计算模式下会被明确标记为未覆盖（不会编造输出）；切到 WASM 现场直调模式可对任意合法类型输入实时计算原版模型输出。
- Z3 用于生成候选测试场景（求解器 `sat`/`unsat`），不翻译上游 Lean 函数体给 Z3；所有冲突结论都以真实模型执行结果为准，绝不把 Z3 的 `unsat` 称为「Lean 内核证明」或「无冲突证明」。
- 本工具不证明「上游模型等于中文法律条文的意思」；上游模型未与原文建立机器绑定之处，结论仅作机器模型口径对照参考。法文到 Lean 的语义映射仍需领域专家审阅。
- Agent 核验补充边界：证据锚点通过仅说明摘录存在于所给材料原文中，不代替证据证明力判断；核验覆盖范围限于当前已锁定的 23 个语料文件与 28 个接入模型，未锁定语料中的其他法条会如实判为「未在锁定语料命中」而非全局不存在；核验器不做自动重试，也不验证自然语言论证过程本身。
