# 双引擎全文检索与关系图查漏（search / gaps）设计说明

本文是司直（`sizhi`）第一期「双引擎全文检索 + 内存图关系查漏」的正式长期说明文档，描述接口契约、算法与打分、可选 SQLite FTS5 一键安装、图分桶格式与诚实边界。它与 `legal_selfcheck` 完全解耦：检索和查漏只帮助人和 Agent **找线索、查遗漏**，不改变论据自证的四项硬指标、`pass`/`rejected` 二态或 `reportHash` 载荷。

## 1. 定位与边界（先读）

- **检索解决「去哪找」**：输入法律概念、口语词、法名或条号（如 `哺乳`、`第42条`），从锁定全语料 21,082 个 `.md` 文件和全库 24,503 个模型的说明文字里找到候选条文与候选 `modelId`。
- **查漏解决「有没有明显漏掉已知关联」**：给定已选模型 ID，沿着上游作者显式登记的 `Reading.supporting`、模型说明提及条号和法条引用关系，提示可能遗漏的关联条文并给出目标条文下的候选补充模型。
- **不做什么**：
  - 不替 Agent 做自然语言断案，不按中文关键词猜结论；
  - 不证明「法律要件无遗漏」：图只覆盖文本与上游元数据里已知的确定性关系，法源之外的法理要件、法官裁量、未建模规范不在图中；
  - 不打包任何向量模型，不在运行时做 embedding 推理，不对外暴露当前不可用的向量参数。

## 2. 双引擎全文检索（`SearchEngine` 窄接口）

统一接口位于 `lib/search/types.ts`：

- `SearchEngine.kind`：`'scan' | 'sqlite-fts5'`（内部实现可扩展，对外 MCP/CLI 只暴露这两个可用引擎）；
- `search(req: SearchRequest): Promise<SearchResponse>`：
  - `SearchRequest`：`{ query, scope?: 'all'|'models'|'articles', lawTitle?, exactLawTitle?, includeGuidance?, limit? (1..200，默认20), offset? (默认0) }`（`exactLawTitle`/`includeGuidance` 只在宿主组装层处理，纯引擎 `search()` 仅消费 `exactLawTitle` 做过滤，返回原始 `SearchResponse`）；
  - `SearchResponse`：`{ engine, query, scope, articleHits: ArticleHit[], modelHits: ModelHit[], stats, guidance? }`，其中 `ArticleHit` 含 `ref/lawTitle/article/edition?/snippet/score/matchReason`，`ModelHit` 含 `modelId/lawTitle/article/snippet/score/matchReason`；`guidance` 仅在 `includeGuidance !== false` 时由 `applySearchGuidance` 附加（可为空数组），`includeGuidance === false` 时原样返回响应对象、绝不写入 `guidance` 键。

### 检索内存与本地缓存

每个长驻宿主按检索引擎复用已打开的数据。默认最后一次查询完成并连续空闲 15 分钟后，解除对索引、记录和运行时的引用，关闭 SQLite 数据库。使用中的查询不会被计时器打断。已下载文件和浏览器持久缓存保留，下次查询重新载入。SQLite 的完整安装验收单独检查两库，普通检索不做双库预热。

本地服务和 MCP 可用环境变量 `SIZHI_SEARCH_IDLE_MS` 调整毫秒数，`0` 关闭自动释放。静态网页在「检索内存设置」调整。开发者可在独立进程执行 `node --expose-gc --experimental-strip-types scripts/measure-search-memory.mjs scan articles`，替换为 `sqlite-fts5` 以及 `models` 或 `all` 做对照。输出包含资源读取字节、进程 RSS、JS 堆使用量、可达 WASM 线性内存。进程分配器可能保留已释放页面，RSS 变化与对象生命周期分开观察。

### 按法条查正文与模型

`sizhi search "《行政处罚法》第三十二条" --json`、`行政处罚法第32条` 和 `行政处罚法 第32条` 使用相同的条文定位规则。支持书名号、全称、省略“中华人民共和国”的简称、插条和款号。`location` 列出查过的范围及各自的记录数，可区分仅有正文、仅有候选模型和暂不可算。遇到 `choose-law` 时从候选中核实全称再查。

`articleHits` 和 `modelHits` 只列本条款的直接结果。`related` 单列同条其他款或其他条文和模型说明提到的条号，不计入直接命中。例中的第 33 条模型 `disposition` 只能作相关线索。不同版次保留独立出处。浏览器、CLI、MCP 和 HTTP 共用规则。可运行 `node --experimental-strip-types scripts/check-search-locations.mjs` 对照两套索引回查全库。

