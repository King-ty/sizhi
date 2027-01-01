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
| `npm run test:e2e` | Chromium 全套测试包含静态网页、离线、引文、逻辑图、对撞、快照、主题及本机服务。另用 `npm run test:snapshot-browsers` 复查三种浏览器的快照 | `npx playwright install --with-deps chromium firefox webkit` |
| `npm run test:web-browsers` | 在 Chromium 全套之外，用 Firefox 和 WebKit 复验首页、明暗切换、打印与快照。WebKit 还覆盖模型选择、320 / 390 像素触屏及 1440 像素桌面上的复制、下载、试算和画布。剪贴板写入由真实点击触发，回读并比较内容。 | 同上，需完整运行资源 |
| `npm run build:exe` / `npm run package:local` | 构建 Node SEA 及小首包、标准离线版。`--with-extensions` 添加独立扩展，`--profile full` 选择完整离线版 | 本机工具链及 `npm ci` 锁定的 postject |
| `npm run verify:exe` | 校验并解开最终归档，在隔离的主目录和工作目录实跑 CLI、stdio MCP、安装、缓存、离线、哈希篡改拒绝和带鉴权的网页。`--profile` 可单独指定待测包 | 已执行 `npm run package:local` |
| `npm run verify:cdn` | 免装 exe 的远程客户端（`client/`）直连仅含运行时资源的静态 HTTP 源：磁盘缓存与纯内存模式全流程、自证 pass/rejected、离线缓存、零 `qa-data` 访问 | 已构建运行时资源与打包 bundle |
| `npm run perf:smoke` / `perf:compare` | [性能基线与判据](performance.md)，含原始样本、分位数、受影响的包、未测范围和重复确认 | 已构建静态站、Chromium、两侧完整数据 |
| `npm run perf:release` | 原生交付验收，含实际解包、组件范围、体积、断网、缺件、升级与跨端复算 | 全量资源、本机工具链 |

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
- **步骤**　获取锁定上游与工具链，按锁定版本准备 Z3，构建原生模型、WASM 和证明组件。先对拍、核对引文并构建静态站，运行确定性性能检查与浏览器测试。另传递一天有效的脱敏运行资源与四份虚构快照给三种系统。先在缺少本地模型的环境复算快照，再导入带独立摘要的运行资源，执行各平台的 `npm run perf:release`，只保留测试结果。
- **分支保护**：`main` 启用了分支保护，要求 `verify` 状态检查通过后才允许合并；合并用普通 merge（不绕检查）。

### `.github/workflows/build-exe.yml`（工作流名 `Build local executables (manual only)`）

- **触发**：仅手动 `workflow_dispatch`（不会自动建 Release 或部署 Pages）。
- **三平台原生矩阵**：
  - `ubuntu-latest` → `linux-x64`（`sizhi`）
  - `windows-latest` → `windows-x64`（`sizhi.exe`）
  - `macos-latest` → `macos-arm64`（`sizhi`）
- **原生验收门禁**　各系统执行 `npm run perf:release`，调用打包与真实归档检查。只将验证过的六份归档及 SHA-256 放入 `release-dist/accepted` 供手动工作流收集。旧版资源锁缺少完整能力时中止。另在同机做性能配对，并单列未测平台。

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
6. **MCP stdio 官方 SDK 契约**：`tools/list` 恰为 `legal_list_models`、`legal_get_model_spec`、`legal_run_model`、`legal_selfcheck`、`legal_search`、`legal_check_gaps`、`legal_read_report` 七个只读工具及单独的 `legal_request_snapshot`；逐个真调用结果正确（含 `legal_search` 默认 scan 命中、指定未安装目录请求 `sqlite-fts5` 返回中文安装提示 `isError=true`、安装后真跑 `sqlite-fts5` 成功，`legal_check_gaps` 非严格 `strictOk === null`）；`legal_selfcheck` 对 pass 和 rejected 均 `isError !== true`，对非法 schema 请求 `isError === true`；关闭 stdin（EOF）后进程以退出码 `0` 结束且 stdout 每行都是合法 JSON-RPC。
7. **`serve` 全功能**（带 token）：
   - 安全：无 token 请求 `/api/models`、`/api/run`、`/mcp` 均 `401`；`--host 0.0.0.0` 拒绝启动；
   - `GET /api/models` 先校验访问凭据。默认页最多 50 个，翻页使用 `nextCall`。`node --test tests/unit/serve.test.mjs` 核对分页拼接与相同条件下 `all=true` 的顺序、唯一 ID、空页、非法值、筛选及字段级别。
   - REST：`/api/health`、`/api/models`、`/api/spec`、`/api/run` 正常；`/api/selfcheck` 对 pass 与 rejected **均返回 HTTP 200**，JSON 与本地 CLI 输出 `deepEqual`；`/api/quotes/verify` 真引文通过、篡改引文不通过；
   - Streamable HTTP `/mcp`：官方 `StreamableHTTPClientTransport` 带 `Authorization: Bearer` 握手、`listTools` 为 8 个、`callTool` 自证 pass/rejected 与 `legal_search`/`legal_check_gaps` 调用均 `isError !== true`；HTTP `/api/search` 与 `/api/gaps` 同样鉴权并返回一致口径结果；
   - 网页与资源：`/` 返回含 `<script` 的 HTML，`/assets/*.js` 200 且 Content-Type 为 JS，`/model-data/models-index.json` 200 且 `models.length === 24503`。
