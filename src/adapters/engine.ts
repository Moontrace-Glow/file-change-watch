export interface AdapterPreset {
  name: string;
  description: string;
  agent?: string;
  toolName?: string[];
  toolAllow?: string[];
  timestamp?: string[];
  sessionId?: string[];
  toolCallId?: string[];
  cwd?: string[];
  paths?: string[];
  autoPaths?: boolean;
  pathKeys?: string[];
}

export interface AdapterResult {
  agent: string;
  path?: string;
  sessionId?: string;
  toolCallId?: string;
  ts: number;
  cwd?: string;
}

const DEFAULT_PATH_KEYS = [
  'file_?path',
  'filepath',
  'target_?path',
  'target',
  'edited_?file_?paths',
  'filename',
  'file',
  'path',
  'uri'
];
const BAD_VALUE = /^(https?:|file:|data:|\/dev\/|stdout|stderr|\s*$)/i;

export function getByPath(obj: unknown, expr: string): unknown {
  if (!obj || typeof obj !== 'object' || !expr) return undefined;
  let cur: unknown = obj;
  for (const part of expr.split('.')) {
    if (part === '') continue;
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
      cur = (cur as Record<string, unknown>)[part];
    } else if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number(part)];
    } else {
      return undefined;
    }
  }
  return cur;
}

function firstString(obj: unknown, exprs?: string[]): string | undefined {
  for (const expr of exprs || []) {
    const value = getByPath(obj, expr);
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function cleanPath(raw: string): string | null {
  let s = raw.trim().replace(/\\/g, '/');
  if (s.startsWith('file://')) s = s.slice(7);
  if (!s || BAD_VALUE.test(s) || s.includes('\n') || s.includes(' ')) return null;
  if (s.startsWith('/') || s.includes('..')) {
    // absolute paths are allowed only if no URL scheme; caller resolves/validates against root
    return s;
  }
  return s.replace(/^\.\//, '');
}

function collectAutoPaths(obj: unknown, keyRegex: RegExp, out: string[], depth = 0): void {
  if (depth > 6 || !obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) collectAutoPaths(item, keyRegex, out, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof value === 'string') {
      if (keyRegex.test(key)) {
        const clean = cleanPath(value);
        if (clean) out.push(clean);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          const clean = cleanPath(item);
          if (clean && keyRegex.test(key)) out.push(clean);
        } else {
          collectAutoPaths(item, keyRegex, out, depth + 1);
        }
      }
    } else if (value && typeof value === 'object') {
      collectAutoPaths(value, keyRegex, out, depth + 1);
    }
  }
}

export function extractPaths(obj: unknown, preset: AdapterPreset): string[] {
  const found: string[] = [];
  for (const expr of preset.paths || []) {
    const value = getByPath(obj, expr);
    if (typeof value === 'string') {
      const clean = cleanPath(value);
      if (clean) found.push(clean);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          const clean = cleanPath(item);
          if (clean) found.push(clean);
        }
      }
    }
  }
  if (preset.autoPaths !== false) {
    const keys = (preset.pathKeys || DEFAULT_PATH_KEYS).join('|');
    collectAutoPaths(obj, new RegExp(`^(${keys})$`, 'i'), found);
  }
  return Array.from(new Set(found));
}

function parseTimestamp(obj: unknown, preset: AdapterPreset, nowMs: number): number {
  const raw = firstString(obj, preset.timestamp);
  if (!raw) return nowMs;
  const num = Number(raw);
  if (Number.isFinite(num)) return num < 1e12 ? num * 1000 : num;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : nowMs;
}

function matchesTool(obj: unknown, preset: AdapterPreset): boolean {
  if (!preset.toolAllow || preset.toolAllow.length === 0) return true;
  const tool = firstString(obj, preset.toolName) || '';
  if (!tool) return false;
  return preset.toolAllow.some((re) => new RegExp(re, 'i').test(tool));
}

export function mapStdinToAnnotations(
  input: unknown,
  preset: AdapterPreset,
  nowMs = Date.now()
): AdapterResult[] {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) return [];
    try {
      parsed = JSON.parse(text);
    } catch {
      const clean = cleanPath(text);
      return clean ? [{ agent: preset.agent || preset.name, path: clean, ts: nowMs }] : [];
    }
  }

  if (Array.isArray(parsed)) {
    return parsed.flatMap((item) => mapStdinToAnnotations(item, preset, nowMs));
  }

  if (!matchesTool(parsed, preset)) return [];
  const paths = extractPaths(parsed, preset);
  if (paths.length === 0) return [];

  const base = {
    agent: preset.agent || preset.name,
    sessionId: firstString(parsed, preset.sessionId),
    toolCallId: firstString(parsed, preset.toolCallId),
    cwd: firstString(parsed, preset.cwd),
    ts: parseTimestamp(parsed, preset, nowMs)
  };
  return paths.map((p) => ({ ...base, path: p }));
}
