import fs from 'node:fs';
import path from 'node:path';
import type { ArchMap, WatchConfig } from './types.js';
import { isInsideRoot } from './rules.js';

export const DEFAULT_CONFIG: WatchConfig = {
  watchRoots: ['.'],
  ignore: [
    '.git/**',
    'node_modules/**',
    'dist/**',
    'build/**',
    '.next/**',
    'coverage/**',
    '.file-watch/**',
    '*.lock',
    'package-lock.json',
    '*.tmp',
    '*.swp',
    '*~'
  ],
  archMap: './arch.map.json',
  annotationFile: './.file-watch/events.jsonl',
  changeLog: './.file-watch/changes.jsonl',
  debounceMs: 80,
  stabilityMs: 100,
  activeTtlMs: 3000
};

export const DEFAULT_ARCH_MAP: ArchMap = {
  layers: [
    { name: '应用层', match: ['src/app/**', 'src/web/**', 'src/controllers/**'] },
    { name: '领域层', match: ['src/domain/**'] },
    { name: '基础设施层', match: ['src/infra/**', 'src/db/**'] },
    { name: '核心层', match: ['src/core/**', 'src/server/**', 'src/adapters/**'] },
    { name: '测试', match: ['tests/**', '**/*.test.ts'] },
    { name: '配置与构建', match: ['*.json', '*.config.*', 'index.html', 'Dockerfile'] }
  ],
  fallback: '其他'
};

export interface LoadedConfig {
  root: string;
  config: WatchConfig;
  archMap: ArchMap;
  resolvedRoots: string[];
  annotationPath: string;
  changeLogPath: string;
}

function readJson<T>(file: string): Partial<T> | null {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<T>;
  } catch {
    return null;
  }
}

export function findGitRoot(start: string): string | null {
  let dir = path.resolve(start);
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function loadConfig(rootArg?: string, configFile?: string): LoadedConfig {
  const startDir = path.resolve(rootArg || process.cwd());
  const explicit = configFile ? path.resolve(startDir, configFile) : '';
  const file = explicit || [path.join(startDir, 'watch.config.json'), path.join(startDir, 'file-watch.config.json')]
        .find((p) => fs.existsSync(p)) || '';
  const root = explicit ? startDir : (file ? path.dirname(file) : findGitRoot(startDir) || startDir);
  const raw = file ? readJson<WatchConfig>(file) : null;
  const config: WatchConfig = {
    ...DEFAULT_CONFIG,
    ...(raw || {}),
    watchRoots: Array.isArray(raw?.watchRoots) && raw.watchRoots.length > 0 ? raw.watchRoots : ['.'],
    ignore: Array.isArray(raw?.ignore) ? raw.ignore : DEFAULT_CONFIG.ignore
  };

  const archFile = path.resolve(root, config.archMap);
  const archRaw = readJson<ArchMap>(archFile);
  const archMap: ArchMap = {
    fallback: archRaw?.fallback ?? DEFAULT_ARCH_MAP.fallback,
    layers: Array.isArray(archRaw?.layers) ? archRaw.layers : DEFAULT_ARCH_MAP.layers
  };

  const resolvedRoots = config.watchRoots
    .map((r) => path.resolve(root, r))
    .filter((r) => isInsideRoot(root, r));
  if (resolvedRoots.length === 0) resolvedRoots.push(root);

  const annotationPath = path.resolve(root, config.annotationFile);
  const changeLogPath = path.resolve(root, config.changeLog);

  return { root, config, archMap, resolvedRoots, annotationPath, changeLogPath };
}
