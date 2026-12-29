// Simple, exact C function extraction from Lean-generated .c files.
// Lean C formatting places braces cleanly; we mask string literals before counting braces.

/** @param {string} s */
export function maskCStringLiterals(s) {
  return s.replace(/"(?:\\.|[^"\\])*"/g, (m) => '"' + ' '.repeat(Math.max(0, m.length - 2)) + '"');
}

/**
 * @param {string} cText
 * @param {string} sym
 */
export function extractFunctionBody(cText, sym) {
  const needle = `${sym}(`;
  let pos = 0;
  while (true) {
    const idx = cText.indexOf(needle, pos);
    if (idx < 0) return null;
    pos = idx + 1;
    const ls = cText.lastIndexOf('\n', idx) + 1;
    const ob = cText.indexOf('{', idx);
    if (ob < 0 || ob - idx > 300) continue;
    const between = cText.slice(idx, ob);
    if (between.includes(';') || between.includes('=')) continue;
    const linePrefix = cText.slice(ls, idx).trim();
    if (linePrefix.includes('extern') && !linePrefix.includes('static') && linePrefix.startsWith('extern')) continue;
    const end = findCloseBrace(cText, ob);
    if (end < 0) continue;
    const full = cText.slice(ls, end + 1).trim();
    const header = full.slice(0, full.indexOf('{')).trim();
    return { sym, header, full };
  }
}

/**
 * @param {string} text
 * @param {number} openIdx
 */
