import React, { useEffect, useState } from 'react';

export interface BrowseEntry {
  name: string;
  path: string;
  files: number;
  dirs: number;
}

export interface BrowseData {
  cwd: string;
  parent: string | null;
  roots: BrowseEntry[];
  dirs: BrowseEntry[];
  files: number;
}

export interface ArchNodeData {
  name: string;
  path: string;
  layer: string;
  files: number;
  children: ArchNodeData[];
}

export interface ScanData {
  root: string;
  totalFiles: number;
  totalDirs: number;
  byExt: Record<string, number>;
  layers: Array<{ name: string; match: string[]; dirs: string[]; fileCount: number }>;
  tree: ArchNodeData[];
}

interface Props {
  token: string;
  initialScan: ScanData | null;
  onSelected: (scan: ScanData) => void;
  onClose?: () => void;
}

const TONES = ['#eaf2ff', '#e8f7f5', '#f2efff', '#eef1f6', '#fff5e6', '#f0f3f7'];

function ArchTree({ nodes, depth = 0 }: { nodes: ArchNodeData[]; depth?: number }) {
  return (
    <>
      {nodes.map((n) => (
        <React.Fragment key={n.path || n.name}>
          <div className="arch-node" style={{ paddingLeft: 10 + depth * 16 }}>
            <span className="arch-caret">{n.children.length ? '▾' : '·'}</span>
            <span>{n.name}/</span>
            <span className="sub">{n.files} 文件</span>
            {n.layer && <span className="badge writing">{n.layer}</span>}
          </div>
          {depth < 2 && n.children.length > 0 && <ArchTree nodes={n.children} depth={depth + 1} />}
        </React.Fragment>
      ))}
    </>
  );
}

export default function Picker({ token, initialScan, onSelected, onClose }: Props) {
  const [browse, setBrowse] = useState<BrowseData | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<'pick' | 'arch'>(initialScan ? 'arch' : 'pick');
  const [scan, setScan] = useState<ScanData | null>(initialScan);

  const q = `token=${encodeURIComponent(token)}`;
  const loadBrowse = async (target?: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/browse?${q}${target ? `&path=${encodeURIComponent(target)}` : ''}`);
      if (!res.ok) throw new Error('无法读取目录');
      const data = (await res.json()) as BrowseData;
      setBrowse(data);
      setPathInput(data.cwd);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (stage === 'pick') loadBrowse();
  }, [stage]);

  const selectFolder = async (target: string) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/select?${q}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path: target })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '选择失败');
      setScan(data.scan as ScanData);
      setStage('arch');
      onSelected(data.scan as ScanData);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask">
      <div className="modal">
        <div className="modal-head">
          <div>
            <div className="modal-title">{stage === 'pick' ? '选择要监视的项目文件夹' : '架构图已生成'}</div>
            <div className="sub">{stage === 'pick' ? '选中目录后自动读取内容并生成架构图，随后开启实时监视' : (scan?.root || '')}</div>
          </div>
          {onClose && <button className="btn" onClick={onClose}>关闭</button>}
        </div>

        {stage === 'pick' ? (
          <>
            <div className="picker-bar">
              <button className="btn" disabled={!browse?.parent} onClick={() => browse?.parent && loadBrowse(browse.parent)}>↑ 上级</button>
              <input className="picker-input" value={pathInput} onChange={(e) => setPathInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && loadBrowse(pathInput)} placeholder="输入或粘贴目录路径" />
              <button className="btn" disabled={busy} onClick={() => loadBrowse(pathInput)}>进入</button>
              <button className="btn primary" disabled={busy} onClick={() => selectFolder(pathInput || browse?.cwd || '')}>{busy ? '扫描中…' : '选择此文件夹'}</button>
            </div>
            <div className="roots">
              {browse?.roots.map((r) => (
                <button key={r.path} className="root-btn" onClick={() => loadBrowse(r.path)}>{r.name}</button>
              ))}
            </div>
            {error && <div className="picker-error">{error}</div>}
            <div className="picker-list">
              {browse?.dirs.map((d) => (
                <div key={d.path} className="picker-row" onDoubleClick={() => loadBrowse(d.path)}>
                  <span className="folder-icon" />
                  <span className="name">{d.name}</span>
                  <span className="sub">{d.dirs} 目录 · {d.files} 文件</span>
                  <button className="btn" onClick={() => loadBrowse(d.path)}>进入</button>
                  <button className="btn primary" onClick={() => selectFolder(d.path)}>选择</button>
                </div>
              ))}
              {browse && browse.dirs.length === 0 && <div className="empty">该目录无子文件夹，可直接选择此文件夹</div>}
            </div>
            <div className="picker-foot sub">当前目录：{browse?.cwd || '—'} · {browse?.files ?? 0} 个直接文件</div>
          </>
        ) : (
          <>
            {scan && (
              <div className="arch-body">
                <div className="arch-summary">
                  <span className="badge writing">{scan.layers.length} 个架构层</span>
                  <span className="badge added">{scan.totalDirs} 个目录</span>
                  <span className="badge modified">{scan.totalFiles} 个文件</span>
                </div>
                <div className="arch-cards">
                  {scan.layers.map((l, i) => (
                    <div key={l.name} className="arch-card" style={{ background: TONES[i % TONES.length] }}>
                      <div className="arch-card-title">{l.name}</div>
                      <div className="sub">{l.fileCount} 文件 · {l.dirs.length} 目录</div>
                      <div className="arch-globs">{l.match.slice(0, 3).join('  ')}</div>
                    </div>
                  ))}
                </div>
                <div className="arch-tree">
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>目录结构</div>
                  <ArchTree nodes={scan.tree} />
                </div>
              </div>
            )}
            {error && <div className="picker-error">{error}</div>}
            <div className="modal-foot">
              <button className="btn" onClick={() => setStage('pick')}>重新选择</button>
              <button className="btn primary" disabled={busy} onClick={() => onClose ? onClose() : undefined}>开始监视</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
