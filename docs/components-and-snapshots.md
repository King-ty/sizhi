# 组件、离线发行与核验快照

## 如何选择

| 交付形式 | 初始能力 | 应准备的内容 |
| --- | --- | --- |
| 小首包 | 程序与网页，按用量取所需资源 | 首次使用需要可访问的同版资源源。已有有效缓存时可离线复用 |
| 标准离线包 | 原版 Lean 模型运行、论据自证、Scan、语料、关系图、上位法依据 | 整体解压，保留程序旁的 `resources/` |
| 独立扩展包 | SQLite FTS5 检索、Z3 辅助求解、Lean 证明，可逐个部署 | 同一发行构建声明的对应扩展，每种一个 `.tar.gz` |
| 完整离线包 | 标准版加三种扩展 | 除基础资源外，构建时还要求全部扩展就绪 |

模型运行时一直属于基础能力。证明扩展负责新命题的内核复查，没装时仍可执行已有模型。Z3 提供候选反例，结论还要经过原模型核对。每个包都以当前程序的版本、上游提交和固定文件摘要为准。未声明的扩展要随程序升级后才能用。

## 本机组件和检索偏好

```sh
sizhi component status --json
sizhi component install sqlite --dry-run
sizhi component install sqlite --yes --set-default
sizhi component install proof --from-file proof-pack.tar.gz --yes --offline
sizhi component update z3 --yes
sizhi component remove sqlite --yes
sizhi config get
sizhi config set search-engine scan
sizhi search 行政许可 --engine sqlite-fts5 --limit 5 --json
```

把示例文件名换成对应的扩展包。`install`、`update` 支持在线和 `--from-file`，仅导入清单明确允许的普通文件，核对内容、大小和版本后才替换。原 `search-engine status` 与 `search-engine install sqlite` 入口保留。`--dry-run` 只给预览。写操作在非交互终端必须传 `--yes`。安装后，交互终端会询问是否修改默认检索。脚本不传 `--set-default` 就保留原偏好。

- 初始使用 Scan 扫描原文。SQLite FTS5 按 BM25 排序，命中候选和次序都可能变化。Lean 模型计算不受影响。
- 单次显式选择优先。指定 SQLite 缺件、损坏或语料版本不符时结束并解释原因。仅由偏好选中时可回到同版 Scan，并在 `engineFallback` 中说明原因。修复后原偏好重新生效。
- CLI、MCP、HTTP 和本地组件管理使用相同用户配置。独立静态站只使用当前站点的浏览器缓存与偏好。浏览器清理站点数据后需重新设置。网页在“组件管理”中查看状态、安装、更新或移除独立组件。
- 仅移除独立安装或下载的对应资源，不移除发行包内置文件和其他组件。切换版本时，正在使用旧资源的任务可先完成。不维护历史资源仓库。保留旧结论的复算能力需要另备快照和兼容宿主。
- `--offline` 遵循[缺件授权流程](../README.md)。导入本地匹配的扩展无需联网。快照的原环境复算只从归档读取依赖。

## 保存一次核验

网页完成“审阅论据包”后可选择保存快照。终端用户可执行以下命令。`--report` 可选，指向同一输入完整的自证 JSON 报告。生成时会独立重算，若与提供的报告不符则停止。

```sh
sizhi selfcheck input.json --compact > report.json
sizhi snapshot save input.json --report report.json
```

1. 默认只保存运行环境、实际用过的资源、输入与报告摘要。没有原始论据包、卷宗、报告正文或运行日志。资源名称与摘要仍可能提供线索。请另外保管原始输入。
2. 勾选完整快照后会包含原始论据包及完整报告，可能包含敏感材料。用户可选择明文 ZIP 或密码加密的 `.zip.age`。明文能被持有文件的人直接读取。密码丢失后无法恢复。
3. 在本机确认范围、加密和文件名。终端使用无回显输入，在最后确认后独占创建文件及 `.sha256` 旁文件，拒绝覆盖。网页优先使用系统文件选择器。缺少该功能的浏览器按其下载设置处理，需要分别点击“保存快照”和“另存文件摘要”，并核对实际下载位置。取消或拒绝前不会自动保存。
4. 将独立 SHA-256 摘要保存在另一可信位置。外部摘要用于比对收到的文件。只有摘要无法恢复丢失的输入、资源或密码，也无法确认谁出具了报告。