### 2.1 默认引擎 `scan`（原文内存精确扫描，零安装）

- **数据包**：构建脚本 `scripts/build-search-packs.mjs` 生成两个 gzip JSON 包（放在 `public/model-data/search-packs/`）：
  - `articles-text.json.gz` 使用 `sizhi-search-text-pack` v3。每条记录有 `ref`、`lawTitle`、`article`、`edition`、`text` 和 `source`。`source.lawKey` 指向语料登记项，`sha256` 核对原始 UTF-8 文件，`[start,end)` 是原文 UTF-16 偏移。标题或专用文件可确认时 `level=article`，模糊来源和附录按 `document` 标明，不补造条号。
  - 例如 `sizhi search "试用期 竞业限制" --scope articles --law-title 中华人民共和国劳动合同法 --exact-law-title`。先查同一条，同条结果全集为空时才附 `crossArticleHints`。按同法同版分组，最多列 10 组，每个词展示前 20 个条号和条数。线索不计入命中、上位法提示或自证依据。去掉法名限定后，别的法律可能有同条命中。
  - `models-text.json.gz`（实测 gzip 约 2.90MB）：`kind: 'models'`，`records: [{ modelId, lawTitle, article, text }]`（`text` 为法名、条款号、结论说明 `conclusion`、`scopeNote` 与 `externalFacts` 拼接）。
- 为当前检索范围读取并核对相应分包，随后解压和规范化。`articles` 只读法条库，`models` 只读模型库，`all` 加载两库。并发查询只初始化一次，失败后允许重试。网页缺少旧站未发布的原文包时保留基础模型名检索。
- **归一化**（`lib/search/normalize.ts`）：去除空白/全角空格/零宽字符，英文转小写；把 `第<中文数字或阿拉伯数字>条` 统一改写为 `第<阿拉伯整数>条`（如「第四十二条」「第一百零五条」与「第42条」「第105条」互配）。
- **匹配规则**：按空格拆词（最多取前 20 个词），多词之间是 **AND** 关系；每个词若精确子串命中（归一化后的正文或法名任一）才算该条命中。`lawTitle` 参数默认限定法律名称子串；若同时传 `exactLawTitle: true`，则 `lawTitle` 按 `normalizeSearchText` 规范化后**全称精确相等**过滤（解决母法简称「档案法」子串匹配会把「档案法实施条例」一并搜入的问题）；`exactLawTitle: true` 而未给非空 `lawTitle` 时明确报错。`scan` 与 `sqlite-fts5` 两个引擎行为一致（SQLite 在 SQL 粗筛后于内存复核 `exactLawTitle` 全等）。
- **透明打分公式**（可解释、跨环境无 ICU 漂移）：
  - 每个词在正文中出现次数 `c`（上限计 50 次封顶）贡献 `4 * c`，且若命中再贡献位置加权 `8 * (1 - min(firstIndex / 4000, 1))`（越靠前越相关）；
  - 命中法律名称的词每个额外加 `40` 分；
  - 完整归一化查询短语在正文中连续命中额外加 `60` 分；
  - 分数保留两位小数；同分按法名/引用路径/模型 ID 稳定排序（`'en'` 固定码元序），保证每次结果顺序确定；
  - `matchReason` 用中文写明「法律名称命中关键词 / 原文完整连续命中查询短语 / 原文共命中关键词 N 处」，`snippet` 定位原始文本真实出现位置（正确处理中文数字长度变化）截取前后上下文。

### 2.2 可选引擎 `sqlite-fts5`（官方 SQLite WASM + FTS5 `bm25()`，一键安装）

