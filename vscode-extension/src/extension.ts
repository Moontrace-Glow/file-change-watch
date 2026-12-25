import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as vscode from 'vscode';

let child: ChildProcess | undefined;
let panel: vscode.WebviewPanel | undefined;

function packageRoot(): string {
  return path.resolve(__dirname, '../..');
}

function waitForInfo(root: string, timeoutMs = 6000): Promise<{ url: string; token: string }> {
  const info = path.join(root, '.file-watch', 'server.json');
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (fs.existsSync(info)) {
          const data = JSON.parse(fs.readFileSync(info, 'utf8')) as { url: string; token: string };
          if (data.url && data.token) return resolve(data);
        }
      } catch {
        // retry
      }
      if (Date.now() - start > timeoutMs) return reject(new Error('file-watch server start timeout'));
      setTimeout(tick, 100);
    };
    tick();
  });
}

async function start(root: string): Promise<string> {
  if (child && !child.killed) {
    const data = await waitForInfo(root);
    return data.url;
  }
  const cli = path.join(packageRoot(), 'dist', 'cli.js');
  if (!fs.existsSync(cli)) throw new Error('请先在项目根运行 npm run build');
  child = spawn(process.execPath, [cli, '--root', root], { cwd: packageRoot(), stdio: 'ignore' });
  const data = await waitForInfo(root);
  return data.url;
}

async function openPanel(context: vscode.ExtensionContext): Promise<void> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) {
    vscode.window.showWarningMessage('请先打开一个项目目录');
    return;
  }
  const url = await start(root);
  if (panel) {
    panel.reveal(vscode.ViewColumn.Beside);
    return;
  }
  panel = vscode.window.createWebviewPanel('fileChangeWatch', '文件改动监视', vscode.ViewColumn.Beside, {
    enableScripts: true,
    retainContextWhenHidden: true
  });
  const origin = new URL(url).origin;
  panel.webview.html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin} http://127.0.0.1:*; script-src 'unsafe-inline'; style-src 'unsafe-inline'"></head><body style="margin:0;height:100vh"><iframe src="${url}" style="width:100%;height:100%;border:0"></iframe></body></html>`;
  panel.onDidDispose(() => { panel = undefined; }, null, context.subscriptions);
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  context.subscriptions.push(
    vscode.commands.registerCommand('fileChangeWatch.open', () => openPanel(context).catch((e) => vscode.window.showErrorMessage(String(e)))),
    vscode.commands.registerCommand('fileChangeWatch.restart', async () => {
      child?.kill();
      child = undefined;
      panel?.dispose();
      panel = undefined;
      await openPanel(context).catch((e) => vscode.window.showErrorMessage(String(e)));
    })
  );
  await openPanel(context).catch(() => {});
}

export function deactivate(): void {
  child?.kill();
  child = undefined;
}
