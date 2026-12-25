# 贡献指南

## 开发环境

- Node.js 22.13 或更高版本（推荐 Node 22 LTS / 24）与 npm；
- Lean 4 与 `lake`（版本与上游 `upstream/lean-cn-law/lean-toolchain` 一致）——仅用于构建期桥接提取与预计算，浏览网页本身不需要安装 Lean；
- 如需构建模型 WASM 现场直调模块，需要 Emscripten SDK（通过环境变量 `EMSDK` 或 `PATH` 指向，不在仓库内写死绝对路径）。

## 常用命令

```sh
npm ci
npm run build:models    # 运行构建期桥接，从 submodule 真实执行上游模型并生成静态数据包
npm run dev             # 本地开发预览
npm run verify          # 类型、lint、单测、隐私检查与构建检查
npm test                # 运行单元测试
```

## 上游依赖升级

不要直接在 `upstream/lean-cn-law` 内改文件。使用：

```sh
npm run upstream:sync -- --to <上游40位commit>
```

脚本会更新 submodule 到指定版本、重算并核对 `config/upstream.json` 的语料哈希与引文，并输出模型输出变化摘要供人工审阅后再提交。

## 许可与协作注意

本项目代码采用 `MITNC-1.1`（`LicenseRef-MITNC-1.1`，见 `LICENSE`）。提交即表示你同意按该许可证授权你的贡献并保留相应声明。请勿提交上游源码拷贝（submodule 除外）、商业法律数据库内容或任何个人/内部敏感信息。
