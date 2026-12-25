import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import WebSocket from 'ws';
import { startServer } from '../dist/server/server.js';

const projectRoot = process.cwd();
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'file-watch-e2e-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function copyConfig() {
  fs.copyFileSync(path.join(projectRoot, 'watch.config.json'), path.join(temp, 'watch.config.json'));
  fs.copyFileSync(path.join(projectRoot, 'arch.map.json'), path.join(temp, 'arch.map.json'));
}

async function main() {
  copyConfig();
  fs.mkdirSync(path.join(temp, 'src/app/bulk'), { recursive: true });

  const running = await startServer({ root: temp, webDir: path.join(projectRoot, 'dist/web') });
  const patches = [];
  const messages = [];
  const ws = new WebSocket(`ws://127.0.0.1:${running.port}/stream?token=${running.token}`);
  await new Promise((resolve, reject) => {
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      messages.push(msg);
      if (msg.type === 'snapshot') resolve();
      else if (msg.type === 'patch') patches.push(msg.patch);
    });
    ws.on('error', reject);
  });

  const allEvents = () => patches.flatMap((p) => p.events || []);
  const allStates = () => {
    const map = new Map();
    for (const p of patches) {
      for (const s of p.states || []) map.set(s.path, s);
      for (const r of p.removed || []) map.delete(r);
    }
    return map;
  };
  const waitFor = async (label, fn, timeoutMs = 6000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (fn()) return;
      await wait(80);
    }
    throw new Error(`timeout waiting for ${label}; events=${JSON.stringify(allEvents().map((e) => [e.kind, e.path]))}`);
  };

  // 1) 批量新增
  for (let i = 0; i < 20; i++) {
    fs.writeFileSync(path.join(temp, 'src/app/bulk', `f${i}.ts`), `export const v${i} = ${i};\n`);
  }
  fs.writeFileSync(path.join(temp, 'src/app/OrderController.ts'), 'export class OrderController {\n  get() { return 1; }\n}\n');
  await waitFor('批量新增', () => allEvents().filter((e) => e.kind === 'added').length >= 21);

  // 2) 修改
  fs.writeFileSync(path.join(temp, 'src/app/OrderController.ts'), 'export class OrderController {\n  get() { return 2; }\n  post() { return 3; }\n}\n');
  await waitFor('修改', () => allEvents().some((e) => e.kind === 'modified' && e.path === 'src/app/OrderController.ts'));

  // 3) 重命名（跨批次配对）
  fs.renameSync(path.join(temp, 'src/app/bulk/f0.ts'), path.join(temp, 'src/app/bulk/f0_renamed.ts'));
  await waitFor('重命名', () => allEvents().some((e) => e.kind === 'renamed' && e.fromPath === 'src/app/bulk/f0.ts'));

  // 4) 删除
  fs.unlinkSync(path.join(temp, 'src/app/bulk/f1.ts'));
  await waitFor('删除', () => allEvents().some((e) => e.kind === 'deleted' && e.path === 'src/app/bulk/f1.ts'));

  // 5) 通用 Agent 标注（任意自定义 Agent，仅靠 JSON 预设）
  const emit = spawnSync(process.execPath, [path.join(projectRoot, 'dist/adapters/emit.js'), '--preset', 'example-custom-agent', '--root', temp], {
    input: JSON.stringify({
      event: 'file_saved',
      run: { id: 'r-7' },
      step: { id: 'st-3' },
      workspace: temp,
      metadata: { target: 'src/app/AnnotationTarget.ts' }
    }),
    encoding: 'utf8'
  });
  assert.equal(emit.status, 0, emit.stderr);
  assert.equal(emit.stdout, '', 'hook stdout 必须为空');
  await waitFor('标注预告写入中', () => {
    const s = allStates().get('src/app/AnnotationTarget.ts');
    return s?.kind === 'writing' && s.source?.agent === 'my-agent';
  });
  fs.writeFileSync(path.join(temp, 'src/app/AnnotationTarget.ts'), 'export const annotated = true;\n');
  await waitFor('标注文件落盘', () =>
    allEvents().some((e) => e.path === 'src/app/AnnotationTarget.ts' && e.kind === 'added' && e.source?.agent === 'my-agent')
  );

  // 6) 自反馈与协议检查
  assert.equal(allEvents().some((e) => e.path.startsWith('.file-watch/')), false, '标注文件不得触发自反馈事件');
  const snapshot = await fetch(`http://127.0.0.1:${running.port}/snapshot?token=${running.token}`).then((r) => r.json());
  assert.ok(snapshot.states.some((s) => s.path === 'src/app/OrderController.ts' && s.layer === '应用层'));
  assert.ok(snapshot.cursor >= 24);
  const diff = await fetch(`http://127.0.0.1:${running.port}/diff?token=${running.token}&path=${encodeURIComponent('src/app/OrderController.ts')}`).then((r) => r.json());
  assert.ok(diff.added >= 1 && diff.deleted >= 1, 'Diff 应包含增删行');
  const unauthorized = await fetch(`http://127.0.0.1:${running.port}/health`);
  assert.equal(unauthorized.status, 401);
  const html = await fetch(running.url);
  assert.equal(html.status, 200);
  assert.ok((await html.text()).includes('文件改动监视'));

  // 7) 目录浏览 + 自动生成架构图 + 切换监视根目录
  const browse = await fetch(`http://127.0.0.1:${running.port}/api/browse?token=${running.token}`).then((r) => r.json());
  assert.equal(browse.cwd, temp);
  assert.ok(browse.dirs.some((d) => d.name === 'src'));
  const temp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'file-watch-e2e-arch-'));
  fs.mkdirSync(path.join(temp2, 'src/app'), { recursive: true });
  fs.writeFileSync(path.join(temp2, 'src/app/Page.ts'), 'export const page = 1;\n');
  const selected = await fetch(`http://127.0.0.1:${running.port}/api/select?token=${running.token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: temp2 })
  }).then((r) => r.json());
  assert.ok(selected.scan.layers.length >= 2);
  assert.ok(selected.scan.totalFiles > 0);
  assert.ok(selected.scan.layers.some((l) => l.name === '应用层'));
  assert.equal(selected.snapshot.root, temp2);
  assert.ok(fs.existsSync(path.join(temp2, '.file-watch/generated.arch.json')));
  assert.ok(fs.existsSync(path.join(temp2, '.file-watch/generated.config.json')));
  assert.ok(messages.some((m) => m.type === 'scan'));
  fs.rmSync(temp2, { recursive: true, force: true });

  ws.close();
  await running.close();
  fs.rmSync(temp, { recursive: true, force: true });
  console.log(`E2E PASS: ${allEvents().length} events, cursor=${snapshot.cursor}, diff +${diff.added}/-${diff.deleted}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
