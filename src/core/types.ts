export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';
export type DisplayKind = ChangeKind | 'writing';

export interface SourceHint {
  agent: string;
  origin: 'annotation' | 'unknown';
  sessionId?: string;
  toolCallId?: string;
  confidence: 'high' | 'low';
}

export interface ChangeEvent {
  cursor: number;
  ts: number;
  path: string;
  fromPath?: string;
  kind: ChangeKind;
  writing?: boolean;
  sizeDelta?: number;
  afterHash?: string;
  source?: SourceHint;
  concurrent?: boolean;
  layer: string;
  /** true = 来自历史日志回放（本次监视启动之前），false/缺省 = 本次会话实时产生 */
  prior?: boolean;
}

export interface FileState {
  path: string;
  kind: DisplayKind;
  ts: number;
  layer: string;
  sizeDelta?: number;
  source?: SourceHint;
  concurrent?: boolean;
}

export interface LayerCounts {
  added: number;
  modified: number;
  deleted: number;
  writing: number;
}

export interface Stat {
  kind: DisplayKind;
  counts: LayerCounts;
}

export interface LayerRule {
  name: string;
  match: string[];
}

export interface ArchMap {
  layers: LayerRule[];
  fallback: string;
}

export interface WatchConfig {
  watchRoots: string[];
  ignore: string[];
  archMap: string;
  annotationFile: string;
  changeLog: string;
  debounceMs: number;
  stabilityMs: number;
  activeTtlMs: number;
}

export interface Annotation {
  ts: number;
  agent: string;
  path?: string;
  sessionId?: string;
  toolCallId?: string;
  cwd?: string;
}

export interface ProjectFile {
  path: string;
  layer: string;
}

export interface Snapshot {
  cursor: number;
  root: string;
  startedAt: number;
  layers: string[];
  states: FileState[];
  events: ChangeEvent[];
  stats: LayerCounts;
  /** 回放自 changes.jsonl 的历史事件数（监视启动之前的记录） */
  historyCount?: number;
  /** 监视范围内的完整文件清单（含从未改动的文件），用于展示完整架构框架 */
  files?: ProjectFile[];
}

export interface Patch {
  cursor: number;
  events: ChangeEvent[];
  states: FileState[];
  removed: string[];
}
