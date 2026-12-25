# 贡献指南

## 开发环境

- Node.js 22.13 或更高版本（推荐 Node 22 LTS / 24）与 npm；
- Lean 4 与 `lake`（版本与上游 `upstream/lean-cn-law/lean-toolchain` 一致）——仅用于构建期桥接提取与预计算，浏览网页本身不需要安装 Lean；
- 构建 WASM（模型现场直调与 Z3 帮出题）需要 Emscripten SDK，以及 Python 3（Z3 `mk_make.py` 构建脚本用，可用环境变量 `PYTHON` 指定解释器路径）。

## 常用命令

```sh
npm ci
npm run build:models                        # 运行构建期桥接，从 submodule 真实执行上游模型并生成静态数据包
EMSDK_ROOT=/path/to/emsdk npm run build:wasm     # 交叉编译上游模型 + 桥接到 public/wasm/（首次自动拉取 Lean 运行时/头文件缓存到 .cache/）
EMSDK_ROOT=/path/to/emsdk PYTHON=python3 npm run build:z3-wasm  # 交叉编译单线程 Z3 到 public/wasm-z3/（首次自动克隆 Z3 源码并编译静态库，耗时数分钟）
npm run dev                                 # 本地开发预览
npm run verify                              # 类型、lint、单测、隐私检查、桥接冒烟、WASM/原生对拍与构建检查
npm test                                    # 运行单元测试
npm run test:e2e                            # Playwright 端到端测试（跑纯静态构建产物 dist-web）
```

### WASM 构建环境变量

- `EMSDK_ROOT`：Emscripten SDK 根目录（脚本据此定位 `emcc`/`em++`/`emar`、LLVM 目录与 `.emscripten` 配置，也可直接用 `EM_CONFIG` + `PATH` 提供 `emcc`）。
- `Z3_SRC_DIR`：可选，已有 Z3 源码检出路径；缺省自动克隆到 `.cache/z3-src`。
- `PYTHON`：可选，执行 Z3 `scripts/mk_make.py` 的 Python 解释器（默认 `python3`）。
- `LEAN_RT_SRC_DIR` / `LIBUV_INCLUDE_DIR`：可选，离线环境下直接提供 Lean `src/` 目录（含 `runtime/`、`util/`）与 libuv `include/` 目录，避免自动从 GitHub 拉取缓存。

## 上游依赖升级

不要直接在 `upstream/lean-cn-law` 内改文件。使用：

```sh
npm run upstream:sync -- --to <上游40位commit>
```

脚本会更新 submodule 到指定版本、重算并核对 `config/upstream.json` 的语料哈希与引文，并输出模型输出变化摘要供人工审阅后再提交。

## 许可与协作注意

本项目代码采用 `MITNC-1.1`（`LicenseRef-MITNC-1.1`，见 `LICENSE`）。提交即表示你同意按该许可证授权你的贡献并保留相应声明。请勿提交上游源码拷贝（submodule 除外）、商业法律数据库内容或任何个人/内部敏感信息。

关于 AI 工具使用的中性提示：依据 `LICENSE`（MITNC-1.1）§2 关于 Covered Artifact 与 Excluded Party 的约定，请自行确认所用的开发/AI 工具服务是否属于该许可条款所列的 Excluded Party，避免明知地把本项目的 Covered Artifact 提供给 Excluded Party 使用或处理。