- **运行库**：`@sqlite.org/sqlite-wasm@3.55.0-build1`（精确版本锁定）。适配器 `adapters/sqlite-fts5-runtime.ts` 通过 Emscripten 官方 `instantiateWasm(imports, cb)` 钩子**直接用内存字节 `WebAssembly.instantiate` 实例化**，完全不依赖 glue 旁磁盘 `.wasm` 路径（这对 Node SEA 单文件 CJS bundle、网页 Vite 打包与内网隔离环境都至关重要）。
- **索引库构建与加载**：
  - 构建期用同一个官方 SQLite WASM 建内存库（保证建库与运行库版本完全一致），执行 `FTS5_DDL_SQL` 后用 `sqlite3_serialize` 导出标准 SQLite 文件字节并 `gzipSync` 压缩：
    - `model-data/search-sqlite/sqlite3.wasm`（约 0.87MB）；
    - `model-data/search-sqlite/articles-fts.sqlite.gz`、`models-fts.sqlite.gz`（分别约 10.86MB / 11.05MB gzip，合计下载约 22.8MB）；
    - `model-data/search-sqlite/pack-index.json`：记录 `upstreamCommit`、`schemaVersion`、各文件相对 `model-data/` 路径、`sha256`、压缩/解压后字节数。
  - **FTS5 表结构**：`fts USING fts5(lawTitle, body, content='', tokenize='unicode61')`（contentless 无内容表，避免与 `meta` 重复存原文）；`meta(rowid, ref, lawTitle, article, edition, canonicalEdition, content, source, paragraph, supported, ntitle)` 存展示用原文与元数据；`pack_info(k, v)` 存 `schemaVersion='5'`、`upstreamCommit`。
  - **中文分词**（`lib/search/bigram.ts`）：纯 TS 确定性的「去重中文相邻二字 bigram + ASCII/数字词」分词，构建期写入 `fts` 前与运行期查询时**调用同一个函数**，不受不同操作系统 ICU/分词库差异影响。
  - **查询构造**（`lib/search/sqlite-fts5-engine.ts`）：
    - 按与 Scan 相同的规则归一化法名与正文。仅取每个词内部必然出现的中文双字组，以绑定参数做 FTS5 候选过滤。单字、英文子串等无法保证覆盖的情况走完整记录流。法名筛选按归一化值绑定并转义通配符。
    - FTS5 按 `bm25(fts, 4.0, 1.0)` 与唯一 `rowid` 排序，完整记录流按 `rowid` 排序。逐条复核法名、版次和全部关键词，仅对确认匹配的记录计数与翻页。
    - `page.articles` 和 `page.models` 分别给出 `hasMore`、`nextOffset`。只确认下界时提供 `lowerBound`，`stats.exact=false`。默认找到当前页后一个有效匹配即停止。读到末尾时提供 `total`。用 `--exact-total` 或 `exactTotal=true` 可要求完整统计。`--edition YYYY-MM-DD` 按原版次或有证据的规范版次限定范围。
  - **只读反序列化与版本 fail-closed**：下载的 `.gz` 与 `.wasm` 字节先按 `pack-index.json` 做 SHA-256 核对 → `gunzip` → `sqlite3_malloc` 拷贝进 WASM 堆 → `sqlite3_deserialize(..., flags=FREEONCLOSE|READONLY)` 打开内存只读库。首次查询前核对 `pack_info.schemaVersion`，并核对库内 `upstreamCommit` 与 `pack-index.json` 一致；若指定了期望语料 `upstreamCommit` 不一致，直接抛中文错拒绝混用。

### 2.3 上位法核对提示 `guidance`（`lib/search/guidance.ts`，只读建议）

为缓解「agent 只检索到具体下位法条文、漏把上位母法模型放进 `selfcheck`」的真实问题，`legal_search` 在返回检索命中之外附加只读 `guidance` 数组。**纯函数组装**位于 `lib/search/guidance.ts`（`computeSearchGuidance` / `applySearchGuidance`），由宿主组装层注入数据后调用：Node 侧在 `cli/search-graph-runtime.mjs` 的 `runSearch`（CLI/MCP/serve 共用），网页侧在 `web/search-graph-client.ts` 的 `searchWithWebEngine`。底层 `ScanSearchEngine` / `SqliteFts5Engine` 的 `search()` 返回结构保持纯净，不含 `guidance`。

- **数据包 `model-data/law-basis.json`**（明文 JSON，实测约 42KB，小于 8MB 门禁，纳入 `resource-hashes.json` SHA-256 清单，自动进入 `dist-web`、离线包与 `serve` 静态资源）：
  - 构建脚本 `scripts/build-law-basis.mjs` 在 `npm run build:models` 末尾生成（在 `writeResourceHashes` 之前调用），**代码零硬编码具体法规名单**，后续上游在锁定表中补齐 `statutory_basis` 或 `norm_level` 时，升级 submodule 并重跑 `build:models` 即自动生效（运行时不直接读上游 git 目录，保证 exe/网页离线包自包含且哈希锁定）；
  - **加载与校验**（`adapters/law-basis-pack.ts`）：懒加载 Promise 单例缓存（失败清缓存），读 `resource-hashes.json` 对 `law-basis.json` 做 SHA-256 fail-closed 校验，`parseLawBasisPack` 校验 `format`/`version`/结构并建 `byLawTitle` 索引（重复键 fail-closed）；
  - **缺包优雅降级**：资源源未发布 `law-basis.json` 或读取/校验失败时，宿主捕获后传 `pack = null`——A 层明文依据与非法律层级提醒跳过，B 层场景通用建议仍可工作，**绝不中断基础检索**。
