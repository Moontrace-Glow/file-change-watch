import fs from 'node:fs';
import type { ArchMap, ChangeEvent, FileState } from './types.js';
import { reduceState, resolveLayer } from './rules.js';

/** 历史回放的文件读取上限：只读日志尾部，避免超大日志拖慢启动 */
export const HISTORY_TAIL_BYTES = 4 * 1024 * 1024;
export const HISTORY_MAX_LINES = 20_000;

const VALID_KINDS = new Set(['added', 'modified', 'deleted', 'renamed']);

function cleanRel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const p = value.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.startsWith('/') || p.includes('..') || /^[a-zA-Z]:/.test(p)) return null;
  return p;
}

/**
 * 解析 changes.jsonl 中的一行历史记录。
 * 仅接受结构完整、路径不越界的变更事件；预览态（writing）不入日志，无需处理。
 */
export function parseHistoryLine(line: string): ChangeEvent | null {
  const text = line.trim();
  if (!text || text.startsWith('#')) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const raw = obj as Record<string, unknown>;
  const rel = cleanRel(raw.path);
  if (!rel) return null;
  if (typeof raw.kind !== 'string' || !VALID_KINDS.has(raw.kind)) return null;
  const cursor = typeof raw.cursor === 'number' && Number.isFinite(raw.cursor) && raw.cursor > 0 ? raw.cursor : 0;
  const ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : 0;
  const fromPath = cleanRel(raw.fromPath) ?? undefined;
  const event: ChangeEvent = {
    cursor,
    ts,
    path: rel,
    kind: raw.kind as ChangeEvent['kind'],
    layer: typeof raw.layer === 'string' ? raw.layer : '',
    prior: true
  };
  if (fromPath) event.fromPath = fromPath;
  if (typeof raw.sizeDelta === 'number' && Number.isFinite(raw.sizeDelta)) event.sizeDelta = raw.sizeDelta;
  if (typeof raw.afterHash === 'string') event.afterHash = raw.afterHash;
  return event;
}

/** 读取日志尾部（最多 4MB / 20000 行），按 cursor 升序返回可回放的历史事件 */
export function readHistory(logPath: string): ChangeEvent[] {
  if (!fs.existsSync(logPath)) return [];
  let size = 0;
  try {
    size = fs.statSync(logPath).size;
  } catch {
    return [];
  }
  if (size <= 0) return [];
  const start = Math.max(0, size - HISTORY_TAIL_BYTES);
  let text = '';
  try {
    const fd = fs.openSync(logPath, 'r');
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch {
    return [];
  }
  if (start > 0) {
    const nl = text.indexOf('\n');
    text = nl < 0 ? '' : text.slice(nl + 1);
  }
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  const tail = lines.slice(-HISTORY_MAX_LINES);
  const events: ChangeEvent[] = [];
  const seen = new Set<string>();
  for (const line of tail) {
    const ev = parseHistoryLine(line);
    if (!ev) continue;
    // 同一 cursor 重复（日志拼接异常）只保留一次
    const dedupe = `${ev.cursor}|${ev.ts}|${ev.path}|${ev.kind}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    events.push(ev);
  }
  events.sort((a, b) => a.cursor - b.cursor || a.ts - b.ts);
  return events;
}

export interface ReplayResult {
  cursor: number;
  states: FileState[];
  events: ChangeEvent[];
}

/**
 * 按时间顺序折叠历史事件，重建「状态表」：
 * rename 会移除旧路径状态，delete 保留 D 状态，同一路径以最后一次事件为准。
 * 层级用当前的 archMap 重新解析，历史数据跟随最新架构配置。
 */
export function replayHistory(events: ChangeEvent[], archMap: ArchMap): ReplayResult {
  const states = new Map<string, FileState>();
  const out: ChangeEvent[] = [];
  let cursor = 0;
  for (const ev of events) {
    const layer = resolveLayer(ev.path, archMap);
    const marked: ChangeEvent = { ...ev, layer, prior: true };
    if (ev.fromPath) states.delete(ev.fromPath);
    const next = reduceState(states.get(ev.path), marked);
    if (next) states.set(ev.path, next);
    if (ev.cursor > cursor) cursor = ev.cursor;
    out.push(marked);
  }
  return { cursor, states: Array.from(states.values()), events: out };
}
