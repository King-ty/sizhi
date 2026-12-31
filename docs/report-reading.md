# 分级读取自证报告

## 从摘要找到原话

网页打开报告后，先看主核验结论和需处理项。点击状态可以筛选，输入清单里的编号可以直达某一项。清单每页 20 项，展开单项才能看到证据。小报告也可以切换到逐项卡片。大报告的 JSON 预览只显示摘要，完整文件须点击下载。

MCP 通过同一次会话读取。下面是一组参数示意，报告 ID 和项目编号用实际返回值替换。

| 用途 | 工具 | 参数 |
| --- | --- | --- |
| 核验并读摘要 | `legal_selfcheck` | `{ "request": { … } }` |
| 优先读需处理项 | `legal_read_report` | 原样传入摘要返回的 `nextCall` |
| 查关键前提 | `legal_read_report` | `{ "reportId": "…", "view": "items", "category": "critical" }` |
| 查未证出的单项 | `legal_read_report` | `{ "reportId": "…", "view": "items", "category": "dependent", "status": "unproved" }` |
| 定位参数、原话、证据位置和原因 | `legal_read_report` | `{ "reportId": "…", "view": "detail", "itemId": "p1" }` |
| 读取该命题与证明环境 | `legal_read_report` | `{ "reportId": "…", "view": "proof", "itemId": "p1" }` |
| 完整原格式或无损去重格式 | `legal_read_report` | `{ "reportId": "…", "view": "full" }` 或 `view: "compact"` |

无筛选时优先显示需处理项。只给状态时搜索整个报告，指定分类时仅搜索该分类。未知状态会报错，合法但未命中的状态返回空列表。

分类页从 `start=0` 开始，每页 `limit` 在 1 到 100 之间。后续直接传返回的 `nextCall` 直到为空。只需单条时可以直接跳转。各分类有交集，不能把数量相加当成事实总数。

- `checks` 包含全部主核验记录，`failed` 只含失败项。`attention` 还包括未证出、待处理、故障和超出范围的检查。
- `critical`、`irrelevant` 记录单项改未知的影响。`attempts`、`alternatives`、`requireOneOf`、`unavailable` 记录组合重算、可选方案、至少保留一项及无法判断的组合。`excluded` 和 `outside` 解释没有进入相应重算的原因。
- `dependent` 和 `joint` 分别列出不可直接置未知参数的单项与联合检查。联合项的 `varying` 是实际纳入的组，`excluded` 是当前候选中未纳入的组。联合明细的 `excludedReasons` 列出每个未纳入组的原因和单项编号，单项的 `inJoint` 可用于复核。超出普通重算范围的候选另外列出。
- `all` 汇总所有记录，需处理项在前。状态筛选接受 `proved`、`unproved`、`pending`、`stopped`、`skipped`、`fault`、`unsupported`、`limit`、`counterexample`、`exhausted` 和 `budget` 等清单中的状态。

## 范围、版本和隐私

主核验通过与可选证明分别报告。例如 65 组中 1 组未证出，剩余 64 组通过了联合证明。这个联合结果仅涉及这 64 组。若联合项为空，表示没有生成联合检查。若有联合检查但 `hasProof=false`，须看是已通过有限域重算、已有反例、未尝试还是其他原因。取值重算仍保留原有预算。复合参数仍有结构深度、实参数量及编码大小保护。

默认启用证明时先尝试 32 个。明确授权全量后才传 `proofMode: "all"`。续跑用同一请求和 `proofResume`，来自上一次摘要的 `proofBatch.continuation`。准备和资源读取不消耗本批命题数。完整报告中以 `attempted`、`reused` 和逐项原因为准。

`reportHash` 校验主核验的可复现性。同一输入的不同证明进度可以拥有相同哈希。每个新结果使用单独的 `reportId`，续跑后换用新 ID。网页只在本标签页保留结果。MCP 只在本进程相应会话内保留最近使用的若干份结果（默认四份，可配置），读取不发起下载、重算或持久化。HTTP MCP 须完成初始化并复用会话头。服务最多保留 32 个会话，主动关闭、空闲 30 分钟或重启均可使会话失效。CLI 和独立 HTTP 自证接口沿用本机签发的续跑凭据。不要把报告或续跑凭据写入公开日志。

`reportView: "full"` 一次返回原报告。兼容旧调用时，显式指定 `includeTextDiagnostic` 也会请求完整结构，值为 `false` 时省略可重建的诊断正文。网页提供普通 JSON、支持时的 gzip，以及带证明批次的去重 JSON。CLI 的 `--compact` 仅控制排版，`--deduplicate` 使用独立编码，可用于 `--resume-dependence`。导出只在用户要求时操作。

## 去重与复验

`sizhi-selfcheck-compact` v1 在独立的 `nodes` 数组内按子项优先保存公式，节点以运算符开头。字符串和数字是字面量，单元素数组是指向先前节点的引用。每份证明的 `draft`、`target` 分别保存根节点编号。变量、证据和证明环境保留在原来的检查中。使用 `lib/selfcheck/report-codec.ts` 的 `unpackReport` 读取原格式或去重格式，展开后仍为 `sizhi-selfcheck` v1。去重文件的摘要用于发现内容损坏，不提供来源认证。判断证明是否有效仍须在对应内核和环境复验。

## 本机文件和会话

用 \`sizhi config set save-reports on\` 明确允许保存单份 CLI 自证及 MCP 分级报告，关闭用 \`off\`。报告可能含原话。重启现有会话后读取新设置。关闭不删除历史文件。使用 \`sizhi config set report-limit 4\` 设置会话内最近使用的份数。不同 MCP 会话不能互查编号。完整直出不进入会话队列。

\`sizhi selfcheck case.json --summary\` 输出摘要。未开启保存时命令退出即无法按 ID 回查。已保存时用 \`sizhi report list\` 和 \`sizhi report show <id> --status proved\`，支持 --start、--limit、--category、--item、--full。已有报告可用 \`sizhi report show --file report.json\`。删除单份用 \`sizhi report delete <id> --yes\`，全部清理先用 \`sizhi report clean --dry-run\` 预览，确认后将 --dry-run 换为 --yes。只清理专用目录。正式快照需另行授权。
