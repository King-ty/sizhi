#!/usr/bin/env node
// Cross-check the compiler's actual input graph against first-party source files.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
/** @param {string} file */
const relative = file => path.relative(root, file).split(path.sep).join('/');
const configPath = path.join(root, 'tsconfig.json');
const config = ts.readConfigFile(configPath, ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, configPath);
if (parsed.errors.length) throw new Error(ts.flattenDiagnosticMessageText(parsed.errors[0].messageText, '\n'));
const { options, fileNames } = parsed;
if (!options.allowJs || !options.checkJs || !options.strict || !options.noEmit || options.noCheck) {
  throw new Error('入口检查要求 strict、allowJs、checkJs、noEmit 和完整诊断。');
}

const program = ts.createProgram(fileNames, options);
const inputs = new Set(program.getSourceFiles().map(f => relative(f.fileName))
  .filter(name => !name.startsWith('../') && !name.includes('node_modules/')));
const exceptions = [];
const areas = ['cli', 'client', 'scripts', 'adapters', 'lib', 'web', 'bridge/proof', 'tests'];
const sources = areas.flatMap(area => fs.readdirSync(path.join(root, area), { recursive: true, encoding: 'utf8' })
  .map(file => area + '/' + file.split(path.sep).join('/'))).concat(fs.readdirSync(root));

for (const name of sources.filter(file => /\.[cm]?[jt]sx?$/.test(file)).sort()) {
  if (/^tests\/unit\/.*\.test\.mjs$/.test(name) && !inputs.has(name)) {
    exceptions.push(name);
    continue;
  }
  const file = program.getSourceFile(path.join(root, name));
  if (!file || !inputs.has(name)) throw new Error(`没有纳入类型检查 ${name}`);
  if (file.isDeclarationFile && !['web/vite-env.d.ts', 'bridge/proof/kernel.d.ts'].includes(name)) {
    throw new Error(`请检查实现本身或登记必要的外部声明 ${name}`);
  }
  if (/^\s*\/\/\s*@ts-(?:nocheck|ignore|expect-error)\b/m.test(file.text)) throw new Error(`检查被绕过 ${name}`);
}

// The real fixture has already passed the normal project check. Mutate only the
// in-memory copy, and require the compiler to reject this exact field in it.
const fixture = path.join(root, 'tests/types/release.ts');
const original = program.getSourceFile(fixture);
if (!original || program.getSemanticDiagnostics(original).length) throw new Error('共享类型正例无法编译。');
const changed = original.text.replace('upstreamCommit:', 'upstreamComit:');
const host = ts.createCompilerHost(options);
const load = host.getSourceFile.bind(host);
/** @type {ts.CompilerHost['getSourceFile']} */
const loadFixture = (name, version, ...args) => path.resolve(name) === fixture
  ? ts.createSourceFile(name, changed, version) : load(name, version, ...args);
host.getSourceFile = loadFixture;
const negative = ts.createProgram([fixture], options, host);
const broken = negative.getSourceFile(fixture);
if (!broken || !negative.getSemanticDiagnostics(broken).some(d => (d.code === 2561 || d.code === 2353)
  && d.start === changed.indexOf('upstreamComit:'))) throw new Error('共享字段拼写错误未被检查发现。');

if (process.argv.includes('--list')) {
  for (const name of [...inputs].sort()) console.log(`检查  ${name}`);
  for (const name of exceptions) console.log(`例外  ${name}（Node 单测由 npm test 执行）`);
}
console.log(`[types] ${inputs.size} 个项目文件。CLI、客户端与脚本均检查实现。${exceptions.length} 个 Node 单测单独执行。共享字段正反例通过。`);
