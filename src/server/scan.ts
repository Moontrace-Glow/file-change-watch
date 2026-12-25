import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ArchMap, ProjectFile, WatchConfig } from '../core/types.js';
import type { LoadedConfig } from '../core/config.js';
import { DEFAULT_CONFIG } from '../core/config.js';
import { isIgnored, makeIgnoreMatcher, normalizeRelPath, resolveLayer } from '../core/rules.js';

export interface BrowseEntry {
  name: string;
  path: string;
  files: number;
  dirs: number;
}

export interface BrowseResult {
  cwd: string;
  parent: string | null;
  roots: BrowseEntry[];
  dirs: BrowseEntry[];
  files: number;
}

export interface ArchNode {
  name: string;
  path: string;
  layer: string;
  files: number;
  children: ArchNode[];
}

export interface InferredLayer {
  name: string;
  match: string[];
  dirs: string[];
  fileCount: number;
}

export interface ScanResult {
  root: string;
  totalFiles: number;
  totalDirs: number;
  byExt: Record<string, number>;
  layers: InferredLayer[];
  archMap: ArchMap;
  config: WatchConfig;
  tree: ArchNode[];
}

const SKIP = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', 'coverage', '.file-watch',
  'out', 'target', 'vendor', '.cache', '.venv', '__pycache__', '.idea', '.vscode'
]);

const LAYER_KEYWORDS: Array<{ name: string; re: RegExp }> = [
  { name: '测试', re: /(^|[_-])(test|tests|spec|e2e|__tests__)$/i },
  { name: '配置与构建', re: /(^|[_-])(config|scripts|build|docs|tools|ci)$/i },
  { name: '应用层', re: /(app|application|controller|route|page|view|web|ui|client|frontend|component|handler)/i },
  { name: '领域层', re: /(domain|entity|entities|model|service|logic|usecase|business|feature)/i },
  { name: '基础设施层', re: /(infra|infrastructure|db|database|repository|repos|adapter|storage|external|provider)/i },
  { name: '服务层', re: /(server|api|middleware|gateway|grpc|graphql|endpoint)/i },
  { name: '公共层', re: /(core|shared|common|lib|utils|helper|packages)/i }
];

function safeReadDir(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function countImmediate(dir: string): { files: number; dirs: number } {
  let files = 0;
  let dirs = 0;
  for (const e of safeReadDir(dir)) {
    if (e.isDirectory()) dirs++;
    else if (e.isFile()) files++;
  }
  return { files, dirs };
}

export function defaultRoots(): BrowseEntry[] {
  const roots: BrowseEntry[] = [];
  if (process.platform === 'win32') {
    for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const p = `${letter}:\\`;
      if (fs.existsSync(p)) roots.push({ name: p, path: p, ...countImmediate(p) });
    }
  } else {
    roots.push({ name: '/', path: '/', ...countImmediate('/') });
    roots.push({ name: '主目录', path: os.homedir(), ...countImmediate(os.homedir()) });
  }
  return roots;
}

export function browseFolder(target?: string): BrowseResult {
  const raw = target && target.trim() ? target.trim() : process.cwd();
  let cwd = path.resolve(raw);
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    cwd = process.cwd();
  }
  const dirs: BrowseEntry[] = [];
  let files = 0;
  for (const entry of safeReadDir(cwd)) {
    if (entry.name.startsWith('.') && entry.name !== '.') continue;
    const abs = path.join(cwd, entry.name);
    if (entry.isDirectory()) {
      if (SKIP.has(entry.name)) continue;
      dirs.push({ name: entry.name, path: abs, ...countImmediate(abs) });
    } else if (entry.isFile()) {
      files++;
    }
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name));
  const parent = path.dirname(cwd) === cwd ? null : path.dirname(cwd);
  return { cwd, parent, roots: defaultRoots(), dirs, files };
}

function inferLayerName(rel: string): string | null {
  for (const rule of LAYER_KEYWORDS) {
    if (rule.re.test(rel)) return rule.name;
  }
  return null;
}

function walkTree(
  abs: string,
  rel: string,
  depth: number,
  state: { files: number; dirs: number; byExt: Record<string, number>; nodes: ArchNode[] },
  maxFiles: number,
  maxDepth: number
): ArchNode {
  const children: ArchNode[] = [];
  let ownFiles = 0;
  for (const entry of safeReadDir(abs)) {
    if (state.files > maxFiles) break;
    if (entry.name.startsWith('.')) continue;
    if (entry.isDirectory() && SKIP.has(entry.name)) continue;
    const childAbs = path.join(abs, entry.name);
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      state.dirs++;
      if (depth + 1 <= maxDepth) {
        children.push(walkTree(childAbs, childRel, depth + 1, state, maxFiles, maxDepth));
      }
    } else if (entry.isFile()) {
      state.files++;
      ownFiles++;
      const ext = path.extname(entry.name).toLowerCase() || '(无扩展名)';
      state.byExt[ext] = (state.byExt[ext] || 0) + 1;
    }
  }
  const node: ArchNode = {
    name: entryName(rel),
    path: rel,
    layer: inferLayerName(rel) || '',
    files: ownFiles,
    children
  };
  state.nodes.push(node);
  return node;
}

