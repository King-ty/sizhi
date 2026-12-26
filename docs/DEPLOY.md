# 部署与使用手册

司直**没有后端计算服务**。模型真值、连接公式求值、消元重算、法条核对和 Z3 求解全部在用户本地（浏览器 WASM / 本地 Node WASM / 本地原生可执行）完成。网页三种部署方式共用同一份 `dist-web/` 静态构建产物。

## 准备构建产物

### 方式 A：从锁定公开 Release 拉取预编译产物（推荐，无需 Lean/Emscripten）

```sh
npm ci
npm run fetch:artifacts
```

`fetch:artifacts` 按 `config/artifacts.json` 记录的 `releaseTag`/`assetName`/`sha256` 从 GitHub Release 下载（公开仓免登录、无需 `gh`、无需 token；有 `GITHUB_TOKEN` 时自动改用 `gh release download`），做以下 fail-closed 校验后才安装到 `public/`：

- 压缩包每个成员路径必须在 `model-data`、`wasm`、`wasm-z3` 三个允许目录内，拒绝绝对路径、`..` 穿越与异常文件；
- 压缩包 SHA-256 与 `config/artifacts.json` 一致；
- 解压后包含必需文件（`manifest.json`、`corpus-bundle.json`、`corpus-registry.json`、`wasm/bridge_models.wasm`、`wasm-z3/z3_bridge.wasm`）；
- `manifest.json` 的 `upstreamCommit` 与 `config/upstream.json` 及产物配置一致。
产物包同时包含全部分包 `wasm-packs.json`/`bridge_models_pN.*`、精简可算清单 `manifest.json`、全库目录 `catalog.json`、全语料分包 `corpus-packs/`。这些生成的大文件不进入 git 历史（`.gitignore` 排除）。

### 方式 B：从源码全量构建（开发者/发布者）

```sh
git submodule update --init third_party/lean-cn-law
npm ci
npm run build:models                       # 补编上游缺失模块、全库分片提取、编原生桥接 .cache/bridge/bin/bridge_native、跑样本并生成模型/语料数据
EMSDK_ROOT=<emsdk路径> npm run build:wasm    # 复用 .cache/wasm-build 中 runtime/Init 静态库缓存，交叉编译懒加载 WASM 分包（单包 ≤15MB）与 wasm-packs.json
EMSDK_ROOT=<emsdk路径> npm run build:z3-wasm # 单线程 Z3 WASM
node scripts/gen-demo-stories.mjs           # 用真实 WASM 运行生成/校验演示故事与示例包（写 web/selfcheck-demos.ts 与 examples）
```

构建产物都写入 `public/model-data/`、`public/wasm/`、`public/wasm-z3/`（均被 `.gitignore` 排除）。打包 Release 产物时用 macOS 安全命令避免 `._` 扩展属性文件触发路径白名单：
`COPYFILE_DISABLE=1 tar --no-xattrs -czf sizhi-artifacts-<版本>.tar.gz -C public model-data wasm wasm-z3`。

## 方式一：GitHub Pages 纯静态托管

1. 仓库地址 `https://github.com/King-ty/sizhi`，Pages 地址 `https://king-ty.github.io/sizhi/`（Settings → Pages 来源选 GitHub Actions）。
2. 在 Actions 手动运行 **`Deploy static web app to GitHub Pages`**（`pages.yml` 仅 `workflow_dispatch`，push 不自动发布）。
3. `pages.yml` 不做上游 Lean 编译：只 `npm ci` → `npm run fetch:artifacts`（拉与 `artifacts.json` 锁定一致的预编译产物）→ `SANDBOX_WEB_BASE=/<仓库名>/ npm run build`（Vite 静态打包到 `dist-web/`）→ `upload-pages-artifact` + `deploy-pages`。因此发布前必须先把 `config/artifacts.json` 更新到对应 Release 且 SHA-256 匹配。
4. CI（`.github/workflows/ci.yml`）对每次推送到 `main` 运行全量核验：缓存上游 `.lake/build`、原生 `.o`、分片提取与 WASM `.o` 缓存和 emsdk；在 Linux 原生编译桥接与交叉编译 WASM 分包后执行 `npm run verify`（含原生/WASM 全量向量对拍）与 Playwright e2e，冷缓存限时 240 分钟。

## 方式二：用户本地自用

- `npm run dev`（开发服务器），或 `npm run build && npm start`（Vite 预览），或 `npm run build && npm run preview:static`（零依赖静态服务 `serve-dist.mjs`，默认端口 4179）。
- 草案编辑草稿自动保存在浏览器 `localStorage`（键含 `rule-sandbox` 兼容标识），备份 JSON 文件未加密请自行保管；「Agent 自证演示」页论据包输入框只存页面内存，不写入 `localStorage`。

## 方式三：自有服务器 / 内网静态部署

把 `dist-web/` 放到任意静态服务器（Nginx、Caddy、对象存储静态网站等）：

- 只需保证 `.wasm` 响应 `Content-Type: application/wasm`、`.mjs` 响应 JavaScript MIME、`.json` 正常可访问；
- 模型与 Z3 均使用单线程 WASM，不需要 COOP/COEP 特殊响应头，不需要 `/api` 路由（自带 `serve-dist.mjs` 对 `/api` 明确返回 404）；
- 所有核验数据与参数不出浏览器（Network 面板只会看到静态文件加载请求）。

## 版本溯源

`manifest.json`、`catalog.json`、`wasm-packs.json` 和自证报告都记录上游 40 位 commit（与 `config/upstream.json` 一致），逐字引文记录来源语料文件与 SHA-256。升级上游用 `npm run upstream:sync -- --to <sha>` 手动执行并审阅差异报告。
