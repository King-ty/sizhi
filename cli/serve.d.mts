export function startSizhiServe(opts?: {
  host?: string;
  port?: number;
  token?: string;
  root?: string;
  distDir?: string;
  resourcesDir?: string;
  sessionFile?: string;
  bridgeOpts?: Record<string, unknown>;
}): Promise<{
  server: unknown;
  host: string;
  port: number;
  url: string;
  token: string;
  sessionFile: string;
  close: () => Promise<void>;
}>;

export function runServeCli(argv: string[]): Promise<unknown>;
