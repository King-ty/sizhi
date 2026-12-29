import type { Release } from '../../cli/contracts.ts';

export const fixture: Release = {
  applicationVersion: '0.0.0',
  upstreamCommit: '0'.repeat(40),
};
