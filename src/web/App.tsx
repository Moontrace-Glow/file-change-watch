import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aggregateStats, emptyCounts, eventToStat } from '../core/stats.js';
import type { ChangeEvent, DisplayKind, FileState, LayerCounts, ProjectFile, Snapshot, Stat } from '../core/types.js';
// 路径与时间格式化：时间线按「时间 → 操作 → 路径 → 日期」四段展示
import Picker, { type ScanData } from './Picker';
import KindHelp from './KindHelp';

const ROW_H = 30;
/** 行状态：文件改动状态 + 未改动（完整框架里没有变化的文件） */
type RowKind = DisplayKind | 'unchanged';
const LABELS: Record<RowKind, string> = {
  added: '新增',
  modified: '修改中',
  deleted: '已删除',
  renamed: '已重命名',
  writing: '写入中',
  unchanged: '未改动'
};
const CODE: Record<RowKind, string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', writing: 'W', unchanged: '' };
const LAYER_ORDER = ['应用层', '领域层', '基础设施层', '核心层', '测试', '配置与构建', '其他'];

type Filter = 'all' | 'changed' | 'writing';
type Theme = 'light' | 'blue' | 'dark';
type Activity = 'idle' | 'active' | 'writing';

interface Row {
  key: string;
  type: 'layer' | 'folder' | 'file';
  depth: number;
  label: string;
  fullPath: string;
  layer: string;
  kind: RowKind;
  counts: LayerCounts;
  state?: FileState;
  expandable: boolean;
  /** 该节点下文件总数（用于父级显示「N 个文件」） */
  totalFiles?: number;
}

interface DiffData {
  path: string;
  truncated: boolean;
  added: number;
  deleted: number;
  lines: Array<{ type: 'context' | 'add' | 'del'; text: string }>;
}

interface TreeNode {
  key: string;
  label: string;
  fullPath: string;
  children: Map<string, TreeNode>;
  files: Array<{ path: string; state?: FileState }>;
}

function makeNode(key: string, label: string, fullPath: string): TreeNode {
  return { key, label, fullPath, children: new Map(), files: [] };
}

/** 行状态优先级：写入中 > 新增 > 修改中 > 重命名 > 删除 > 未改动 */
const ROW_PRIORITY: Record<RowKind, number> = {
  writing: 5,
  added: 4,
  modified: 3,
  renamed: 2,
  deleted: 1,
  unchanged: 0
};

interface NodeInfo {
  kind: RowKind;
  counts: LayerCounts;
  totalFiles: number;
  changedFiles: number;
}

/** 自底向上汇总一次，结果缓存在 Map 中，避免递归重复计算 */
function computeAllNodeInfo(node: TreeNode, out: Map<string, NodeInfo>): NodeInfo {
  const counts = emptyCounts();
  let top: RowKind = 'unchanged';
  let topScore = 0;
  let totalFiles = 0;
  let changedFiles = 0;
  const consider = (kind: RowKind) => {
    if (kind === 'writing') counts.writing++;
    else if (kind === 'added' || kind === 'modified' || kind === 'deleted') counts[kind as keyof LayerCounts]++;
    if (ROW_PRIORITY[kind] > topScore) {
      topScore = ROW_PRIORITY[kind];
      top = kind;
    }
  };
  for (const file of node.files) {
    totalFiles++;
    const kind: RowKind = file.state ? file.state.kind : 'unchanged';
    if (kind !== 'unchanged') changedFiles++;
    consider(kind);
  }
  for (const child of node.children.values()) {
    const info = computeAllNodeInfo(child, out);
    counts.added += info.counts.added;
    counts.modified += info.counts.modified;
    counts.deleted += info.counts.deleted;
    counts.writing += info.counts.writing;
    totalFiles += info.totalFiles;
    changedFiles += info.changedFiles;
    if (ROW_PRIORITY[info.kind] > topScore) {
      topScore = ROW_PRIORITY[info.kind];
      top = info.kind;
    }
  }
  const info: NodeInfo = { kind: top, counts, totalFiles, changedFiles };
  out.set(node.key, info);
  return info;
}

