import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import chokidar, { type FSWatcher } from 'chokidar';
import type { Ignore } from 'ignore';
import { findGitRoot, loadConfig, type LoadedConfig } from './config.js';
import {
  aggregateStats,
  eventToStat,
  isConcurrentIntervention,
  isIgnored,
  makeIgnoreMatcher,
  normalizeRelPath,
  parseAnnotationLine,
  reduceState,
  resolveLayer,
  summarizeStates
} from './rules.js';
import type { Annotation, ChangeEvent, FileState, Patch, SourceHint, Snapshot } from './types.js';
import { readHistory, replayHistory } from './history.js';

interface RawEvent {
  type: 'add' | 'change' | 'unlink';
  path: string;
  abs: string;
  size: number;
  ino: number;
  ts: number;
}

interface PendingAdd {
  path: string;
  abs: string;
  size: number;
  ino: number;
  hash?: string;
  ts: number;
  due: number;
}

interface PendingDelete {
  path: string;
  size: number;
  ino: number;
  hash?: string;
  ts: number;
  due: number;
}

interface FinalItem {
  path: string;
  kind: ChangeEvent['kind'];
  fromPath?: string;
  abs?: string;
  ts: number;
}

type Listener = (patch: Patch) => void;

const MAX_LOG_ENTRIES = 50_000;

