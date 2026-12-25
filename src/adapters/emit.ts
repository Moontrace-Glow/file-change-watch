#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../core/config.js';
import { mapStdinToAnnotations, type AdapterPreset } from './engine.js';

const args = process.argv.slice(2);
const get = (flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};

const presetsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'presets');

function listPresets(): string[] {
  if (!fs.existsSync(presetsDir)) return [];
  return fs.readdirSync(presetsDir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
}

if (args.includes('--help') || args.includes('-h')) {
  console.error(`file-watch-emit — 将任意 Agent 的工具事件转为统一来源标注

用法:
  <hook 事件 JSON> | file-watch-emit --preset <名称或 JSON 路径> [--root <项目根>] [--agent <覆盖名>]
  file-watch-emit --list

内置预设: ${listPresets().join(', ')}
自定义:   传任意 JSON 文件路径作为 --preset，字段映射见 src/adapters/engine.ts
输出:     追加到 .file-watch/events.jsonl；stdout 保持为空以兼容各 Agent 的 hook 协议
`);
  process.exit(0);
}

if (args.includes('--list')) {
  console.error(listPresets().join('\n'));
  process.exit(0);
}

const root = get('--root') || process.cwd();
const loaded = loadConfig(root, get('--config'));
const presetArg = get('--preset') || 'generic';
const presetPath = fs.existsSync(presetArg) && path.isAbsolute(presetArg)
  ? presetArg
  : path.resolve(presetsDir, `${presetArg}.json`);
if (!fs.existsSync(presetPath)) {
  console.error(`[file-watch-emit] preset not found: ${presetPath}`);
  process.exit(1);
}
const preset = JSON.parse(fs.readFileSync(presetPath, 'utf8')) as AdapterPreset;
const agentOverride = get('--agent');
if (agentOverride) preset.agent = agentOverride;
const out = get('--out') ? path.resolve(loaded.root, get('--out')!) : loaded.annotationPath;

const inputFile = get('--file');
const raw = inputFile ? fs.readFileSync(path.resolve(inputFile), 'utf8') : fs.readFileSync(0, 'utf8');
const results = mapStdinToAnnotations(raw, preset, Date.now());

if (results.length > 0) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const lines = results.map((r) => {
    let relPath = r.path!;
    if (path.isAbsolute(relPath)) {
      const rel = path.relative(loaded.root, relPath).split(path.sep).join('/');
      if (rel.startsWith('..')) return null;
      relPath = rel;
    }
    let cwd: string | undefined;
    if (r.cwd) {
      const resolved = path.resolve(r.cwd);
      if (resolved === loaded.root || resolved.startsWith(loaded.root + path.sep)) cwd = resolved;
    }
    return JSON.stringify({
      ts: r.ts,
      agent: preset.agent || preset.name,
      path: relPath.replace(/\\/g, '/').replace(/^\.\//, ''),
      sessionId: r.sessionId,
      toolCallId: r.toolCallId,
      cwd
    });
  }).filter((l): l is string => l !== null);
  if (lines.length > 0) fs.appendFileSync(out, lines.join('\n') + '\n', 'utf8');
  console.error(`[file-watch-emit] ${lines.length} annotation(s) -> ${out}`);
}