/**
 * 构建「架构 → 目录 → 文件」完整框架：
 * 以服务端扫描出的全部文件清单为骨架（含从未改动的文件），
 * 再把状态表里的变更状态合并到对应路径（历史/删除文件即使磁盘上已不存在也会补入）。
 * filter / query 只筛选文件行，父级目录链保留。
 */
function buildRows(
  states: FileState[],
  files: ProjectFile[],
  collapsed: Set<string>,
  layerOrder: string[],
  filter: Filter,
  query: string
): Row[] {
  const stateByPath = new Map(states.map((s) => [s.path, s]));
  const merged: Array<{ path: string; layer: string; state?: FileState }> = [];
  const seen = new Set<string>();
  for (const f of files) {
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    merged.push({ path: f.path, layer: f.layer, state: stateByPath.get(f.path) });
  }
  for (const s of states) {
    if (seen.has(s.path)) continue;
    seen.add(s.path);
    merged.push({ path: s.path, layer: s.layer, state: s });
  }

  const q = query.trim().toLowerCase();
  const visible = merged.filter((m) => {
    const kind: RowKind = m.state ? m.state.kind : 'unchanged';
    if (filter === 'changed' && kind === 'unchanged') return false;
    if (filter === 'writing' && kind !== 'writing') return false;
    if (q && !m.path.toLowerCase().includes(q)) return false;
    return true;
  });

  const roots = new Map<string, TreeNode>();
  for (const item of visible) {
    let layerNode = roots.get(item.layer);
    if (!layerNode) {
      layerNode = makeNode(`layer:${item.layer}`, item.layer, item.layer);
      roots.set(item.layer, layerNode);
    }
    const segments = item.path.split('/');
    let cur = layerNode;
    let prefix = '';
    for (let i = 0; i < segments.length - 1; i++) {
      prefix = prefix ? `${prefix}/${segments[i]}` : segments[i];
      let folder = cur.children.get(segments[i]);
      if (!folder) {
        folder = makeNode(`folder:${item.layer}:${prefix}`, `${segments[i]}/`, prefix);
        cur.children.set(segments[i], folder);
      }
      cur = folder;
    }
    cur.files.push({ path: item.path, state: item.state });
  }

  const result: Row[] = [];
  const infoByKey = new Map<string, NodeInfo>();
  for (const node of roots.values()) computeAllNodeInfo(node, infoByKey);
  const sortedLayers = Array.from(roots.keys()).sort((a, b) => {
    const ia = layerOrder.indexOf(a);
    const ib = layerOrder.indexOf(b);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.localeCompare(b);
  });

  const walk = (node: TreeNode, depth: number, info: NodeInfo) => {
    result.push({
      key: node.key,
      type: depth === 0 ? 'layer' : 'folder',
      depth,
      label: node.label,
      fullPath: node.fullPath,
      layer: depth === 0 ? node.label : (node.key.split(':')[1] || ''),
      kind: info.kind,
      counts: info.counts,
      totalFiles: info.totalFiles,
      expandable: true
    });
    if (collapsed.has(node.key)) return;
    const childNodes = Array.from(node.children.values()).sort((a, b) => a.label.localeCompare(b.label));
    for (const child of childNodes) {
      walk(child, depth + 1, infoByKey.get(child.key)!);
    }
    // 有变更的文件优先，其次按路径字典序
    const sortedFiles = node.files.slice().sort((a, b) => {
      const pa = a.state ? ROW_PRIORITY[a.state.kind] : 0;
      const pb = b.state ? ROW_PRIORITY[b.state.kind] : 0;
      return pb - pa || a.path.localeCompare(b.path);
    });
    for (const item of sortedFiles) {
      const kind: RowKind = item.state ? item.state.kind : 'unchanged';
      result.push({
        key: `file:${item.path}`,
        type: 'file',
        depth: depth + 1,
        label: item.path.split('/').pop() || item.path,
        fullPath: item.path,
        layer: item.state?.layer || (node.key.split(':')[1] || ''),
        kind,
        counts: item.state ? eventToStat(item.state).counts : emptyCounts(),
        state: item.state,
        expandable: false
      });
    }
  };

  for (const name of sortedLayers) {
    walk(roots.get(name)!, 0, infoByKey.get(roots.get(name)!.key)!);
  }
  return result;
}

