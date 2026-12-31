export function startRuntimeOnlyStaticServer(opts?: {
  publicDir?: string;
  tamperWasmFor?: string;
}): Promise<{
  server: import('node:http').Server;
  port: number;
  url: string;
  requestedPaths: string[];
  close(): Promise<void>;
}>;
export function verifyPackagedExecutables(opts?: {
  packagesSummary?: string;
  profile?: 'small' | 'standard' | 'full';
}): Promise<unknown>;
