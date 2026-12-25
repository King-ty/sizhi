# rule-sandbox — 规则对撞与 Agent 判断可信核验工作台

两条核心能力，共享同一套上游 `lean-cn-law` 真实 Lean 法律模型底座（本地运行，不调用外部大模型）：

1. **草案 vs 上游模型对撞（立法/规则预检）**：把一段新规则草案（用表单生成规则 IR）与上游真实 Lean 法律模型对照，找两边结论冲突的具体场景，输出中文白话反例与上位法逐字原文。
2. **Agent 判断可信核验（Skill / MCP / CLI / Web）**：不做断案大脑，专门核验断案 Agent（或你自己打字输入的判断）的四类一致性——法条引文与版次、原版模型真值、卷宗证据原文锚点、稳健性反例；返回精确 `feedbackForAgent` 供 Agent 自行修正重试。

- 本地优先：所有规则编辑与对撞计算都在浏览器内完成，草案文本不上传到任何服务器；草稿自动保存在本机浏览器 `localStorage`，也可导出带 `format: "rule-sandbox"` 标识的 JSON 备份。**备份文件未加密，请自行妥善保管**。
- 双引擎真实执行：既可用构建期原生 Lean 跑出的预计算表（`StaticRunner`），也可在浏览器内通过 WebAssembly 现场调用原版编译的上游模型函数（`WasmRunner`），支持预计算表之外的任意数值参数输入。
- Z3 帮出题：浏览器 Web Worker 内运行单线程 Z3 WASM 求解器生成满足草案目标/边界的场景，再由上游模型真实执行结果做闭环对撞（不把 SMT 结果称为 Lean 内核证明）。
- 法源可核：每个接入模型的引文都在构建期逐字核对上游锁定语料（仅去空白、标点严格），语料文件 `SHA-256` 锁定在 `config/upstream.json`；不一致时构建失败（fail-closed）。
- 诚实分级：报告明确区分「已穷举全域」「反例已确认（非全域无冲突证明）」「本轮未发现冲突」，不把未证明的范围写成已证明。

## 当前状态

本项目当前托管于**私有 GitHub 仓库（未对外公开）**，GitHub Pages 未启用。许可采用 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，源码可见许可，非 OSI 定义开源，见 `LICENSE`），第三方与上游声明见 `THIRD_PARTY_NOTICES.md` 与 `SECURITY.md`。具体已验证项与边界见 `docs/STATUS.md`。

## 三种使用与部署方式（同一份静态构建产物）

1. **纯静态网页（GitHub Pages 等）**：执行 `npm run build` 得到 `dist-web/` 静态目录，发布到 GitHub Pages（`.github/workflows/pages.yml` 手动触发）或任意静态托管；
2. **本地使用**：`npm ci` 后执行 `npm run dev`（开发预览）或 `npm run build && npm start`（构建后本地预览），无需后端服务；
3. **自有服务器 / 内网静态部署**：把 `dist-web/` 放到任意静态 Web 服务器（如 Nginx），只需确保 `.wasm` 文件的 `Content-Type` 为 `application/wasm`（默认单线程 WASM 不需要特殊 COOP/COEP 头）。

## 开发与验证

环境要求：Node.js ≥ 22.13（本工程在 Node 24 上开发验证）与上游工具链对应的 Lean 4（读取上游 `upstream/lean-cn-law/lean-toolchain`；仅构建期桥接需要 Lean，运行网页不需要）。

```sh
npm ci
npm run build:models     # 编译并执行上游真实模型，生成预计算结果包（输出在 public/model-data/，不进 git）
# 若已有 Emscripten 环境，交叉编译模型 WASM 与单线程 Z3 WASM（首次构建 Z3 静态库需数分钟）：
EMSDK_ROOT=/path/to/emsdk npm run build:wasm
EMSDK_ROOT=/path/to/emsdk npm run build:z3-wasm
npm run dev              # 本地开发
npm run verify           # 类型、lint、单测、隐私检查、桥接冒烟、WASM/原生对拍与静态构建检查
npm run test:e2e         # Playwright 端到端测试
```

预生成的 WASM 与模型数据不入库；首次获取或自行构建上述产物的方式见 `CONTRIBUTING.md`。

