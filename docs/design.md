# sizhi（司直）设计文档（原临时名 rule-sandbox 时期的设计稿）

> 状态更新（2026-12-26）：正式名称已定为 **sizhi（司直）**，本地目录与仓库名 `sizhi`，上游 submodule 位于 `third_party/lean-cn-law`；经维护者拍板，仓库已公开至 `https://github.com/King-ty/sizhi`，并上线了 GitHub Pages `https://king-ty.github.io/sizhi/` 与 `v0.1.0` Release。下文保留原始设计细节（其中协议 `format` 字符串与 localStorage key 为兼容保持不变）；当前最新核验规则与边界以 `docs/STATUS.md` 和 `README.md` 为准。

## 1. 一句话定义与核心用途

给立法者、法规审查者与研究者用的**本地优先（local-first）规则对撞工具**：
用户把一段新规则草案（结构化表单生成 IR）与上游 `lean-cn-law` 中已有的法律模型放在一起，机器自动寻找两边结论打架的具体输入场景，并用中文白话反例和上位法原文展示出来。

- **第一版主场景**：**草案 vs 上游模型对撞**。
- 所有计算默认在**用户自己的浏览器里完成**（预计算数据或 WASM 模型 + Z3 WASM），**用户输入的草案文本不上传到任何服务器**（无后端计算服务）。
- 项目代码采用 **MITNC-1.1（MIT + No Capture）**，版权署名 `Copyright (c) 2026 King-ty`。

## 2. 产品形态与三种部署（一套核心代码、一份静态产物）

参照 `King-ty/LifeLog` 的「共享 `lib/` 核心 + 可替换外壳」模式：

| 部署形态 | 产物与运行方式 | 需要维护服务器进程吗 |
|---|---|---|
| **官方发布：纯静态网页（GitHub Pages）** | Vite 构建出 `dist-web/` 静态文件，通过 GitHub Actions 手动触发发布到 Pages | 不需要（GitHub 托管） |
| **用户自己在本地用** | 克隆仓库后 `npm ci && npm run dev`（开发）或 `npm run build && npm start`（本地预览构建产物）；浏览器自动保存草稿，支持 JSON 备份导入导出 | 不需要（本机静态预览，用完即关） |
| **用户部署到自己服务器 / 内网** | 把同一份 `dist-web/` 放到任意静态 Web 服务器（Nginx / Caddy / 内网静态托管 / 纯静态 Docker 镜像） | 只需要普通静态文件托管，**不需要跑 Lean 或 Python 后端服务** |

- **为什么三种部署能共用**：因为计算（规则 IR 求值、上游模型调用、Z3 出题）全部发生在浏览器内，服务端只负责发静态文件。
- **静态托管唯一配置注意**：服务器需把 `.wasm` 文件的 Content-Type 配为 `application/wasm`（GitHub Pages 默认已正确配置）。第一版 WASM 均用**单线程**版本，不依赖 `SharedArrayBuffer`，因此**不需要**额外配置 COOP/COEP 特殊响应头，任意静态服务器都能跑。
- **远期桌面安装包**：预留 Vite 静态产物 + Tauri 壳的扩展位置（同 LifeLog `vite.desktop.config.ts` 思路），第一版不做。

## 3. 技术栈（对齐 LifeLog 成熟体系）

- 前端与共享核心：**TypeScript + React + Vite**（Node.js 22.13+，`package-lock.json` 锁版本，`npm ci`）。
- 测试与质量门禁：
  - 单元测试：Node 自带 `node --experimental-strip-types --test`（不额外引测试框架）；
  - 类型检查：`tsc --noEmit`；代码检查/格式化：`oxlint` / `oxfmt`；
  - 浏览器端到端测试：Playwright（Chromium 跑在 PR 快速检查，Firefox/WebKit 定期跑）；
  - 总入口：`npm run verify`（串起类型、单测、构建检查、隐私检查和核心流程冒烟测试）。
- Lean 4（版本跟上游 `lean-toolchain` 一致，当前为 `v4.36.0`）的**唯一职责**：在**构建期（GitHub Actions 或本机命令行）**运行桥接提取器与预计算导出器，以及后续交叉编译浏览器模型 `.wasm`。**浏览器运行时不需要安装 Lean，也不需要 Lean 后端服务。**
- Z3：使用官方 Z3 的浏览器 WebAssembly 构建（固定版本 `z3-solver` npm 包，MIT 许可证），放在 **Web Worker 后台线程**里运行，不卡网页界面。其许可证记入 `THIRD_PARTY_NOTICES.md`。
- 上游依赖：`git submodule` 固定上游 commit（只读），外加 `config/upstream.json` 锁文件哈希与接入模型清单。

## 4. 分层架构与目录结构（长期维护的关键：内层不认识外层）

