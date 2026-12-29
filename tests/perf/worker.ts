import type { Reading } from './target.ts';
import type { SearchEngineKind, SearchScope } from '../../lib/search/types.ts';

async function measure(task: string): Promise<Reading> {
  switch (task) {
    case 'web': return (await import('./web.ts')).web();
    case 'agents': return (await import('./agents.ts')).agents();
    case 'graph': return (await import('./graph.ts')).graph();
    case 'collision': return (await import('./collision.ts')).collision();
  }
  const [engine, scope] = task.split('.');
  if (!['scan', 'sqlite-fts5'].includes(engine) || !['articles', 'models', 'all'].includes(scope)) {
    throw new Error('未识别的测试场景。');
  }
  return (await import('./search.ts')).search(engine as SearchEngineKind, scope as SearchScope);
}
process.stdout.write(JSON.stringify(await measure(process.argv[2])));