function hashHead(file: string): string | undefined {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    return crypto.createHash('sha256').update(buf.subarray(0, bytes)).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

function statOf(abs: string): { size: number; ino: number } {
  try {
    const s = fs.statSync(abs);
    return { size: s.size, ino: s.ino };
  } catch {
    return { size: 0, ino: 0 };
  }
}

function readTextCap(abs: string, cap = 200 * 1024): string | undefined {
  try {
    return fs.readFileSync(abs, 'utf8').slice(0, cap);
  } catch {
    return undefined;
  }
}

export class WatchEngine {
  readonly loaded: LoadedConfig;
  private ignoreMatcher: Ignore;
  private states = new Map<string, FileState>();
  private events: ChangeEvent[] = [];
  private cursor = 0;
  private startedAt = Date.now();
  private listeners = new Set<Listener>();
  private watchers: FSWatcher[] = [];
  private pending = new Map<string, RawEvent>();
  private pendingAdds = new Map<string, PendingAdd>();
  private pendingDeletes = new Map<string, PendingDelete>();
  private finalTimer?: NodeJS.Timeout;
  private debounceTimer?: NodeJS.Timeout;
  private writingTimers = new Map<string, NodeJS.Timeout>();
  private previewTimers = new Map<string, NodeJS.Timeout>();
  private knownStat = new Map<string, { size: number; ino: number; hash?: string }>();
  private lastAnnotationSource = new Map<string, { ts: number; source: SourceHint }>();
  private diffBase = new Map<string, string>();
  private diffBefore = new Map<string, string>();
  private lastAnnotationAt = new Map<string, number>();
  private lastEventByPath = new Map<string, ChangeEvent>();
  private annotationOffset = 0;
  private logStream?: fs.WriteStream;
  private ready = false;
  private historyCount = 0;

  constructor(rootArg?: string, configFile?: string) {
    this.loaded = loadConfig(rootArg, configFile);
    this.ignoreMatcher = makeIgnoreMatcher(this.loaded.config.ignore);
  }

  get root(): string {
    return this.loaded.root;
  }

  private relOf(abs: string): { rel: string; root: string } | null {
    for (const root of this.loaded.resolvedRoots) {
      const rel = normalizeRelPath(root, abs);
      if (rel !== null) return { rel, root };
    }
    return null;
  }

  private annotationRel(): string | null {
    return normalizeRelPath(this.loaded.root, this.loaded.annotationPath);
  }

  private changeLogRel(): string | null {
    return normalizeRelPath(this.loaded.root, this.loaded.changeLogPath);
  }

  private isInternal(rel: string): boolean {
    return rel === this.annotationRel() || rel === this.changeLogRel();
  }

  private isWatcherIgnored(abs: string): boolean {
    const resolved = path.resolve(abs);
    if (this.loaded.resolvedRoots.some((r) => r === resolved)) return false;
    const found = this.relOf(resolved);
    if (!found) return true;
    if (this.isInternal(found.rel)) return true;
    return isIgnored(found.rel, this.ignoreMatcher);
  }

  async start(): Promise<void> {
    fs.mkdirSync(path.dirname(this.loaded.annotationPath), { recursive: true });
    fs.mkdirSync(path.dirname(this.loaded.changeLogPath), { recursive: true });
    if (!fs.existsSync(this.loaded.annotationPath)) fs.writeFileSync(this.loaded.annotationPath, '');
    this.annotationOffset = fs.statSync(this.loaded.annotationPath).size;
    this.logStream = fs.createWriteStream(this.loaded.changeLogPath, { flags: 'a' });

    this.seedGitBaseline();
    this.seedKnownStat();
    this.loadHistory();

    for (const root of this.loaded.resolvedRoots) {
      const watcher = chokidar.watch(root, {
        ignored: (p: string) => this.isWatcherIgnored(p),
        ignoreInitial: true,
        followSymlinks: false,
        persistent: true,
        awaitWriteFinish: {
          stabilityThreshold: this.loaded.config.stabilityMs,
          // 轮询间隔由 25ms 放宽到 80ms：写入稳定判定不变，但等待期间的 stat 调用与定时器唤醒减少约 2/3
          pollInterval: 80
        }
      });
      watcher.on('add', (p) => this.onFsEvent('add', p));
      watcher.on('change', (p) => this.onFsEvent('change', p));
      watcher.on('unlink', (p) => this.onFsEvent('unlink', p));
      this.watchers.push(watcher);
    }

    const annDir = path.dirname(this.loaded.annotationPath);
    const annName = path.basename(this.loaded.annotationPath);
    const annWatcher = chokidar.watch(annDir, {
      depth: 0,
      ignoreInitial: true,
      persistent: true,
      ignored: (p: string) => {
        if (path.resolve(p) === path.resolve(annDir)) return false;
        return path.basename(p) !== annName;
      }
    });
    annWatcher.on('add', () => this.readAnnotations());
    annWatcher.on('change', () => this.readAnnotations());
    this.watchers.push(annWatcher);

    await Promise.all(this.watchers.map((w) => new Promise<void>((resolve) => w.on('ready', resolve))));
    this.ready = true;
  }

  private seedGitBaseline(): void {
    const gitRoot = findGitRoot(this.loaded.root);
    if (!gitRoot) return;
    const res = spawnSync('git', ['status', '--porcelain=v1', '-z'], {
      cwd: gitRoot,
      encoding: 'utf8',
      timeout: 5000
    });
    if (res.status !== 0 || !res.stdout) return;
    for (const entry of res.stdout.split('\0')) {
      if (entry.length < 4) continue;
      const xy = entry.slice(0, 2);
      const rawPath = entry.slice(3);
      const abs = path.resolve(gitRoot, rawPath);
      const found = this.relOf(abs);
      if (!found || this.isWatcherIgnored(abs)) continue;
      let kind: FileState['kind'] = 'modified';
      if (xy.includes('D')) kind = 'deleted';
      else if (xy.includes('?') || xy.includes('A')) kind = 'added';
      else if (xy.includes('R')) kind = 'renamed';
      if (kind === 'deleted' && !fs.existsSync(abs)) continue;
      const sizeDelta = fs.existsSync(abs) ? statOf(abs).size : undefined;
      this.states.set(found.rel, {
        path: found.rel,
        kind,
        ts: this.startedAt,
        layer: resolveLayer(found.rel, this.loaded.archMap),
        sizeDelta
      });
    }
  }

  /**
   * 预热文件元信息（仅 inode 与大小，不读内容）：
   * 启动前已存在的文件被 rename 时，unlink 回调里已 stat 不到旧 inode，
   * 只能依赖启动时记录的快照做配对，否则会被拆成 added + deleted。
   */
  private seedKnownStat(): void {
    const prune = new Set<string>();
    for (const pattern of this.loaded.config.ignore) {
      if (typeof pattern === 'string' && pattern.endsWith('/**')) prune.add(pattern.slice(0, -3));
    }
    let count = 0;
    const walk = (dir: string) => {
      if (count >= 20_000) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (count >= 20_000) return;
        const abs = path.join(dir, ent.name);
        const found = this.relOf(abs);
        if (!found) continue;
        const rel = found.rel;
        if (this.isInternal(rel) || isIgnored(rel, this.ignoreMatcher) || prune.has(rel)) continue;
        if (ent.isDirectory()) {
          walk(abs);
          continue;
        }
        if (!ent.isFile()) continue;
        const info = statOf(abs);
        if (info.ino > 0) {
          this.knownStat.set(rel, { size: info.size, ino: info.ino });
          count++;
        }
      }
    };
    for (const root of this.loaded.resolvedRoots) walk(root);
  }

  /**
   * 回放 `.file-watch/changes.jsonl` 中本次监视启动之前的历史记录：
   * - 事件标记 prior=true，游标从历史最大 cursor 之后继续递增，保证 WS 续传不冲突；
   * - 状态表按事件顺序折叠重建，更近的事件覆盖更早的状态；
   * - 日志文件本身追加写，不重写历史行。
   */
  private loadHistory(): void {
    const prior = readHistory(this.loaded.changeLogPath);
    if (prior.length === 0) return;
    const replayed = replayHistory(prior, this.loaded.archMap);
    for (const s of replayed.states) this.states.set(s.path, s);
    this.events = replayed.events.slice(-MAX_LOG_ENTRIES);
    this.historyCount = replayed.events.length;
    if (replayed.cursor > this.cursor) this.cursor = replayed.cursor;
  }

  private onFsEvent(type: 'add' | 'change' | 'unlink', abs: string): void {
    if (!this.ready) return;
    const found = this.relOf(abs);
    if (!found || this.isWatcherIgnored(abs)) return;
    const { rel } = found;
    const { size, ino } = statOf(abs);
    this.pending.set(rel, { type, path: rel, abs, size, ino, ts: Date.now() });

    if (type === 'change') {
      const layer = resolveLayer(rel, this.loaded.archMap);
      const preview: ChangeEvent = {
        cursor: this.cursor,
        ts: Date.now(),
        path: rel,
        kind: 'modified',
        writing: true,
        layer
      };
      this.publishState(reduceState(this.states.get(rel), preview));
      const oldTimer = this.writingTimers.get(rel);
      if (oldTimer) clearTimeout(oldTimer);
      this.writingTimers.set(
        rel,
        setTimeout(() => {
          const cur = this.states.get(rel);
          if (cur?.kind === 'writing') {
            this.publishState(reduceState(cur, { ...preview, writing: false, kind: 'modified' }));
          }
        }, this.loaded.config.activeTtlMs)
      );
    }

    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.flushBatch(), this.loaded.config.debounceMs);
  }

  private flushBatch(): void {
    const batch = Array.from(this.pending.values());
    this.pending.clear();
    if (batch.length === 0) return;

    const windowMs = this.loaded.config.stabilityMs + this.loaded.config.debounceMs;
    const due = Date.now() + windowMs;

    for (const u of batch.filter((e) => e.type === 'unlink')) {
      const known = this.knownStat.get(u.path);
      const hash = known?.hash || hashHead(u.abs);
      this.knownStat.delete(u.path);
      this.pendingDeletes.set(u.path, {
        path: u.path,
        size: u.size,
        ino: known?.ino || u.ino,
        hash,
        ts: u.ts,
        due
      });
    }

    for (const a of batch.filter((e) => e.type === 'add')) {
      const { size, ino } = statOf(a.abs);
      const hash = hashHead(a.abs);
      this.knownStat.set(a.path, { size, ino, hash });
      this.pendingAdds.set(a.path, { path: a.path, abs: a.abs, size, ino, hash, ts: a.ts, due });
    }

    for (const c of batch.filter((e) => e.type === 'change')) {
      const { size, ino } = statOf(c.abs);
      this.knownStat.set(c.path, { size, ino, hash: hashHead(c.abs) });
      this.emitFinal({ path: c.path, kind: 'modified', abs: c.abs, ts: c.ts });
    }
    this.scheduleFinal();
  }

  private scheduleFinal(): void {
    if (this.finalTimer) clearTimeout(this.finalTimer);
    if (this.pendingAdds.size === 0 && this.pendingDeletes.size === 0) return;
    const now = Date.now();
    const dues = [
      ...Array.from(this.pendingAdds.values()).map((a) => a.due),
      ...Array.from(this.pendingDeletes.values()).map((d) => d.due)
    ];
    this.finalTimer = setTimeout(() => {
      const t = Date.now();
      for (const [aKey, a] of this.pendingAdds) {
        if (a.due > t) continue;
        let matchKey: string | undefined;
        for (const [dKey, d] of this.pendingDeletes) {
          if (d.due > t) continue;
          if (a.ino > 0 && d.ino > 0 && a.ino === d.ino) {
            matchKey = dKey;
            break;
          }
          if (a.hash && d.hash && a.hash === d.hash && (d.size === 0 || a.size === d.size)) {
            matchKey = dKey;
            break;
          }
        }
        if (matchKey) {
          const d = this.pendingDeletes.get(matchKey)!;
          this.pendingDeletes.delete(matchKey);
          this.pendingAdds.delete(aKey);
          this.emitFinal({ path: a.path, kind: 'renamed', fromPath: d.path, abs: a.abs, ts: a.ts });
        }
      }
      for (const [key, a] of this.pendingAdds) {
        if (a.due <= t) {
          this.pendingAdds.delete(key);
          this.emitFinal({ path: a.path, kind: 'added', abs: a.abs, ts: a.ts });
        }
      }
      for (const [key, d] of this.pendingDeletes) {
        if (d.due <= t) {
          this.pendingDeletes.delete(key);
          this.emitFinal({ path: d.path, kind: 'deleted', ts: d.ts });
        }
      }
      this.scheduleFinal();
    }, Math.max(0, Math.min(...dues) - now));
  }

  private emitFinal(item: FinalItem): void {
    const timer = this.writingTimers.get(item.path);
    if (timer) {
      clearTimeout(timer);
      this.writingTimers.delete(item.path);
    }
    const prevText = this.diffBase.get(item.path) ?? this.diffBase.get(item.fromPath || '');
    if (prevText !== undefined) this.diffBefore.set(item.path, prevText);
    else this.diffBefore.delete(item.path);
    if (item.fromPath) {
      this.diffBase.delete(item.fromPath);
      this.diffBefore.delete(item.fromPath);
    }
    let nextText: string | undefined;
    if (item.abs && fs.existsSync(item.abs)) {
      nextText = readTextCap(item.abs);
      if (nextText !== undefined) this.diffBase.set(item.path, nextText);
      else this.diffBase.delete(item.path);
    } else {
      this.diffBase.delete(item.path);
    }

    const newSize = item.abs && fs.existsSync(item.abs) ? statOf(item.abs).size : 0;
    const oldSize = prevText !== undefined ? Buffer.byteLength(prevText) : undefined;
    const sizeDelta = item.kind === 'deleted' ? -(oldSize ?? 0) : oldSize !== undefined ? newSize - oldSize : newSize;
    const layer = resolveLayer(item.path, this.loaded.archMap);
    const source = this.findRecentSource(item.path, item.ts);
      const baseEvent: ChangeEvent = {
        cursor: 0,
        ts: item.ts,
        path: item.path,
        fromPath: item.fromPath,
        kind: item.kind,
        sizeDelta,
        afterHash: item.abs ? hashHead(item.abs) : undefined,
        layer,
        source
      };
      const concurrent = isConcurrentIntervention(baseEvent, this.lastAnnotationAt, Date.now());
      const event: ChangeEvent = { ...baseEvent, concurrent };
      if (item.fromPath) this.states.delete(item.fromPath);
      this.commitEvent(event, prevText, nextText, item.fromPath ? [item.fromPath] : []);
  }

  private findRecentSource(rel: string, ts: number): SourceHint | undefined {
    const hint = this.lastAnnotationSource.get(rel);
    if (hint && Math.abs(ts - hint.ts) <= this.loaded.config.activeTtlMs) return hint.source;
    return undefined;
  }

  private commitEvent(event: ChangeEvent, before?: string, after?: string, removed: string[] = []): void {
    this.cursor++;
    event.cursor = this.cursor;
    this.events.push(event);
    if (this.events.length > MAX_LOG_ENTRIES) this.events.splice(0, this.events.length - MAX_LOG_ENTRIES);
    this.logStream?.write(JSON.stringify(event) + '\n');
    this.lastEventByPath.set(event.path, event);

    const next = reduceState(this.states.get(event.path), event);
    if (next) this.states.set(event.path, next);
    this.emit({ cursor: this.cursor, events: [event], states: next ? [next] : [], removed });
  }

  private publishState(next: FileState | null): void {
    if (next) this.states.set(next.path, next);
    else return;
    this.emit({ cursor: this.cursor, events: [], states: [next], removed: [] });
  }

  private readAnnotations(): void {
    try {
      const stat = fs.statSync(this.loaded.annotationPath);
      if (stat.size < this.annotationOffset) this.annotationOffset = 0;
      if (stat.size === this.annotationOffset) return;
      const fd = fs.openSync(this.loaded.annotationPath, 'r');
      const length = stat.size - this.annotationOffset;
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, this.annotationOffset);
      fs.closeSync(fd);
      this.annotationOffset = stat.size;
      for (const line of buf.toString('utf8').split('\n')) {
        const ann = parseAnnotationLine(line);
        if (ann) this.applyAnnotation(ann);
      }
    } catch {
      // file may be mid-rotation; next event will re-read
    }
  }

  private applyAnnotation(ann: Annotation): void {
    if (ann.cwd) {
      const resolvedCwd = path.resolve(ann.cwd);
      if (!this.loaded.resolvedRoots.some((r) => resolvedCwd === r || resolvedCwd.startsWith(r + path.sep))) return;
    }
    if (!ann.path) return;
    const found = this.relOf(path.resolve(this.loaded.root, ann.path));
    if (!found || this.isWatcherIgnored(path.resolve(this.loaded.root, ann.path))) return;
    const rel = found.rel;
    this.lastAnnotationAt.set(rel, ann.ts);
    const source: SourceHint = {
      agent: ann.agent,
      origin: 'annotation',
      sessionId: ann.sessionId,
      toolCallId: ann.toolCallId,
      confidence: 'high'
    };
    this.lastAnnotationSource.set(rel, { ts: ann.ts, source });

    const recent = this.lastEventByPath.get(rel);
    if (recent && Math.abs(ann.ts - recent.ts) <= this.loaded.config.activeTtlMs) {
      recent.source = source;
      const state = this.states.get(rel);
      if (state) {
        state.source = source;
        this.publishState(state);
      }
      return;
    }

    const preview: FileState = {
      path: rel,
      kind: 'writing',
      ts: ann.ts,
      layer: resolveLayer(rel, this.loaded.archMap),
      source
    };
    this.publishState(preview);
    const prevTimer = this.previewTimers.get(rel);
    if (prevTimer) clearTimeout(prevTimer);
    this.previewTimers.set(
      rel,
      setTimeout(() => {
        const cur = this.states.get(rel);
        if (cur?.kind === 'writing' && cur.source?.origin === 'annotation') {
          this.states.delete(rel);
          this.emit({ cursor: this.cursor, events: [], states: [], removed: [rel] });
        }
      }, this.loaded.config.activeTtlMs)
    );
  }

  private emit(patch: Patch): void {
    for (const listener of this.listeners) {
      try {
        listener(patch);
      } catch {
        // listener failure must not break the watcher
      }
    }
  }

  onPatch(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): Snapshot {
    return {
      cursor: this.cursor,
      root: this.loaded.root,
      startedAt: this.startedAt,
      layers: Array.from(new Set(Array.from(this.states.values()).map((s) => s.layer))),
      states: Array.from(this.states.values()).sort((a, b) => a.path.localeCompare(b.path)),
      events: this.events.slice(-500),
      stats: summarizeStates(Array.from(this.states.values())),
      historyCount: this.historyCount
    };
  }

  getHistoryCount(): number {
    return this.historyCount;
  }

  getEventsAfter(cursor: number): ChangeEvent[] {
    return this.events.filter((e) => e.cursor > cursor);
  }

  getDiff(rel: string): { path: string; before: string; after: string } | null {
    const abs = path.resolve(this.loaded.root, rel);
    if (!this.relOf(abs) || this.isWatcherIgnored(abs)) return null;
    return {
      path: rel,
      before: this.diffBefore.get(rel) ?? '',
      after: readTextCap(abs) ?? ''
    };
  }

  async close(): Promise<void> {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    if (this.finalTimer) clearTimeout(this.finalTimer);
    for (const t of this.writingTimers.values()) clearTimeout(t);
    for (const t of this.previewTimers.values()) clearTimeout(t);
    await Promise.all(this.watchers.map((w) => w.close()));
    await new Promise<void>((resolve) => {
      if (!this.logStream || this.logStream.closed) return resolve();
      this.logStream.end(() => resolve());
    });
  }
}

export { aggregateStats, eventToStat };
