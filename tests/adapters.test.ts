import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mapStdinToAnnotations, type AdapterPreset } from '../src/adapters/engine.js';

const presetsDir = path.resolve('src/adapters/presets');
const load = (name: string): AdapterPreset =>
  JSON.parse(fs.readFileSync(path.join(presetsDir, `${name}.json`), 'utf8')) as AdapterPreset;

test('claude-code 预设解析 Write/Edit 事件', () => {
  const input = {
    session_id: 's-42',
    tool_use_id: 'tu-1',
    tool_name: 'Write',
    cwd: '/repo',
    tool_input: { file_path: 'src/app/OrderController.ts' }
  };
  const out = mapStdinToAnnotations(input, load('claude-code'), 1000);
  assert.equal(out.length, 1);
  assert.equal(out[0].path, 'src/app/OrderController.ts');
  assert.equal(out[0].agent, 'claude-code');
  assert.equal(out[0].sessionId, 's-42');
  assert.equal(out[0].toolCallId, 'tu-1');
});

test('claude-code 预设忽略非文件工具', () => {
  const out = mapStdinToAnnotations({ tool_name: 'Bash', tool_input: { command: 'echo hi' } }, load('claude-code'));
  assert.equal(out.length, 0);
});

test('generic 预设自动识别未知 Agent 的字段名', () => {
  const input = {
    conversationId: 'c-9',
    action: { type: 'save', target: 'src/domain/OrderService.ts' },
    changed: ['src/app/index.ts', 'src/app/routes.ts'],
    workspace: '/repo'
  };
  const out = mapStdinToAnnotations(input, load('generic'), 2000);
  const paths = out.map((r) => r.path).sort();
  assert.deepEqual(paths, ['src/app/index.ts', 'src/app/routes.ts', 'src/domain/OrderService.ts']);
  assert.equal(out[0].agent, 'generic');
  assert.equal(out[0].sessionId, 'c-9');
});

test('example-custom-agent 预设展示零代码扩展', () => {
  const input = {
    event: 'file_saved',
    run: { id: 'r-7' },
    step: { id: 'st-3' },
    workspace: '/repo',
    metadata: { target: 'packages/ui/Button.tsx' }
  };
  const out = mapStdinToAnnotations(input, load('example-custom-agent'), 3000);
  assert.equal(out.length, 1);
  assert.equal(out[0].path, 'packages/ui/Button.tsx');
  assert.equal(out[0].sessionId, 'r-7');
  assert.equal(out[0].toolCallId, 'st-3');
  assert.equal(out[0].agent, 'my-agent');
});

test('plain text 输入直接作为路径标注', () => {
  const out = mapStdinToAnnotations('src/app/a.ts', load('generic'), 4000);
  assert.equal(out.length, 1);
  assert.equal(out[0].path, 'src/app/a.ts');
});

test('五个内置 Agent 预设均可加载', () => {
  for (const name of ['claude-code', 'codex', 'workbuddy', 'pi', 'deepseek-harness']) {
    const preset = load(name);
    assert.equal(preset.name, name);
    assert.ok(preset.description.length > 0);
  }
});
