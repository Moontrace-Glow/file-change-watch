import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  aggregateStats,
  eventToStat,
  isConcurrentIntervention,
  isIgnored,
  makeIgnoreMatcher,
  normalizeRelPath,
  parseAnnotationLine,
  reduceState,
  resolveLayer
} from '../src/core/rules.js';
import { computeLineDiff } from '../src/server/diff.js';

const root = path.resolve('C:/demo/project');

test('normalizeRelPath 归一化并阻断越界', () => {
  assert.equal(normalizeRelPath(root, path.join(root, 'src/app/a.ts')), 'src/app/a.ts');
  assert.equal(normalizeRelPath(root, path.join(root, '.file-watch/events.jsonl')), '.file-watch/events.jsonl');
  assert.equal(normalizeRelPath(root, 'C:/outside/a.ts'), null);
  assert.equal(normalizeRelPath(root, 'C:/'), null);
  assert.equal(normalizeRelPath(root, path.dirname(root)), null);
});

test('ignore 规则过滤噪声与标注文件', () => {
  const ig = makeIgnoreMatcher(['node_modules/**', '.file-watch/**', '*.tmp']);
  assert.equal(isIgnored('src/app/a.ts', ig), false);
  assert.equal(isIgnored('node_modules/pkg/index.js', ig), true);
  assert.equal(isIgnored('.file-watch/events.jsonl', ig), true);
  assert.equal(isIgnored('src/a.tmp', ig), true);
  // 越界相对路径（chokidar 在 Windows 盘符根会上报 ..）不得抛异常
  assert.equal(isIgnored('..', ig), true);
  assert.equal(isIgnored('../outside/a.ts', ig), true);
});

test('resolveLayer 首次命中并按 fallback 兜底', () => {
  const map = {
    layers: [
      { name: '应用层', match: ['src/app/**'] },
      { name: '核心层', match: ['src/core/**'] }
    ],
    fallback: '其他'
  };
  assert.equal(resolveLayer('src/app/order.ts', map), '应用层');
  assert.equal(resolveLayer('src/core/rules.ts', map), '核心层');
  assert.equal(resolveLayer('README.md', map), '其他');
});

test('aggregateStats 按优先级聚合且计数准确', () => {
  const stat = aggregateStats([
    eventToStat({ kind: 'added' }),
    eventToStat({ kind: 'modified' }),
    eventToStat({ kind: 'modified' }),
    eventToStat({ kind: 'deleted' }),
    eventToStat({ kind: 'modified', writing: true })
  ]);
  assert.equal(stat.kind, 'writing');
  assert.deepEqual(stat.counts, { added: 1, modified: 2, deleted: 1, writing: 1 });
});

test('isConcurrentIntervention 边界 3000ms', () => {
  const at = new Map([['src/app/a.ts', 10000]]);
  assert.equal(isConcurrentIntervention({ path: 'src/app/a.ts' }, at, 12999), true);
  assert.equal(isConcurrentIntervention({ path: 'src/app/a.ts' }, at, 13000), true);
  assert.equal(isConcurrentIntervention({ path: 'src/app/a.ts' }, at, 13001), false);
  assert.equal(
    isConcurrentIntervention(
      { path: 'src/app/a.ts', source: { agent: 'pi', origin: 'annotation', confidence: 'high' } },
      at,
      11000
    ),
    false
  );
});

test('reduceState 删除保留 D 状态、新增后修改保持 A 状态', () => {
  const base = { path: 'a.ts', ts: 1, layer: '应用层' };
  assert.equal(reduceState(undefined, { ...base, kind: 'deleted' })?.kind, 'deleted');
  const added = reduceState(undefined, { ...base, kind: 'added' });
  assert.equal(added?.kind, 'added');
  const modified = reduceState(added!, { ...base, ts: 2, kind: 'modified' });
  assert.equal(modified?.kind, 'added');
  const writing = reduceState(modified!, { ...base, ts: 3, kind: 'modified', writing: true });
  assert.equal(writing?.kind, 'writing');
});

test('parseAnnotationLine 校验路径穿越与字段', () => {
  const ok = parseAnnotationLine('{"ts":123,"agent":"codex","path":"src/app/a.ts","sessionId":"s1"}');
  assert.deepEqual(ok, { ts: 123, agent: 'codex', path: 'src/app/a.ts', sessionId: 's1', toolCallId: undefined, cwd: undefined });
  assert.equal(parseAnnotationLine('{"agent":"x","path":"../secret"}'), null);
  assert.equal(parseAnnotationLine('{"agent":"x","path":"/etc/passwd"}'), null);
  assert.equal(parseAnnotationLine('not json'), null);
});

test('computeLineDiff 输出增删行', () => {
  const d = computeLineDiff('a\nb\nc', 'a\nx\nc\nd', 100);
  assert.equal(d.added, 2);
  assert.equal(d.deleted, 1);
  assert.ok(d.lines.some((l) => l.type === 'add' && l.text === 'x'));
  assert.ok(d.lines.some((l) => l.type === 'del' && l.text === 'b'));
});
