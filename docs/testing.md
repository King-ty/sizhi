# 测试与验收手册（docs/testing.md）

本文件是司直（sizhi）**长期维护的测试与验收说明**：规定测试分层、各命令真实覆盖范围、CI 门禁、发行包跨平台实测清单与虚拟机/桌面实测方法。每次改动测试门禁、打包验收或完成新一轮跨平台实测时同步更新本文件（单次 Goal 的临时计划草稿放 `.cache/`，不入库）。

## 1. 测试原则与诚实红线

- **Lean 真算，禁止 mock 冒充**：模型真值必须来自原版上游 Lean 代码（原生桥、现场 WASM 或构建期原生预计算）；连接公式真值必须由纯 Lean `evalLogic` 求值。测试只断言真实输出，不放宽断言凑绿。
- **二态与证据等级**：自证报告 `overall` 严格为 `pass` / `rejected`；`rejected` 在 MCP 中是正常结果（`isError !== true`），CLI 退出码为 `1`，请求格式/运行错误退出码为 `2`。草案对撞的 Z3/SMT `unsat` 只作辅助搜索证据，绝不写成「Lean 内核证明」。
- **运行时与测试数据分离**：`qa-data/`（`manifest.json`、`catalog.json`、`verification-vectors.json`、`precompute-*`）只允许存在于本地/CI 测试目录，严禁进入 `dist-web`、小首包或全量离线包（`verify.mjs` 与 `verify:exe` 均 fail-closed 断言）。
- **不碰真实用户配置**：`install` / `uninstall` 测试一律传临时 `--config` 与 `--skill-dir`（或隔离 `homeDir`），绝不写开发者真实主目录的 Agent 配置。
- **隔离与可复现**：`serve` 测试只用回环地址（`127.0.0.1`）与独立临时端口、临时 `sessionFile`/缓存目录；测试案情数据全部虚构。
- **文档与报告脱敏**：入库的测试文档只写仓库相对路径、环境变量路径（如 `%SystemRoot%`）与通用系统路径，严禁写入本机用户名或个人用户目录绝对路径（macOS/Linux/Windows 用户目录）、局域网内网 IP、真实主机名、虚拟机 UUID、SSH 私钥文件名或内容、真实 `token=` 值或个人邮箱；作者统一用公开署名与 GitHub noreply 邮箱，提交前跑 `npm run privacy:check`。

## 2. 测试分层与日常命令

