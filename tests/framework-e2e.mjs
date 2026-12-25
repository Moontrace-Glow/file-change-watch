// 验证「完整框架」：snapshot.files 覆盖监视范围内全部文件（含从未改动的文件），
// 且忽略规则、上限、切换根目录后的刷新均正确。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../dist/server/server.js';

const projectRoot = process.cwd();
const webDir = path.join(projectRoot, 'dist/web');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-framework-'));

for (const d of ['src/app/orders', 'src/domain', 'src/infra', 'tests', 'node_modules/pkg']) {
  fs.mkdirSync(path.join(root, d), { recursive: true });
}
fs.writeFileSync(path.join(root, 'src/app/orders/OrderController.ts'), 'export class OrderController {}\n');
fs.writeFileSync(path.join(root, 'src/app/orders/order.routes.ts'), 'export const routes = [];\n');
fs.writeFileSync(path.join(root, 'src/domain/OrderService.ts'), 'export class OrderService {}\n');
fs.writeFileSync(path.join(root, 'src/infra/db.ts'), 'export const db = {};\n');
fs.writeFileSync(path.join(root, 'tests/orders.test.ts'), 'import "node:test";\n');
fs.writeFileSync(path.join(root, 'node_modules/pkg/index.js'), 'module.exports = {};\n');
fs.writeFileSync(path.join(root, 'README.md'), '# demo\n');
fs.writeFileSync(path.join(root, 'watch.config.json'), JSON.stringify({
  watchRoots: ['.'],
  ignore: ['.git/**', 'node_modules/**', 'dist/**', 'coverage/**', '.file-watch/**', '*.lock', '*.tmp'],
  changeLog: './.file-watch/changes.jsonl',
  annotationFile: './.file-watch/events.jsonl',
  archMap: './arch.map.json',
  debounceMs: 60,
  stabilityMs: 80,
  activeTtlMs: 3000
}));
fs.writeFileSync(path.join(root, 'arch.map.json'), JSON.stringify({
  layers: [
    { name: '应用层', match: ['src/app/**'] },
    { name: '领域层', match: ['src/domain/**'] },
    { name: '基础设施层', match: ['src/infra/**'] },
    { name: '测试', match: ['tests/**'] }
  ],
  fallback: '其他'
}));

const srv = await startServer({ root, webDir, port: 0 });
await wait(300);

// 只改动 1 个文件，其余文件必须仍出现在 files 中
fs.writeFileSync(path.join(root, 'src/domain/OrderService.ts'), 'export class OrderService { v = 2; }\n');
await wait(400);

const snap = await (await fetch(`http://127.0.0.1:${srv.port}/snapshot?token=${srv.token}`)).json();

const filePaths = snap.files.map((f) => f.path);
const checks = {
  hasFiles: Array.isArray(snap.files) && snap.files.length > 0,
  includesAllSource: ['src/app/orders/OrderController.ts', 'src/app/orders/order.routes.ts', 'src/domain/OrderService.ts', 'src/infra/db.ts', 'tests/orders.test.ts', 'README.md'].every((p) => filePaths.includes(p)),
  excludesNodeModules: filePaths.every((p) => !p.startsWith('node_modules/')),
  excludesLogs: filePaths.every((p) => !p.startsWith('.file-watch/')),
  layerResolved: snap.files.find((f) => f.path === 'src/infra/db.ts')?.layer === '基础设施层' && snap.files.find((f) => f.path === 'README.md')?.layer === '其他',
  statesOnlyChanged: snap.states.some((s) => s.path === 'src/domain/OrderService.ts' && s.kind === 'modified') && snap.states.length === 1,
  noDuplicates: new Set(filePaths).size === filePaths.length,
  filesCoverStates: snap.states.every((s) => filePaths.includes(s.path))
};

console.log(JSON.stringify({ ...checks, files: snap.files.length, states: snap.states.length }, null, 2));
const failed = Object.entries(checks).filter(([, v]) => v !== true);

// 切换根目录后缓存必须失效并重新生成
const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-framework2-'));
fs.mkdirSync(path.join(root2, 'src/app'), { recursive: true });
fs.mkdirSync(path.join(root2, 'assets'), { recursive: true });
fs.writeFileSync(path.join(root2, 'src/app/Page.ts'), 'export const page = 1;\n');
fs.writeFileSync(path.join(root2, 'assets/a.css'), 'body {}\n');
await fetch(`http://127.0.0.1:${srv.port}/api/select?token=${srv.token}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ path: root2 })
});
const snap2 = await (await fetch(`http://127.0.0.1:${srv.port}/snapshot?token=${srv.token}`)).json();
const files2 = snap2.files.map((f) => f.path);
checks.switchRootRefreshesFiles = files2.includes('src/app/Page.ts') && files2.includes('assets/a.css') && !files2.includes('src/infra/db.ts');

const finalFailed = Object.entries(checks).filter(([, v]) => v !== true);
await srv.close();
fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(root2, { recursive: true, force: true });
if (finalFailed.length) {
  console.error('FRAMEWORK E2E FAIL:', finalFailed.map(([k]) => k).join(', '));
  process.exit(1);
}
console.log(`FRAMEWORK E2E PASS: 全量 ${snap.files.length} 个文件（含未改动），变更状态 ${snap.states.length} 条，切换根后 files=${files2.length}`);