```text
[外壳层] React 页面（web/） 或 CLI（cli/） —— 只调 lib/ 的公开函数
    ↓
[核心层 Core] lib/ir/ + lib/collide/ —— 纯 TypeScript、纯函数：
    · 规则 IR 数据结构与三值求值（唯一一份 IR 语义，Web/CLI/测试共用）
    · 变量映射与单位换算、冲突判定、反例最小化、白话报告数据生成
    ↓ 只依赖统一接口 ModelBridge，绝不 import 上游文件路径或 Lean 细节
[桥接接口层] lib/bridge/ —— 定义 ModelBridge 接口与参数 Schema：
    · StaticRunner（读预计算静态 JSON 包；第一阶段主用）
    · WasmRunner（调编译好的上游模型 .wasm；第二阶段接入，同一接口无缝替换）
    ↓
[构建期桥接器] bridge/lean/（Lean 代码，只在构建期运行）—— 唯一碰上游 Lean 的地方：
    · 读上游模型签名 → 自动生成 JSON 参数转换与调用包装 → 原生批量执行模型导出数据
    · 核对 upstream.json 中语料文件 SHA-256 与逐字引文
    ↓ git submodule 固定 commit + config/upstream.json
[上游依赖] third_party/lean-cn-law（只读，绝不私改）
```

建议目录结构：

```text
rule-sandbox/
├── README.md  LICENSE(MITNC-1.1)  THIRD_PARTY_NOTICES.md  SECURITY.md  AGENTS.md  CONTRIBUTING.md
├── .gitignore  .gitmodules  package.json  package-lock.json  tsconfig.json  vite.config.ts
├── config/
│   └── upstream.json              # 上游 commit、submodule 路径、接入模块/模型清单、锚点文件 SHA-256
├── upstream/
│   └── lean-cn-law/               # git submodule（只读、固定 commit）
├── bridge/
│   └── lean/                      # Lean 构建期工具：签名解析、包装代码生成、预计算导出、wasm 导出
├── lib/
│   ├── ir/                        # Core IR 类型、三值求值器、IR 校验、中文回译
│   ├── collide/                   # 草案 vs 模型对撞逻辑、变量映射与单位换算、反例最小化
│   └── bridge/                    # ModelBridge TS 接口 + StaticRunner / WasmRunner 实现
├── scripts/
│   ├── build-model-data.mjs       # 调用 bridge/lean 导出静态数据包到构建目录（不进 git 历史）
│   ├── sync-upstream.mjs          # 手动升级上游 submodule 并输出差异/哈希报告
│   ├── verify.mjs                 # npm run verify 总门禁
│   └── check-source-privacy.mjs   # 源码隐私与敏感信息检查（照 LifeLog 思路）
├── web/                           # React 网页入口、页面与组件
├── cli/                           # 可选命令行薄壳（直接调 lib/ 同一核心，方便无浏览器跑测试）
├── public/                        # 静态资源（不含生成的大型预计算数据，生成物由构建脚本放入 dist）
├── tests/                         # node:test 单测、黄金测试向量、Playwright e2e
├── docs/                          # design.md（本文件定稿）、STATUS.md（分层验收状态）、DEPLOY.md（三种部署手册）
└── .github/workflows/             # ci.yml（快速检查）+ pages.yml（手动触发发布 Pages）
```

## 5. 上游桥接设计：怎么做到「接口会变但不伤主工具」

正式工具（页面、Core IR、对撞逻辑）**只 import `lib/bridge/` 里的 `ModelBridge` TypeScript 接口**，这个接口极简且稳定：

```ts
// 概念示意（非最终实现代码）
interface ModelBridge {
  listModels(filter?: { lawId?: string; text?: string }): Promise<ModelSummary[]>;
  getModelSpec(modelId: string): Promise<ModelSpec>; // 参数名、类型、单位、上游中文说明、逐字引文
  run(modelId: string, args: JsonValue[]): Promise<RunResult>; // 返回结构化结果或「该输入不在预计算范围」
}
```

- **模型参数含义怎么让用户看懂（不另建复杂配置表）**：`ModelSpec` 直接从上游模型的 `conclusion`、`scopeNote`、`externalFacts` 提取并展示在网页输入框旁，用户看着框旁的中文说明和上位法引文填参数。
- **上游接口变动的隔离点**：上游模型函数签名或模块路径变化时，只需要在 `config/upstream.json` 调整对应配置或在 `bridge/lean/` 重新生成包装代码，网页和 `lib/ir`、`lib/collide` 完全不改。

### 5.1 两个阶段获取上游模型结果（请重点确认这个节奏）

为了让「GitHub Pages 纯静态版」尽快零风险落地，又不牺牲后续直接直调原版函数的能力：

