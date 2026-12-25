import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseHistoryLine, readHistory, replayHistory } from '../src/core/history.js';
import { DEFAULT_ARCH_MAP } from '../src/core/config.js';

const archMap = { layers: [{ name: '应用层', match: ['src/app/**'] }, { name: '基础设施层', match: ['src/infra/**'] }], fallback: '其他' };

test('parseHistoryLine 校验结构与路径', () => {
  const ok = parseHistoryLine('{"cursor":3,"ts":100,"path":"src/app/a.ts","kind":"modified","layer":"应用层"}');
  assert.ok(ok);
  assert.equal(ok!.path, 'src/app/a.ts');
  assert.equal(ok!.kind, 'modified');
  assert.equal(ok!.prior, true);
  assert.equal(parseHistoryLine('{"path":"../escape.ts","kind":"added"}'), null);
  assert.equal(parseHistoryLine('{"path":"C:/abs.ts","kind":"added"}'), null);
  assert.equal(parseHistoryLine('{"path":"src/a.ts","kind":"writing"}'), null);
  assert.equal(parseHistoryLine('not json'), null);
  assert.equal(parseHistoryLine(''), null);
});

test('readHistory 跳过损坏行并保留顺序', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiw-hist-'));
  const file = path.join(dir, 'changes.jsonl');
  fs.writeFileSync(file, [
    '{"cursor":2,"ts":200,"path":"src/app/b.ts","kind":"modified","layer":"应用层"}',
    '{broken json',
    '{"cursor":1,"ts":100,"path":"src/app/a.ts","kind":"added","layer":"应用层"}'
  ].join('\n'));
  const events = readHistory(file);
  assert.deepEqual(events.map((e) => e.cursor), [1, 2]);
  assert.equal(readHistory(path.join(dir, 'missing.jsonl')).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('replayHistory 折叠状态：rename 移除旧路径、delete 保留 D', () => {
  const events = [
    { cursor: 1, ts: 1, path: 'src/app/a.ts', kind: 'added' as const, layer: '' },
    { cursor: 2, ts: 2, path: 'src/app/b.ts', kind: 'renamed' as const, fromPath: 'src/app/a.ts', layer: '' },
    { cursor: 3, ts: 3, path: 'src/infra/c.ts', kind: 'added' as const, layer: '' },
    { cursor: 4, ts: 4, path: 'src/infra/c.ts', kind: 'deleted' as const, layer: '' }
  ];
  const res = replayHistory(events, archMap);
  assert.equal(res.cursor, 4);
  const byPath = new Map(res.states.map((s) => [s.path, s]));
  assert.equal(byPath.has('src/app/a.ts'), false);
  assert.equal(byPath.get('src/app/b.ts')?.kind, 'renamed');
  assert.equal(byPath.get('src/app/b.ts')?.layer, '应用层');
  assert.equal(byPath.get('src/infra/c.ts')?.kind, 'deleted');
  assert.equal(byPath.get('src/infra/c.ts')?.layer, '基础设施层');
  assert.ok(res.events.every((e) => e.prior));
});

test('DEFAULT_ARCH_MAP 可用于回放且无副作用', () => {
  const res = replayHistory([{ cursor: 1, ts: 1, path: 'docs/readme.md', kind: 'added' as const, layer: '' }], DEFAULT_ARCH_MAP);
  assert.equal(res.states.length, 1);
});
