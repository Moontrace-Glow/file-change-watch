#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server/server.js';

const args = process.argv.slice(2);
const get = (flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--help') || args.includes('-h')) {
  console.log(`file-watch — 通用的文件改动实时监视服务

用法:
  file-watch [--root <目录>] [--config <配置文件>] [--port <端口>]

参数:
  --root     监视根目录，默认当前目录（或向上查找 .git 根）
  --config   指定 watch.config.json 路径
  --port     指定本地端口，默认系统随机分配
  --help     显示帮助

目录选取: 自动识别工作区/ Git 根，配置文件 watch.config.json 的 watchRoots 可覆盖。
任意 Agent 写入文件即自动纳入监视；来源标注见 src/adapters/presets/。
`);
  process.exit(0);
}

const root = get('--root') || process.cwd();
const configFile = get('--config');
const portArg = get('--port');
const port = portArg ? Number(portArg) : undefined;

const running = await startServer({ root, configFile, port });
const infoPath = path.join(running.engine.root, '.file-watch', 'server.json');
fs.mkdirSync(path.dirname(infoPath), { recursive: true });
fs.writeFileSync(infoPath, JSON.stringify({ url: running.url, token: running.token, port: running.port }, null, 2));

console.log(`[file-watch] root: ${running.engine.root}`);
console.log(`[file-watch] url:  ${running.url}`);
console.log(`[file-watch] info: ${infoPath}`);

const shutdown = async () => {
  try {
    fs.unlinkSync(infoPath);
  } catch {
    // ignore
  }
  await running.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