| 命令 | 真实覆盖内容 | 前置条件 |
| --- | --- | --- |
| `npm test` | 全部 `tests/unit/*.test.mjs`：架构分层红线、自证四关/消元/`reportHash`、IR 与对撞、逻辑搭建器、元数据 spec 不拆句贴参数、`install/uninstall` 隔离、serve 鉴权、CDN 资源源与缓存、Z3 术语与 WASM，以及检索纯函数/SQLite 参数化与版本校验、图编解码/分桶按需拉取/查漏 strict 口径、真实构建分包（`search-packs`/`graph-packs`/`search-sqlite`）端到端查询等 | `npm ci`；部分用例需要已准备运行时资源（见下行） |
| `npm run check` / `npm run lint` | `tsc --noEmit`、检查范围和共享字段正反例、`oxlint --deny-warnings` 静态检查 | `npm ci` |
| `npm run privacy:check` | 工作区敏感信息扫描（个人绝对路径、令牌等）；`verify` 内还会跑 `--history` 全历史扫描 | 无 |
| `npm run verify` | **提交/交付前总门禁**（`scripts/verify.mjs`）：`prepare-vendor --include-qa` → 隐私全历史检查 → `tsc` → `oxlint` → 全部单测 → `smoke-bridge.mjs`（引文哈希与桥接冒烟）→ `check-wasm-native.mjs`（原生 vs 现场 WASM 全量 196,024 组向量 100% 对拍与 Lean 公式对拍）→ `npm run build` → 构建产物存在性与 `qa-data` 零泄漏/模型 JSON ≤8MB 瘦身断言 → CLI 正例退出码 0 与打回示例退出码 1 + `help` 契约 | 需完整运行时资源与 `qa-data`、原生桥接和 WASM 已构建（见 README「开发者从源码全量构建与验证」；只想快速拉取锁定预编译资源可先 `npm run fetch:artifacts`） |
| `npm run test:e2e` | Playwright（chromium 项目，独立端口 `4185`，自动 `vite build` 并起 `serve-dist.mjs`）：`selfcheck.spec.ts`、`human-form.spec.ts`、`logic-builder.spec.ts`、`serve.spec.ts`、`workbench.spec.ts`（当前 15 项） | `npx playwright install --with-deps chromium` + 已构建运行时资源 |
| `npm run build:exe` / `npm run package:local` | esbuild 静态打包并生成 Node SEA 单文件二进制，打出小首包（`small`）与全量离线包（`offline`）到 `release-dist/` 与 `.cache/sizhi-packages/` | 需本机平台工具链与 `postject`（CI 用 `npm install --no-save --package-lock=false postject`） |
| `npm run verify:exe` | 在干净（无 Node PATH）环境实跑打包二进制：包内哈希与 QA 零泄漏、`--version` 纯净输出、CLI 自证 pass/rejected、`mcp` stdio 工具、`serve`（含发行包内置 `web-ui` 网页与模型索引、API 鉴权）、小首包 HTTP 按需拉取缓存与 `reportHash` 复跑一致、SHA-256 篡改拒绝、`--offline` 断网复跑、全量离线包 `--offline` 自证与 `serve`、`install`→MCP→`uninstall` 隔离闭环；另含 6 个 MCP 工具断言、小首包 `search`（scan `--json`/人类可读与 `--offline` 缓存复跑）与 `gaps`（默认 `strictOk=null`、`--strict` 退出码口径）、SQLite 一键安装全流程（未安装报错提示、非交互无 `--yes` 退出码 1 零写入、在线安装与 `status`、离线安装后 `--offline` 检索、`--from-file` 离线包导入与卸载）、stdio MCP 与 `serve` API 的新工具/新端点真实调用 | 已执行打包（先 `npm run package:local` 产出 `release-dist/sizhi-sqlite-search-pack.tar.gz`） |
| `npm run verify:cdn` | 免装 exe 的远程客户端（`client/`）直连仅含运行时资源的静态 HTTP 源：磁盘缓存与纯内存模式全流程、自证 pass/rejected、离线缓存、零 `qa-data` 访问 | 已构建运行时资源与打包 bundle |

日常改代码最小门禁：`npm run privacy:check && npm run check && npm run lint && npm test`；合并前必须通过 CI 的完整 `npm run verify` 与 `npm run test:e2e`。

### 入口类型与构建数据检查

- `npm run check:files` 按仓库相对路径列出 TypeScript 实际读取的文件和例外。`npm run check` 和 `npm run verify` 均开启 `strict`、`allowJs`、`checkJs`。检查覆盖 `cli/`、`client/`、`scripts/`、`lib/`、`adapters/`、`web/`、证明 Worker、构建配置、Playwright 用例和共享证明夹具。
- `tests/unit/*.test.mjs` 由 Node 直接执行，包含刻意传错类型的运行时测试。构建产物、第三方包和 Lean/C++ 源码分别由打包、依赖和原生工具链检查。`web/vite-env.d.ts` 引入 Vite 环境，`bridge/proof/kernel.d.ts` 声明链接在 Worker 前面的 Emscripten 接口。CLI、客户端和脚本均检查实现文件。
- `tests/types/release.ts` 使用真实发行版本类型。检查脚本只在内存中把 `upstreamCommit` 改成 `upstreamComit`，要求编译器在该字段准确报错。正例编译失败、负例被接受、文件漏检都会阻止通过。
- `npm run build:models` 校验原生批处理键的唯一性和完整性。原生模型执行失败保留原因，批次漏回结果或混入其他结果会中止构建。`node scripts/check-graph-links.mjs` 解码所有法条图分包，核对摘要、节点数和正反两个方向的条号。若旧资源漏记反向引用，应重新生成模型数据和对应清单。
- 架构测试检查 Web 源码的导入方向，Vite 在输出时再检查实际模块与动态依赖。`npm run verify:exe` 单独验证打包后的 CLI、stdio MCP 和 HTTP。单文件打包须先按发行流程生成待测版本。