8. **在线/离线缓存口径**：
   - `small`：在线自证 pass 与离线（`--offline --base-url http://127.0.0.1:1`）缓存复跑 `reportHash` 完全一致；
   - `offline`：全程加 `--offline` 并配不可达 `--base-url http://127.0.0.1:1` 跑自证与 `serve`（证明零联网可用），两次自证 `reportHash` 一致。
9. **`install` / `uninstall` 隔离闭环（默认 CLI+Skill 与 `--with-mcp` 两条路径）**：全部使用临时 `--config`/`--skill-dir` 与隔离 `HOME`（或 `SIZHI_CONFIG_DIR`），严禁写真实用户目录：
   - **通用目录**：在隔离项目首次执行 `install --scope project --yes`，确认只有 `.agents/skills/legal-verifier` 下的 Skill 和三个示例及目录旁的安装记录。再次执行应无内容改变。按原范围自动卸载后检查文件和登记已移除。
   - **默认只装 CLI+Skill**：预置含 `mcpServers.other` 的临时配置 → 非交互未传 `--yes` 必须拒绝写入且配置不变；传 `--yes` 执行 `install --config <临时配置> --skill-dir <临时目录> --yes` → 写入 `SKILL.md` 与全部 3 个示例（含 `selfcheck.elimination.example.json`），**不新增、不改动配置文件中的任何 MCP 条目**（全新目标可不创建配置文件）；
   - **加装与升级保留**：再执行 `install --with-mcp ... --yes` 加装 MCP（此时合并 `mcpServers.sizhi` 并生成时间戳备份 `<配置>.sizhi-bak-<时间戳>` 与安装记录 `<配置>.sizhi-install.json`，只动 `sizhi` 键、保留 `other`）；随后不带 `--with-mcp` 再次 `install --yes` 升级须保留已装 MCP；仅装过 Skill 的回执再次升级不得自动加装 MCP；用写出的 `command`/`args` 拉起 MCP Client 成功 `callTool legal_run_model`；
   - **冲突与卸载保护**：已有非本工具管理的同名 `mcpServers.sizhi` 时，默认 Skill 安装不读写配置，`--no-skill`/`--with-mcp` 注册遇同名冲突默认拒绝（`--yes` 不覆盖冲突，`--force` 才覆盖且先备份）；`--no-skill` 在无同名冲突时保留「仅注册 MCP、跳过 Skill」兼容；卸载 `uninstall --config ... --skill-dir ... --yes` 移除受管组件、保留 `other` 与非受管配置；若用户改过 `SKILL.md` 或配置条目，默认保留并在输出中列出（`--force` 才清除），原有配置文件不删除。
10. **SHA-256 篡改拒绝**：本地临时 HTTP 源返回被篡改的 `.wasm` 字节，二进制 `run`/`selfcheck` 必须非零退出且输出含 `SHA-256`（fail-closed）。
11. **发行包 `serve` 的 Playwright 浏览器测试**：直接用 Playwright 打开打包二进制 `serve` 地址（带 token），断言故事模式打回（`data-testid="story-report-root"` 的 `data-overall="rejected"`）、修正后通过、中文表单改参数结论翻转、上游模型说明原文展示、逻辑搭建页根结论计算，收集并断言 0 页面报错。
12. **分级报告与本机保存/回查/清理闭环**（在隔离 `SIZHI_CONFIG_DIR` 下执行）：
   - 未开启保存（默认或 `sizhi config set save-reports off`）时，`selfcheck <包> --summary` 退出码符合自证结果（正例 `0`）、输出 `storage === "none"`、不含 `reportId` 且 `nextCall === null`，专用报告目录不创建；不带 `--summary` 的普通/compact/deduplicate 完整直出也不写报告文件；
   - `sizhi config set save-reports on` 后，`selfcheck <包> --summary` 输出 `storage === "file"` 与 32 位十六进制 `reportId`，专用目录 `reports-v1` 下生成对应文件；随后新起独立 CLI 进程 `sizhi report show <id>` 跨进程读回同一 `reportHash`、`sizhi report list` 列出该 ID；报告目录与文件权限仅属主可访问（POSIX 下组/其他用户权限位为 0）；
   - 开启保存时普通非 `--summary` 完整直出不得另落盘孤儿文件；关闭 `save-reports` 后 `report list` 返回空数组、`report show <id>` 拒绝按编号读取（提示用 `--file` 查看自有文件），`report clean --dry-run` 仍列出受管待清理项且零删除；`delete <id>` 不带 `--yes` 拒绝，`clean --yes` 只删受管报告文件、不碰自有导出文件与目录内非报告文件；
   - 已连接的 stdio MCP 在另一进程依次开启、关闭、重新开启保存时分别核验，实际新增文件数依次为 1、0、1。HTTP MCP 执行相同的会话回归。关闭时仍能读取内存命中项，不能从文件恢复已淘汰项。
   - 设置校验：`sizhi config set report-limit <正整数>` 生效，`0`/负数/非整数拒绝，`report-limit` 控制会话内 LRU 保留数量；MCP `reportView: "full"` 不挤占会话摘要名额，不同 MCP 会话不能互查编号。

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
