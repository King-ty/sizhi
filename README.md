# sizhi（司直）— 法律判断核验与规则对撞工作台

> **早期预览版（Early Preview）与 Source-Available 声明（请务必先读）**
> - 本仓库以**源码可见（Source-Available）**方式公开，许可证为 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，非 OSI 定义的开源许可证），版权 `Copyright (c) 2026 King-ty`，详见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
> - 当前为早期预览版本，功能与核验范围有明确边界：
>   1. **模型真值核验**当前只接入 **4 部法律、28 个**逐字核对通过的 Lean 模型；其他法律问题暂不能做原版模型真值比对。
>   2. **法条引文核验**已覆盖上游**全量锁定语料分包**（`corpus-registry.json` 所列 400+ 部法律/规范实体、2 万余个语料文件，逐文件哈希核对），支持中文法名/简称与中文条号（如「《劳动合同法》第十条」）；未命中的含义是「未命中锁定语料」，不等于全世界不存在该表述。
>   3. **证据锚点核验（已做抗刷绿分级）**：只有「摘录逐字在卷宗中存在，且**数值参数的数值在摘录数字（含中文数字）中出现**」才计 `pass`；只找到原文但数值不符、未含数值或属三值/结构参数的，一律记 `partial`（弱关联）而非强通过。语义关联与证据法律效力仍需人工判断。
>   4. **稳健性核验（防窄域刷分）**：三值参数由核验器**自动补齐完整三值域**，全部组合真跑一致才给 `pass-exhaustive`；数值参数的有限候选点集即便全部一致也只记 `partial`（数值域非有限集合），找到反例直接 `fail`。
>   5. **整段自然语言回答核验（防选择性提交）**：支持直接把 Agent 回答原文交给验证器自动挑引文核对，并启发式列出未机器核验的法律结论句；只要还有未机器核验的结论句，`overall` 最高只能为 `partial`（未核句数为启发式估算）。
>   6. 本工具不替代律师、法官或立法审查人员的专业判断，所有结果仅作辅助核查线索，不构成正式法律意见。
> - 历史沿用的 JSON 协议标识（`format: "rule-sandbox"`、`"rule-sandbox-verify"`）为保持数据兼容**不随项目改名而变更**。

两条核心能力，共享同一套上游 `lean-cn-law` 真实 Lean 法律模型底座（本地运行，不调用外部大模型）：

1. **草案 vs 上游模型对撞（立法/规则预检）**：把一段新规则草案（用表单生成规则 IR）与上游真实 Lean 法律模型对照，找两边结论冲突的具体场景，输出中文白话反例与上位法逐字原文。
2. **Agent 判断可信核验（Skill / MCP / CLI / Web）**：不做断案大脑，专门核验断案 Agent（或你自己打字输入的判断）的四类一致性——法条引文与版次、原版模型真值、卷宗证据原文锚点、稳健性反例；返回精确 `feedbackForAgent` 供 Agent 自行修正重试。

- 本地优先：所有规则编辑与对撞计算都在浏览器内完成，草案文本不上传到任何服务器；草稿自动保存在本机浏览器 `localStorage`，也可导出带 `format: "rule-sandbox"` 标识的 JSON 备份。**备份文件未加密，请自行妥善保管**。
- 双引擎真实执行：既可用构建期原生 Lean 跑出的预计算表（`StaticRunner`），也可在浏览器内通过 WebAssembly 现场调用原版编译的上游模型函数（`WasmRunner`），支持预计算表之外的任意数值参数输入。
- Z3 帮出题：浏览器 Web Worker 内运行单线程 Z3 WASM 求解器生成满足草案目标/边界的场景，再由上游模型真实执行结果做闭环对撞（不把 SMT 结果称为 Lean 内核证明）。
- 法源可核：每个接入模型的引文都在构建期逐字核对上游锁定语料（仅去空白、标点严格），语料文件 `SHA-256` 锁定在 `config/upstream.json`；不一致时构建失败（fail-closed）。
- 诚实分级：报告明确区分「已穷举全域」「反例已确认（非全域无冲突证明）」「本轮未发现冲突」，不把未证明的范围写成已证明。

## 当前状态

本项目当前处于**早期预览版**阶段，许可采用 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，源码可见许可，非 OSI 定义开源，见 `LICENSE`），GitHub Pages 未启用（请使用下方预编译产物下载或本地运行）。第三方与上游声明见 `THIRD_PARTY_NOTICES.md` 与 `SECURITY.md`。具体已验证项与边界见 `docs/STATUS.md`。

## 三种使用与部署方式（同一份静态构建产物）

1. **纯静态网页（GitHub Pages 等）**：执行 `npm run build` 得到 `dist-web/` 静态目录，发布到 GitHub Pages（`.github/workflows/pages.yml` 手动触发）或任意静态托管；
2. **本地使用**：`npm ci` 后执行 `npm run dev`（开发预览）或 `npm run build && npm start`（构建后本地预览），无需后端服务；
3. **自有服务器 / 内网静态部署**：把 `dist-web/` 放到任意静态 Web 服务器（如 Nginx），只需确保 `.wasm` 文件的 `Content-Type` 为 `application/wasm`（默认单线程 WASM 不需要特殊 COOP/COEP 头）。