## 3. CI 门禁与 Release 包纪律

### `.github/workflows/ci.yml`（工作流名 `CI`）

- **触发**：所有 Pull Request、push 到 `main`、手动 `workflow_dispatch`。
- **运行环境**：`ubuntu-24.04`（Linux x64）+ Node 22 + 与 `third_party/lean-cn-law/lean-toolchain` 一致的 Lean 工具链 + Emscripten `3.1.74`。
- **步骤**：按 `config/upstream.json` 固定 commit 浅拉上游 submodule → `npm ci` → `npm run fetch:artifacts` → 从源码构建全库原生桥与模型数据 `npm run build:models` → 构建 WASM 分包 `npm run build:wasm` → `npm run verify`（job/状态检查名为 **`verify`**）→ `npm run test:e2e`。
- **分支保护**：`main` 启用了分支保护，要求 `verify` 状态检查通过后才允许合并；合并用普通 merge（不绕检查）。

### `.github/workflows/build-exe.yml`（工作流名 `Build local executables (manual only)`）

- **触发**：仅手动 `workflow_dispatch`（不会自动建 Release 或部署 Pages）。
- **三平台原生矩阵**：
  - `ubuntu-latest` → `linux-x64`（`sizhi`）
  - `windows-latest` → `windows-x64`（`sizhi.exe`）
  - `macos-latest` → `macos-arm64`（`sizhi`）
- **原生验收门禁**：每个平台在自己的原生 OS runner 上执行 `package-local.mjs --platform-target <target>` 打包后，**在上传 workflow artifact 之前必须跑通 `npm run verify:exe`**（步骤名 `Verify built packages on native OS runner`）。

### Release 与 Pages 验收纪律

- **资产不可变**：发新修复版用新 tag（如 `v0.4.1` → `v0.4.2`），**绝不 `--clobber` 覆盖或删除旧 Release 资产**。修改 Release 说明文字（`gh release edit --notes-file`）后应核对前后资产 `digest` 列表不变。
- **下载核对**：从 Release 下载 `.tar.gz` 后先核对本地 SHA-256 与 GitHub API 返回的资产 `digest` 一致，再解压测试；进入虚拟机客户机后再次核对客户机内哈希。
- **Pages 线上复测**：Pages 部署完成后实测线上站点（不只本地构建）：拉取 `https://king-ty.github.io/sizhi/model-data/models-index.json` 确认模型数（当前 `24503`），用 `remote`/`verify:cdn` 指向公网站点实测在线自证 pass/rejected 与 `--offline` 缓存复跑，并用 Playwright 打开公网页面确认中文表单试算与逻辑搭建根结论正常。

## 4. 发行包通用验收清单（本地 / 虚拟机实机复测模板）

对 `small` 和 `offline` 两种包分别执行（Mac/Linux 用本机 Node 驱动，Windows VM 可推便携 Node + `@modelcontextprotocol/sdk` + `playwright-core` 驱动）：

