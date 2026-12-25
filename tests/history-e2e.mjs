// 验证「监视重启后回放历史记录」：跑两轮，第二轮启动时应带出第一轮的历史状态与事件
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../dist/server/server.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-hist-e2e-'));
const webDir = path.resolve('dist/web');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function baseFiles() {
  fs.mkdirSync(path.join(root, 'src/app'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src/infra'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/app/a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, 'src/app/keep.ts'), 'export const keep = 1;\n');
  fs.writeFileSync(path.join(root, 'src/infra/c.ts'), 'export const c = 1;\n');
  fs.writeFileSync(path.join(root, 'watch.config.json'), JSON.stringify({
    watchRoots: ['.'], ignore: ['.file-watch/**'], changeLog: './.file-watch/changes.jsonl',
    annotationFile: './.file-watch/events.jsonl', debounceMs: 40, stabilityMs: 60, activeTtlMs: 3000
  }));
}

// 第一轮：制造 A / M / R / D 四类历史
baseFiles();
let srv = await startServer({ root, webDir, port: 0 });
await wait(300);
fs.writeFileSync(path.join(root, 'src/app/new.ts'), 'export const n = 1;\n');
fs.writeFileSync(path.join(root, 'src/app/a.ts'), 'export const a = 2;\n');
await wait(450);
fs.renameSync(path.join(root, 'src/infra/c.ts'), path.join(root, 'src/infra/renamed.ts'));
await wait(450);
fs.unlinkSync(path.join(root, 'src/app/keep.ts'));
await wait(450);
const first = await (await fetch(`http://127.0.0.1:${srv.port}/snapshot?token=${srv.token}`)).json();
await srv.close();
await wait(150);

// 第二轮：重启（不产生任何新事件），只应看到历史回放
srv = await startServer({ root, webDir, port: 0 });
await wait(400);
const second = await (await fetch(`http://127.0.0.1:${srv.port}/snapshot?token=${srv.token}`)).json();
await srv.close();

const kinds = Object.fromEntries(second.states.map((s) => [s.path, s.kind]));
const okFirst = first.states.length > 0;
const checks = {
  firstRoundHasStates: okFirst,
  historyCount: second.historyCount,
  hasAdded: kinds['src/app/new.ts'] === 'added',
  hasModified: kinds['src/app/a.ts'] === 'modified',
  hasRenamed: kinds['src/infra/renamed.ts'] === 'renamed' && !('src/infra/c.ts' in kinds),
  hasDeleted: kinds['src/app/keep.ts'] === 'deleted',
  eventsAllPrior: second.events.length > 0 && second.events.every((e) => e.prior === true),
  cursorContinues: second.cursor === first.cursor,
  noDuplicateCursor: new Set(second.events.map((e) => e.cursor)).size === second.events.length,
  logNotRewritten: fs.readFileSync(path.join(root, '.file-watch/changes.jsonl'), 'utf8').trim().split('\n').length === first.cursor
};
console.log(JSON.stringify(checks, null, 2));
const failed = Object.entries(checks).filter(([k, v]) => (k === 'historyCount' ? v !== first.cursor : v !== true));
fs.rmSync(root, { recursive: true, force: true });
if (failed.length) {
  console.error('HISTORY E2E FAIL:', failed.map(([k]) => k).join(', '));
  process.exit(1);
}
console.log(`HISTORY E2E PASS: 回放 ${second.historyCount} 条历史事件, 状态 ${second.states.length} 条, cursor=${second.cursor}`);
