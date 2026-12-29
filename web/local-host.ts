import type { Extension } from '../lib/resources/manifest.ts';

export const localHost = typeof document !== 'undefined' && document.querySelector('meta[name="sizhi-host"]')?.getAttribute('content') === 'local-v1'
  && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname);

export const localSearch = localHost && document.querySelector('meta[name="sizhi-search"]')?.getAttribute('content') === 'api-v1';

const session = (() => {
  if (!localHost) return '';
  const url = new URL(location.href);
  const key = url.searchParams.get('token') ?? '';
  if (url.searchParams.has('token')) {
    url.searchParams.delete('token');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  }
  return key;
})();

export async function localRequest<T>(path: string, body?: string | Blob, component?: Extension): Promise<T> {
  const url = new URL(path, location.origin);
  if (!localHost || url.origin !== location.origin || !url.pathname.startsWith('/api/') || url.search || url.hash) {
    throw new Error('此操作仅限当前本地服务。');
  }
  const auth = '本地服务未授权。请使用 sizhi serve 启动时显示的完整链接重新打开。';
  if (!session) throw new Error(auth);
  const headers = new Headers({ Authorization: `Bearer ${session}` });
  if (component) headers.set('X-Sizhi-Selected-Extension', component);
  if (body !== undefined && path.startsWith('/api/components/')) headers.set('X-Sizhi-Confirm', 'component');
  if (body !== undefined && !path.startsWith('/api/components/')) headers.set('Content-Type', 'application/json');
  const granted = new Set<string>();
  for (;;) {
    const response = await fetch(url, {
      headers, method: body === undefined ? 'GET' : 'POST', redirect: 'error', credentials: 'omit',
      body, cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    if (response.status === 401 || response.status === 403) throw new Error(auth);
    const data = await response.json();
    if (response.ok) return data;
    const req = data?.request;
    const grant = req?.taskGrant || req?.grant;
    if (response.status !== 428 || data?.kind !== 'authorization_required' || !req || !/^[a-f0-9]{64}$/.test(grant)
      || granted.has(grant) || granted.size > 6) throw new Error(data?.error || '本机服务调用失败。');
    const { describeDownload } = await import('../lib/resources/network.ts');
    const scope = req.taskGrant ? '本次操作所需的同源基础文件，不含扩展' : '此文件';
    if (!window.confirm(`${describeDownload(req)}\n允许下载${scope}吗？`)) throw new Error('已取消下载。');
    granted.add(grant);
    headers.set('X-Sizhi-Resource-Grant', grant);
  }
}
