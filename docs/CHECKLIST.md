# 开工前与实施 Checklist（已按真实进度回填）

> 本文件为开工前约定核对单（项目原临时名 `rule-sandbox`，正式名 **sizhi（司直）**）。下方已按真实完成情况回填勾选状态：
> - 打 `[x]` 的条目均已实际执行并测试验证（部分条目原文字面口径因你后续拍板调整，已在条目后附简短「进度注」说明）。
> - 未打勾 `[ ]` 的条目为**确实还没做**的子项，不虚勾。
> - 回填时间：2026-12-26。仓库：`https://github.com/King-ty/sizhi`（公开）；在线工作台：`https://king-ty.github.io/sizhi/`；正式 Release：`v0.1.0`。仓库内同步副本见 `docs/CHECKLIST.md`。


## 〇、v0.2.0「Agent 论据自证 + 全库模型桥接」验收清单（当前 Goal）

- [x] 许可证保持官方 MITNC-1.1 仅版权行 `Copyright (c) 2026 King-ty`；上游 submodule 固定 commit 且源文件 `git status` 干净；用户主检出不触碰；不执行 `git worktree prune`。
- [x] 上游全库模块扫描与非白名单桥接：扫描 `CnLaw` 与 `CnLawNational` 共 3,647 个模块并补齐 `.olean`/`.c`（0 失败），100 模块/片分片提取（断点续跑），得到 24,503 个公开 `LegalModel` 常量；参数/结果按 Lean 类型递归生成 JSON 编解码（支持 `FactStatus`/`Bool`/`Nat`/`Int`/`String`/`Option`/`List`/元组/支持字段结构体，隐式参数自动推断）。
- [x] 原生 schema 样本真跑筛选：每初判可转换模型 8 组含边界合法参数 + 预计算组合共 450,982 个任务原生实跑；全部通过的 4,965 个可算模型覆盖 358 个法律 ID；其余如实标 `supported:false` 和原因（不靠跳过失败对拍样本）。
- [x] `quoteVerbatim` 标记与全语料原文分离：逐字引文记录 `quoteSourceFile`/`quoteFileSha256` 并哈希+内容 fail-closed 复核；全语料 428 个实体、21,082 个 `.md` 分包哈希校验。
- [x] 新自证内核 `lib/selfcheck/`（模型真值、纯 Lean `evalLogic` 公式求值、全语料引文、卷宗原话证据四类硬指标；`pass`/`rejected` 两态带中文 `help`；通过后消元区分无需核对与关键前提；JSON 与 `textDiagnostic` 同源）；删除关键词假核验 `verifyClaim`/`verifyAgentAnswer` 与 MCP `legal_verify_answer_text`。
- [x] CLI（`selfcheck`/`--text`/`list`/`spec`/`run` 与退出码 0/1/2）、MCP（4 个只读工具）、`skills/legal-verifier/SKILL.md` 与 README/`AGENTS.md`/`STATUS.md`/`DEPLOY.md` 同步更新。
- [x] WASM 分包懒加载构建与 `logic_eval_c` 导出（18 个分包全部 ≤15MB，最大约 8MB，复用 runtime/Init 静态库缓存），演示故事由真实 WASM 运行生成并实跑验证。
- [x] `npm run verify` 全绿（含每模型 8 组 schema 向量、共 39,720 组现场原生 vs 现场 WASM 100% 一致、0 错误）与 Playwright e2e 8/8 全过（本地真实执行）。
- [x] 本地提交（显式路径 `git add --`、生成大产物不入 git、全历史隐私零命中）推送 `origin main` 后 GitHub CI `completed/success`（代码提交 `cd5d89d` 的 run `51940067338` 全绿）。
- [x] 创建正式非 prerelease `v0.2.0` Release（Latest，不动 `v0.1.0`）上传产物，更新 `config/artifacts.json` SHA-256；免 token `fetch:artifacts` 已对 `v0.2.0` 实测下载并校验通过（配置提交 `ca2767f` 的 CI run `51943608061` 亦已 `completed/success`）。
- [x] 手动触发 `pages.yml` 部署新版 Pages 成功（run `51945840209` `build`/`deploy` 均 success），无头浏览器在线上 `https://king-ty.github.io/sizhi/` 实测 11/11 项通过（新 5 步自证、消元、手动 JSON、模型试算与全语料法条核对）。
- 备注：未勾 `[ ]` 均表示截至本次写入尚未完成最终验证或执行，完成后才回填打勾。

## 一、开工前约定

