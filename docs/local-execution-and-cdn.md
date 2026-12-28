# 本地可执行程序打包、双资源模式与 CDN 实测记录

> 记录范围：单文件可执行打包选型 PoC、小首包/全量离线包、`install`/`serve`、免装 exe CDN 模式的实现方式与真实测试数据。体积与测试数值来自 macOS arm64 现场实测；Linux x64 / Windows x64 由 CI 构建矩阵负责构建，未在对应实机逐一复测的地方均如实标注。

## 1. 单文件可执行路线对比 PoC（限时实测）

构建方式：`scripts/build-exe.mjs` 先用 esbuild 将统一入口 `cli/sizhi.mjs` 与静态生成的 `glue-registry.mjs`（import 全部 84 个分包 glue 工厂）打成单个 CJS bundle（`platform: 'node'`、`format: 'cjs'`、minify），通过 esbuild `define` 注入版本号、打包标记与内嵌 `SKILL.md` 文本（可选 SQLite FTS5 运行时 `@sqlite.org/sqlite-wasm` 同样内联进单 bundle，并在运行时通过 `instantiateWasm` 钩子用从资源源读取的字节直接 `WebAssembly.instantiate`，绝不依赖二进制旁的 `.wasm` 文件路径；`graphology` 内存图也一并静态打包），并将 `import.meta.url` 替换为 `banner` 提供的 `__filename` file URL。`.wasm` 模型字节一律经共享 `WasmModelBridge` 从 `ResourceSource` 读入并传 `wasmBinary` 给 glue 工厂实例化（glue 不自行找 `.wasm` 路径）。

两种候选路线均实测（把二进制单独拷入 `/tmp` 隔离目录，`env` 仅给 `PATH=/usr/bin:/bin`、`HOME` 与本地 `SIZHI_RESOURCES_DIR`）：

| 指标 | Bun `--compile` | Node SEA（`postject` 注入 + macOS ad-hoc `codesign`） |
| --- | --- | --- |
| JS bundle 大小 | 4.35 MB（同一份 esbuild bundle） | 4.35 MB |
| 二进制大小 | **139.55 MB** | **120.60 MB** |
| 干净无 Node PATH `--version` | 退出码 0，输出 `0.3.0` | 退出码 0，输出 `0.3.0` |
| CLI `selfcheck` pass / reject | 退出码 0（`pass`） / 1（`rejected`） | 退出码 0（`pass`） / 1（`rejected`） |
| stdio MCP 官方 Client 握手 + `legal_run_model` | 通过（6 工具，`status:"ok"`） | 通过（6 工具，`status:"ok"`） |

**选型结论**：两者均跑通 WASM 与 MCP，按用户 Q4 规则选体积更小约 19MB、且直接使用 Node 官方运行时（与项目工具链一致）的 **Node SEA 单文件**作为正式路线，无需启用「内置 Node 便携包」兜底。代码仍保留对相邻 `resources/` 目录与标准 `../share/sizhi/resources` 的原生查找能力，供全量离线包直接使用单二进制。

依赖工具说明：`postject` 只在构建机使用（本机 PoC 装于 `/tmp` 隔离目录，不改项目 `package.json`/锁文件；CI 中 `npm install --no-save --package-lock=false postject` 临时安装）。CI 三平台矩阵配置见 `.github/workflows/build-exe.yml`（仅 `workflow_dispatch` 手动触发，只上传 workflow artifact，**不创建 GitHub Release、不部署 Pages**）。**验证边界**：本机完整实机验证为 macOS arm64；Linux x64 / Windows x64 只提供脚本与 CI 矩阵配置，未在本机实机运行验证。

## 2. 小首包与全量离线包（`npm run package:local`）

`scripts/package-local.mjs` 生成（暂存目录 `.cache/sizhi-packages/`，tar.gz 输出 `release-dist/packages/`，均 gitignore）：