## 开发与验证

环境要求：Node.js ≥ 22.13（本工程在 Node 24 上开发验证）与上游工具链对应的 Lean 4（读取上游 `third_party/lean-cn-law/lean-toolchain`；仅构建期桥接需要 Lean，运行网页不需要）。

### 外部用户最快跑起来（无需安装 Lean 或 Emscripten）

只要本机有 Node.js ≥ 22.13（本工程在 Node 24 上验证）：

```sh
git clone https://github.com/King-ty/sizhi.git
cd sizhi
npm ci
npm run fetch:artifacts   # 自动从锁定 Release 下载预编译 .wasm 与模型数据（带 SHA-256 校验）；npm run dev/build 缺产物时也会自动拉取
npm run dev               # 或 npm run build && npm run preview:static
```

> 上面下载的是原版 Lean 模型交叉编译好的 WASM 与原生执行预计算数据。注意「对撞工作台」里的本地重编模型脚本（`npm run build:models`）才需要安装 Lean 4 与上游 submodule；只用网页核验和对撞预编译模型不需要 Lean。

### 开发者自行从源码构建

```sh
npm ci
# 自行构建模型数据与上游 submodule（需要 Lean 4 与 git submodule）：
git submodule update --init third_party/lean-cn-law
npm run build:models     # 编译并执行上游真实模型，生成预计算结果包（输出在 public/model-data/，不进 git）
# 若已有 Emscripten 环境，交叉编译模型 WASM 与单线程 Z3 WASM（首次构建 Z3 静态库需数分钟）：
EMSDK_ROOT=/path/to/emsdk npm run build:wasm
EMSDK_ROOT=/path/to/emsdk npm run build:z3-wasm
npm run dev              # 本地开发
npm run verify           # 类型、lint、单测、隐私检查、桥接冒烟、WASM/原生对拍与静态构建检查
npm run test:e2e         # Playwright 端到端测试
```

预生成的 WASM 与模型数据不入库；首次获取或自行构建上述产物的方式见 `CONTRIBUTING.md`。开工前约定与分阶段验收清单的逐项勾选情况见 [`docs/CHECKLIST.md`](docs/CHECKLIST.md)（也可直接运行 `node --experimental-strip-types cli/sandbox.mjs collide` 跑内置 3 组虚构对撞示例）。

### WASM 是怎么来的（编译层 vs 网页打包层，避免混淆）

项目把「把 Lean/C++ 编成 `.wasm`」和「Vite 打包网页」刻意拆成两层：

1. **编译层（重活，产 `.wasm` 文件）**：
   - `npm run build:wasm` → 执行 `scripts/build-wasm.mjs`：用 `lean -c` 把 Lean `Init` 运行时生成 C 再交 `emcc` 编成静态库，用 `em++` 把 Lean C++ 运行时（`-DLEAN_EMSCRIPTEN`）编成静态库，再把上游 `.lake/build/ir/` 的模型 C 文件与 `bridge/lean/` 生成的桥接 C 文件以及 `bridge/wasm/shim.cpp`（导出 `bridge_call_c` 等接口）一起链接成 `public/wasm/bridge_models.wasm` 和加载壳 `bridge_models.mjs`。
   - `npm run build:z3-wasm` → 执行 `scripts/build-z3-wasm.mjs`：编译官方 Z3 源码为单线程静态库（`Z3_SINGLE_THREADED`），链接 `bridge/z3/z3_bridge.cpp` 产出 `public/wasm-z3/z3_bridge.wasm` 和 `z3_bridge.mjs`。
   - 另外 `npm run build:models`（`scripts/build-model-data.mjs`）负责运行上游原生 Lean 代码，产出预计算数据、参数签名清单和锁定语料包到 `public/model-data/`（它不产 `.wasm`，但生成的 `GeneratedWrappers.c` 会被上面的模型 WASM 编译使用）。
   - 不想自己装 Emscripten 编译时，用 `npm run fetch:artifacts` 直接从锁定 Release 下载这三部分现成产物（SHA-256 校验），解压到 `public/`。
2. **网页打包层（轻活，只是复制文件）**：`npm run build`（Vite）**不编译 `.wasm`**，只按 `vite.config.ts` 的 `publicDir` 规则把 `public/` 下的文件原样拷进 `dist-web/`。
3. **运行时加载层（浏览器里真跑）**：网页上的 `web/wasm-loader.ts` 动态加载 `wasm/bridge_models.mjs` 并调用里面的 `bridge_call_c` 执行原版模型；Z3 在 Web Worker `lib/z3/worker.ts` 里加载 `wasm-z3/z3_bridge.mjs`。Node 端的 CLI/MCP（`cli/node-runtime.mjs`）也是直接加载这份 `.wasm` 模块跑原版模型，因此运行时不需要安装 Lean。