- **阶段 A：预计算静态数据包（StaticRunner）**
  - CI 或本地构建时，Lean 原生桥接器真实运行上游模型，把结果写成静态 JSON 包（按单部法律拆成小包，按需加载）。
  - **对参数全是三值 `FactStatus` 的模型**：直接**穷举全部 `3^n` 种输入组合**（例如 4 参数 = 81 种全算）存成表。用户在网页上看到的是**100% 精确的全域行为**，查表即原版函数结果。
  - 对含数值参数的模型：预计算**边界样本表**（自动从该模型引文里提取出现的数字做 ±1 临界点，再加常规边界值跑出来的真实结果）；查表时命中就给精确结果，未命中时明确提示「该输入超出当前预计算样本范围」，**绝不瞎猜**。
- **阶段 B：WASM 现场直调（WasmRunner）**
  - CI 用 Emscripten 将 Lean 运行时和接入的上游模块交叉编译为 `.wasm` 模块（上游外部 Lake 依赖数为 0，不依赖 mathlib，具备交叉编译条件；`m.expected` 为纯函数，适合在浏览器执行）。
  - 网页把 `ModelBridge` 从 `StaticRunner` 切到 `WasmRunner`（同页面无感切换），就能对**用户任意输入的参数**现场调用原版编译函数拿结果。
  - 上线前用差分测试验证：`WasmRunner` 与原生预计算结果在相同样本上 100% 一致。

## 6. Core IR、Z3 帮出题与对撞逻辑（「直调为主 + Z3 帮出题」）

### 6.1 Core IR 最小定义（放在 `lib/ir/`，唯一一份语义）

- 值类型：三值布尔（`established` 成立 / `negated` 否定 / `undetermined` 未定）、整数（金额统一「分」、时间整数并带单位标签）。
- 逻辑运算：Kleene 三值 `and / or / not`（运算表写死在代码和测试里，防「未定被吞成否定」），数值比较 `<= < >= > ==`。
- 规则结构：`when`（适用条件）+ `unless`（例外条件列表，显式规定例外优先于一般规则）+ `then`（法律效果：结论三值或区间效果）。
- 法源锚点（每条上游关联规则必填）：`lawId`、版次 `edition`/`effective`、条/款/项、`quote`（逐字引文）、上游语料文件 `sha256`。

### 6.2 「草案 vs 上游模型」对撞流程（共 4 步）

1. **输入映射（界面上点选，最直观）**：工作台左边是草案 IR 的变量（如「罚款金额（万元）」「天数」），右边是上游模型参数（如 `amountFen` 单位分、`days`）。用户下拉把两边对应起来，单位换算（万元 → 元 → 分）由系统自动算并显示换算式。只针对当前这一次对撞配置，不需要先建全法律术语本体。
2. **出题（Z3 帮出题 + 穷举兜底）**：
   - 若上游模型参数都是有限三值且组合数不大（例如全部组合数不超过 10,000 组）：直接全穷举，调 `ModelBridge.run` 全算一遍——**数学完备，无需 Z3**。
   - 数值范围大时：在 Web Worker 里调 **Z3 WASM**，把「草案前提成立」「草案与目标模型适用条件交叉」「数值落在阈值边界附近」等约束交给 Z3 生成候选输入场景（Z3 只负责出题，**不去翻译上游模型内部函数**）。
3. **双向求值**：
   - 上游模型一侧：交给 `ModelBridge.run`（原版模型预计算结果，或 WASM 原版函数输出）；
   - 草案一侧：交给 `lib/ir/` 的 TS 求值器算输出。
   - 两边结论出现矛盾（按映射表设定的冲突关系判定）即记为冲突。
4. **确认与呈现**：
   - 每个冲突都附带**具体输入参数**（在 WASM 直调模式下，就是原版模型真跑出来的输出，天然是实锤反例；预计算模式下也是 CI 原版模型真跑的结果）；
   - 自动做**反例最小化**（尝试去掉非关键条件、把数值往简单整数收拢），生成白话反例卡片 + 上位法逐字原文 + 可展开的中文判定表；
   - **报告严格标注证据等级**（参照 LifeLog「编译通过/模拟器通过/真机实测」分层传统）：
     - `已穷举全域`：该输入域全部组合均已验证；
     - `反例已确认`（找到具体冲突输入，非全域无冲突证明）；
     - `本轮未发现冲突`（写明测试方法、样本数、未展开的外部参数，**绝不写成「已证明永不冲突」**）。

## 7. 上游 submodule 与 `config/upstream.json` 管理

`config/upstream.json`（用 JSON 而非 TOML，方便 TS 直接读、加 schema 校验）：

