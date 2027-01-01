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

`reportHash` 校验主核验的可复现性。同一输入的不同证明进度可以拥有相同哈希。每个新结果使用单独的 `reportId`，续跑后换用新 ID。网页只在本标签页保留结果。MCP 只在本进程相应会话内保留最近使用的若干份结果（默认四份，可配置）；在已开启本机保存且该会话曾写入的磁盘文件可用时，内存淘汰后按编号回读会自动从磁盘读回（不重算模型），否则仅返回会话内仍在内存中的报告，读取本身不新增写盘。不同会话不能互查编号。HTTP MCP 须完成初始化并复用会话头。服务最多保留 32 个会话，主动关闭、空闲 30 分钟或重启均可使会话失效。CLI 和独立 HTTP 自证接口沿用本机签发的续跑凭据。不要把报告或续跑凭据写入公开日志。

`reportView: "full"` 一次返回原报告。兼容旧调用时，显式指定 `includeTextDiagnostic` 也会请求完整结构，值为 `false` 时省略可重建的诊断正文。网页提供普通 JSON、支持时的 gzip，以及带证明批次的去重 JSON。CLI 的 `--compact` 仅控制排版，`--deduplicate` 使用独立编码，可用于 `--resume-dependence`。一次性完整输出（MCP `reportView: "full"` 与 CLI 不带 `--summary` 的输出）不另存报告文件，也不挤占会话内存名额；导出只在用户要求时操作。

用 `sizhi report show --file report.json --full` 可将去重报告还原为完整报告，原有证明续跑凭据随报告保留。通过文件查询摘要、分页或明细时没有可用的会话编号，`nextCall` 为空。继续证明时在同一台机器上提供原输入和上一份摘要、完整报告或去重报告。报告和凭据都应保存在本机，避免贴入公开日志。

如果用户已明确要求继续全部剩余命题，可运行 `sizhi selfcheck input.json --resume-dependence summary.json --summary`。即使没有启用本地保存，也可以使用此前已导出的 `--summary` 结果。摘要本身不能替代原输入。续跑只提取凭据，由本机校验并核对原始输入、模型和证明资源。摘要的计数不会用于判定证明结果。版本或格式错误会被拒绝，凭据无效时检查 `proofBatch.status` 的 `invalid-resume`，不能把主核验通过当作续跑成功。

## 去重与复验

`sizhi-selfcheck-compact` v1 在独立的 `nodes` 数组内按子项优先保存公式，节点以运算符开头。字符串和数字是字面量，单元素数组是指向先前节点的引用。每份证明的 `draft`、`target` 分别保存根节点编号。变量、证据和证明环境保留在原来的检查中。使用 `lib/selfcheck/report-codec.ts` 的 `unpackReport` 读取原格式或去重格式，展开后仍为 `sizhi-selfcheck` v1。去重文件的摘要用于发现内容损坏，不提供来源认证。判断证明是否有效仍须在对应内核和环境复验。

## 清理前先检查范围

`reports-v1` 是司直在本机配置目录下管理的专用子目录。请将自行导出的报告、快照和个人文件存到该目录之外。清理按文件名和文件类型识别，不解析报告内容。文件名为 32 位小写十六进制编号加 `.json` 的普通单链接文件均在范围内，包括已损坏的报告和手工置入的同名格式文件。

先运行 `sizhi report clean --dry-run` 查看待删除编号。确认后可用 `sizhi report delete <id> --yes` 单独删除，或用 `sizhi report clean --yes` 清理执行当时的全部匹配文件。关闭自动保存不会自动删除历史文件，也不会禁用手动清理。

## 本机文件和会话

用 `sizhi config set save-reports on` 明确允许保存分级摘要对应的报告，关闭用 `off`。报告可能含原话。已连接的 stdio 和 HTTP MCP 在下一次访问报告文件前检查保存许可，无需重启。关闭时保留会话内存中的结果，已淘汰的结果不能从磁盘读回。重新开启后不会补存关闭期间的报告。配置丢失、损坏或不可读时禁止自动读写报告文件。缓存容量 `report-limit` 在新会话生效。

普通 `selfcheck` 在 `--summary` 时按该开关决定是否写入专用目录并输出 `storage: "file"`（带可回查 `reportId`）或 `storage: "none"`（不含 `reportId` 与 `nextCall`），MCP 在返回分级摘要时同样按开关落盘并仅留会话内句柄。关闭 `save-reports` 不删除历史文件，但 `report list` 不再列出可回查编号、`report show <id>` 拒绝按编号读取；仍可用 `sizhi report show --file report.json` 查看自有导出文件（输出不附带会话内可回查的 `reportId`），并用 `sizhi report clean --dry-run` 预览、确认后加 `--yes` 清理受管目录中的历史报告。`sizhi config set report-limit 4` 设置会话内最近使用的份数（正整数）。删除单份用 `sizhi report delete <id> --yes`。清理只作用于专用目录中的报告文件，不触碰用户自有导出文件与正式快照。正式快照需另行授权。