function countChips(counts: LayerCounts): React.ReactNode {
  return (
    <>
      {counts.added > 0 && <span className="badge added">+{counts.added}</span>}
      {counts.modified > 0 && <span className="badge modified">~{counts.modified}</span>}
      {counts.writing > 0 && <span className="badge writing">W{counts.writing}</span>}
      {counts.deleted > 0 && <span className="badge deleted">−{counts.deleted}</span>}
    </>
  );
}

function timeOf(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

function dateOf(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function App() {
  const token = useMemo(() => new URLSearchParams(location.search).get('token') || '', []);
  const [states, setStates] = useState<Map<string, FileState>>(new Map());
  const [events, setEvents] = useState<ChangeEvent[]>([]);
  const [cursor, setCursor] = useState(0);
  const [connected, setConnected] = useState(false);
  const [project, setProject] = useState('项目');
  const [rootPath, setRootPath] = useState('');
  const [historyCount, setHistoryCount] = useState(0);
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [helpKind, setHelpKind] = useState<DisplayKind | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string>('');
  const [diff, setDiff] = useState<DiffData | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('file-watch-theme');
    return saved === 'blue' || saved === 'dark' ? saved : 'light';
  });
  const [activity, setActivity] = useState<Activity>('idle');
  const [showPicker, setShowPicker] = useState(true);
  const [pickerKey, setPickerKey] = useState(0);
  const [initialScan, setInitialScan] = useState<ScanData | null>(null);
  const [scanData, setScanData] = useState<ScanData | null>(null);
  const lastEventTsRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef(0);

  const applySnapshot = useCallback((snap: Snapshot) => {
    setProject(snap.root.split(/[\\/]/).pop() || '项目');
    setRootPath(snap.root);
    setHistoryCount(snap.historyCount ?? 0);
    setFiles(snap.files ?? []);
    setStates(new Map(snap.states.map((s) => [s.path, s])));
    setEvents(snap.events);
    setCursor(snap.cursor);
    cursorRef.current = snap.cursor;
    setConnected(true);
  }, []);

  useEffect(() => {
    if (!token) return;
    let ws: WebSocket;
    let retry = 0;
    let timer: number;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${location.host}/stream?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
        if (cursorRef.current > 0) ws.send(`after:${cursorRef.current}`);
      };
      ws.onclose = () => {
        setConnected(false);
        timer = window.setTimeout(connect, Math.min(1000 * 2 ** retry++, 8000));
      };
      ws.onmessage = (msg) => {
        const data = JSON.parse(msg.data);
        if (data.type === 'snapshot') applySnapshot(data.snapshot);
        else if (data.type === 'scan') setScanData(data.scan as ScanData);
        else if (data.type === 'patch') {
          const p = data.patch;
          if (p.cursor > cursorRef.current) {
            cursorRef.current = p.cursor;
            setCursor(p.cursor);
          }
          if (p.events?.length) {
            lastEventTsRef.current = Date.now();
            setEvents((prev) => [...prev, ...p.events].slice(-500));
          }
          // 预览态（writing）只更新状态，不改变历史事件；直接原地更新该条状态，减少整表拷贝
          setStates((prev) => {
            let changed = false;
            for (const s of p.states || []) {
              const old = prev.get(s.path);
              if (!old || old.kind !== s.kind || old.ts !== s.ts || old.layer !== s.layer || old.sizeDelta !== s.sizeDelta) {
                changed = true;
                break;
              }
            }
            for (const r of p.removed || []) if (prev.has(r)) { changed = true; break; }
            if (!changed && (p.states?.length || p.removed?.length)) return prev;
            const next = new Map(prev);
            for (const s of p.states || []) next.set(s.path, s);
            for (const r of p.removed || []) next.delete(r);
            return next;
          });
        } else if (data.type === 'events' && data.events?.length) {
          fetch(`/snapshot?token=${encodeURIComponent(token)}`)
            .then((r) => r.json())
            .then(applySnapshot)
            .catch(() => {});
        }
      };
    };
    connect();
    return () => {
      clearTimeout(timer);
      ws?.close();
    };
  }, [token, applySnapshot]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => setViewH(el.clientHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    document.body.dataset.theme = theme;
    localStorage.setItem('file-watch-theme', theme);
  }, [theme]);

  // 活动态背景：只在实际有写入/刚有事件时启动 350ms 轮询；空闲时没有任何定时器，避免常驻 wake-up
  useEffect(() => {
    const writing = Array.from(states.values()).some((s) => s.kind === 'writing');
    const age = Date.now() - lastEventTsRef.current;
    if (!writing && age >= 2200) {
      setActivity((prev) => (prev === 'idle' ? prev : 'idle'));
      return;
    }
    const tick = () => {
      const w = Array.from(states.values()).some((s) => s.kind === 'writing');
      const a = Date.now() - lastEventTsRef.current;
      setActivity(w ? 'writing' : a < 2200 ? 'active' : 'idle');
    };
    tick();
    const id = window.setInterval(tick, 350);
    return () => clearInterval(id);
  }, [states]);

  const stats = useMemo(() => {
    const all = emptyCounts();
    let renamed = 0;
    for (const s of states.values()) {
      if (s.kind === 'writing') all.writing++;
      else if (s.kind === 'renamed') renamed++;
      else if (s.kind in all) all[s.kind as keyof LayerCounts]++;
    }
    return { ...all, renamed, total: states.size };
  }, [states]);

  const rows = useMemo(
    () => buildRows(Array.from(states.values()), files, collapsed, LAYER_ORDER, filter, query),
    [states, files, collapsed, filter, query]
  );
  // 面板头计数：当前筛选条件下实际展示的文件数（只统计文件行，不含目录/架构行）
  const fileCount = useMemo(() => {
    let n = 0;
    for (const r of rows) if (r.type === 'file') n++;
    return n;
  }, [rows]);
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 4);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + 6);
  const slice = rows.slice(start, end);

  const toggle = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedState = selected ? states.get(selected) : undefined;
  // 选中的文件可能从未改动（完整框架里的普通文件）：此时只展示静态信息，不请求 Diff
  const selectedFile = useMemo(
    () => (selected && !selectedState ? files.find((f) => f.path === selected) : undefined),
    [selected, selectedState, files]
  );
  const selectedEvents = useMemo(
    () => events.filter((e) => e.path === selected).slice().reverse().slice(0, 12),
    [events, selected]
  );

  const loadDiff = async (rel: string) => {
    setDiff(null);
    try {
      const res = await fetch(`/diff?token=${encodeURIComponent(token)}&path=${encodeURIComponent(rel)}`);
      if (res.ok) setDiff((await res.json()) as DiffData);
    } catch {
      // ignore transient network failure
    }
  };

  return (
    <div className="app">
      <div className="top">
        <div className="top-row top-row-main">
          <div className="title-wrap">
            <div className="title-row">
              <span className="title">文件改动监视 · {project}</span>
              <span className="live"><span className={`dot ${!connected ? 'off' : activity === 'writing' ? 'busy' : ''}`} />{connected ? (activity === 'writing' ? '正在写入' : '实时连接') : '重连中'}</span>
            </div>
            <div className="sub current-path" title={rootPath || ''}>
              <span className="path-icon" />{rootPath || '尚未选择监视目录'}
            </div>
          </div>
          <div className="stats">
            {([
              ['added', 'A', '新增', stats.added],
              ['modified', 'M', '修改中', stats.modified],
              ['writing', 'W', '写入中', stats.writing],
              ['deleted', 'D', '删除', stats.deleted],
              ['renamed', 'R', '重命名', stats.renamed]
            ] as Array<[DisplayKind, string, string, number]>).map(([k, code, label, n]) => (
              <button
                key={k}
                type="button"
                className={`badge ${k} stat-btn`}
                title={`点击查看「${label}」的含义`}
                onClick={() => setHelpKind(k)}
              >
                {code} {label} {n}
              </button>
            ))}
          </div>
          <button className="btn primary-outline top-folder" title="选择需要监视的文件夹" onClick={() => { setInitialScan(null); setPickerKey((k) => k + 1); setShowPicker(true); }}>选择需要监视的文件夹</button>
        </div>
        <div className="top-row top-row-tools">
          <div className="filters">
            <input className="search" placeholder="搜索文件路径" value={query} onChange={(e) => setQuery(e.target.value)} />
            {([
              ['all', '全部'],
              ['changed', '有改动'],
              ['writing', '写入中']
            ] as Array<[Filter, string]>).map(([k, label]) => (
              <button key={k} className={`btn tool-btn ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{label}</button>
            ))}
            <button className="btn tool-btn arch-btn" title="查看当前目录架构图" onClick={() => { setInitialScan(scanData); setPickerKey((k) => k + 1); setShowPicker(true); }}>架构图</button>
          </div>
          <span className="theme-switch">
            {([['light', '浅色'], ['blue', '蓝调'], ['dark', '深色']] as Array<[Theme, string]>).map(([k, label]) => (
              <button key={k} className={`btn ${theme === k ? 'on' : ''}`} onClick={() => setTheme(k)}>{label}</button>
            ))}
          </span>
        </div>
      </div>
      <div className="main">
        <div className="panel">
          <div className="panel-head"><span>架构 → 目录结构 → 操作</span><small>{historyCount > 0 ? `含历史 ${historyCount} 条 · ` : ''}{fileCount} 个文件 · {rows.filter((r) => r.type === 'file' && r.kind !== 'unchanged').length} 项变更 · #{cursor}</small></div>
          <div className="tree-scroll" ref={scrollRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
            <div style={{ height: start * ROW_H }} />
            {slice.map((row) => (
              <div
                key={row.key}
                className={[
                  'row',
                  row.type === 'layer' ? `layer tone-${LAYER_ORDER.indexOf(row.label) % 6}` : '',
                  `status-${row.kind}`,
                  selected === (row.state?.path || '') && row.type === 'file' ? 'sel' : ''
                ].filter(Boolean).join(' ')}
                style={{ paddingLeft: 12 + row.depth * 20 }}
                onClick={() => {
                  if (row.type === 'file') {
                    setSelected(row.fullPath);
                    setDiff(null);
                  } else toggle(row.key);
                }}
              >
                <span className="caret">{row.expandable ? (collapsed.has(row.key) ? '+' : '−') : ''}</span>
                {row.type === 'file' && (row.kind === 'unchanged'
                  ? <span className="badge unchanged" title="未改动">·</span>
                  : <span className={`badge ${row.kind}`}>{CODE[row.kind]}</span>)}
                {row.type === 'folder' ? (
                  <span className="folder-pill">
                    <span className="folder-glyph" aria-hidden="true" />
                    <span className="name">{row.label}</span>
                  </span>
                ) : (
                  <span className="name">{row.label}</span>
                )}
                {row.type === 'layer' && <span className="sub">{row.counts.writing > 0 ? '写入中' : ''}</span>}
                <span className="right">
                  {row.type !== 'file' && row.totalFiles !== undefined && (
                    <span className="sub file-count">{row.totalFiles} 个文件</span>
                  )}
                  <span className="sub">{row.type === 'file' ? (row.kind === 'unchanged' ? '' : LABELS[row.kind]) : ''}</span>
                  {countChips(row.counts)}
                </span>
              </div>
            ))}
            <div style={{ height: Math.max(0, rows.length - end) * ROW_H }} />
          </div>
        </div>
        <div className="panel">
          <div className="panel-head"><span>操作详情</span><small>{selectedState ? selectedState.layer : (selectedFile ? `未改动 · ${selectedFile.layer}` : '未选择')}</small></div>
          <div className="detail">
            {selectedState ? (
              <>
                <div className="crumb">{selectedState.layer} / {selectedState.path.split('/').slice(0, -1).join('/')}</div>
                <div className={`fname ${selectedState.kind === 'deleted' ? 'deleted-name' : ''}`}>{selectedState.path.split('/').pop()}</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className={`badge ${selectedState.kind}`}>{CODE[selectedState.kind]} {LABELS[selectedState.kind]}</span>
                  {selectedEvents.length > 0 && selectedEvents.every((e) => e.prior) && (
                    <span className="badge prior">历史</span>
                  )}
                </div>
                <div className="kv">
                  <div><label>最近操作</label>{dateOf(selectedState.ts)} {timeOf(selectedState.ts)}</div>
                  <div><label>字节变化</label>{selectedState.sizeDelta === undefined ? '—' : (selectedState.sizeDelta >= 0 ? `+${selectedState.sizeDelta}` : selectedState.sizeDelta)}</div>
                </div>
                <div className="section">
                  <div style={{ marginBottom: 6, fontWeight: 600 }}>操作时间线</div>
                  <div className="timeline">
                    {selectedEvents.length === 0 && <div className="sub">暂无事件记录</div>}
                    {selectedEvents.map((e) => (
                      <div key={`${e.cursor}-${e.ts}-${e.kind}`} className={`timeline-row ${e.prior ? 'prior' : ''}`}>
                        <span className="tl-time">{timeOf(e.ts)}</span>
                        <span className={`badge ${e.kind}`}>{CODE[e.kind]}</span>
                        <span className={`tl-path ${e.kind === 'deleted' ? 'deleted-text' : ''}`}>{e.fromPath ? `${e.fromPath} → ${e.path}` : e.path}</span>
                        {e.prior && <span className="badge prior" title="来自本次监视启动前的历史日志">历史</span>}
                        <span className="tl-date">{dateOf(e.ts)}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <button className="btn" onClick={() => loadDiff(selectedState.path)}>查看文件 Diff</button>
                {diff && (
                  <div className="section diff">
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                      <span style={{ fontWeight: 600 }}>Diff {diff.truncated ? '（已截断）' : ''}</span>
                      <span><span className="badge added">+{diff.added}</span> <span className="badge deleted">−{diff.deleted}</span></span>
                    </div>
                    <div className="diff-body">
                      {diff.lines.map((l, i) => <div key={i} className={`diff-line ${l.type}`}>{l.text || ' '}</div>)}
                    </div>
                  </div>
                )}
              </>
            ) : selectedFile ? (
              <>
                <div className="crumb">{selectedFile.layer} / {selectedFile.path.split('/').slice(0, -1).join('/')}</div>
                <div className="fname">{selectedFile.path.split('/').pop()}</div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="badge unchanged">未改动</span>
                </div>
                <div className="detail-note sub">该文件位于当前监视目录中，本次监视启动以来尚未发生改动。</div>
              </>
            ) : (
              <div className="empty">点击左侧文件查看操作详情与 Diff</div>
            )}
          </div>
        </div>
      </div>
      {showPicker && (
        <Picker
          key={pickerKey}
          token={token}
          initialScan={initialScan}
          onSelected={(s) => setScanData(s)}
          onClose={() => setShowPicker(false)}
        />
      )}
      {helpKind && (
        <KindHelp
          kind={helpKind}
          count={stats[helpKind] ?? 0}
          onClose={() => setHelpKind(null)}
          onSwitch={(k) => setHelpKind(k)}
        />
      )}
    </div>
  );
}
