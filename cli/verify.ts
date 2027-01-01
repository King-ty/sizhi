import { currentRelease } from './build-info.ts';
import { isObj } from '../lib/selfcheck/claim-value.ts';
import { receiptLimit } from '../lib/selfcheck/proof-progress.ts';
// Agent-friendly CLI for model lookup, model execution and selfcheck (论据自证).
// Exit codes: 0 = pass (验证通过); 1 = rejected (打回重写); 2 = bad request / runtime error.

import type { BridgeOptions } from './contracts.ts';
import { packReport, reportChunks, unpackReport } from '../lib/selfcheck/report-codec.ts';
import { SelfCheckFailure } from '../lib/selfcheck/failure.ts';
import { parseExactJson } from '../lib/bridge/model-arguments.ts';
import { batchText, parseBundle, readBundle, runSelfCheckBatch, selfCheckError } from '../adapters/node-batch.ts';
import { unknownField } from '../lib/bridge/field-names.ts';
import { getModelSpecUseCase, listModelsUseCase, runModelUseCase, selfCheckUseCase } from '../lib/app/usecases.ts';
import { getNodeBridge, createNodeRuntime, PARAM_FORMAT_HINT, REPO_ROOT } from './node-runtime.ts';

import { readPreferences } from '../adapters/node-network.ts';
import { reportFiles } from '../adapters/node-report-files.ts';
import { reportReader } from '../lib/selfcheck/report-reader.ts';

const ROOT = REPO_ROOT;

const HELP = `司直 sizhi 法律论据自证与模型真值 CLI（纯本地离线，不调用外部大模型）

用法（建议 node --experimental-strip-types，或 npm run verify:claim --）：
  sizhi component status|install|update|remove [sqlite|z3|proof]        查看组件，支持 --from-file、--yes、--dry-run
  sizhi config set search-engine scan|sqlite-fts5                       本机检索默认值，单次 --engine 优先
  sizhi snapshot save|request|replay                                   用户确认保存和隔离复算，详见 snapshot --help
  sizhi collide <workspace.json> [--strict-equivalence] [--limit 20000]   统一入口，对照草案的单模型、逐模型或组合目标，支持 --stdin 和 --markdown
  selfcheck <bundle.json> [--engine wasm|native] [--text] [--compact]   论据自证核验（默认命令 verify 同义）
  selfcheck <a.json> <b.json> [...] [--compact] [--text]                 同进程顺序核验，逐份返回结果。错误 2 优先于打回 1
  --stdin                                                               从标准输入读取单个论据包，不与文件路径混用
  list [关键词] [--all] [--compact]                                     列出可算上游模型（--all 含暂不可算目录项）
  spec <modelId> [--compact]                                            查看模型参数签名、引文核验标记与口径说明
  run <modelId> <argsJson数组或具名对象> [--engine wasm|native]                   用原版 Lean 模型真算一次（开发者预计算查表另可用 precompute，需 qa-data）
  --prove-dependence                                                    自证时可选 Lean 证明，首批最多 32 个命题
  --prove-dependence=all                                                尝试本案全部适用命题，仍遵守离线授权
  --resume-dependence <report.json>                                    使用原输入和摘要、完整或去重报告中的本机凭据继续剩余项
  --summary      单份报告摘要。关闭本地保留时命令退出后无法按编号回查
  sizhi report list | show <id> | show --file <路径> | clean --dry-run
  sizhi config set save-reports on|off 或 sizhi config set report-limit <正整数>
  --deduplicate                                                         单份自证输出无损去重 JSON，可用于续跑
  --proof-progress                                                      逐项向标准错误流输出进度。Ctrl+C 停止并保留结果
  --no-prove-dependence                                                 本次仅实算，覆盖 SIZHI_DEPENDENCE_PROOF=auto
  --offline                                                             优先使用本地文件，缺少必需资源先征求单次授权
  --base-url <url>                                                      从指定公网/静态资源基地址按需拉取 WASM/参数分包并缓存（默认 https://king-ty.github.io/sizhi/）
  --cache-dir <dir>                                                     指定 HTTP 资源缓存目录

自证硬指标（任一不过整体 rejected / 打回重写，退出码 1，附中文 reason 与 help）：
  ① 每条论据原版模型实算输出与声称一致（logic 代入也只使用实算值）；
  ② Lean 连接公式代入各论据实算值求值 == conclusion C，且不得为 undetermined；
  ③ 自动核验模型主法条，能定位时可省略 quotes，缺少主条须补充相应原文，额外引文逐条核对；
  ④ 非 undetermined/null 参数必须附卷宗逐字证据摘录（去空白 ≥6 字，数值须出现在摘录数字中；原话核对仅确认文字在卷宗出现，不等于该事实已在法律上被证明为真）。
全部通过后自动做单项和联合消元，仅依据已重算的组合说明可替代的前提。

退出码：0 = pass（验证通过）；1 = rejected（打回重写，读 checks[].help 或加 --text 看编译器风报告）；2 = 请求格式错误或运行异常。
验证器不做自动重试循环、不调用外部大模型 API；重试由调用方 Agent 自主决定。

参数与逻辑公式格式约定：${PARAM_FORMAT_HINT}
`;

