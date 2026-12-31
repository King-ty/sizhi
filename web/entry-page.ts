export const pages = {
  start: '产品介绍与接入',
  home: '工作台',
  library: '法条与模型库',
  trial: '模型试算',
  workbench: '草案对撞',
  builder: '逻辑搭建',
  selfcheck: 'Agent 自证演示',
};
export type PageName = keyof typeof pages;
export const visitKey = 'sizhi.visited.v1';
export const defaultKey = 'sizhi.start-page.v1';

export function pageName(name: unknown): PageName | undefined {
  return typeof name === 'string' && Object.hasOwn(pages, name) ? name as PageName : undefined;
}

export function entryPage(hash: string, preference: string | null, seen: boolean): PageName {
  return pageName(hash.slice(1)) ?? pageName(preference) ?? (seen ? 'home' : 'start');
}

// Reading is side-effect free. StrictMode may evaluate the initializer more than once.
export function readVisit() {
  try {
    return { seen: localStorage.getItem(visitKey) === '1', preferred: pageName(localStorage.getItem(defaultKey)) };
  } catch {
    return { seen: false, preferred: undefined };
  }
}

export function savePreference(page?: PageName) {
  try {
    if (page) localStorage.setItem(defaultKey, page);
    else localStorage.removeItem(defaultKey);
    return true;
  } catch { return false; }
}