- **精确对齐规则（宁缺毋滥，绝不按法名后缀猜位阶）**：
  - 模型 `lawId` 精确匹配上游 `admin_regulations_lock.json` 的 `official_match.law_id`，或 `pending:<instrument.path>` 精确拼接；无 `lawId` 命中时才用唯一别名匹配（`title`/`short_title`/`official_match.title`/`official_match.short_title` 及去/加「中华人民共和国」前缀变体，仅当该别名指向唯一 `instrument.path` 才采用）；多信号冲突或一对多歧义一律跳过并计入 `stats.conflictSkippedLawTitles`；
  - 当前上游 commit 实测：锁表共 716 部 instrument、其中 285 部有非空 `statutory_basis`；精确对齐到模型 `lawTitle` 39 个（无冲突跳过），其中 **28 个法规法名有非空制定依据**（覆盖 **321 个模型**、共 **37 条制定依据链接**，且 **37/37 均已生成经真语料验证非空的 `suggestedCall`**）；另有 145 个 `lawTitle` 具非国家法律层级的 `norm_level` 标签。上游 285 部制定依据中其余大部分未出现在上表，是因为对应行政法规本身未进入当前模型语料或法名未精确对上，并非我们另造映射。
- **三类提示项 `kind`（证据等级分开，不混淆）**：
  - `statutory-basis`（A 层，最高优先）：仅来自上游 `statutory_basis` 字段，附第一条制定依据原句 `clause`、`sourceLawTitle` 与 `targetLawTitle`；目标母法能在锁定语料 `articleRows` 按 `lawTitle` 精确匹配时，构建期从候选通用词表（以「不予行政处罚」「从轻」「减轻」等真实法条用词开头）逐个用 `normalizeSearchText` 子串实测，挑出第一个在该母法下非空的词写入 `suggestedCall`；目标母法未以该独立法名收录语料时不给 `suggestedCall`，并在 `note` 中如实说明可能已修订/更名/废止，由人核对现行文本。
  - `scenario`（B 层场景兜底）：当检索词或来源法名命中处罚/罚款 →《行政处罚法》（建议词 `不予行政处罚`、`从轻`），许可/审批 →《行政许可法》（建议词 `期限`），强制/查封/扣押 →《行政强制法》（建议词 `催告`）。**所有固定建议词均经真实语料 `exactLawTitle` 过滤验证非空**（注意第 33 条原文是「不予行政处罚」而非「不予处罚」）。若 A 层已对该目标母法出过提示则自动去重；文案明确标「场景通用建议，非明文依据」。
  - `non-law-level`：来源法规在上游登记为 `adminRegulation`/`departmentalRule`/`localRegulation`/`normativeDocument`/`judicialInterpretation` 时给出事实提醒（说明位阶标签来自上游登记，司法解释不直接套用立法法行政位阶偏序），不带 `suggestedCall`。
- **默认开启与关闭**：`includeGuidance` 默认 `true`（此时响应必带 `guidance` 数组，无命中提示时为空数组 `[]`）；传 `includeGuidance: false` 时运行期不加载映射包、响应不含 `guidance` 键（CLI 用 `--no-guidance`，网页取消勾选「上位法核对提示」）。
- **补查动作边界**：MCP 返回结构化 `suggestedCall: { query, lawTitle, exactLawTitle: true, scope: 'all' }`，可直接展开再调 `legal_search`；网页点击「一键补查」按钮只会把 `suggestedCall` 代入现有搜索框并执行一次普通搜索展示结果（显示可清除的「精确限定法名」标签），**不自动把补查模型塞进 `selfcheck` 论据包、不自动重试、不调大模型**。
- **Skill / MCP 描述流程义务（不改 `selfcheck` 判定）**：`skills/legal-verifier/SKILL.md` 铁律第 6 条与 MCP `legal_search`/`legal_selfcheck` 描述统一写明「强流程义务 + 允许如实声明例外」：答复依据含非全国人大法律层模型时先查 `guidance` 补查上位法并同包自证；查不到或认为不适用时可不纳入，但必须在最终答复明确声明「未核验适用上位法」，严禁硬凑模型。`selfcheck` 四关判定、两态 `overall` 与 `reportHash` 完全不受影响。