- [x] **1. 许可证**：采用 **MITNC-1.1** 官方全文，版权行 `Copyright (c) 2026 King-ty`，保留 `SPDX-License-Identifier: LicenseRef-MITNC-1.1` 头，其余条款不改。（已与官网当前原文逐字节核对）
- [x] **2. 上游许可隔离**：上游 `lean-cn-law` 以 git submodule 独立目录引入，文件仍按上游 Apache-2.0 授权；我们的代码不复制上游源码文件，在 `THIRD_PARTY_NOTICES.md` 里写明上游版权与许可证。（进度注：按你后续意见 submodule 路径定为 `third_party/lean-cn-law`）
- [x] **3. 核心用途**：第一版主场景锁定为「**草案 vs 上游模型对撞**」——用户录入/粘贴规则草案（表单生成 IR）→ 映射到上游模型参数 → 找两边结论冲突的具体场景并输出中文白话反例与上位法原文。（进度注：草案对撞保留并线上实测通过；后续按你拍板增加了「Agent 判断核验」能力并上线）
- [x] **4. 产品形态与三种部署共用**：
  - 官方发布版 = **GitHub Pages 纯静态网页**（浏览器本地计算，用户草案不上传任何服务器）；
  - 用户本地用 = `npm run dev` 或 `npm run build && npm start` 本地运行，浏览器自动存草稿 + JSON 导入导出备份；
  - 用户服务器部署 = 把构建产物 `dist-web/` 放到任意静态 Web 服务器（只需配 `.wasm` 的 `application/wasm` 类型，无需任何后端计算服务）。
  （进度注：最初选不开 Pages，后经你明确要求已开启并部署 Pages，线上浏览器实测通过）
- [x] **5. 技术栈对齐 LifeLog**：TypeScript + React + Vite（Node 22.13+），`lib/` 放共享纯函数核心，Web/CLI 复用；`oxlint`/`oxfmt` + `tsc --noEmit` + `node --test` 单测 + Playwright e2e + `npm run verify` 总检查。（进度注：CI 与本地门禁使用 `oxlint` + `tsc`，`oxfmt` 配置与脚本已保留）
- [x] **6. Bridge 方式**：直调上游原版模型为主（通过自动解析函数签名生成参数 JSON 转换包装，不翻译上游函数内部代码给 Z3），Z3（浏览器 WASM，跑在 Web Worker）负责帮出题生成测试场景；对纯三值参数且组合数不大的模型直接全穷举。（进度注：Z3 因 npm `z3-solver` 带共享内存 pthread 在 Pages 不可用，改为按 `config/z3.json` 固定官方 Z3 tag 源码交叉编译单线程 WASM，功能与 Worker 架构一致）
- [x] **7. 上游结果获取分两步走**：
  - **第一步「构建期原生预计算」**：原生代码真跑上游模型，导出静态 JSON 包（三值穷举 + 数值边界样本）；
  - **第二步「WASM 现场直调」**：交叉编译 `.wasm` 实现同一接口 `WasmRunner`，支持任意新数字现场调用并与预计算对拍。
  （两步均已完成并上线，818 组预计算/向量 + 54 组表外数值与原生对拍 0 不一致）
- [x] **8. 上游版本锁定与手动管理**：submodule 固定 40 位 commit，配置文件用 `config/upstream.json`（记录 commit、接入模块名单、锚点语料文件 SHA-256），手动命令升级并生成「引文/模型输出变化报告」；生成的预计算大文件不进 `main` 的 git 历史。（已对全部 commit 历史与对象库核实无生成产物入库）
- [x] **9. 第一版边界（无账号、无数据库、无私有后端）**：不做账号系统、用户权限、PostgreSQL 等服务器存储；不做在线编译/执行用户上传的代码（上游模型在编译期白名单固定）；不在报告里把「本轮未发现冲突」写成「数学证明永不冲突」。
- [x] **10. 仓库名与本地位置**：（进度注：按你后续明确拍板更新）本地仓库目录最终为 `<本地路径>/sizhi`（早期曾用临时目录名 `rule-sandbox`，定名后整体迁移）；正式仓库名 `sizhi`（司直）；GitHub 远端经你先建私有、后明确同意公开，现为公开仓库 `https://github.com/King-ty/sizhi`。

## 二、分阶段实施 Checklist

### 阶段 0：设计定稿与干净仓库初始化

