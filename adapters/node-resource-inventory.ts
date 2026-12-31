import { proofFiles } from '../lib/proof/resources.ts';
import { gunzipSync } from 'node:zlib';
import { SEARCH_INDEX_SQL_VERSION, SEARCH_TEXT_PACK_VERSION } from '../lib/search/types.ts';
import { parseModelsIndex } from '../lib/bridge/model-index.ts';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  anchors, componentDetails, componentOf, filesFor, inventoryIdentity, inventoryPath, profiles,
  readInventory, type Component, type Inventory, type Profile,
} from '../lib/resources/manifest.ts';

interface Ref { file: string; bytes: number; sha256: string }
type Options = { upstreamCommit: string; applicationVersion: string; identity?: string };

export function resourceFile(root: string, file: string) {
  if (file !== inventoryPath) componentOf(file);
  let current = root;
  for (const part of file.split('/')) {
    current = path.join(current, part);
    const entry = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!entry) throw new Error(`缺少必需资源 ${file}`);
    if (entry.isSymbolicLink()) throw new Error(`资源不得使用符号链接 ${file}`);
  }
  if (!fs.statSync(current).isFile()) throw new Error(`资源不是普通文件 ${file}`);
  return current;
}

export function digestFile(name: string) {
  return createHash('sha256').update(fs.readFileSync(name)).digest('hex');
}

export function localInventory(root: string, expected?: Partial<Options>): Inventory {
  const m = readInventory(JSON.parse(fs.readFileSync(resourceFile(root, inventoryPath), 'utf8')), expected);
  if (expected?.applicationVersion && expected.applicationVersion !== m.applicationVersion) {
    throw new Error(`资源程序版本不同，期望 ${expected.applicationVersion}，收到 ${m.applicationVersion}`);
  }
  return m;
}

