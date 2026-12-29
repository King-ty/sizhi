# 第三方声明与许可说明

本项目自身的源码与文档采用 **MITNC-1.1**（见 `LICENSE`，SPDX: `LicenseRef-MITNC-1.1`）。以下第三方组件按其各自许可证独立授权：

## 1. 上游法律模型库 `lean-cn-law`

- 仓库：`https://github.com/lean-cn-law/lean-cn-law`
- 引入方式：git submodule，位于 `third_party/lean-cn-law`，固定于 `config/upstream.json` 中记录的 commit。
- 许可证：**Apache License 2.0**（上游仓库自带 `LICENSE` 全文，位于 `third_party/lean-cn-law/LICENSE`）。
- 边界说明：上游源码与文件保留其原有 Apache-2.0 授权，不并入本项目 MITNC-1.1；本项目不将上游 `.lean` 源码文件复制进本项目源码文件，仅在构建期通过 submodule 编译上游模块、提取签名并生成调用包装，再把上游模型 `.c` 编译产物交叉编译进本地运行的 `.wasm` 模块供本地核验调用。上游语料为官方公布的中国法律法规规范文本。

## 2. Z3 定理证明器（本地源码交叉编译为单线程 WASM）

- 项目：Z3 Theorem Prover（Microsoft Research，`https://github.com/Z3Prover/z3`）
- 引入方式：构建脚本 `scripts/build-z3-wasm.mjs` 从 `config/z3.json` 固定的官方 Z3 tag 获取 C++ 源码，使用官方 `Z3_SINGLE_THREADED` 与 `Z3_POLLING_TIMER` 选项交叉编译为单线程静态库，再链接本项目自有的薄 C++ 桥接层 `bridge/z3/z3_bridge.cpp`，产出 `public/wasm-z3/z3_bridge.wasm`（不依赖 npm `z3-solver` 包，不使用共享内存）。
- 许可证：**MIT License**（以 Z3 官方仓库 `LICENSE` 原文为准）。

## 3. Web 前端工程依赖（构建期）

- React / React DOM（MIT）、Vite（MIT）及开发工具链 TypeScript、Playwright（Apache-2.0）、oxlint/oxfmt（MIT）等，具体版本由 `package-lock.json` 锁定，各包许可证见其各自包内声明。

## 4. Lean 4 编译器与运行时

可选证明组件链接原版内核，构建时从锁定的 Lean 源码适配 `Lean/Replay.lean`（Copyright 2023 Kim Morrison，Apache-2.0）。适配保留声明、构造子与递归子检查，调整命名空间和报错并移除旧版兼容入口。`LeanExport.Parse` 负责解析声明。生成文件保留上游版权声明。

- 项目：Lean 4（`leanprover/lean4`，当前上游工具链版本 `v4.36.0`）
- 许可证：Apache License 2.0（另含其自身第三方组件声明，见上游 `LICENSE` 文件）。
- 另：模型 WASM 链接时使用 Emscripten 系统库（含 musl libc 等，其许可以 Emscripten 上游声明为准）；libuv 头文件仅用于编译期类型声明（MIT 许可，`libuv/libuv`）。

## 5. Emscripten（构建期交叉编译工具，仅开发/构建环境使用）

- 项目：Emscripten SDK（`emscripten-core/emsdk`）
- 许可证：MIT / UIUC 双许可（以 emsdk 仓库内 `LICENSE` 为准）。仅用于构建阶段，不作为运行时依赖分发到最终网页产物之外的宿主环境。

## 5A. 全文检索与内存图依赖

- `graphology`（0.26.0，精确锁定）：许可证 **MIT**，用于内存图 `MultiDirectedGraph` 构建与深度受限路径查询。
- `@sqlite.org/sqlite-wasm`（3.55.0-build1，精确锁定）：npm 包装代码许可证为 **Apache-2.0**，其内嵌的 SQLite 引擎本体属于 **公有领域（Public Domain）**，详见 `node_modules/@sqlite.org/sqlite-wasm/LICENSE.md`。仅在用户一键安装/启用 SQLite FTS5 检索引擎时加载，默认 `scan` 检索引擎不使用它。

## 6. Agent 协议与校验依赖（CLI / MCP 工具侧）

- `@modelcontextprotocol/sdk`（Model Context Protocol 官方 TypeScript SDK）：许可证 **MIT**，仅在本地 CLI/MCP stdio 服务端使用，不打包进浏览器网页产物。
- `zod`（TypeScript schema 校验库）：许可证 **MIT**，用于 MCP 工具入参校验。具体版本由 `package-lock.json` 锁定。

## 7. 快照压缩、加密与构建依赖

- `fflate` 0.8.4 (MIT) 提供 ZIP 读写，`age-encryption` 0.4.0 (BSD-3-Clause) 提供可选的整包密码加密。
- `@noble/hashes`、`@noble/curves`、`@noble/ciphers`、`@noble/post-quantum` 与 `@scure/base` 使用 MIT 许可。版本由 `package-lock.json` 锁定。
- `esbuild` 0.25.12 (MIT) 仅用于构建，包括可移植程序与 Worker。
- `postject` 1.0.0-alpha.6 和 `commander` 9.5.0 均采用 MIT 许可，只在构建机上注入单文件程序。
- 源码安装后可在 `node_modules/<包名>/LICENSE` 查看对应许可原文。网页和本地发行包在构建时由 `scripts/license-notices.mjs` 把上述运行依赖的许可原文附在本节后。