- **小首包 `sizhi-<platform>-small.tar.gz`（实测 38.41 MB）**：仅含单文件二进制 `sizhi`（Windows 为 `sizhi.exe`）、`install.sh`、`install.ps1`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`SHA256SUMS` 与 `README-PACKAGE.txt`；不含 `resources/`、不含任何 `.wasm` 或模型 JSON。二进制在干净目录下自动落到 `CachedHttpSource`（默认基 URL 为 `https://king-ty.github.io/sizhi/`，可用 `--base-url` / `SIZHI_BASE_URL` 覆盖）。
- **全量离线包 `sizhi-<platform>-offline.tar.gz`（实测 130.52 MB）**：在小首包基础上多一个同级 `resources/` 目录（`model-data/` 仅含 `models-index.json`、`spec-packs/`、`corpus-*`、`resource-hashes.json`；`wasm/` 含全部 `.wasm`/`.mjs` 与 `wasm-packs.json`）。打包脚本与验收脚本均断言包内不存在 `manifest.json`、`catalog.json`、`summary.json`、`verification-vectors.json` 或任何 `precompute-*` 文件（无 `qa-data`）。

`npm run verify:exe` 实测全部通过（完整机器可读报告写到 gitignore 的 `release-dist/exe-verification-report.json`）：

- 无 Node PATH（`PATH=/usr/bin:/bin`）干净环境下 `--version` 返回 `0.3.0`；
- 小首包指向只含运行时资源的本地静态 HTTP 源：在线 `selfcheck` pass 退出码 0 / reject 退出码 1，`list`/`spec` 正常（`spec` 返回 `assumptions` 与 `externalFactsArr`）；
- **按需缓存**：缓存目录里只缓存了 **2/84** 个 `.wasm` 分包（首次自证实际发起 2 次 `.wasm` HTTP 请求），未一次性下载全部 84 个分包；客户端从未请求任何胖清单/预计算/向量 URL；
- **SHA-256 篡改拒绝**：HTTP 源篡改某个 `.wasm` 返回字节后，独立干净缓存目录下的模型运行以非零退出码失败并报告 `SHA-256` 校验失败（fail-closed，不写入坏缓存）；
- **离线缓存复跑**：关闭 HTTP 源（`server.listening === false`）后，`--offline` 用已缓存资源跑 `selfcheck` 仍 `pass`；同离线缓存环境（含无效 base URL）下官方 MCP stdio Client 完成握手、列出 6 个只读工具并自证 `pass`（同时验证离线缓存下 `legal_search`/`legal_check_gaps` 与已安装 `sqlite-fts5` 调用）；
- **真实二进制 `install` → MCP → `uninstall`**：二进制 `install` 写出的配置 `command` 为二进制绝对路径、保留原有其他 MCP 条目，写入 `SKILL.md`；直接拿该配置中的 `command`/`args` 用官方 MCP stdio Client 拉起服务并调用 `legal_run_model` 成功；`uninstall` 移除我方条目并清理 `SKILL.md`，保留用户原有条目；
- **全量离线包 `--offline`**：把离线包目录整体复制到新的隔离目录，断网环境带 `--offline` 跑 `selfcheck` 得 `overall: 'pass'` 且 `quote-verbatim` 检查 `ok:true`（法条原文逐字核验通过）；启动包内 `serve` 实测无 token 返回 401、带 token `/api/run` 正常返回模型真值。

## 3. `install` / `uninstall` 与 `serve` 设计要点