1. **包完整性**：解压后逐项核对包内 `SHA256SUMS`；`web-ui/index.html` 存在；包内无 `qa-data`、`manifest.json`、`catalog.json`、`verification-vectors.json`、`precompute-*`。
2. **纯净 `--version`**：PATH 不含 Node（POSIX 用 `PATH=/usr/bin:/bin`；Windows 仅 `System32` 并保留 `SystemRoot`），stdout 恰为纯版本号、stderr 为空、退出码 `0`（验证 SEA 单入口守卫）。
3. **模型 `list` / `spec` / `run` 与多类型参数**：关键词检索非空；`spec` 参数名为 `p0` 位置名且含 `conclusion`、`scopeNote`、`externalFactsArr`、`assumptions` 原文（无按顿号硬拆字段）；已知模型（如 `art42GeneralTimeLimit`）断言 `status === 'ok'`；另从 `models-index.json` 抽 `enum`、`adt`、`fn-expr`、`option` 四类参数模型各做一次 `spec`+`run` 断言成功。
4. **自证四关与消元**：
   - 正例 `overall === 'pass'`、4 项 checks 全 `ok:true`、`reportHash` 64 位十六进制；`--text` 含关键前提说明且与 `textDiagnostic` 一致；
   - 分别篡改制造 ① 模型真值不符（`model-truth`）、② 公式/结论不符或 `undetermined` 结论（`logic-entailment`）、③ 引文错字或条号错配（`quote-verbatim`）、④ 卷宗不存在摘录（`evidence-anchor`，且文案含「不等于」事实已证明提示）→ 对应 check `ok:false`、`reason`/`help` 非空、退出码 `1`；
   - 消元样例断言 `pass` 且 `keyFacts.irrelevant` 与 `keyFacts.critical` 均非空并带原话/出处。
5. **CLI 契约**：`--stdin` 管道输入 pass 包退出码 `0`；非法 JSON 退出码 **`2`**；`--compact` 单行可 `JSON.parse` 且不混入第二份 JSON。
6. **MCP stdio 官方 SDK 契约**：`tools/list` 恰为 `legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck`、`legal_search`、`legal_check_gaps` 6 个工具；逐个真调用结果正确（含 `legal_search` 默认 scan 命中、指定未安装目录请求 `sqlite-fts5` 返回中文安装提示 `isError=true`、安装后真跑 `sqlite-fts5` 成功，`legal_check_gaps` 非严格 `strictOk === null`）；`legal_selfcheck` 对 pass 和 rejected 均 `isError !== true`，对非法 schema 请求 `isError === true`；关闭 stdin（EOF）后进程以退出码 `0` 结束且 stdout 每行都是合法 JSON-RPC。
7. **`serve` 全功能**（带 token）：
   - 安全：无 token 请求 `/api/models`、`/api/run`、`/mcp` 均 `401`；`--host 0.0.0.0` 拒绝启动；
   - `GET /api/models` 先校验访问凭据。默认页最多 50 个，翻页使用 `nextCall`。`node --test tests/unit/serve.test.mjs` 核对分页拼接与相同条件下 `all=true` 的顺序、唯一 ID、空页、非法值、筛选及字段级别。
   - REST：`/api/health`、`/api/models`、`/api/spec`、`/api/run` 正常；`/api/selfcheck` 对 pass 与 rejected **均返回 HTTP 200**，JSON 与本地 CLI 输出 `deepEqual`；`/api/quotes/verify` 真引文通过、篡改引文不通过；
   - Streamable HTTP `/mcp`：官方 `StreamableHTTPClientTransport` 带 `Authorization: Bearer` 握手、`listTools` 为 6 个、`callTool` 自证 pass/rejected 与 `legal_search`/`legal_check_gaps` 调用均 `isError !== true`；HTTP `/api/search` 与 `/api/gaps` 同样鉴权并返回一致口径结果；
   - 网页与资源：`/` 返回含 `<script` 的 HTML，`/assets/*.js` 200 且 Content-Type 为 JS，`/model-data/models-index.json` 200 且 `models.length === 24503`。
8. **在线/离线缓存口径**：
   - `small`：在线自证 pass 与离线（`--offline --base-url http://127.0.0.1:1`）缓存复跑 `reportHash` 完全一致；
   - `offline`：全程加 `--offline` 并配不可达 `--base-url http://127.0.0.1:1` 跑自证与 `serve`（证明零联网可用），两次自证 `reportHash` 一致。
