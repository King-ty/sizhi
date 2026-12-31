import { execFile, type ExecFileOptions } from 'node:child_process';

type Options = Pick<ExecFileOptions, 'cwd' | 'env' | 'maxBuffer' | 'timeout'>;
type Result = { status: number; stdout: string; stderr: string };

// 这些测试在同一事件循环里运行 HTTP 服务和客户端。同步等待 CLI 会阻塞连接回收。
export function runNode(args: string[], options: Options): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, args, { ...options, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve({ status: 0, stdout, stderr });
      // 业务拒绝的退出码由用例断言。启动失败、超时和信号中断均为执行错误。
      if (typeof error.code !== 'number' || error.killed || error.signal) return reject(error);
      resolve({ status: error.code, stdout, stderr });
    });
    child.stdin?.end();
  });
}