上游版本通过 git submodule 固定（`upstream/lean-cn-law`）。升级上游请用 `npm run upstream:sync -- --to <commit>` 手动升级并审阅差异报告，不要直接修改 submodule 内文件。

## Agent 可信核验接入指南（Skill / MCP / CLI / Web）

前置准备：构建模型数据与模型 WASM（`npm run build:models`、带 Emscripten 环境变量执行 `npm run build:wasm`，会生成 `public/model-data/corpus-bundle.json` 锁定语料包）。**核验运行端在 Node 里直接调用交叉编译好的 `.wasm` 模型，不需要安装 Lean，也不联网。**

四类核验项（请求 JSON 的 `format` 固定为 `"rule-sandbox-verify"`）：
- **法条引文与版次**：引文去空白后逐字命中锁定语料文件（条号/版次显式标注时也核对），防编造或张冠李戴。
- **模型真值**：把 Agent 给的参数代入原版模型真算，比对 `expectedResult`（完整输出）或 `expectedConclusion`（三值结论）。
- **卷宗证据锚点**：每个事实参数的 `evidence` 摘录（去空白 ≥6 字）必须逐字存在于 `caseMaterials` 原文里，防编造卷宗原话；缺材料标 `skipped`。
- **稳健性反例**：在 `vary` 参数取值集合内搜索能否找到模型输出不同的反例；全组合测完一致才标 `pass-exhaustive`，抽样未穷尽只标 `partial`。

报告三态：`verified`（所有提交项均通过）、`partial`（有未核验或抽样项，不得表述为全部证实）、`rejected`（有未通过项，读 `feedbackForAgent` 修正）。重试由调用方 Agent 自行决定，验证器不做自动重试循环。

### 1) CLI（命令行 JSON 进出，任意 Agent 可调用）

```sh
# 在仓库根目录执行（<modelId> 先通过 list 查到）：
npm run verify:claim -- list 行政许可法 --compact
npm run verify:claim -- spec <modelId> --compact
npm run verify:claim -- run <modelId> '[25,"negated"]' --compact
npm run verify:claim -- verify skills/legal-verifier/examples/claim.example.json --compact
# 也支持管道标准输入：cat claim.json | npm run verify:claim -- --stdin --compact
```

CLI 退出码：`0` = 报告为 `verified` 或 `partial`；`1` = 报告为 `rejected`（正常核验打回，stdout 里有完整报告）；`2` = 请求 JSON/schema 格式错误或缺构建产物。

### 2) MCP Server（stdio，只读工具）

在 MCP 客户端配置中加入（把 `<RULE_SANDBOX_REPO>` 替换为本地仓库绝对路径；参数校验拒绝属于正常报告，不会标 `isError`）：

```json
{
  "mcpServers": {
    "rule-sandbox-legal-verifier": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "<RULE_SANDBOX_REPO>/cli/mcp-server.mjs"
      ]
    }
  }
}
```

提供 4 个工具：`legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_verify_claim`。

### 3) Agent Skill（SKILL.md）

- 文件位于 `skills/legal-verifier/SKILL.md`（含完整字段说明、调用纪律和防幻觉要求），内置全虚构示例 `skills/legal-verifier/examples/claim.example.json`（该示例已纳入 `npm run verify` 自动实测）。
- 使用方式：把 `skills/legal-verifier/` 目录复制（或软链）到你的 Agent skills 目录下，即可让 Agent 自动学会何时、如何调用核验工具并读 `feedbackForAgent` 改错。

### 4) Web 网页「判断核验」标签页（打字即可，也可粘 JSON）

保留原有模型库、对撞工作台、报告页不变，顶部新增「判断核验」页：
- **打字填表核验**：下拉选模型、数字框输参数、点选结论、贴卷宗原文与证据摘录，不写 JSON。
- **法条打字速查**：直接打字一句话实时核对原文，差异字符高亮。
- **段落自动挑引文**：输入一段中文分析，本地规则自动挑出疑似法条引用核对。
- **Agent JSON 模式**：粘贴 Agent 输出的 JSON 或导入 `.json` 文件核验，一键复制修正反馈给 Agent。
- 该页所有输入只留在页面内存中，刷新即清空，不写 `localStorage`、不上传。