9. **`install` / `uninstall` 隔离闭环**：预置含 `mcpServers.other` 的临时配置 → 非交互环境传 `--yes`（未传 `--yes` 必须先拒绝写入）执行 `install --config <临时配置> --skill-dir <临时目录> --yes` → 生成带时间戳的 `.sizhi-bak-<时间戳>` 与安装记录 `<配置>.sizhi-install.json`、只合并 `sizhi` 键、写 `SKILL.md` 与全部 3 个示例（含 `selfcheck.elimination.example.json`）；二次 `install` 幂等不覆盖首次配置；用写出的 `command`/`args` 拉起 MCP Client 成功 `callTool legal_run_model`；`uninstall --config ... --skill-dir ... --yes` 移除未改动的 `sizhi` 与 `SKILL.md`、保留 `other`；若用户改过 `sizhi` 或 `SKILL.md`，默认保留并在输出中列出（`--force` 才清除），原有配置文件不删除，仅本次新建且清空的文件移除。
10. **SHA-256 篡改拒绝**：本地临时 HTTP 源返回被篡改的 `.wasm` 字节，二进制 `run`/`selfcheck` 必须非零退出且输出含 `SHA-256`（fail-closed）。
11. **发行包 `serve` 的 Playwright 浏览器测试**：直接用 Playwright 打开打包二进制 `serve` 地址（带 token），断言故事模式打回（`data-testid="story-report-root"` 的 `data-overall="rejected"`）、修正后通过、中文表单改参数结论翻转、上游模型说明原文展示、逻辑搭建页根结论计算，收集并断言 0 页面报错。

## 5. 虚拟机与桌面 CUA 实测要点（踩坑记录）

### Windows（UTM 虚拟机 / 真机）

- **临时快照纪律**：测试用虚拟机只用 `utmctl start --disposable <UUID>` 启动（不写原盘）；测完用 `shutdown.exe /s /t 0` 正常关机（或 `utmctl stop --request` 兜底），轮询 `utmctl status <UUID>` 确认 `stopped`。
- **Session 0 与交互会话的区别（重要）**：通过 QEMU guest agent `exec`（或类似远程服务通道）启动的进程运行在 **Session 0（无交互窗口站）**。在该会话里：
  - CLI、`mcp` stdio、`serve` HTTP API 全部正常；
  - **有界面浏览器无法启动**，Playwright `launch` 会报 `browserType.launch: Target page, context or browser has been closed`。这不是产品 bug，而是 Windows 会话隔离限制。
  - **正确做法**：Playwright（`headless: false`）与供 CUA 操作的浏览器窗口，需通过 Windows Task Scheduler 的 **InteractiveToken**（以已登录桌面用户身份、在交互会话 Session 1 中运行）启动；在 Mac 侧做 UTM 窗口 CUA 时，对 Windows 桌面程序的启动同样走交互会话任务，并检查 `Get-Process msedge` 的 `MainWindowHandle -ne 0` 确认窗口真实存在。
- **客户机 DNS**：若客户机默认 DNS（如 `223.5.5.5`）解析 `king-ty.github.io` 超时，可在**临时快照内**向 `%SystemRoot%\System32\drivers\etc\hosts` 追加 Mac 侧实测可达的 GitHub Pages IP（HTTPS SNI/证书校验不受影响），测完随快照丢弃。
- **GUI 辅助工具弹窗**：Windows 桌面有时弹出系统对话框遮挡浏览器，CUA 操作前先截图检查并关闭遮挡弹窗，基于最新截图定位坐标点击，不盲点。

### Linux 本地长期虚拟机

