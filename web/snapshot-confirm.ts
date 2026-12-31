// Bundled into the short-lived confirmation page. No case data is embedded.
import { protect } from '../lib/snapshot/archive.ts';
import { snapshotName, fileSize, receiptBytes } from '../lib/snapshot/names.ts';
import { sha256Hex } from '../lib/selfcheck/sha256.ts';
import { saveBytes } from './save-snapshot.ts';

const parent = document.querySelector('main')!;
const key = location.hash.slice(1);
history.replaceState(null, '', '/');
parent.innerHTML = `<small>司直 · 仅限本机</small>
<h1>保存这次核验</h1><p>来自 Agent 的保存请求。请先核对摘要，确认是刚才要求保存的论据包。</p>
<section><small>输入摘要</small><code id="input"></code><small>报告指纹</small><code id="report"></code></section>
<section id="choices">
<label><input type="checkbox" id="full"> 包含原始论据包和完整报告</label>
<small>默认只含运行环境、所需资源和摘要，复算时需要原输入。资源名称和摘要仍可能透露使用线索。</small>
<label><input type="checkbox" id="encrypt" checked> 使用密码加密整个文件</label>
<div id="passwords">
<label>本地密码<input type="password" autocomplete="new-password" id="password"></label>
<label>再输一次<input type="password" autocomplete="new-password" id="again"></label>
<small>丢失密码无法恢复。密码不会发送给 Agent 或本地服务。</small>
</div>
<p id="plain" hidden>明文 ZIP 可被取得文件的人直接读取，包含的卷宗和报告也会公开给持有人。</p>
<label>快照文件名<input type="text" value="sizhi-review" autocomplete="off" id="filename"></label>
<button type="button" class="primary" id="prepare" disabled>确认范围并准备</button>
</section>
<section id="result" hidden><strong id="file"></strong><p>SHA-256</p><code id="hash"></code>
<p>请选择保存位置，并另存摘要。若浏览器直接下载，请核对下载目录。</p>
<button type="button" class="primary" id="save">保存快照</button>
<button type="button" id="receipt" disabled>另存文件摘要</button>
</section>
<p role="status" id="status"></p><button type="button" id="cancel">拒绝并关闭请求</button>`;

const el = (id: string) => document.getElementById(id)!;
const field = (id: string) => el(id) as HTMLInputElement;
const status = (message: string) => { el('status').textContent = message; };
function clear() { field('password').value = field('again').value = ''; }
async function call(path: string) {
  const r = await fetch(path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key }, redirect: 'error', referrerPolicy: 'no-referrer',
    credentials: 'omit', cache: 'no-store',
  });
  if (!r.ok) throw new Error(r.status === 400 ? await r.text() : '此请求已过期。');
  return r;
}
const fail = (e: unknown) => status(e instanceof DOMException && e.name === 'AbortError' ? '取消了保存。'
  : e instanceof Error ? e.message : '操作失败。');

let output: Uint8Array | undefined;
let hash = '';
let filename = '';
let stopped = false;
const stop = (reason: string) => {
  stopped = true;
  clear();
  output = undefined;
  el('result').hidden = el('choices').hidden = el('cancel').hidden = true;
  status(reason);
};
const timeout = setTimeout(() => { stop('请求已过期。'); }, 5 * 60_000);
void call('/preview').then(r => r.json()).then(info => {
  el('input').textContent = info.inputDigest;
  el('report').textContent = info.reportHash || '待重新核验';
  field('prepare').disabled = false;
}).catch(() => stop('请求不可用，请关闭页面。'));
field('encrypt').onchange = () => {
  const encrypted = field('encrypt').checked;
  clear();
  el('passwords').hidden = !encrypted;
  el('plain').hidden = encrypted;
};
field('cancel').onclick = () => {
  stop('已拒绝本次保存请求。');
  clearTimeout(timeout);
  void call('/cancel').catch(() => {});
};
field('prepare').onclick = async () => {
  const encrypt = field('encrypt').checked;
  const password = encrypt ? field('password').value : undefined;
  if (encrypt && (!password?.trim() || password !== field('again').value)) {
    status('请输入两次相同的非空密码。');
    return;
  }
  try { filename = snapshotName(field('filename').value, encrypt); }
  catch (e) { fail(e); return; }
  clear();
  el('choices').hidden = true;
  status('正在本机核验和准备归档…');
  try {
    const response = await call(field('full').checked ? '/full' : '/environment');
    const bytes = await protect(new Uint8Array(await response.arrayBuffer()), password);
    if (stopped) return;
    output = bytes;
    hash = sha256Hex(bytes);
    el('hash').textContent = hash;
    el('file').textContent = filename + ' · ' + fileSize(bytes.length);
    el('result').hidden = false;
    status('已准备，尚未写入。');
  } catch (e) { if (!stopped) fail(e); }
};
field('save').onclick = async () => {
  if (!output || stopped) return;
  field('save').disabled = field('cancel').disabled = true;
  try {
    const message = await saveBytes(filename, output, async () => { await call('/preview'); });
    clearTimeout(timeout);
    output = undefined;
    el('cancel').hidden = true;
    field('receipt').disabled = false;
    status(message + '。请将摘要单独妥善保存。');
    await call('/done').catch(() => {});
  } catch (e) {
    field('save').disabled = field('cancel').disabled = false;
    if (!stopped) fail(e);
  }
};
field('receipt').onclick = () => {
  void saveBytes(filename + '.sha256', receiptBytes(hash)).then(status).catch(fail);
};