function findCloseBrace(text, openIdx) {
  const masked = maskCStringLiterals(text);
  let depth = 0;
  for (let i = openIdx; i < masked.length; i += 1) {
    if (masked[i] === '{') depth += 1;
    else if (masked[i] === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * @param {string} rawCText
 * @returns {import('./bridge-types.ts').FunctionIndex & {includes:string[]}}
 */
export function indexCText(rawCText) {
  const cleaned = rawCText
    .replace(/^\s*#\s*(?:ifdef\s+__cplusplus|else|endif)\s*$/gm, '')
    .replace(/extern\s+"C"\s*\{/g, '')
    .replace(/extern\s+"C"/g, 'extern');
  const functions = new Map();
  const datas = new Map();
  const fnPrototypes = new Map();
  const dataPrototypes = new Map();
  const includes = new Set(['#include <lean/lean.h>']);

  const masked = maskCStringLiterals(cleaned.replace(/\/\*[\s\S]*?\*\//g, ''));
  let start = 0;
  let depth = 0;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = masked[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      if (depth === 0) { start = i + 1; continue; }
      depth -= 1;
      if (depth === 0) {
        let end = i + 1;
        while (end < cleaned.length && /\s/.test(cleaned[end])) end += 1;
        if (cleaned[end] === ';') end += 1;
        const unit = cleaned.slice(start, end).trim();
        start = end;
        i = end - 1;
        addUnit(unit);
      }
    } else if (ch === ';' && depth === 0) {
      const unit = cleaned.slice(start, i + 1).trim();
      start = i + 1;
      addUnit(unit);
    } else if (ch === '\n' && depth === 0) {
      const unit = cleaned.slice(start, i).trim();
      if (unit.startsWith('#')) {
        if (unit.startsWith('#include')) includes.add(unit);
        start = i + 1;
      }
    }
  }

  /** @param {string} unit */
  function addUnit(unit) {
    if (!unit || unit.startsWith('#') || unit.startsWith('//')) return;
    if (unit.includes('{')) {
      const ob = unit.indexOf('{');
      const hdrRaw = unit.slice(0, ob);
      const m = /([A-Za-z_][A-Za-z0-9_]*)\s*\([^;{}]*\)\s*$/.exec(hdrRaw.replace(/\n/g, ' '));
      if (m) {
        const name = m[1];
        const hdr = hdrRaw.trim().replace(/\s+/g, ' ');
        functions.set(name, { name, header: hdr, full: unit });
        fnPrototypes.set(name, `${hdr};`);
      }
      return;
    }
    if (!unit.endsWith(';')) return;
    if (unit.includes('(')) {
      const m = /([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*;\s*$/.exec(unit.replace(/\n/g, ' '));
      if (m) fnPrototypes.set(m[1], unit.replace(/\s+/g, ' '));
      return;
    }
    const dNames = [...unit.matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*(?==|;)/g)]
      .map((m) => m[1])
      .filter((n) => !['const', 'static', 'struct', 'lean_object', 'lean_string_object', 'lean_once_cell_t'].includes(n));
    for (const nm of dNames) {
      datas.set(nm, unit);
      const externLine = unit.replace(/^\s*static\s+/, 'extern ').replace(/\s*\{[\s\S]*$/, ';').replace(/\s+/g, ' ');
      dataPrototypes.set(nm, externLine);
    }
  }

  return { includes: [...includes], functions, datas, fnPrototypes, dataPrototypes };
}

/**
 * @param {string} bodyText
 * @param {import('./bridge-types.ts').FunctionIndex} idx
 */
export function isPureFunctionBody(bodyText, idx) {
  if (bodyText.includes('_init_') || bodyText.includes('__init')) return false;
  for (const id of identifiersIn(bodyText)) {
    if (idx.datas.has(id)) return false;
    if (/_closed__\d+$/.test(id) || /__closed__/.test(id)) return false;
  }
  return true;
}

/**
 * @param {import('./bridge-types.ts').FunctionIndex} idx
 * @param {Iterable<string>} seeds
 */
export function collectClosureFromIndex(idx, seeds) {
  /** @type {import('./bridge-types.ts').FunctionIndex['functions']} */
  const fns = new Map();
  const queue = [...seeds];

  while (queue.length > 0) {
    const s = queue.shift();
    if (!s || fns.has(s)) continue;
    const f = idx.functions.get(s);
    if (!f) continue;
    // Only extract pure leaf functions (no static data / initializer dependencies).
    if (!isPureFunctionBody(f.full, idx)) continue;
    fns.set(s, f);
    for (const id of identifiersIn(f.full)) {
      if (idx.functions.has(id) && !fns.has(id)) queue.push(id);
    }
  }
  return { fns, datas: new Map() };
}

/** @param {string} text */
function identifiersIn(text) {
  const out = [];
  const re = /\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[0]);
  return out;
}

/**
 * @param {Array<{ parsed?: import('./bridge-types.ts').FunctionIndex, closure: ReturnType<typeof collectClosureFromIndex>, allFnPrototypes?: Map<string,string> }>} entries
 */
export function emitCombinedSpecsC(entries) {
  const fnMap = new Map();
  const fnProtoMap = new Map();

  for (const e of entries) {
    for (const [nm, f] of e.closure.fns) fnMap.set(nm, f);
  }
  const globalPrototypes = entries[0]?.allFnPrototypes || new Map();
  for (const nm of fnMap.keys()) {
    if (globalPrototypes.has(nm)) fnProtoMap.set(nm, globalPrototypes.get(nm));
  }

  const bodyText = [...fnMap.values()].map((f) => f.full).join('\n');
  const re = /\b[A-Za-z_][A-Za-z0-9_]{3,}\b/g;
  let m;
  while ((m = re.exec(bodyText)) !== null) {
    const tok = m[0];
    if (!fnMap.has(tok) && globalPrototypes.has(tok)) {
      fnProtoMap.set(tok, globalPrototypes.get(tok));
    }
  }

  const lines = ['#include <lean/lean.h>', '#ifdef __cplusplus', 'extern "C" {', '#endif', ''];
  for (const p of fnProtoMap.values()) lines.push(p);
  lines.push('');
  for (const f of fnMap.values()) {
    lines.push('__attribute__((weak)) ' + f.full.replace(/^\s*static\s+/, ''));
    lines.push('');
  }
  lines.push('#ifdef __cplusplus', '}', '#endif', '');
  return lines.join('\n');
}