/** Follow index references instead of treating whatever is left on disk as complete. */
export function buildInventory(root: string, options: Options, profile?: Profile): Inventory {
  const { upstreamCommit, applicationVersion } = options;
  const m: Inventory = {
    format: 'sizhi-resource-hashes', version: 2, upstreamCommit, applicationVersion,
    stats: { models: 0, laws: 0, corpusFiles: 0, wasmPacks: 0 },
    components: {}, files: {}, hashes: {}, identity: '',
  };
  const selected = new Set<Component>(profile ? profiles[profile] : (Object.keys(anchors) as Component[])
    .filter(c => anchors[c].some(name => fs.existsSync(path.join(root, name)))));
  const add = (component: Component, file: string, target?: Ref) => {
    if (componentOf(file) !== component || m.files[file]) throw new Error(`组件引用越界或重复 ${file}`);
    const name = resourceFile(root, file);
    const bytes = fs.statSync(name).size;
    const digest = digestFile(name);
    if (!bytes || (target && (target.bytes !== bytes || target.sha256 !== digest))) throw new Error(`索引大小或摘要不符 ${file}`);
    m.files[file] = { component, bytes, schema: 1 };
    m.hashes[file] = digest;
  };
  const index = (component: Component, format: string, offset = 0) => {
    const file = anchors[component][offset];
    const info = JSON.parse(fs.readFileSync(resourceFile(root, file), 'utf8'));
    const version = info.version ?? (format === 'rule-sandbox-corpus-bundle' ? 1 : 0);
    const valid = component === 'graph' ? version === 2
      : component === 'models' || version === 1 || (component === 'proof' && version === 2);
    if (info.format !== format || !valid) {
      throw new Error(`资源索引格式不兼容 ${file}`);
    }
    if (info.upstreamCommit !== upstreamCommit) throw new Error(`资源上游提交不匹配（fail-closed）${file}`);
    return info;
  };
  for (const c of selected) for (const file of anchors[c]) add(c, file);
  if (selected.has('models')) {
    const encoded = index('models', 'sizhi-models-index');
    const data = parseModelsIndex(encoded);
    if (data.versionId) {
      const { versionId, ...payload } = encoded;
      if (createHash('sha256').update(JSON.stringify(payload)).digest('hex') !== versionId) throw new Error('目录版本摘要不符。');
    }
    if (!data.models?.length || !data.specPacks?.length
      || data.models.some((row: { specPackIndex: number }) => !Number.isInteger(row.specPackIndex) || !data.specPacks[row.specPackIndex])) {
      throw new Error('参数分包引用不完整。');
    }
    m.stats.models = data.models.length;
    for (const file of data.specPacks) add('models', `model-data/${file}`);
  }
  if (selected.has('corpus')) {
    index('corpus', 'rule-sandbox-corpus-bundle', 1);
    const data = index('corpus', 'sizhi-corpus-registry');
    if (!Array.isArray(data.laws) || (!data.laws.length && profile !== 'metadata')) throw new Error('语料目录为空。');
    m.stats.laws = data.laws.length;
    for (const law of data.laws) {
      if (!Number.isSafeInteger(law.fileCount) || law.fileCount < 0) throw new Error('语料文件总数无效。');
      m.stats.corpusFiles += law.fileCount;
      add('corpus', `model-data/${law.pack}`);
    }
  }
  if (selected.has('basis')) index('basis', 'sizhi-law-basis-pack');
  if (selected.has('wasm')) {
    const data = index('wasm', 'sizhi-wasm-packs');
    const mapping = Object.values(data.modelToPack) as number[];
    if (!data.packs?.length || mapping.length !== m.stats.models
      || mapping.some(i => !Number.isInteger(i) || !data.packs[i])) throw new Error('Lean 模型与 WASM 分包映射不完整。');
    m.stats.wasmPacks = data.packs.length;
    for (const pack of data.packs) {
      add('wasm', `wasm/${pack.mjs}`);
      add('wasm', `wasm/${pack.wasm}`, pack);
    }
  }
  if (selected.has('graph')) {
    const data = index('graph', 'sizhi-law-graph-packs');
    if (data.codecVersion !== 3 || !Number.isSafeInteger(data.bucketCount) || data.bucketCount <= 0
      || data.stats.modelCount !== m.stats.models || data.stats.articleNodeCount !== m.stats.corpusFiles) {
      throw new Error('关系图版本、模型数或语料数不同。');
    }
    for (const map of [data.modelBuckets, data.articleBuckets]) {
      if (Object.keys(map).length !== data.bucketCount) throw new Error('关系图分片不完整。');
      for (let i = 0; i < data.bucketCount; i++) add('graph', `model-data/${map[i].file}`, map[i]);
    }
    m.stats.linked = data.stats.mainLinkedModels;
  }
  if (selected.has('scan')) {
    for (const [i, kind] of ['articles', 'models'].entries()) {
      const packed = fs.readFileSync(resourceFile(root, anchors.scan[i]));
      const data = JSON.parse(gunzipSync(packed, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8'));
      if (data.format !== 'sizhi-search-text-pack' || data.version !== SEARCH_TEXT_PACK_VERSION
        || data.upstreamCommit !== upstreamCommit || data.kind !== kind || !Array.isArray(data.records)
        || data.records.length !== data.count || !data.count) throw new Error('Scan 索引格式、记录数或上游版本不同。');
      if (kind === 'articles') {
        if (new Set(data.records.map((r: { ref: string }) => r.ref)).size !== m.stats.corpusFiles) {
          throw new Error('Scan 索引与语料文件数不同。');
        }
        m.stats.articleRecords = data.count;
      } else if (data.count !== m.stats.models) throw new Error('Scan 索引与模型数不同。');
    }
  }
  if (selected.has('sqlite')) {
    const data = index('sqlite', 'sizhi-sqlite-search-index');
    if (data.schemaVersion !== SEARCH_INDEX_SQL_VERSION || (m.stats.models && data.models.count !== m.stats.models)
      || (m.stats.articleRecords && data.articles.count !== m.stats.articleRecords)) throw new Error('SQLite 索引格式或数据集不同。');
    for (const row of [data.sqliteWasm, data.articles, data.models]) add('sqlite', `model-data/${row.file}`, row);
  }
  if (selected.has('proof')) {
    const files = proofFiles(index('proof', 'sizhi-proof-index'), upstreamCommit);
    for (const row of files) add('proof', `proof/${row.file}`, row);
  }
  m.components = componentDetails(m.files);
  m.identity = inventoryIdentity(m);
  return readInventory(m, options);
}

export function requireFiles(root: string, names: string[]) {
  for (const file of names) {
    if (!fs.existsSync(path.join(root, file))) throw new Error(`缺少必需资源 ${file}`);
  }
}

export function checkResources(root: string, profile: Profile, expected?: Partial<Options>) {
  const m = localInventory(root, expected);
  const declared = filesFor(m, profile);
  requireFiles(root, declared);
  const actual = buildInventory(root, { upstreamCommit: m.upstreamCommit, applicationVersion: m.applicationVersion }, profile);
  for (const name of new Set([...declared, ...Object.keys(actual.files)])) {
    if (!m.files[name] || m.files[name].bytes !== actual.files[name]?.bytes || m.hashes[name] !== actual.hashes[name]) {
      throw new Error(`资源大小、引用或摘要与清单不符 ${name}`);
    }
  }
  if (profiles[profile].length >= profiles.standard.length && JSON.stringify(actual.stats) !== JSON.stringify(m.stats)) {
    throw new Error('清单统计与模型或语料不一致。');
  }
  return m;
}

export function saveInventory(root: string, m: Inventory) {
  const file = path.join(root, inventoryPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(readInventory(m)) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function copyResources(from: string, to: string, inventory: Inventory) {
  for (const file of Object.keys(inventory.files)) {
    const out = path.join(to, file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(resourceFile(from, file), out, fs.constants.COPYFILE_FICLONE);
  }
  saveInventory(to, inventory);
}
