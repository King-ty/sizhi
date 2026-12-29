import { describeDownload, type DownloadRequest } from '../lib/resources/network.ts';

const prompts = new Map<string, Promise<boolean>>();

/** Only a same-origin local host can request a one-file grant. A grant is never stored. */
async function resource(input: string, extension?: 'sqlite' | 'proof' | 'z3') {
  const headers = new Headers();
  if (extension) headers.set('X-Sizhi-Selected-Extension', extension);
  const send = () => fetch(input, { headers, referrerPolicy: 'no-referrer', credentials: 'omit', cache: 'no-cache', redirect: 'error' });
  let response = await send();
  const attempted = new Set<string>();
  while (response.status === 428 && response.url && new URL(response.url).origin === location.origin
    && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
    const issue = await response.clone().json();
    const request = issue.request as DownloadRequest;
    if (issue.kind !== 'authorization_required' || !request || !/^[a-f0-9]{64}$/.test(request.grant)
      || attempted.has(request.grant) || attempted.size >= 2) break;
    attempted.add(request.grant);
    let answer = prompts.get(request.grant);
    if (!answer) {
      answer = Promise.resolve().then(() => window.confirm(`${describeDownload(request)}\n是否允许本次下载？`));
      prompts.set(request.grant, answer);
      answer.finally(() => prompts.delete(request.grant));
    }
    if (!await answer) throw new Error('已取消本次下载，未更改联网设置。');
    headers.set('X-Sizhi-Resource-Grant', request.grant);
    response = await send();
  }
  return response;
}

export const resourceFetch = (input: string) => resource(input);
export const sqliteResourceFetch = (input: string) => resource(input, 'sqlite');
export const extensionFetch = resource;
