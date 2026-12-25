import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { WatchEngine } from '../core/watcher.js';
import type { Patch, Snapshot } from '../core/types.js';
import { computeLineDiff } from './diff.js';
import { browseFolder, listProjectFiles, scanArchitecture, type ScanResult } from './scan.js';
import type { ProjectFile } from '../core/types.js';

export interface ServerOptions {
  root?: string;
  configFile?: string;
  port?: number;
  webDir?: string;
}

export interface RunningServer {
  url: string;
  token: string;
  port: number;
  engine: WatchEngine;
  switchRoot(root: string): Promise<{ scan: ScanResult; snapshot: Snapshot }>;
  close(): Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function defaultWebDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '../../dist/web');
}

function sendJson(res: http.ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { path: text };
  }
}

export async function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  let engine = new WatchEngine(opts.root, opts.configFile);
  await engine.start();
  const token = crypto.randomBytes(16).toString('hex');
  const webDir = opts.webDir || defaultWebDir();
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<WebSocket>();

  const broadcast = (msg: unknown) => {
    // 没有任何 WebSocket 客户端时不序列化、不发送，避免空闲/无人查看时的无效 CPU 消耗
    if (clients.size === 0) return;
    const payload = JSON.stringify(msg);
    for (const ws of clients) if (ws.readyState === ws.OPEN) ws.send(payload);
  };

  // 合并广播：同一 25ms 窗口内的多条 patch 合并成一条下发，减少 JSON 序列化次数与前端重渲染次数
  let pendingPatches: Patch[] = [];
  let patchTimer: NodeJS.Timeout | undefined;
  const flushPatches = () => {
    patchTimer = undefined;
    if (pendingPatches.length === 0) return;
    if (clients.size === 0) {
      pendingPatches = [];
      return;
    }
    const merged: Patch = { cursor: 0, events: [], states: [], removed: [] };
    for (const p of pendingPatches) {
      if (p.cursor > merged.cursor) merged.cursor = p.cursor;
      if (p.events?.length) merged.events.push(...p.events);
      if (p.states?.length) merged.states.push(...p.states);
      if (p.removed?.length) merged.removed.push(...p.removed);
    }
    pendingPatches = [];
    broadcast({ type: 'patch', patch: merged });
  };
  let unsubscribe = engine.onPatch((patch) => {
    pendingPatches.push(patch);
    if (!patchTimer) patchTimer = setTimeout(flushPatches, 25);
  });

  // 完整文件清单：首次需要时扫描一次并缓存，切换监视根后失效重算（减少重复磁盘遍历）
  let filesCache: ProjectFile[] | null = null;
  const getFiles = (): ProjectFile[] => {
    if (!filesCache) filesCache = listProjectFiles(engine.loaded);
    return filesCache;
  };
  const snapshotWithFiles = (): Snapshot => ({ ...engine.getSnapshot(), files: getFiles() });

  const switchRoot = async (root: string): Promise<{ scan: ScanResult; snapshot: Snapshot }> => {
    const resolved = path.resolve(root);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error('目录不存在');
    }
    const scan = scanArchitecture(resolved);
    if (resolved === engine.root) {
      return { scan, snapshot: snapshotWithFiles() };
    }
    const aiDir = path.join(resolved, '.file-watch');
    fs.mkdirSync(aiDir, { recursive: true });
    const configPath = path.join(aiDir, 'generated.config.json');
    const archPath = path.join(aiDir, 'generated.arch.json');
    fs.writeFileSync(configPath, JSON.stringify(scan.config, null, 2), 'utf8');
    fs.writeFileSync(archPath, JSON.stringify(scan.archMap, null, 2), 'utf8');

    const next = new WatchEngine(resolved, configPath);
    await next.start();
    const old = engine;
    engine = next;
    unsubscribe();
    pendingPatches = [];
    if (patchTimer) {
      clearTimeout(patchTimer);
      patchTimer = undefined;
    }
    unsubscribe = engine.onPatch((patch) => {
      pendingPatches.push(patch);
      if (!patchTimer) patchTimer = setTimeout(flushPatches, 25);
    });
    await old.close();
    filesCache = null;
    const snapshot = snapshotWithFiles();
    broadcast({ type: 'scan', scan });
    broadcast({ type: 'snapshot', snapshot });
    return { scan, snapshot };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const auth = req.headers['x-watch-token'] || url.searchParams.get('token');
    const isPublicAsset = url.pathname === '/' || url.pathname.startsWith('/assets/');
    if (!isPublicAsset && auth !== token) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    if (url.pathname === '/health') {
      sendJson(res, 200, { ok: true, root: engine.root });
      return;
    }
    if (url.pathname === '/api/browse') {
      sendJson(res, 200, browseFolder(url.searchParams.get('path') || engine.root));
      return;
    }
    if (url.pathname === '/api/select' && req.method === 'POST') {
      try {
        const body = (await readBody(req)) as { path?: string };
        if (!body.path) {
          sendJson(res, 400, { error: 'path required' });
          return;
        }
        const result = await switchRoot(body.path);
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: String(err) });
      }
      return;
    }
    if (url.pathname === '/api/scan') {
      try {
        sendJson(res, 200, scanArchitecture(url.searchParams.get('path') || engine.root));
      } catch (err) {
        sendJson(res, 400, { error: String(err) });
      }
      return;
    }
    if (url.pathname === '/snapshot') {
      sendJson(res, 200, snapshotWithFiles());
      return;
    }
    if (url.pathname === '/diff') {
      const rel = url.searchParams.get('path') || '';
      const pair = engine.getDiff(rel);
      if (!pair) {
        sendJson(res, 404, { error: 'path not found or ignored' });
        return;
      }
      sendJson(res, 200, computeLineDiff(pair.before, pair.after));
      return;
    }

    let rel = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
    const abs = path.resolve(webDir, rel);
    if (!abs.startsWith(path.resolve(webDir) + path.sep) && abs !== path.resolve(webDir)) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }
    if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) rel = 'index.html';
    const file = path.resolve(webDir, rel);
    if (!fs.existsSync(file)) {
      sendJson(res, 404, { error: 'web assets not built; run npm run build:web' });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname !== '/stream' || url.searchParams.get('token') !== token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      ws.on('close', () => clients.delete(ws));
      ws.on('message', (raw) => {
        const text = raw.toString();
        if (text.startsWith('after:')) {
          const cursor = Number(text.slice(6));
          if (Number.isFinite(cursor)) {
            const events = engine.getEventsAfter(cursor);
            if (events.length > 0) ws.send(JSON.stringify({ type: 'events', events }));
          }
        }
      });
      ws.send(JSON.stringify({ type: 'snapshot', snapshot: snapshotWithFiles() }));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const url = `http://127.0.0.1:${port}/?token=${token}`;

  return {
    url,
    token,
    port,
    get engine() {
      return engine;
    },
    switchRoot,
    async close() {
      unsubscribe();
      if (patchTimer) clearTimeout(patchTimer);
      pendingPatches = [];
      for (const ws of clients) ws.close();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await engine.close();
    }
  };
}
