# 交付物校验

## 选择发行规格

| 规格 | 使用场景 | 本地必需内容 |
| --- | --- | --- |
| `small` | 小首包 | 应用和网页外壳，资源首次使用时取得 |
| `standard` | 标准离线包 | 模型索引、原始参数、锁定语料、Lean 模型运行时、Scan、关系图、上位法依据 |
| `sqlite` / `z3` / `proof` | 独立扩展 | 对应引擎的索引、执行文件和数据。启用时还需兼容的基础组件 |
| `full` | 完整离线包 | 标准版加三个扩展，缺少任一必需项就停止 |
| `developer` | 构建与回归 | 标准版、SQLite 和 Z3。`--include-qa` 额外检查开发验收文件 |

模型运行和证明是两个组件。缺证明引擎时仍能运行模型。`legacy` 只用于检验早期模型、语料和分包，不满足标准版要求。

## 构建与检查

```sh
npm run build:models
npm run build:wasm
npm run build:z3-wasm
npm run prepare:vendor -- --profile standard
npm run prepare:vendor -- --profile developer --include-qa
npm run verify:resources
npm run package:local
npm run verify:exe -- --profile standard
npm run verify:exe -- --profile small
```

`prepare:vendor` 只读本地文件，不触发下载。传入 `--dir` 可检查独立目录。`verify:resources` 在新目录逐件移除必需文件、阻断网络、模拟不完整输入和损坏分包。传入 `--pinned <归档文件>` 还可对照已锁定发行包。清单不代表安装状态，已安装也不代表当次运行加载过引擎。

`package:local` 生成小首包及标准离线包。传入 `--with-sqlite-pack` 另行生成兼容的 SQLite 导入包并启用相关验收。`--profile full` 要求证明组件已构建。通过 `npm run package:artifacts -- --profile developer --include-qa` 制作本地开发资源包，正式运行资源包不得带 QA。生成器会回读新归档，不会上传或修改下载锁。

## 校验与导入

- `model-data/resource-hashes.json` v2 中每个文件关联一个组件。`hashes` 保留 SHA-256 映射，`files` 声明大小、格式和归属，`components` 给出依赖，`stats` 来自索引。额外核对各目录索引指向的参数、语料、WASM、图和 SQLite 分片。
- 清单的规范化摘要检测内容变化。真实性依赖可信渠道给出的归档摘要、锁定配置或事先取得的清单摘要。不能凭同一下载位置提供的自校验值确定发行者身份。
- `npm run fetch:artifacts` 显式获取仓库锁定包。`--archive <文件> --sha256 <可信摘要> --profile <规格> --dir <目录>` 可导入本地归档。路径、文件类型、提交、清单和引用完整性在切换前核对。切换遇到文件占用会恢复原目录。
- 仓库锁定的 v0.4.0 资源包包含旧版模型、语料、运行时和 Z3，缺少当前标准规格中的 Scan、关系图与上位法依据。CI 只取其单独校验的 Z3，模型和运行时由源码构建。使用当前发行版应从源码构建或提供匹配的可信新包。不能把旧包当作更新后的标准版发布。
- 编译时重映射本机源路径，发行前扫描生成物和解压后的数据，包括注入可执行文件的 JavaScript。旧对象缓存需要重建。`SHA256SUMS` 覆盖包内文件，归档旁另附摘要。扫描只覆盖已定义的路径与凭据模式。

## 更新已用资源

`sizhi resources update --base-url <可信地址> --cache-dir <缓存目录> --json` 读取该来源的新清单。用过的内容按新摘要逐一复核，复用仍然匹配的字节。需要重新取得的只有已用且发生变化、缺失或损坏的文件。未选择的扩展不会因此安装。若只允许导入本地副本，在命令后加 `--from-dir <已验证的资源目录> --identity <可信清单摘要>`，这条路径不会联网。

缓存中的目标清单与来源绑定。显式换源先解析新来源，之后内容相同的文件可以复用。断网时指定与上次相同的 `--base-url` 和 `--cache-dir`。同一进程中开始的计算沿用开始时的清单，不能在途中读取不同版本。纯静态网页按载入时的清单检查本地内容，清单变化时只补齐已用的基础资源。隐私浏览或空间不足时仍可使用经校验的内存内容。

使用记录仅包含资源相对路径、内容摘要、上游提交与格式版本。它不含检索词、输入、报告、时间线或调用参数。只读安装若不能写记录，仍可运行已有资源。