- [x] 把最终确认的设计写入仓库 `docs/design.md`（替换暂定名、确认路径、确认上游规则入口范围）。（进度注：设计稿已入库并在头部注明正式名称 sizhi 与当前公开状态）
- [x] `git init` 本地仓库（初期不推远端、不建 GitHub 远端），写 `.gitignore`（忽略 `.env`、`.venv`、`node_modules`、`dist-web`、构建生成的模型缓存等）。（后续推远端/公开均经你明确同意）
- [x] 写好 `LICENSE`（MITNC-1.1，`Copyright (c) 2026 King-ty`）、`THIRD_PARTY_NOTICES.md`、`SECURITY.md`、`AGENTS.md`、`README.md`（初期标明开发中状态，公开后更新为早期预览版说明）。
- [x] 先实现并跑通 `scripts/check-source-privacy.mjs`（敏感信息/绝对路径/token 扫描），保证**第一个 commit 之前就零隐私泄漏**。
- [x] 验收：首个本地 commit 干净，隐私检查 0 发现，`git status` 干净。（进度注：原写「每阶段停下等你确认」，后在你批准整体 goal 后改为连续推进各阶段，验收测试均实际执行）

### 阶段 1：submodule、版本配置与 Bridge 小模块（预计算数据链）

- [x] 添加 `lean-cn-law` 为 submodule 并 checkout 到固定 commit，填写 `config/upstream.json`（commit 与实际一致、接入模块白名单、语料锚点文件 SHA-256）。（submodule 路径后迁至 `third_party/lean-cn-law`，commit 未变）
- [x] 实现 `scripts/sync-upstream.mjs`：校验 `upstream.json` 的 commit 与 submodule 实际 commit 一致；支持手动升级到指定 SHA，输出哈希/引文变化报告。
- [x] 实现 Lean 侧桥接器（`bridge/lean/`）：按配置模块名单编译所需上游模块（白名单模块，不全仓全量构建），用元程序读取模型 `expected` 类型签名与 `conclusion`/`externalFacts` 说明，生成 JSON 参数转换并批量执行导出：
  - 模型清单（模型 ID、法源定位、逐字引文、参数列表与类型、中文说明、预计算覆盖方式）：写在 `public/model-data/manifest.json` 的 `models` 数组（进度注：文件名用 `manifest.json` 替代草稿中的 `models.json`）；
  - 按法律拆分的预计算结果包（`<lawId>.json`：三值全组合穷举 + 数值参数边界样本）。
- [x] 核对导出前引文逐字命中上游对应语料文件且文件 SHA-256 匹配；不符则构建直接失败（fail-closed）。（已新增 `tests/unit/collide-cli-and-failclosed.test.mjs` 人为篡改哈希实测报错通过）
- [x] 实现 TS 侧 `ModelBridge` 接口与 `StaticRunner`（按法律懒加载 JSON 分包）以及接口单测（mock 数据不碰上游路径）。
- [x] 验收：`npm run verify` 通过；本地能列出模型并查询预计算结果；篡改哈希测试如期报错。构建 `npm run build:models` 在 Linux CI 与 macOS 本地均实测通过。

### 阶段 2：Core IR、变量映射与「草案 vs 模型」对撞（预计算版可演示闭环）

- [x] 在 `lib/ir/` 实现 Core IR 类型、Kleene 三值求值器（含真值表单测）、数值比较、`when`/`unless`（例外优先）规则和中文回译打印。
- [x] 在 `lib/collide/` 实现草案变量 ↔ 上游模型参数映射结构及单位换算（元 ↔ 分、小时 ↔ 天，换算显式展示）。
- [x] 实现全穷举对撞（三值参数模型遍历全部组合）与预计算样本对撞，判定两边结论冲突。
- [x] 实现反例最小化（减少无关输入条件、数值简化）与报告数据生成，严格区分证据标签：`已穷举全域` / `反例已确认（非全域无冲突证明）` / `本轮未发现冲突`。
- [x] 提供对应 CLI 或脚本命令直接跑通对撞：`cli/sandbox.mjs collide`（新增，已在 macOS 与单测中实测通过）。
- [x] 验收：内置 **3 个**全虚构示例（2 个故意冲突例、1 个无冲突对照例）输出正确（分别 1 处冲突、0 处冲突、2 处冲突），反例参数经原版预计算结果复核一致；单测全过。网页另提供 6 个一键核验场景预设与 Z3 对撞。

### 阶段 3：Z3 帮出题（Worker + WASM）与 WASM 现场直调

- [x] 固定版本 Z3 WASM 帮出题（进度注：改用 `config/z3.json` 固定官方 tag `z3-4.13.4` 源码自编译单线程 WASM，许可 MIT 已写入 `THIRD_PARTY_NOTICES.md`；在 Web Worker 中运行，带求解超时限制与批处理取消能力）。
- [x] 将 Z3 生成的候选输入接入 `ModelBridge.run` 求上游真实结果，与草案输出对撞，走自检与最小化。
- [x] 打通 Lean → C → Emscripten → `.wasm` 交叉编译链（脚本 `scripts/build-wasm.mjs` 与 `scripts/build-z3-wasm.mjs` 一键可复现，Release 提供预编译产物）。
- [x] 实现 `lib/bridge/` 的 `WasmRunner`（与 `StaticRunner` 实现同一 `ModelBridge` 接口，网页可切换），支持任意数值现场调用原版模型，另支持手动填参直调。
- [x] 写一致性对照测试：`check-wasm-native.mjs` 与 e2e 验证 `WasmRunner` 与原生结果 100% 一致，不一致 CI 直接报错（CI 在 Linux 原生与跨平台 WASM 对拍通过）。
- [x] 验收：网页或 Worker 测试中，Z3 能出场景、原版模型算结果并对撞；WASM 模式下任意新输入数值也能现场算出正确结果（Playwright e2e 覆盖并通过）。

