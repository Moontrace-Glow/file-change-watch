import path from 'node:path';
import ignoreModule, { type Ignore } from 'ignore';

const createIgnore = ignoreModule as unknown as () => Ignore;
import type {
  Annotation,
  ArchMap,
  ChangeEvent,
  DisplayKind,
  FileState
} from './types.js';

export { PRIORITY, emptyCounts, aggregateStats, eventToStat, summarizeStates } from './stats.js';

export function normalizeRelPath(root: string, target: string): string | null {
  const rel = path.relative(root, target).split(path.sep).join('/');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return null;
  return rel;
}

export function isInsideRoot(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
}

export function makeIgnoreMatcher(patterns: string[]): Ignore {
  const ig = createIgnore();
  ig.add(patterns.filter((p) => typeof p === 'string' && p.trim().length > 0));
  return ig;
}

export function isIgnored(rel: string, matcher: Ignore): boolean {
  if (!rel) return true;
  // ignore 库只接受相对路径；越界（../ 开头）或绝对路径直接视为忽略，避免抛 RangeError
  if (rel === '..' || rel.startsWith('../') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return true;
  return matcher.ignores(rel) || matcher.ignores(rel + '/');
}

export function resolveLayer(rel: string, archMap: ArchMap): string {
  for (const layer of archMap.layers) {
    if (layer.match.length === 0) continue;
    const matcher = makeIgnoreMatcher(layer.match);
    if (matcher.ignores(rel)) return layer.name;
  }
  return archMap.fallback || '其他';
}

export function isConcurrentIntervention(
  event: Pick<ChangeEvent, 'path' | 'source'>,
  lastAnnotationAt: ReadonlyMap<string, number>,
  nowMs: number,
  windowMs = 3000
): boolean {
  if (event.source) return false;
  const t = lastAnnotationAt.get(event.path);
  return t !== undefined && nowMs - t <= windowMs;
}

export function reduceState(
  prev: FileState | undefined,
  event: Pick<ChangeEvent, 'path' | 'kind' | 'ts' | 'layer' | 'writing' | 'sizeDelta' | 'source' | 'concurrent'>
): FileState | null {
  if (event.kind === 'deleted' && !event.writing) {
    return {
      path: event.path,
      kind: 'deleted',
      ts: event.ts,
      layer: event.layer,
      sizeDelta: event.sizeDelta ?? prev?.sizeDelta,
      source: event.source ?? prev?.source,
      concurrent: event.concurrent ?? prev?.concurrent
    };
  }
  const kind: DisplayKind = event.writing ? 'writing' : event.kind;
  const settledKind: DisplayKind =
    !event.writing && event.kind === 'modified' && prev?.kind === 'added' ? 'added' : kind;
  return {
    path: event.path,
    kind: settledKind,
    ts: event.ts,
    layer: event.layer,
    sizeDelta: event.sizeDelta ?? prev?.sizeDelta,
    source: event.source ?? prev?.source,
    concurrent: event.concurrent ?? prev?.concurrent
  };
}

const VALID_AGENT = /^[\w.\-]{1,64}$/;
const VALID_PATH = /^[\w./\-\u4e00-\u9fa5]+$/;

export function parseAnnotationLine(line: string): Annotation | null {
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
  const agent = typeof raw.agent === 'string' && VALID_AGENT.test(raw.agent) ? raw.agent : 'generic';
  const pathValue = typeof raw.path === 'string' ? raw.path.replace(/\\/g, '/').replace(/^\.\//, '') : undefined;
  if (pathValue && (pathValue.startsWith('/') || pathValue.includes('..') || !VALID_PATH.test(pathValue))) {
    return null;
  }
  const ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) ? raw.ts : Date.now();
  return {
    ts,
    agent,
    path: pathValue,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId.slice(0, 128) : undefined,
    toolCallId: typeof raw.toolCallId === 'string' ? raw.toolCallId.slice(0, 128) : undefined,
    cwd: typeof raw.cwd === 'string' ? raw.cwd : undefined
  };
}

