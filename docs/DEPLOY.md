# 三种部署与使用手册

本项目**没有后端计算服务**。规则 IR 求值、模型结果查询/直调和 Z3 求解都在用户浏览器内完成，因此「纯静态网站」「本地自用」「自有服务器部署」共用同一份 `dist-web/` 构建产物。

## 准备构建产物

在已安装 Node.js ≥ 22.13 与上游工具链对应 Lean 4 的机器上：

```sh
npm ci
npm run build:models    # 编译并运行上游真实模型，生成预计算 JSON 包（写入 public/model-data/）
npm run build:wasm      # 编译浏览器 WASM 现场直调模块（需 Emscripten，输出到 public/wasm/）
npm run build           # Vite 打包纯静态网页到 dist-web/（自动包含 public/ 下的模型包与 .wasm）
```

生成的模型 JSON 与 `.wasm` 构建产物不进入 git 历史（`.gitignore` 已排除 `public/model-data/`、`public/wasm/` 与 `dist-web/`）。

## 方式一：GitHub Pages 纯静态托管

1. 仓库推送到你自己的 GitHub 仓库（**本项目当前刻意只在本地，未执行此步骤**）；
2. GitHub 仓库设置 `Settings → Pages` 选择 `GitHub Actions` 作为来源；
3. 在 `Actions` 页手动运行 **`Deploy static web app to GitHub Pages`** 工作流（`pages.yml` 故意设置为仅手动触发，不会每次 push 自动发布）；
4. 工作流把 `SANDBOX_WEB_BASE` 设置为 `/<仓库名>/`，构建的静态包可以直接放在项目子路径下工作。

## 方式二：用户本地自用

```sh
npm ci
npm run dev
```

打开终端给出的本地网址即可。若已生成 `dist-web/`，也可以运行 `npm start`（Vite 本地静态预览）。

- 草稿自动保存在当前浏览器的 `localStorage`；
- 可通过「草稿备份与恢复」导出/导入 JSON 备份（格式标识 `format: "rule-sandbox-backup"`）；
- 浏览器存储不加密，请勿在未获授权共用电脑上保存未公开草案。

## 方式三：自有服务器 / 内网静态部署

将 `dist-web/` 整体上传到任意静态 Web 服务器（Nginx、Caddy、对象存储静态网站或纯静态容器镜像）：

- **无需 Node、Python 或 Lean 后端运行环境**；
- 唯一必要的配置：` .wasm ` 文件响应头 `Content-Type: application/wasm`（Nginx 新版 mime.types 默认包含；如用 `python3 -m http.server` 测试也请确认 `.wasm` 返回 `application/wasm`）；
- 默认使用**单线程** WASM（模型与 Z3），因此**不需要**配置 `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` 特殊响应头；
- 用户浏览器里的草案内容不会发往服务器（可在浏览器开发者工具 Network 面板验证：除加载静态 `.html/.js/.css/.json/.wasm` 外无其它请求）。

## 证据与数据版本溯源

每次构建的 `model-data/manifest.json` 和导出的报告都记录上游 `lean-cn-law` 的 40 位 commit。可通过 `npm run upstream:sync -- --to <sha>` 手动升级并核对变化后再发布新版本。