仅当用户明确要求保存某次核验，Agent 才可带原请求及该次 `reportHash` 调用 `legal_request_snapshot`，或将论据包送到 `sizhi snapshot request --stdin --user-requested --report-hash <64位指纹>`。六个原工具保持只读。独立请求只会尝试打开本机一次性确认页，五分钟后失效。无本机通道、拒绝、超时、取消或失败均应停止。不要自动重试。Agent 不能指定路径、接收密码、代替用户确认或留存快照。`download_requested` 表示用户已请求保存，实际落盘由用户核实。

## 复算和比较

```sh
sizhi snapshot replay review.sizhi.zip --receipt review.sizhi.zip.sha256 --input input.json --offline
sizhi snapshot replay review.sizhi.zip.age --receipt review.sizhi.zip.age.sha256 --offline
sizhi snapshot replay review.sizhi.zip.age --receipt review.sizhi.zip.age.sha256 --current
```

也可用 `--sha256` 指定另存的外部摘要。复算带密码的快照需要本机交互终端或网页。先检查外部文件摘要，再按需解密。宿主检查归档目录、来源、程序和每份依赖的摘要，环境包还会核对补入的原输入。原环境在独立 Worker 中运行，按名称请求归档内受信任的依赖，不读取本机语料、不下载缺件、不调用归档中的原生程序。运行有时间和资源上限。

`matching` 表示重算与归档相符。即使一致，`report.overall` 也可能仍是 `rejected`。在保留 `reportHash` 语义的同时核对结构化完整报告、检查项、关键前提、版本和语料摘要。`--current` 另用当前程序及资源复核，当前资源获取遵循本机联网偏好。`current.changed` 给出报告差异，`current.environmentChanged` 单列版本、程序与资源目录差异。原环境不符时拒绝展示成功。命令返回 0 表示复算一致，1 表示当前报告有差异，2 表示输入、文件、执行或授权失败。

兼容宿主只信任随构建固定的来源摘要和 `config/snapshot-origins.json` 明确列出的历史发行来源。发行维护者应在可信构建完成后用 `npm run snapshot:origin` 取得摘要，审查后将需要继续支持的旧版来源加入下一版。不要从未知快照提取摘要作为信任依据。未受支持的版本需使用对应的可信发行宿主。跨平台前提是宿主支持相同发行来源和快照格式。

## 复验发行

```sh
npm run package:local -- --with-extensions --with-sqlite-pack
npm run verify:exe
npm run package:local -- --profile full
npm run verify:exe -- --profile full
# 单独构建其中一个扩展时
npm run package:artifacts -- --profile proof
```

这些命令只构建和检查本地产物。发布前需要与上游、版本匹配的已校验资源。小首包、标准离线版和完整离线版各自核对包内清单。`--with-extensions` 同时生成三种独立扩展，验收时通过本地 HTTP 源安装，再关闭源并分别导入、更新、使用和移除。`--with-sqlite-pack` 额外提供旧入口使用的 SQLite 包。不要把本地打包报告、核验数据或快照加入版本库。

```sh
node --test tests/unit/components.test.mjs tests/unit/snapshot.test.mjs
python3 tests/tty/snapshot.py
npm run test:snapshot-browsers
node scripts/verify-snapshot.mjs create new-test-directory
node scripts/verify-snapshot.mjs check new-test-directory <生成作业的来源摘要>
```

终端检查在 POSIX 伪终端中执行，也可附上待测程序路径。快照跨端检查使用仓库内公开的虚构样例，固定为通过和打回各两份。CI 在 Linux 创建，通过独立作业输出传递受信来源，在 Windows、macOS 与 Linux 不安装原生 Lean、没有模型目录的工作区逐份复算。该流程只对这些测试样例使用公开测试值。实际用户输入的密码不经参数、日志、文件或设置传递。