## 3. 一键安装三种方式（绝不叫用户手动复制文件）

1. **CLI 在线一键安装**：`sizhi search-engine install sqlite [--install-dir <目录>] [--yes] [--dry-run]`
   - 先打印中文计划：来源资源基 URL/资源源、目标目录、4 个文件清单、预计下载大小、SHA-256 校验说明；
   - 交互 TTY 询问确认（`--yes`/`-y` 跳过）；**非交互必须显式 `--yes`，否则打印计划并以退出码 `1` 拒绝且零写入**；`--dry-run` 只预览退出码 `0`；
   - 通过 `ResourceSource` 下载 `pack-index.json`、`sqlite3.wasm` 与两个 `.sqlite.gz`，同时核对 `pack-index.json` 哈希与 `resource-hashes.json`（在线源）哈希，原子写入 `<installRoot>/model-data/search-sqlite/`（临时文件 + `rename`），最后写完成标记 `<installRoot>/installed.json`（记录 `upstreamCommit`、各文件 `sha256` 与字节数）。
2. **CLI 离线包一键导入**：`sizhi search-engine install sqlite --from-file <sizhi-sqlite-search-pack.tar.gz> [--install-dir <目录>] [--yes]`
   - 本地打包 `npm run package:local`（或单独 `node scripts/package-search-sqlite.mjs`）产出 `release-dist/sizhi-sqlite-search-pack.tar.gz`（含 4 个文件与顶层 `SHA256SUMS`）；
   - 命令自动解到系统临时目录 → 校验每个文件 `SHA256SUMS` 且文件名不得含路径分隔符 → 复核 `pack-index.json` 内部哈希 → 原子复制进目标目录并写 `installed.json`，全程无需用户手动解压或复制文件；
   - 同样遵守 `--dry-run` / 交互确认 / 非交互强制 `--yes` 规则。
3. **网页一键安装按钮**：「法条与模型库」→「全文检索」卡片把引擎下拉切到 `SQLite FTS5`，即出现 `sqlite-install-panel` 与「一键安装并启用 SQLite FTS5」按钮；点击后通过 `ResourceSource` 拉取、SHA-256 校验并在浏览器本地完成 WASM 实例化与 `deserialize`，状态区显示「SQLite FTS5 引擎已就绪（已缓存）」。下载字节额外缓存进浏览器 Cache Storage（`sizhi-web-sqlite-engine-v1`），`localStorage` **只写**布尔偏好键 `sizhi.webSqliteEngineReady='1'`，**绝不记录任何搜索词或案情内容**。

管理命令：
- `sizhi search-engine status [--install-dir <目录>] [--json]`：查看默认 `scan` 包可用性、SQLite 是否安装完整、安装目录、已安装语料 `upstreamCommit` 与占用字节数，退出码恒 `0`（运行正常时）。
- `sizhi search-engine remove sqlite [--install-dir <目录>] [--yes]`：只删除 `installed.json` 记录且路径位于安装目录内的文件和 `installed.json`，空目录用非递归 `rmdir` 尝试清理，**绝不触碰同目录下用户的其他文件**。

**运行时查找优先级**：显式 `--install-dir` 或环境变量 `SIZHI_SEARCH_SQLITE_DIR` 最优先（显式指定了目录但没装时直接报清晰中文安装指引，不偷偷去别处找）；未显式指定时先查默认目录 `<SIZHI_CACHE_DIR 或 ~/.cache/sizhi>/search-sqlite-installed`，其次回退主 `ResourceSource`（本地全量离线包内置 `resources/model-data/search-sqlite/`，所以离线包开箱即可断网使用 `sqlite-fts5`）。安装后 `--offline` 直接读本地安装目录，零网络访问。

## 4. 关系图（`LawGraphEngine`）与边定义

### 4.1 图节点与边来源（`scripts/build-law-graph.mjs`）