上游版本通过 git submodule 固定（`third_party/lean-cn-law`）。升级上游请用 `npm run upstream:sync -- --to <commit>` 手动升级并审阅差异报告，不要直接修改 submodule 内文件。

## Agent 可信核验接入指南（Skill / MCP / CLI / Web）

前置准备：执行 `npm run fetch:artifacts`（自动下载锁定 Release 里的模型数据、锁定语料包 `corpus-bundle.json` 和 `.wasm` 模型模块，SHA-256 校验），或自行构建。**核验运行端在 Node 里直接调用交叉编译好的 `.wasm` 模型，不需要安装 Lean，也不联网、不调用大模型。**

四类核验项（请求 JSON 的 `format` 固定为 `"rule-sandbox-verify"`；引文条目支持 `text` 配 `citation: "《劳动合同法》第十条"` 或 `lawTitle` + `article`（支持中文数字条号））：
- **法条引文与版次**：全语料分包按需/全库检索逐字匹配，核对条号（含整法文件内定位真实所属条号）与版次，防编造或张冠李戴。
- **模型真值**：把 Agent 给的参数代入原版模型真算，比对 `expectedResult`（完整输出）或 `expectedConclusion`（三值结论）。
- **卷宗证据锚点（抗刷绿）**：原文逐字存在且数值参数的数值在摘录数字中出现才记 `pass`；其它仅原文存在的记 `partial`；找不到原文或摘录过短（去空白 <6 字）记 `fail`。
- **稳健性反例（防窄域）**：三值参数自动补齐全三值域全测一致才 `pass-exhaustive`；数值有限点集记 `partial`；找到反例记 `fail`。

报告三态：`verified`（所有提交项均通过）、`partial`（有未核验或抽样项，不得表述为全部证实）、`rejected`（有未通过项，读 `feedbackForAgent` 修正）。重试由调用方 Agent 自行决定，验证器不做自动重试循环。

### 1) CLI（命令行 JSON 进出，任意 Agent 可调用）

```sh
# 在仓库根目录执行（<modelId> 先通过 list 查到）：
npm run verify:claim -- list 行政许可法 --compact
npm run verify:claim -- spec <modelId> --compact
npm run verify:claim -- run <modelId> '[25,"negated"]' --compact
npm run verify:claim -- verify skills/legal-verifier/examples/claim.example.json --compact
# 也支持管道标准输入：cat claim.json | npm run verify:claim -- --stdin --compact
# 整段自然语言回答直接核验（不用组装 JSON）：
cat agent-answer.txt | npm run verify:claim -- verify-text --stdin --compact
```

CLI 退出码：`0` = 报告为 `verified` 或 `partial`；`1` = 报告为 `rejected`（正常核验打回，stdout 里有完整报告）；`2` = 请求 JSON/schema 格式错误或缺构建产物。

### 2) MCP Server（stdio，只读工具）

在 MCP 客户端配置中加入（把 `<SIZHI_REPO>` 替换为本地 `sizhi` 仓库绝对路径；参数校验拒绝属于正常报告，不会标 `isError`）：

```json
{
  "mcpServers": {
    "rule-sandbox-legal-verifier": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "<SIZHI_REPO>/cli/mcp-server.mjs"
      ]
    }
  }
}
```

提供 5 个工具：`legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_verify_claim`（结构化核验）、`legal_verify_answer_text`（整段自然语言回答核验，适合 Agent 回复用户前自检）。

### 3) Agent Skill（SKILL.md）

- 文件位于 `skills/legal-verifier/SKILL.md`（含完整字段说明、调用纪律和防幻觉要求），内置全虚构示例 `skills/legal-verifier/examples/claim.example.json`（该示例已纳入 `npm run verify` 自动实测）。
- 使用方式：把 `skills/legal-verifier/` 目录复制（或软链）到你的 Agent skills 目录下，即可让 Agent 自动学会何时、如何调用核验工具并读 `feedbackForAgent` 改错。

### 4) Web 网页「判断核验」标签页（打字即可，也可粘 JSON）

保留原有模型库、对撞工作台、报告页不变，顶部有「判断核验」页：
- **整段回答核验（默认首页）**：直接粘贴/打字一整段断案回答核验，展示未机器核验结论句预览与一键测试预设。
- **打字填表核验**：下拉选模型、数字框输参数、点选结论、贴卷宗原文与证据摘录，不写 JSON。
- **法条打字速查**：直接打字一句话实时核对原文，差异字符高亮。
- **段落自动挑引文**：输入一段中文分析，本地规则自动挑出疑似法条引用核对。
- **Agent JSON 模式**：粘贴 Agent 输出的 JSON 或导入 `.json` 文件核验，一键复制修正反馈给 Agent。
- 该页所有输入只留在页面内存中，刷新即清空，不写 `localStorage`、不上传。