```json
{
  "repoUrl": "https://github.com/lean-cn-law/lean-cn-law",
  "commit": "<40位上游commit哈希，必须与 submodule gitlink 一致>",
  "submodulePath": "third_party/lean-cn-law",
  "modules": [
    "CnLaw.Semantics.Constitutional.Supervision.CoerciveMeasures"
  ],
  "sourceAnchors": [
    {
      "lawId": "cn_02_043",
      "file": "corpus/national/cn_02_043/articles/第023条.md",
      "sha256": "<该文件SHA-256>"
    }
  ]
}
```

- `.gitmodules` 固定 submodule 路径与 URL；CI 用脚本强制核对 `upstream.json.commit` 与 submodule 当前 checkout commit 一致。
- 升级上游只能手动执行 `npm run upstream:sync -- --to <sha>`：
  1. 浅抓取指定 commit 并 checkout（避免浅克隆找不到老 commit）；
  2. 重算 `sourceAnchors` 哈希、逐字核对受影响引文；
  3. 重新跑桥接预计算导出，输出「哪些模型的输出在新上游版本下发生了变化」对比报告；
  4. 测试全过后由人审阅报告再提交 gitlink 与 `upstream.json`。
- 生成的预计算 JSON / `.wasm` **不提交进 `main` git 历史**：CI 构建时生成，随 Vite 构建放进 `dist-web/` 直接打包成 Pages artifact 发布，保证主仓库体积小、克隆快。

## 8. 许可、第三方声明与开源卫生（从第一个 commit 起干净）

- **本项目许可证：MITNC-1.1**（`MIT + No Capture License (MITNC-1.1)`）：
  - `LICENSE` 原文取自官方（`https://mitnoclaude.org/` 当前全文，对应 `the-shop/mitnc` 版本），**仅把版权行改为 `Copyright (c) 2026 King-ty`**，其余文字（含 `SPDX-License-Identifier: LicenseRef-MITNC-1.1`）一字不动；
  - README 中说明采用 `MITNC-1.1`（源码可见许可，非 OSI 定义开源），不写 `MIT` 以免被扫描器误判；
  - 若存在 `package.json`：注意 `package.json` 是私有工程还是发布包——若设 `"private": true` 不影响；对外发布物按官方说明可写 `"license": "SEE LICENSE IN LICENSE"`。
- **上游 Apache-2.0 隔离**：submodule 里的上游文件仍按其自身 `LICENSE`（Apache-2.0）授权。本项目**不复制上游 `.py` / `.lean` 源码进自己的文件**，只通过 submodule 读取语料和编译调用上游模块；在 `THIRD_PARTY_NOTICES.md` 中列出上游项目、Apache-2.0 许可及 submodule 固定 commit。
- **第三方依赖声明**：Z3（MIT）及其他 npm/二进制依赖的版权与许可证统一列入 `THIRD_PARTY_NOTICES.md`（对齐 LifeLog 习惯）。
- **AI 工具使用注意**：MITNC-1.1 的 §2(c)/(d) 允许独立用户自选工具，但禁止明知地把 Covered Artifact 提供给「Excluded Party」使用。开发协作中避免将本项目源码交给属于 Excluded Party 的 AI 服务处理（在 `CONTRIBUTING.md` 里用一句中性提示写明）。
- **隐私与敏感信息**：
  - 代码和配置全用相对路径或环境变量，禁止写死本机绝对路径（如 `/Users/...`）、令牌、内网地址；
  - `npm run privacy:check`（脚本 `scripts/check-source-privacy.mjs`）扫描私钥头、token 格式、个人绝对路径、非公开草稿文件，纳入 `npm run verify` 和 CI；
  - 用户草稿默认只存浏览器 `localStorage`，备份文件为可读 JSON（带固定协议标识 `format: "rule-sandbox"`），README 明确提示「备份文件未加密，请自行妥善保管」；
  - 示例草案全部虚构，不收录未公开法规内部稿或商业数据库文本。

## 9. CI 与 GitHub Pages 发布（照 LifeLog `pages.yml` 的稳妥做法）

- `pages.yml` 默认**只手动触发（`workflow_dispatch`）**——发布网站必须是明确动作，避免每次 push 未经审查自动上线。
- 权限最小化：`permissions: contents: read`（deploy 任务单独 `pages: write, id-token: write`），checkout 设 `persist-credentials: false`，第三方 Action 固定完整 commit SHA 并注释版本号。
- 流程：checkout（含 submodule 固定 commit）→ 缓存并构建 bridge/预计算数据 → `npm ci` → `npm run verify` → `npm run build` → `actions/upload-pages-artifact` 上传 `dist-web/` → `actions/deploy-pages` 部署。
- 常规 PR 跑快速 CI（类型、lint、单测、小样本桥接冒烟测试、隐私检查、构建检查），不在每个 PR 重算全量模型数据；全量模型数据刷新放到手动任务或定时缓存任务中。