- 本地 Apple Silicon 上起的 QEMU Linux 虚拟机是 **ARM64（`linux-arm64`）**：它验证的是同源码在 Linux 环境的模块测试、`linux-arm64` 原生包打包与 `verify:exe`、功能套件与桌面交互；**正式 `linux-x64` 安装包的实机验收由 GitHub `ubuntu-latest` x64 runner 的 `verify:exe` 负责**，两者口径不可混淆。
- 若不依赖 x86 原生桥接 `bridge_native` 的纯模块测试可直接在 VM 内跑；若跑全量 `verify` 需先在 VM 内完成 `build:models` 或同步已构建的对应架构资源与 `qa-data`。
- 虚拟机用 `sudo shutdown -h now` 正常关机并确认 QEMU 进程退出，保留磁盘镜像、UEFI 变量、启动脚本与 SSH 密钥供复用。

### CUA（真实桌面鼠标键盘 + 截图断言）

- CUA 断言**必须看结果画面**，不能只看输入投递回执 `ok: true`：每次关键点击/输入后重新截图，读图确认目标中文结果（如 `打回重写` / `验证通过`、`通过 5 项`、预期 `reportHash`、引文核对未命中提示、搭建器根结论），并将截图落盘保存路径。
- 跑 CUA 期间若需防系统睡眠，可临时后台运行 `caffeinate -dimsu`，**全部测试与 CUA 结束后必须 kill 掉 `caffeinate`** 恢复正常电源策略，不改系统锁屏密码或设置。
- CUA 结束后关闭测试专用浏览器实例（独立 `--user-data-dir` 临时 profile）与测试 `serve` 进程，不动用户日常浏览器。

## 6. 全矩阵实测基线记录

### v0.4.1（main 合并提交 `510c48619f092c07e119af22b853ff0bab9738dd`）

本版本是在 Windows 实机复测发现 `v0.4.0` 两个产品 bug（SEA 双入口并发执行、发行包 `serve` 缺网页）并修复后发布的补丁版。基于 `v0.4.1` 的全矩阵实测结果：

| 通道 | 平台与范围 | 结果与记录 |
| --- | --- | --- |
| CI `CI` 工作流 | `ubuntu-24.04`：全量 `npm run verify` + `npm run test:e2e` | run `52127496632`：`success` |
| CI `Build local executables` | `linux-x64`、`windows-x64`、`macos-arm64` 三平台原生构建 + 原生 runner `verify:exe` | run `52127913033`：三个 job 与各自 `Verify built packages on native OS runner` 步骤全部 `success` |
| 本地 macOS arm64 | 本机模块测试 64 pass / 0 fail、`tsc`、`oxlint`、`test:e2e` 15/15；Release 包 `verify:exe`；small/offline 第 4 节清单 11/11；KimiCU CUA | 全部通过；macOS Release tar 包为本机同源码构建，SHA-256 与 Release digest 一致 |
| 本地 Windows x64 UTM VM | `--disposable` 临时快照；Release Windows small/offline 包客户机 SHA-256 核对一致；第 4 节 1–10 项在 VM 内通过；第 11 项 Playwright 在交互桌面会话（Session 1）用系统 Edge `headless:false` 单独跑通；KimiCU CUA（打回重写、验证通过）通过；测后 `stopped` | 全部通过（Session 0 浏览器限制已按第 5 节说明处理） |
| 本地 Linux VM（ARM64） | Ubuntu 24.04 LTS ARM64 + XFCE；16 个非原生依赖模块测试文件 44 用例全过、`tsc` 通过；VM 内构建 `linux-arm64` 原生包 `verify:exe` 退出码 0；small/offline 第 4 节 11/11（含 Playwright）；KimiCU CUA 通过；测后正常关机并保留镜像 | 全部通过；跨平台正例 `reportHash` 与 macOS/Windows 一致（`d809f75f7cbf22c666f12457ea8a11f29b5203af0e5ef7c60cdcd4e2f07c2e4a`） |
| 公网 Pages | 模型索引 `24503`、公网远程客户端自证 pass/rejected/离线缓存、页面表单试算与逻辑搭建 | 全部通过 |