- **法条节点 `articleKey`**：锁定语料 `.md` 文件相对路径（即 `corpus-registry` / `corpus-packs` 使用的 `corpus/...` 路径，与运行时逐字引文核验 100% 对齐）。共 21,082 个节点；对于民法典整编单文件 `.md`（如 `corpus/civil_code_general.md`），节点代表该编文档，但**每条边和每个缺口都携带精确条号 `targetArticle`**，候选模型按条号过滤，不会把整编几千个模型都当成某一条的候选。
- **4 类边（`EdgeKind`）**：
  1. `model-main`（模型主法条）：模型 `m` → 主法条语料节点。优先使用逐字引文精确来源 `m.quoteSourceFile`（19,350 个模型直接精确对齐）；其余用 `lawId` 目录/身份关联/引文语料作用域 + 条号匹配，多候选时以去空白逐字 `quote` 与版次日期 `edition` 消歧，仍不唯一则不硬连（计入 `unlinkedMainModels` 统计）。出链进入模型分桶，同时把 `modelId` 加入目标 `ArticleNodeInfo.mainModelIds` 供反查候选。
  2. `model-supporting`（**强关系，唯一计入 strict 的边类型**）：来自上游 `Reading.supporting` 数组（`BridgeMeta.lean` 提取字段 `{ lawId, lawOfficialTitle, edition, article, paragraph, quote, role, scopeNote }`）。`role` 为上游四种取值：`relatedProvision`（关联条文）、`companionNorm`（配套规范）、`authoritativeInterpretation`（权威解释）、`historicalText`（历史文本），外加无角色时的 `'none'`。目标通过作用域 + 条号 + `quote` 逐字包含 + `edition` 消歧映射到锁定 `.md`；映射不到的（例如上游仅存 `.txt` 的宪法正文、未收录的 `pending:` 规范）诚实标 `targetArticleKey = 'external:<lawId>#<article>'` 并填中文 `targetLawTitle`（不伪造语料路径），`evidence` 取 `scopeNote` 或引文摘要。
  3. `scope-note-mention`（弱提示）：从模型 `scopeNote` 提取「第 X 条」中文/阿拉伯数字，在模型主法条所属法律作用域内定位条号 X 的目标文件，**排除自指**（目标等于主法条本身的不连），`evidence` 取 `scopeNote` 命中处前后片段。
  4. `article-cites`（法条 → 法条引用）：法条节点之间的 `citesOut` / `citedBy`（双向索引）。来源：① 上游 `reports/citation_index.json` `incoming` 中 `status === 'resolved'` 项——注意方向：外层键是「被引目标」、`item.source.file` 是「引用源」，连边方向为「引用源 → 被引目标」；② 确定性正文补充「本法第 X 条」（同语料包内唯一匹配）和「《完整书名》第 X 条」（书名在注册表唯一匹配法律实体才连，多义跳过），去重并排除自引用。
- **同一模型出链去重**：同一模型对同一 `(targetArticleKey, targetArticle)` 只保留一条出链，`model-supporting` 优先于 `scope-note-mention`；若同一目标被上游标了多个不同 `role`，合并保留到该边的 `roles: SupportRoleName[]` 数组中（`role` 字段为首角色保持兼容），不漏标签。文件名与正文中「第 X 条之一/之二」统一解析为上游一致的 `<条号>_<序号>` 格式（如 `第037条之一.md` → `37_1`）。上游 `article = "0"` 表示非条文化正文（前言、决定等未编号段落），`targetArticle` 忠实保留 `"0"`，展示层统一通过 `formatArticleDisplay("0")` 渲染为「非条文化正文」，不显示成「第0条」。

### 4.2 紧凑二进制分桶与哈希校验