function entryName(rel: string): string {
  return rel.split('/').pop() || rel;
}

export function scanArchitecture(root: string, maxFiles = 4000, maxDepth = 5): ScanResult {
  const resolved = path.resolve(root);
  const state = { files: 0, dirs: 0, byExt: {} as Record<string, number>, nodes: [] as ArchNode[] };
  const tree = walkTree(resolved, '', 0, state, maxFiles, maxDepth);

  const candidates: string[] = [];
  const srcDir = path.join(resolved, 'src');
  const base = fs.existsSync(srcDir) && fs.statSync(srcDir).isDirectory() ? 'src' : '';
  const baseAbs = base ? srcDir : resolved;
  for (const entry of safeReadDir(baseAbs)) {
    if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
    candidates.push(base ? `${base}/${entry.name}` : entry.name);
  }
  if (candidates.length === 0) {
    for (const child of tree.children.slice(0, 12)) {
      if (child.path) candidates.push(child.path);
    }
  }

  const byLayer = new Map<string, InferredLayer>();
  const add = (layerName: string, dir: string) => {
    let layer = byLayer.get(layerName);
    if (!layer) {
      layer = { name: layerName, match: [], dirs: [], fileCount: 0 };
      byLayer.set(layerName, layer);
    }
    if (dir && !layer.dirs.includes(dir)) {
      layer.dirs.push(dir);
      layer.match.push(`${dir}/**`);
    }
  };

  for (const dir of candidates.filter(Boolean)) {
    const abs = path.join(resolved, dir);
    const count = countFiles(abs);
    const layerName = inferLayerName(dir) || prettyName(dir);
    add(layerName, dir);
    const layer = byLayer.get(layerName)!;
    layer.fileCount += count;
  }
  add('配置与构建', '');
  const configLayer = byLayer.get('配置与构建')!;
  configLayer.match.push('*.json', '*.config.*', '*.md', '*.html', 'Dockerfile', '*.yml', '*.yaml');
  configLayer.fileCount += state.byExt['.json'] || 0;

  const preferred = ['应用层', '领域层', '服务层', '基础设施层', '公共层', '配置与构建', '测试'];
  const layers = Array.from(byLayer.values()).sort((a, b) => {
    const ia = preferred.indexOf(a.name);
    const ib = preferred.indexOf(b.name);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || b.fileCount - a.fileCount;
  });

  const archMap: ArchMap = {
    layers: layers.map((l) => ({ name: l.name, match: Array.from(new Set(l.match)) })),
    fallback: '其他'
  };
  const config: WatchConfig = {
    ...DEFAULT_CONFIG,
    watchRoots: ['.'],
    archMap: './.file-watch/generated.arch.json',
    annotationFile: './.file-watch/events.jsonl',
    changeLog: './.file-watch/changes.jsonl'
  };

  return {
    root: resolved,
    totalFiles: state.files,
    totalDirs: state.dirs,
    byExt: state.byExt,
    layers,
    archMap,
    config,
    tree: tree.children
  };
}

function countFiles(dir: string): number {
  let count = 0;
  const stack = [dir];
  while (stack.length > 0 && count < 5000) {
    const cur = stack.pop()!;
    for (const entry of safeReadDir(cur)) {
      if (entry.name.startsWith('.')) continue;
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory() && !SKIP.has(entry.name)) stack.push(abs);
      else if (entry.isFile()) count++;
    }
  }
  return count;
}

function prettyName(dir: string): string {
  const first = dir.split('/').pop() || dir;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

/**
 * 列出监视范围内全部文件（含从未发生改动的文件），用于前端展示完整架构 → 目录 → 文件框架。
 * 复用监听配置的 ignore 规则，上限 maxFiles（默认 6000）防止超大仓库拖慢响应。
 */
export function listProjectFiles(loaded: LoadedConfig, maxFiles = 6000): ProjectFile[] {
  const matcher = makeIgnoreMatcher(loaded.config.ignore);
  const out: ProjectFile[] = [];
  const seen = new Set<string>();
  const walk = (dir: string) => {
    if (out.length >= maxFiles) return;
    for (const entry of safeReadDir(dir)) {
      if (out.length >= maxFiles) return;
      const abs = path.join(dir, entry.name);
      let rel: string | null = null;
      for (const root of loaded.resolvedRoots) {
        rel = normalizeRelPath(root, abs);
        if (rel) break;
      }
      if (!rel) continue;
      if (isIgnored(rel, matcher)) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        walk(abs);
      } else if (entry.isFile()) {
        if (seen.has(rel)) continue;
        seen.add(rel);
        out.push({ path: rel, layer: resolveLayer(rel, loaded.archMap) });
      }
    }
  };
  for (const root of loaded.resolvedRoots) walk(root);
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}
