import type { CliIO } from './contracts.ts';
import { CatalogSource } from '../adapters/node-catalog-source.ts';
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { accessFailure, readPreferences, setSearchEngine } from '../adapters/node-network.ts';
import { installedInfo, installPath, nodeExtensions } from '../adapters/node-components.ts';
import { describeComponent, installComponent, uninstallComponent } from '../adapters/node-component-service.ts';
import { maxComponentBytes } from '../adapters/component-archive.ts';
import { asExtension, engineChoice, extensionTarget, extensionTitles } from '../lib/resources/extensions.ts';
import { extensions } from '../lib/resources/manifest.ts';
import { pendingDownload } from '../lib/resources/network.ts';
import { resolveNodeResourceSource } from './node-runtime.ts';
import { createSearchGraphRuntime } from './search-graph-runtime.ts';
import { getStreams, parseFlags, bridgeOptsFromFlags } from './search-cli.ts';

const usage = 'sizhi component status [sqlite|z3|proof] 或 sizhi component install|update|remove sqlite|z3|proof [--from-file 包.tar.gz] [--yes] [--dry-run] [--json]。安装 SQLite 可加 --set-default。';
const actionNames = { install: '安装', update: '更新', remove: '卸载' };
const states = { incompatible: '损坏或不兼容，请更新', installed: '已安装', bundled: '发行包内置', missing: '未安装' };

export async function runComponentCli(argv: string[], io: CliIO = {}, legacy = false) {
  const { writeOut, writeErr, inStream, outStream } = getStreams(io);
  let json = argv.includes('--json');
  try {
    if (argv[0] === '--help') { writeOut(usage + '\n'); return 0; }
    const action = argv[0];
    if (action !== 'status' && action !== 'install' && action !== 'update' && action !== 'remove') throw new Error(usage);
    const { positional, flags } = parseFlags(argv.slice(1), {
      bools: new Set(['yes', 'dry-run', 'json', 'offline', 'set-default'] as const),
      vals: new Set(['from-file', 'install-dir', 'base-url', 'cache-dir', 'resources-dir'] as const),
    });
    json = Boolean(flags.json);
    const ask = async (question: string) => {
      if (io.askFn) return /^(y|yes|是)$/i.test(String(await io.askFn(question)).trim());
      const rl = createInterface({ input: inStream, output: outStream });
      try { return /^(y|yes|是)$/i.test((await rl.question(question)).trim()); }
      catch { return false; } finally { rl.close(); }
    };
    const interactive = !json && (io.isTTY ?? (inStream.isTTY && outStream.isTTY));
    const id = legacy ? 'sqlite' : positional.length ? asExtension(positional[0]) : undefined;
    if (positional.length > 1 || (legacy && positional.length && positional[0] !== 'sqlite')
      || (id !== 'sqlite' && (flags['install-dir'] || flags['set-default']))
      || (['status', 'remove'].includes(action) && (flags['set-default'] || flags['from-file']))) throw new Error(usage);
    const options = { ...bridgeOptsFromFlags(flags), installDir: flags['install-dir'] };
    const source = resolveNodeResourceSource(io.root, options);
    if (!(source instanceof CatalogSource)) throw new Error('当前资源目录缺少版本清单，无法管理扩展。');
    const emit = (record: object, human: string) => writeOut((json ? JSON.stringify(record) : human) + '\n');
    const defaultEngine = readPreferences().searchEngine ?? 'scan';
    if (action === 'status') {
      const items = (id ? [id] : extensions).map(key => describeComponent(source, key, options));
      const record = { ok: true, defaultEngine, components: items };
      if (legacy) {
        const installDir = installPath('sqlite', options);
        const rt = createSearchGraphRuntime({ root: io.root, bridgeOpts: options, installDir });
        const scan = await rt.getScanAvailability();
        const info = items[0];
        Object.assign(record, { scan, sqliteInstalled: info.installed, sqliteBroken: info.broken, installDir,
          installedUpstreamCommit: info.upstreamCommit, sizeBytes: info.sizeBytes });
      }
      emit(record, [`默认检索引擎 ${defaultEngine}`, ...items.map(item =>
        `${extensionTitles[item.id]}　${states[item.state]}　当前 ${item.version || (item.bundled ? item.targetVersion : '—')}　匹配版本 ${item.targetVersion ?? '未声明'}　语料 ${item.targetUpstream?.slice(0, 12) ?? '—'}`)].join('\n'));
      return 0;
    }
    if (!id) throw new Error(usage);
    const root = installPath(id, options);
    const target = extensionTarget(nodeExtensions(), id);
    const before = installedInfo(id, root);
    const from = flags['from-file'];
    if (from && (!fs.statSync(from).isFile() || fs.statSync(from).size > maxComponentBytes(id))) throw new Error('需要大小不超过 ' + (maxComponentBytes(id) >> 20) + ' MiB 的本地组件包。');
    const component = target.components[id];
    if (!component) throw new Error('扩展包缺少对应的组件清单。');
    const plan = { action, engine: id, installDir: root, mode: from ? 'from-file' : 'online',
      files: Object.keys(target.files), estimatedBytes: component.bytes, upstreamCommit: target.upstreamCommit };
    const message = `${actionNames[action]} ${extensionTitles[id]}　${root}　${plan.files.length} 个文件　${plan.estimatedBytes} 字节。`;
    if (flags['dry-run']) { emit({ ok: true, dryRun: true, plan }, message + '仅预览，未写入。'); return 0; }
    if (!flags.yes && !(interactive && await ask(message + '确认操作？[y/N] '))) {
      emit({ ok: false, requiresYes: true, plan }, message + '未操作。非交互环境请显式加 --yes。');
      return 1;
    }
    if (action === 'remove') {
      const removedCount = uninstallComponent(source, id, options);
      emit({ ok: true, installDir: root, removedCount, wasInstalled: before.installed },
        `已移除 ${removedCount} 个独立组件文件。发行包内置文件、其他组件及检索偏好保留。`);
      return 0;
    }
    const result = await installComponent(source, id, options, from ? fs.readFileSync(from) : undefined);
    if (id === 'sqlite' && (flags['set-default'] || (interactive && defaultEngine !== 'sqlite-fts5' &&
      await ask(`SQLite FTS5 安装完成。${engineChoice}\n将 SQLite 设为本机默认检索引擎？[y/N] `)))) {
      setSearchEngine('sqlite-fts5');
    }
    const current = readPreferences().searchEngine ?? 'scan';
    emit({ ok: true, ...result, defaultEngine: current, comparison: id === 'sqlite' ? engineChoice : undefined },
      `${extensionTitles[id]} 已通过校验并安装到 ${root}。` +
      (id === 'sqlite' ? `\n${engineChoice}\n当前默认检索引擎 ${current}。` : ''));
    return 0;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const pending = pendingDownload(e) ?? accessFailure();
    if (pending) writeErr(JSON.stringify(pending.toJSON()) + '\n');
    else if (json) writeOut(JSON.stringify({ ok: false, error: message }) + '\n');
    else writeErr(`组件操作失败。${message}\n`);
    return 2;
  }
}