- `cli/install.mjs`：支持 `--scope user|project`（配 `--project-dir`）或显式 `--config`/`--skill-dir`（互斥，不默认写全局）、`--config-key`/`--agent`/`--executable`、`--dry-run`、`--yes`、`-y`、`--force`、`--json`。非交互环境必须传 `--yes` 才写盘；默认打印中文计划与重启 Agent 提醒。写入前备份到带时间戳的 `<配置>.sizhi-bak-<时间戳>`（永不覆盖、卸载后保留）并写安装记录 `<配置>.sizhi-install.json`（含条目与文件 SHA-256 哈希、`createdConfigFile`）；只合并指定 `configKey` 的 `sizhi` 键，保留其他条目与 CRLF/缩进；非法 JSON 拒绝写入。有记录且未改动的条目可直接更新（升级二进制路径无需 `--force`）；来历不明或已改动的同名配置/Skill 默认拒绝覆盖（`--force` 或交互确认才覆盖并备份）。`SKILL.md` 与 3 个示例由构建期内嵌进单文件二进制（`__SIZHI_EMBEDDED_SKILL_EXAMPLES__`），保证发行包二进制在任意目录都能完整安装 Skill 与示例。卸载锁定单一目标：未改动项正常移除，被改动或无记录项只给「保留/清除」两档（默认保留并逐项列出，`--force` 清除），原有配置文件永不删除，仅本次安装新建且卸载后为空的配置文件移除，备份文件保留供用户查阅。
- `cli/serve.mjs`：强制回环绑定（非 `127.0.0.1`/`localhost`/`::1` 直接拒绝启动）；`/api/*` 与 `/mcp` 无有效 token 返回 401；token 支持 `Authorization: Bearer`、`x-sizhi-token` 或页面 URL 查询参数；会话文件权限 `0600`。MCP 端点用官方 `StreamableHTTPServerTransport` 无状态模式（`sessionIdGenerator: undefined`、`enableJsonResponse: true`），每请求配独立 `McpServer` 与共享运行时依赖；`/api/run`、`/api/selfcheck` 与本地 CLI 输出 JSON `deepEqual` 一致（`rejected` 也是 HTTP 200 正常结论）。

## 4. Agent 免装 exe 的 CDN 模式（`npm run verify:cdn`）

入口 `client/index.mjs`（导出 `createSizhiRemoteClient` 与 `runRemoteCli`；同时单文件 `sizhi` 内置 `sizhi remote` 子命令）底层走 `adapters/node-remote-client.ts` → `adapters/remote-runtime.ts` → 共享 `WasmModelBridge` 与 `lib/app/` 用例层：

- **磁盘缓存模式**（传 `--cache-dir`）：`CachedHttpSource` 落盘缓存 + SHA-256 校验 + `--offline` 断网复跑；glue `.mjs` 从校验后的本地缓存路径加载。
- **纯内存模式**（`--memory` 或程序内 `useMemoryCache: true`，不传 `--cache-dir` 且不带 `--offline` 时的默认行为）：`FetchResourceSource` + `HashVerifyingMemorySource`（用全局 `crypto.subtle` 计算 SHA-256 对照 `resource-hashes.json` 校验后才缓存内存）；glue `.mjs` 因零外部 import 直接经 `data:text/javascript;base64,...` ESM URL 在内存中 `import()`，**完全不写磁盘文件**（`--offline` 只支持磁盘缓存模式，纯内存跨进程无状态故诚实拒绝 `--offline`）。

`npm run verify:cdn`（已作为单测 `tests/unit/cdn-client.test.mjs` 纳入 `npm run verify`）在无任何本地 `public`/`resources` 的干净临时工作目录下指向只含运行时资源的静态 HTTP 服务实测通过：模型搜索、`getModelSpec`（参数名仍 `p0`）、`run`（35 日 `established`、15 日 `negated`）、`selfCheck`（`pass` 与 `rejected` 均正确、含 `reportHash`）、`verifyQuote`（合法引文过、篡改引文拒），磁盘模式与纯内存模式连续重跑 `.wasm` 下载数零增长，纯内存模式工作目录新增文件数为 **0**，全程 `qa-data`/胖清单/预计算/向量请求数为 **0**。

## 5. 公网资源同步与版本匹配说明

- 小首包二进制与 CDN 远程客户端默认把 `https://king-ty.github.io/sizhi/` 作为静态资源基 URL，可通过 `--base-url` 或环境变量 `SIZHI_BASE_URL` 指向任意镜像静态站。
- 客户端要求资源站提供运行时目录结构：`model-data/models-index.json`、`model-data/spec-packs/`、`model-data/resource-hashes.json` 及对应的 `wasm/` 分包。若目标静态站尚未部署包含这些文件的新版 Pages，客户端会返回明确的中文 404 提示并 fail-closed，不会回退读取旧格式胖清单或预计算数据。
- 公网端到端可用性取决于两件事同步完成：① GitHub Release 上存在与 `config/artifacts.json`（`releaseTag`/`assetName`/`sha256`）匹配的机器产物包；② 基于同一版本代码与运行时资源构建的 Pages 已部署上线。两者对齐后，小首包在线按需缓存、CDN 远程客户端与断网 `--offline` 复跑即可直接指向公网地址使用。