### 阶段 4：React Web 工作台与三种部署验收

- [x] 实现模型库页（按法律/条号/关键词搜索、看逐字引文与核对状态、看模型参数说明）。
- [ ] 实现对撞工作台页全部子项：**已完成**草案表单/IR 编辑、变量映射面板、手动填参直调、批量对撞进度条（已加原生 `<progress>`）与取消按钮、白话反例卡片与判定表展示；**未做**「AI 自动预填（需人工确认生效）」子功能（v0.2.0 新架构定位：由外部 Agent 负责断案/写草案并用司直论据自证，司直自身不接大模型做自动预填，故该早期子项按新形态明确不做、不虚勾）。
- [x] 实现报告详情与导出页（Markdown / JSON 报告，报告内写明上游 commit、语料哈希、模型清单、测试方法与证据等级）。
- [x] 草稿自动保存到 `localStorage`，支持带 `format: "rule-sandbox"` 标识的 JSON 备份导入/导出（导入做 schema 校验，拒绝非法文件）。
- [x] 配好 `vite.config.ts`（`base` 支持 `./` 相对路径和环境变量前缀 `SANDBOX_WEB_BASE`，兼容 Pages 项目路径 `/sizhi/` 与本地/子路径部署，已实测）。
- [x] 写好 `.github/workflows/pages.yml`（手动 `workflow_dispatch`、最小权限、`persist-credentials: false`、Action 固定 SHA、`upload-pages-artifact` + `deploy-pages`）与常规 `ci.yml`（均已在 GitHub 真实运行成功）。
- [x] 三种部署实测并记录到 `docs/DEPLOY.md`：① GitHub Pages 真实部署 `https://king-ty.github.io/sizhi/` 并用线上浏览器实测验证；② `npm run dev` / `npm start` 本地实测；③ 普通纯静态服务器 `serve-dist.mjs` 托管 `dist-web` 实测（`.wasm` MIME 正确、无后端 API）。
- [x] Playwright e2e 测试跑通主流程；`npm run verify` 全绿（本地与 GitHub CI 均全绿）。

### 阶段 5：公开开源前终审（公开动作均经你后续明确拍板）

- [x] `npm run privacy:check` 全仓零发现（无 token、无私钥、无个人绝对路径、无内网地址、无个人草稿文件）。
- [x] 检查 git 历史：自第一个 commit 起无敏感信息（全历史与全部 commit 对象库扫描 0 命中，commit 邮箱均为 GitHub noreply）。
- [x] `LICENSE` 与官网 MITNC-1.1 全文比对一致（仅版权行 `Copyright (c) 2026 King-ty`）；`THIRD_PARTY_NOTICES.md` 涵盖上游 Apache-2.0、Z3 MIT、Lean Apache-2.0、MCP SDK/zod MIT 等。
- [x] `README.md` 和 `docs/STATUS.md` 如实写明已接入模块与「已穷举全域 / 反例已确认 / 本轮未发现冲突」分级与早期预览边界。
- [x] 在你明确同意后创建/公开 GitHub 仓库、推送并发布 Pages（你先前同意建私有仓推送，随后明确选择「最小修补后尽快公开」，再明确要求开启 Pages；均已执行并实测，仓库现为公开，Pages 已上线）。

## 三、长期红线（持续遵守中）

- [x] 不修改 submodule 里的上游文件（已多次核实 submodule `git status` 干净、commit 钉死）。
- [x] 不在 `Core`（`lib/ir`、`lib/collide`、`lib/verify`）里 import 上游文件路径或 Node 内置模块/页面代码。
- [x] 不把外部 SMT 求解器的 `unsat` 称为「Lean 内核证明」；未经真实模型执行复核的结果不展示为已确认冲突。
- [x] 不把生成的大型 JSON / `.wasm` 产物提交进主分支 git 历史（`.gitignore` 排除，历史扫描确认 0 入库；经锁定 SHA-256 的 Release 分发）。
- [x] 未经明确点头不推远端、不建公开仓库、不对外发布链接（每次公开、开 Pages、发 Release 均有你明确指令）。