- 用 `hashBucketKey(key, 64)`（FNV-1a 变种取字符高/低字节异或）把模型节点和法条节点分别分成 **64 个桶**。
- 每桶编码为 `graph-packs/model-b00.bin`…`model-b63.bin` 与 `article-b00.bin`…`article-b63.bin`（总计约 7.46MB，每桶平均约百 KB，按需拉取不整库加载）。
- 编码格式（`lib/graph/codec.ts`，纯 TS 无依赖，当前 `CODEC_VERSION = 3`，不兼容读取旧版分片、直接报版本错）：魔数 `SZGB`（4B）+ 版本 `u8=3` + 桶类型 `u8`（1=模型，2=法条）+ 字符串池（varuint 计数 + 每个字符串 varuint 长度 + UTF-8 字节）+ 记录区（LEB128 varuint 下标与计数；模型出链含 `roles` 变长角色码数组，`citesOut`/`citedBy` 每项含文件下标与条号下标两个索引）。解码器严格拒绝坏 magic、不支持版本、越界截断、非法 varuint 与多余尾部字节。
- 清单 `model-data/graph-pack-index.json`（避开保留名 `manifest.json`）记录 `upstreamCommit`、`bucketCount: 64`、每桶 `{ file: 'graph-packs/...', sha256, bytes }` 和构建 `stats`；所有分片 SHA-256 对 `.bin` 原字节计算并纳入 `resource-hashes.json`。
- 运行时 `lib/graph/law-graph.ts` 的 `ShardedLawGraphEngine` 实现 `LawGraphEngine`：`getModelLinks` / `getArticleNodes` 只读涉及桶（Promise 缓存，失败清缓存）且每次读取都校验 `sha256Hex`；`findArticlePaths(fromArticleKeys, maxDepth, limit)` 使用 **graphology** 的 `MultiDirectedGraph` 建当前深度内子图做无重复节点 BFS（天然抗环，深度上限钳制 ≤3，单跳跨路径查询有 `limit` 封顶）。

### 4.3 查漏算法与 `strict` 口径（`lib/graph/gaps.ts` `checkGraphGaps`）

- **输入**：`modelIds`（也可由 MCP `bundle.claims[].modelId` 合并，去重后非空且 ≤200 个，超过报错提示分批）、`strict`（默认 `false`）、`maxDepth`（默认 1，1..3）、`limit`（默认 30，上限 200）、`perGapModelLimit`（默认 5，上限 20）。
- **未覆盖关联来源**：
  - 模型出链中的 `model-supporting`（优先级 100，`kind='supporting-source'`）、`scope-note-mention`（50，`kind='scope-note-mention'`）；非主法条的其他模型链接（30，`article-citation`）；
  - 加上模型主法条节点的 `citesOut`（前 12 个，`article-citation` 优先级 30）与 `maxDepth > 1` 时的多跳引用路径（优先级 20）；
  - 按 `(targetArticleKey, targetArticle)` 聚合成缺口项（避免民法典整编文档不同条互相吞并）。
- **候选模型**：取目标 `ArticleNodeInfo.mainModelIds` 排除输入已选 `modelIds`；当 `targetArticle` 已知且注入了 `describeModel` 时按模型真实 `article` 精确过滤（确保整编 `.md` 下的候选仍属于目标第 X 条），再按 `perGapModelLimit` 截断展示，同时返回真实 `totalCandidateModels`。
- **覆盖判定（供 `strictGapCount` 与 `strictRelevant` 使用）**：某 mapped supporting 目标条文已被输入模型覆盖，当且仅当输入模型中有模型的 `model-main` 指向同一 `targetArticleKey` 且条号匹配（或出现在目标 `mainModelIds` 且条号匹配）。
- **`strictOk` 与 `strictGapCount`**：
  - 默认 `strict: false`：返回全部缺漏提示报告，`strictOk` **固定为 `null`**（明确「未作严格判定」），`strictGapCount` 仍统计全量未覆盖的 mapped supporting 数供参考；
  - `strict: true`：**只有「`model-supporting` 边且目标非 `external:`（已映射锁定语料）且未被输入模型覆盖」的缺口**计入 `strictGapCount`；`article-citation`（法条引用）与 `scope-note-mention`（说明提及）**即使 `strict: true` 也只提示、不计入严格失败**；`strictOk = (strictGapCount === 0)`。
  - `strictGapCount`、`totalGaps`、`truncated` 均按**全部未截断缺口集合**计算，`limit` 只截断返回展示用的 `gaps` 数组。
  - 在 MCP 中，`strictOk === false` 属于正常业务判定结果（`isError !== true`）；只有请求参数非法、模型列表为空/超 200 或运行资源异常才返回 `isError: true`。

## 5. 对外接口与页面入口汇总

- **MCP（6 个只读工具，`cli/mcp-server.mjs`）**：原 4 个不变，新增：
  - `legal_search`：`{ query, scope?, engine?, lawTitle?, exactLawTitle?, edition?, exactTotal?, includeGuidance?, limit?, offset? }`；空查询、`exactLawTitle=true` 但未给非空 `lawTitle`、未安装却请求 `sqlite-fts5` 等返回 `isError: true` 并附中文说明或安装指引（提示 `sizhi search-engine install sqlite` 或改用 `--engine scan`）。
  - `legal_check_gaps`：`{ modelIds?, bundle?, strict?, maxDepth?, limit?, perGapModelLimit? }`；返回 `CheckGapsResponse`。