interface VerifyOptions {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  stdinText?: string;
  stdinStream?: NodeJS.ReadableStream;
  bridgeOpts?: BridgeOptions;
}
interface VerifyFlags extends Pick<BridgeOptions, 'cacheDir' | 'baseUrl'> {
  dependenceProof?: boolean;
  proofMode?: 'all';
  resumeFile?: string;
  proofProgress?: boolean;
  deduplicate?: boolean;
  summary?: boolean; engine: string; compact: boolean; stdin: boolean; help: boolean; text: boolean; all: boolean; offline: boolean;
}

function parseArgs(argv: string[]) {
  const flags: VerifyFlags = { engine: 'wasm', compact: false, stdin: false, help: false, text: false, all: false, offline: false, baseUrl: undefined, cacheDir: undefined };
  const pos = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (['--engine', '--cache-dir', '--base-url', '--resume-dependence'].includes(a) && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
      throw new Error(`${a} 缺少取值`);
    }
    if (a === '--engine') {
      flags.engine = argv[++i];
      if (!['native', 'wasm', 'precompute'].includes(flags.engine)) throw new Error('--engine 须为 wasm、native 或开发者 precompute');
    }
    else if (a === '--base-url') { flags.baseUrl = argv[++i]; }
    else if (a === '--cache-dir') { flags.cacheDir = argv[++i]; }
    else if (a === '--resume-dependence') {
      if (flags.resumeFile) throw new Error('仅可指定一份续跑报告');
      flags.resumeFile = argv[++i];
    }
    else if (a === '--deduplicate') flags.deduplicate = true;
    else if (a === '--proof-progress') flags.proofProgress = true;
    else if (a === '--prove-dependence' || a === '--prove-dependence=all' || a === '--no-prove-dependence') {
      if (flags.dependenceProof !== undefined) throw new Error('请只指定一次消元证明开关');
      flags.dependenceProof = a !== '--no-prove-dependence';
      if (a.endsWith('=all')) flags.proofMode = 'all';
    }
    else if (a === '--offline') flags.offline = true;
    else if (a === '--summary') flags.summary = true;
    else if (a === '--compact') flags.compact = true;
    else if (a === '--stdin') flags.stdin = true;
    else if (a === '--text') flags.text = true;
    else if (a === '--all') flags.all = true;
    else if (a === '--help' || a === '-h' || a === 'help') flags.help = true;
    else if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    else if (a.startsWith('-')) throw new Error(unknownField(a, [
      '--engine', '--base-url', '--cache-dir', '--offline', '--prove-dependence', '--prove-dependence=all', '--resume-dependence', '--proof-progress', '--deduplicate', '--no-prove-dependence', '--compact', '--stdin', '--text', '--all', '--help',
    ]));
    else pos.push(a);
  }
  return { flags, pos };
}

function readStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => { data += d; });
    stream.on('end', () => resolve(data));
    stream.on('error', reject);
  });
}

// Only extract the receipt. Reuse is decided by the existing host and
// proof engine, never by displayed counts or statuses in a supplied file.
function resumeReceipt(value: unknown): string | undefined {
  if (!isObj(value) || value.format !== 'sizhi-selfcheck-summary') {
    return unpackReport(value).keyFacts.dependence?.proofBatch?.continuation;
  }
  if (value.version !== 1 || value.view !== 'summary' || value.upstreamCommit !== currentRelease.upstreamCommit
    || typeof value.reportHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.reportHash)) {
    throw new Error('摘要版本或格式不匹配。');
  }
  const batch = value.proofBatch;
  return isObj(batch) && typeof batch.continuation === 'string' ? batch.continuation : undefined;
}

