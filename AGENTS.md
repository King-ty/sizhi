# AGENTS.md — sizhi（司直）工程与协作约定

## 项目使命

`sizhi`（司直，本地目录与仓库名 `sizhi`；历史协议标识 `format: "rule-sandbox"` / `"rule-sandbox-verify"` 为兼容性保持不变）是一个法律判断核验与规则对撞工作台：一方面核验断案 Agent 或用户输入的法条引文、模型结论、证据锚点与稳健性，另一方面支持草案 IR 与上游 `lean-cn-law` 真实法律模型对撞，输出中文白话依据与逐字原文。

## 硬性红线

1. **法条与证据诚实**：上游模型的结果必须来自真实编译执行的原版 Lean 代码（预计算或 WASM 现场执行），严禁手写伪造结果或用 mock 冒充真实模型结果。报告必须区分三类证据：`已穷举全域`、`反例已确认（非全域无冲突证明）`、`本轮未发现冲突`。绝不把 SMT 求解器的 `unsat` 称为「Lean 内核证明」。
2. **引用逐字可核**：每个接入模型的 `quote` 必须在构建期通过逐字核对（仅去空白，标点严格）命中上游锁定语料文件，且对应语料文件 `SHA-256` 与 `config/upstream.json` 一致；不满足时构建失败（fail-closed）或将该模型从已核对目录中排除并记录原因。
3. **许可与署名**：本项目自身代码与文档使用 `LICENSE` 中的 **MITNC-1.1**（版权 `Copyright (c) 2026 King-ty`，SPDX `LicenseRef-MITNC-1.1`），不得改成 MIT 或其它许可而不经所有者明确同意。**不将上游源码文件复制进本项目文件**；上游 submodule 内文件保持其 Apache-2.0 授权，第三方组件必须登记在 `THIRD_PARTY_NOTICES.md`。
4. **隐私与开源卫生（即使本地开发也全程遵守）**：
   - 源码与配置只使用相对路径或环境变量，严禁硬编码 `/Users/...` 等个人绝对路径、本机局域网 IP、任何令牌或私钥；
   - 严禁 `git add -A` 或 `git add .`，一律 `git add -- <显式路径>`；
   - 生成的预计算 JSON 数据包与 `.wasm` 构建产物放在构建输出目录（已加入 `.gitignore`），**不提交进 git 历史**；
   - 测试用草案与案情数据全部虚构。
5. **架构分层**：
   - `lib/ir`、`lib/collide`、`lib/verify` 是纯函数核心层，严禁 import `web/`、Node 内置模块（如 `node:fs`）、浏览器全局 API 或上游 `upstream/` 文件路径；语料文本包通过参数注入（`corpus-bundle.json`），模型执行通过 `ModelBridge` 接口注入；
   - Node 专属运行适配集中在 `cli/node-runtime.mjs`（供 `cli/verify.mjs` 与 `cli/mcp-server.mjs` 共用）；MCP 官方 SDK 与 `zod` 只准出现在 `cli/` 侧，不得 import 进 `lib/` 或 `web/`；
   - 页面与核心逻辑访问上游模型只能经过 `lib/bridge/` 的 `ModelBridge` 接口；
   - 只有 `bridge/lean/` 内的构建期代码可以直接接触上游 Lean 模块与元编程；元编程只用于签名解析和参数编解码包装生成。
6. **Agent 核验诚实与抗刷绿红线**：
   - `VerificationReport.overall` 三态语义固定：`rejected`（有 fail 项）、`partial`（无 fail 但有 skipped/partial 项）、`verified`（至少一项 pass 且全过无跳过）。不得把 `partial` 表述为全部通过或全域证明；
   - 证据锚点仅「原文在材料中逐字存在 + 数值参数的数值出现在摘录数字中」可计 `pass`，其余原文定位只能记 `partial`；稳健性 `pass-exhaustive` 仅限三值参数完整三值域（核验器自动补齐），数值候选点集只能记 `partial`；
   - 整段回答核验（`verifyAgentAnswer`）若启发式检出未机器核验的结论句，`overall` 最高只能为 `partial`；
   - MCP `legal_verify_claim` 遇到 `rejected` 必须作为正常结果返回（不标 `isError`），只有请求格式/schema 非法才标 `isError`；CLI 对应退出码分别为 `1`（rejected）与 `2`（请求/运行错误）；
   - 核验器不做自动重试循环、不调用外部大模型 API；重试决策属于调用方 Agent。
7. **上游依赖管理**：上游固定在 `third_party/` 下的 git submodule（`third_party/lean-cn-law`），版本与哈希记录在 `config/upstream.json`，只用显式脚本手动升级并生成差异报告，禁止自动跟随远端分支。

## 本地验证命令

- `npm ci`：安装锁定依赖；
- `npm run verify`：提交或交付前必跑的总检查（类型检查、lint、单元测试、隐私检查、桥接冒烟与构建检查）；
- `npm run privacy:check`：单独运行敏感信息扫描（包含工作区与指定范围 git 历史）。
