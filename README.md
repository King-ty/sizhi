# rule-sandbox — 草案 vs 上游法律模型对撞工作台

把一段新规则草案（用表单生成规则 IR）与上游 `lean-cn-law` 的真实 Lean 法律模型放在一起对照，自动寻找两边结论冲突的具体场景，并用中文白话反例与上位法逐字原文展示。

- 本地优先：所有规则编辑与对撞计算都在浏览器内完成，草案文本不上传到任何服务器；草稿自动保存在本机浏览器 `localStorage`，也可导出 JSON 备份。
- 法源可核：每个接入模型的引文都在构建期逐字核对上游锁定语料（仅去空白、标点严格），语料文件 `SHA-256` 锁定在 `config/upstream.json`；不一致时构建失败（fail-closed）。
- 诚实分级：报告明确区分「已穷举全域」「反例已确认（非全域无冲突证明）」「本轮未发现冲突」，不把未证明的范围写成已证明。

## 当前状态

本项目处于本地第一版构建阶段，尚未对外公开发布。许可采用 **MITNC-1.1**（`LicenseRef-MITNC-1.1`，见 `LICENSE`），第三方与上游声明见 `THIRD_PARTY_NOTICES.md` 与 `SECURITY.md`。

## 三种使用与部署方式（同一份静态构建产物）

1. **纯静态网页（GitHub Pages 等）**：执行 `npm run build` 得到 `dist-web/` 静态目录，发布到 GitHub Pages（`.github/workflows/pages.yml` 手动触发）或任意静态托管；
2. **本地使用**：`npm ci` 后执行 `npm run dev`（开发预览）或 `npm run build && npm start`（构建后本地预览），无需后端服务；
3. **自有服务器 / 内网静态部署**：把 `dist-web/` 放到任意静态 Web 服务器（如 Nginx），只需确保 `.wasm` 文件的 `Content-Type` 为 `application/wasm`（默认单线程 WASM 不需要特殊 COOP/COEP 头）。

## 开发与验证

环境要求：Node.js ≥ 22.13（本工程在 Node 24 上开发验证）与上游工具链对应的 Lean 4（读取上游 `upstream/lean-cn-law/lean-toolchain`；仅构建期桥接需要 Lean，运行网页不需要）。

```sh
npm ci
npm run build:models     # 编译并执行上游真实模型，生成预计算结果包（输出在 public/model-data/，不进 git）
npm run dev              # 本地开发
npm run verify           # 类型、lint、单测、隐私检查、桥接冒烟与构建检查
npm run test:e2e         # Playwright 端到端测试
```

上游版本通过 git submodule 固定（`upstream/lean-cn-law`）。升级上游请用 `npm run upstream:sync -- --to <commit>` 手动升级并审阅差异报告，不要直接修改 submodule 内文件。
