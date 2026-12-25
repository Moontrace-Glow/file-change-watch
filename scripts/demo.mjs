import fs from 'node:fs';
import path from 'node:path';
import { startServer } from '../dist/server/server.js';

const root = path.resolve('examples/demo-project');
const srcRoot = process.cwd();
const webDir = path.join(srcRoot, 'dist/web');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(root, { recursive: true, force: true });
for (const d of ['src/app/orders', 'src/app/users', 'src/domain/order', 'src/infra/db', 'tests', 'scripts']) {
  fs.mkdirSync(path.join(root, d), { recursive: true });
}
fs.writeFileSync(path.join(root, 'src/app/orders/OrderController.ts'), 'export class OrderController {\n  list() { return []; }\n}\n');
fs.writeFileSync(path.join(root, 'src/app/orders/order.routes.ts'), 'export const routes = ["/orders"];\n');
fs.writeFileSync(path.join(root, 'src/app/users/UserProfile.tsx'), 'export const UserProfile = () => null;\n');
fs.writeFileSync(path.join(root, 'src/domain/order/OrderService.ts'), 'export class OrderService {}\n');
fs.writeFileSync(path.join(root, 'src/infra/db/index.ts'), 'export const db = {};\n');
fs.writeFileSync(path.join(root, 'tests/orders.test.ts'), 'import { test } from "node:test";\n');
fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "demo-project" }\n');

// 第一轮：模拟「上一次监视会话」，把 A/M/R/D 四类事件写进 .file-watch/changes.jsonl
const first = await startServer({ root, webDir, port: 4174 });
await wait(300);
fs.writeFileSync(path.join(root, 'src/app/orders/NEW_ROUTE.ts'), 'export const route = "/new";\n');
fs.writeFileSync(path.join(root, 'src/infra/db/cache.tmp.ts'), 'export const cache = true;\n');
await wait(400);
fs.writeFileSync(path.join(root, 'src/app/orders/OrderController.ts'), 'export class OrderController {\n  list() { return []; }\n  create() { return 1; }\n}\n');
await wait(400);
fs.renameSync(path.join(root, 'src/infra/db/cache.tmp.ts'), path.join(root, 'src/infra/db/cache.ts'));
await wait(400);
fs.writeFileSync(path.join(root, 'src/domain/order/TO_DELETE.ts'), 'export const old = 1;\n');
await wait(400);
fs.unlinkSync(path.join(root, 'src/domain/order/TO_DELETE.ts'));
await wait(500);
await first.close();
await wait(200);

// 第二轮：新的监视会话——启动时回放历史，并继续接收实时事件
const running = await startServer({ root, webDir, port: 4173 });
await wait(500);
fs.writeFileSync(path.join(root, 'src/app/users/UserProfile.tsx'), 'export const UserProfile = () => null;\nexport const avatar = true;\n');
console.log(`[demo] ${running.url}`);
fs.writeFileSync(path.join(srcRoot, 'dist/demo-url.txt'), running.url);