- **CLI（`cli/search-cli.mjs`）**：
  - `sizhi search <词...> | --query <词>`：`--engine`、`--scope`、`--law-title`、`--exact-law-title`、`--edition`、`--exact-total`、`--no-guidance`、`--limit`、`--offset`、`--install-dir`、`--cache-dir`、`--base-url`、`--offline`、`--json`；`--json` 时 stdout 只输出纯 JSON，退出码 `0` 正常（含 0 命中）/`2` 参数或运行错误。
  - `sizhi gaps --model <id>`（可重复）/`--bundle <论据包.json>`/`--stdin`：`--strict`、`--max-depth`、`--limit`、`--per-gap-limit` 与通用资源参数；退出码非严格正常 `0`，`--strict` 下 `strictOk=true` 退 `0`、`strictOk=false` 退 `1`，参数/运行错误退 `2`。
- **HTTP API 与 `serve`**：`serve` 的 `/mcp` 自动暴露全部 6 个工具；另提供带 token 鉴权的 `GET|POST /api/search` 与 `POST /api/gaps`（缺 token 401，参数/配置错误 400，`strictOk=false` 为 HTTP 200 正常结论）。
- **网页「法条与模型库」**：顶部新增独立「全文检索」卡片（`data-testid="fulltext-search-card"`）与「关联查漏」卡片（`data-testid="graph-gaps-card"`），保留原有 `lib-search` / `lib-model-item` 按 ID/法名快筛完全不变；全文检索命中模型可一键「载入下方表单试算」。

## 6. 未来扩展位置（本期未实现）

- `SearchEngine` 接口允许未来新增向量/混合检索后端（如向量 cosine 召回 + scan 复核），届时只需实现同接口并在宿主显式选择；本期货架**不打包向量模型、不接推理**。
- `LawGraphEngine` 窄接口（`getModelLinks`/`getArticleNodes`/`findArticlePaths`）屏蔽底层存储：将来若数据规模大到内存分桶不够用，可另写持久化图后端适配同一接口，而不改动 `checkGraphGaps` 纯函数逻辑或 MCP 工具契约。

## 目录与版次

`legal_list_models` 和本地 `GET /api/models` 接受 `lawTitle`、`lawId`、`edition`、`article`、`paragraph`、`modelId` 和 `query`。日期用 `YYYY-MM-DD`，`edition=all` 查看所有版次。条款可用“第九条之一”“第2款”或规范数字。目录按法名、法源、版次、自然条款号和模型 ID 排序。`limit` 默认为 50，上限 200。`offset` 从 0 开始。普通页尽量保持同条完整，超大组会带 `splitGroup` 和 `remainingInGroup`。

- 按 `nextCall` 翻主列表。`total` 指直接查询的全部结果，`returned` 是本页条数。应使用 `hasMore` 和 `nextOffset` 判断，不能按固定页长推进。
- 按 `relatedNextCall` 翻本页的 `relatedModels`，默认 20 条，可传 `relatedLimit` 和 `relatedOffset`。同法、同版、同条，先同款。所有主列表直接结果均排除在关联列表外，包括当前页尚未展示的结果。`sameArticleTotal` 含直接与关联项目。
- 两种续查均带 `catalogVersion`，保留排序版本、目录与时效依据。目标变化后 HTTP 返回 409，MCP 返回工具错误，客户端应重查首屏。主列表翻页后从头展示新一页的关联项。

锁定语料把登记日期和生效日期列为候选别名。只有法源、条号、路径和文件摘要经核对一致时才在模型目录归一，`edition` 保留原值。Scan 和 SQLite 结果附 `canonicalEdition`。SQLite 需要重建或安装适配当前结构的索引。自证的引文条目同时返回 `suppliedEdition`、`citationEdition`（如有）、`matchedEdition` 与实际依据摘要。

当前锁定包没有当日现行证明。不能根据日期最大值、收录状态或生效日期推断当日效力。若以后上游锁定元数据提供 `current_edition`，须有 `status=current`、与登记版次一致的 `edition`、可引用的 `source` 与当日 `as_of`，并经过已锁定条文校验，才可用于优先显示。按中国标准时间核对日期，过期、缺失或相互矛盾时保留所有候选。可通过 `editionPolicy` 查看依据与隐藏量，`allEditionsCall` 恢复所有候选。