export async function runVerifyCli(argv = process.argv.slice(2), opts: VerifyOptions = {}) {
  const { flags, pos } = parseArgs(argv);
  const outStream = opts.stdout || process.stdout;
  if (flags.help) {
    outStream.write(HELP);
    return 0;
  }

  let cmd = 'selfcheck';
  let rest = pos;
  if (['selfcheck', 'verify', 'list', 'spec', 'run'].includes(pos[0])) {
    cmd = pos[0];
    rest = pos.slice(1);
  } else if (flags.stdin && pos.length === 0) {
    cmd = 'selfcheck';
  }

  if (flags.summary && (flags.deduplicate || flags.text || rest.length > 1 || !['selfcheck', 'verify'].includes(cmd))) {
    throw new Error('--summary 仅用于单份核验。');
  }
  if (flags.deduplicate && (flags.text || rest.length > 1 || !['selfcheck', 'verify'].includes(cmd))) {
    throw new Error('--deduplicate 仅适用于单份自证的 JSON 输出。');
  }
  if (flags.engine === 'precompute' && cmd !== 'run') throw new Error('precompute 仅用于开发者 run 查表');
  if (flags.resumeFile && (flags.dependenceProof === false || rest.length > 1 || !['selfcheck', 'verify'].includes(cmd))) {
    throw new Error('续跑仅适用于单份自证，不能与关闭消元证明同时使用。');
  }
  if (flags.stdin && cmd !== 'selfcheck' && cmd !== 'verify') throw new Error('--stdin 只用于单份自证。');
  if ((cmd === 'run' && rest.length > 2) || (cmd === 'spec' && rest.length > 1)) throw new Error(`${cmd} 多余的位置参数`);
  const compactJson = (v: unknown) => JSON.stringify(v, null, flags.compact ? 0 : 2);
  const bridgeOpts = {
    ...(flags.offline ? { offline: true } : {}),
    ...(flags.baseUrl ? { baseUrl: flags.baseUrl } : {}),
    ...(flags.cacheDir ? { cacheDir: flags.cacheDir } : {}),
    ...opts.bridgeOpts,
  };

  if (cmd === 'list') {
    const deps = { bridge: await getNodeBridge('wasm', ROOT, bridgeOpts) };
    const list = await listModelsUseCase(deps, { text: rest.join(' ') || undefined, includeUnsupported: flags.all });
    outStream.write(compactJson(list) + '\n');
    return 0;
  }

  if (cmd === 'spec') {
    if (!rest[0]) throw new Error('spec 命令需要 <modelId>');
    const deps = { bridge: await getNodeBridge('wasm', ROOT, bridgeOpts) };
    const spec = await getModelSpecUseCase(deps, rest[0]);
    outStream.write(compactJson({ ...spec, paramFormatHint: PARAM_FORMAT_HINT }) + '\n');
    return 0;
  }

  if (cmd === 'run') {
    if (!rest[0] || rest[1] === undefined) throw new Error('run 命令需要 <modelId> <argsJson数组或具名对象>');
    const args = parseExactJson(rest[1]);
    const bridge = await getNodeBridge(flags.engine, ROOT, flags.engine === 'wasm' ? bridgeOpts : {});
    const r = await runModelUseCase({ bridge }, rest[0], args);
    outStream.write(compactJson(r) + '\n');
    return r.status === 'ok' ? 0 : 1;
  }

  if ((flags.stdin || opts.stdinText !== undefined) && rest.length) throw new Error('--stdin 不能与论据包文件同时指定。');
  const modelEngine = flags.engine === 'native' ? 'native' : 'wasm';
  const runtime = createNodeRuntime(modelEngine, ROOT, bridgeOpts);
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  try {
    let resume: string | undefined;
    if (flags.resumeFile) {
      const saved = await readBundle(flags.resumeFile);
      try { resume = resumeReceipt(saved); }
      catch { throw new SelfCheckFailure('input', 'file', [], new Error('无法读取报告，请核对版本和公式引用。')); }
      if (typeof resume !== 'string' || !resume || resume.length > receiptLimit) {
        throw new SelfCheckFailure('input', 'file', [], new Error('这份报告没有可用的消元证明续跑凭据。'));
      }
    }
    const getDeps = runtime.forRequest(runtime.getDeps, flags.dependenceProof, {
      mode: flags.proofMode, resume, signal: cancel.signal,
      progress(event) {
        if (event.phase !== 'finished' && !cancel.signal.aborted && !process.listeners('SIGINT').includes(stop)) {
          process.once('SIGINT', stop);
        }
        if (flags.proofProgress) (opts.stderr ?? process.stderr).write(JSON.stringify(event) + '\n');
      },
    });
    if (rest.length > 1) {
      const batch = await runSelfCheckBatch(rest, getDeps);
      outStream.write((flags.text ? batchText(batch) : compactJson(batch)) + '\n');
      return batch.exitCode;
    }
    const request = rest.length ? await readBundle(rest[0])
      : parseBundle(opts.stdinText ?? await readStdin(opts.stdinStream || process.stdin));
    const report = await selfCheckUseCase(getDeps, request);
    const save = readPreferences().saveReports === true;
    const summary = flags.summary ? reportReader(report).summary : undefined;
    if (flags.summary && save && summary) reportFiles().put(summary.reportId, report);
    if (flags.summary && summary) {
      const response = save ? { ...summary, storage: 'file' } : {
        ...summary, storage: 'none', reportId: undefined, nextCall: null, note: '未保存，退出后无法凭编号回查。请保留关键前提。',
      };
      outStream.write(JSON.stringify(response) + '\n');
    } else if (flags.deduplicate) outStream.write(JSON.stringify(packReport(report)) + '\n');
    else if (!flags.text && (flags.compact || report.keyFacts.dependence?.proofBatch)) {
      for (const chunk of reportChunks(report)) outStream.write(chunk);
      outStream.write('\n');
    } else outStream.write((flags.text ? report.textDiagnostic : compactJson(report)) + '\n');
    return report.overall === 'rejected' ? 1 : 0;
  } catch (error) {
    (opts.stderr || process.stderr).write(JSON.stringify(selfCheckError(error)) + '\n');
    return 2;
  } finally { process.off('SIGINT', stop); }
}
