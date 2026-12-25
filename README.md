# 文件改动监视 / File Change Watch

实时监视项目目录的文件改动，用「架构 → 目录结构 → 操作」三级视图展示每一个文件当前处于 **新增 / 修改中 / 写入中 / 已删除 / 已重命名 / 未改动** 的哪一种状态。与具体 Agent 无关：任何会读写文件的工具（AI Agent、IDE、脚本、人工操作）产生的改动都会被同一套目录监视流水线捕获。

Real-time file change monitoring for project folders. A three-level view (**architecture → folder tree → change state**) shows every file as added / modified / writing / deleted / renamed / unchanged. Agent-agnostic: any tool that reads or writes files (AI agent, IDE, script, human) is captured by the same directory-watch pipeline.

![主界面](docs/screenshot.png)

![操作详情](docs/screenshot-detail.png)

---

## 中文

### 特性

- **统一目录监视**：以文件系统事件为唯一事实源，不依赖任何 Agent 的私有接口；同一套逻辑覆盖所有工具与人工操作。
- **完整架构骨架**：不只显示改动的文件——监视目录下的全部文件都会出现在树里，从未改动的文件标记为「未改动」。
- **六种行状态**：`A` 新增、`M` 修改中、`W` 写入中（文件仍在被写入的叠加态）、`D` 已删除（删除线）、`R` 已重命名、`·` 未改动。
- **操作详情**：选中文件显示状态徽标、字节变化、最近操作时间、按「时间 → 操作 → 路径 → 日期」展示的操作时间线，以及行级 Diff（修改前 / 修改后）。
- **历史回放**：启动时从 `.file-watch/changes.jsonl` 读回上次监视会话的记录，折叠重建状态表并标注「历史」，因此监视开启前的改动也能看到。
- **交互式选目录**：启动后先弹出文件夹选择器，选中目录后自动读取内容并生成架构图，确认后开启监视；顶栏可随时重新选择或查看架构图。
- **轻量**：本地回环地址 + 随机端口 + 令牌鉴权；空闲时前端零轮询定时器；服务端对写事件做去抖、稳定窗口与 25ms 合并广播。
- **VS Code 扩展壳**：可在 VS Code 中以 Webview 打开同一面板。

### 快速开始

```bash
npm install
npm run build        # 构建前端（Vite）与 Node 端（tsc）
npm test             # 单元测试
npm run test:e2e     # 端到端测试
npm run demo         # 两轮演示：先制造历史记录，再重启并回放
```

`npm run demo` 会启动本地服务并打印形如 `http://127.0.0.1:4173/?token=<令牌>` 的访问地址，同时写入 `dist/demo-url.txt`。

也可以监视任意目录：

```bash
node dist/cli.js --root <目录> [--config watch.config.json] [--port 4173]
```

服务绑定 `127.0.0.1`（仅本机可访问）。除 `/` 与 `/assets/*` 外，所有接口都需要 `?token=` 或请求头 `x-watch-token`。

### 配置

`watch.config.json`：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `watchRoots` | `["."]` | 监视的根目录（相对项目根，支持多个） |
| `ignore` | 见下 | 忽略规则，gitignore 语法 |
| `archMap` | `./arch.map.json` | 架构层映射文件 |
| `annotationFile` | `./.file-watch/events.jsonl` | 来源标注文件（可选） |
| `changeLog` | `./.file-watch/changes.jsonl` | 追加式变更日志，用于历史回放 |
| `debounceMs` | `80` | 事件合并去抖窗口（毫秒） |
| `stabilityMs` | `100` | 文件写入稳定窗口，决定何时判定写入结束 |
| `activeTtlMs` | `3000` | 「写入中」状态的最长保留时间 |

默认忽略：`.git/**`、`node_modules/**`、`dist/**`、`build/**`、`.next/**`、`coverage/**`、`.file-watch/**`、`*.lock`、`package-lock.json`、`*.tmp`、`*.swp`、`*~`。

`arch.map.json` 用 glob 把路径映射到架构层（应用层 / 领域层 / 基础设施层 / 核心层 / 测试 / 配置与构建），未命中归入 `fallback`。

### 界面结构

- **顶栏第一行**：标题与实时连接状态、当前监视路径、`A/M/W/D/R` 统计按钮（点击弹出名词解释页）、重新选择文件夹。
- **顶栏第二行**：路径搜索、筛选（全部 / 有改动 / 写入中）、架构图、三套主题（浅色 / 蓝调 / 深色）。
- **左侧**：架构层 → 文件夹 → 文件的三级树，文件夹以圆角胶囊呈现并显示「N 个文件」；有变动的文件排在前面。
- **右侧**：操作详情——状态、字节变化、操作时间线、Diff 入口。

### 接入 Agent（可选）

目录监视本身就覆盖所有 Agent，来源标注只是可选的增强。`src/adapters/presets/` 内置了 `claude-code`、`codex`、`workbuddy`、`pi`、`deepseek-harness` 与通用预设 `generic`。把 Agent 的工具事件 JSON 通过管道交给 emit 脚本，即可把事件写入标注文件：

```bash
<hook 事件 JSON> | npm run emit -- --preset claude-code
npm run emit -- --list
```

### 项目结构

```
src/core/      监听引擎、忽略规则、状态机与统计、配置加载、历史回放
src/server/    本地 HTTP/WS 服务、目录浏览与架构扫描、行级 Diff
src/web/       React 面板（虚拟滚动树、筛选、详情、选目录弹窗、名词解释弹窗）
src/adapters/  工具事件 → 来源标注的声明式字段映射与预设
vscode-extension/  VS Code 扩展壳
tests/         单元测试与三套端到端脚本
scripts/       演示脚本
```

### HTTP 接口

| 接口 | 说明 |
| --- | --- |
| `GET /snapshot?token=` | 当前快照：全量文件清单、变更状态、事件、游标、历史条数 |
| `GET /diff?token=&path=` | 指定文件的行级 Diff |
| `GET /api/browse?token=&path=` | 浏览目录 |
| `POST /api/select?token=` | 切换监视根目录并重新扫描 |
| `GET /api/scan?token=&path=` | 生成目录架构图 |
| `GET /health` | 存活检查（需令牌） |
| `WS /stream?token=` | 实时补丁流；发送 `after:<游标>` 可续传遗漏事件 |

### 测试

- `npm test`：18 个单元测试（规则、状态机、适配器、历史回放）。
- `npm run test:e2e`：25 个事件、Diff 统计与目录浏览/选择。
- `node tests/history-e2e.mjs`：两轮启动验证历史回放。
- `node tests/framework-e2e.mjs`：验证全量文件清单与切换目录后的缓存失效。

### 许可

MIT，见 [LICENSE](LICENSE)。

---

## English

### Features

- **Unified directory watch**: the filesystem is the single source of truth. Works with any agent, IDE, script or human — no agent-specific hooks required.
- **Complete architecture skeleton**: every file under the watched folder is listed, not just the changed ones; untouched files show as *unchanged*.
- **Six row states**: `A` added, `M` modified, `W` writing (file is still being written), `D` deleted (strikethrough), `R` renamed, `·` unchanged.
- **Details panel**: status badge, byte delta, last operation, timeline (`time → operation → path → date`) and a line-by-line diff.
- **History replay on start**: on launch the server reads `.file-watch/changes.jsonl` from previous sessions, rebuilds the state table and tags those entries as *history*, so changes made before monitoring started remain visible.
- **Folder picker on launch**: choose a folder, the app scans it, draws the architecture map, then starts watching. Re-select or reopen the architecture map from the top bar at any time.
- **Lightweight**: loopback-only server, random port, token auth; zero polling timers in the UI while idle; debounce, stability window and 25 ms coalesced patch broadcasts on the server.
- **VS Code shell**: the same panel can be opened as a Webview inside VS Code.

### Quick start

```bash
npm install
npm run build        # build web (Vite) and node (tsc)
npm test             # unit tests
npm run test:e2e     # end-to-end test
npm run demo         # two-pass demo: create history, then restart and replay it
```

`npm run demo` prints a URL like `http://127.0.0.1:4173/?token=<token>` and also writes it to `dist/demo-url.txt`.

Or watch any directory:

```bash
node dist/cli.js --root <dir> [--config watch.config.json] [--port 4173]
```

The server binds `127.0.0.1` only. All endpoints except `/` and `/assets/*` require `?token=` or the `x-watch-token` header.

### Configuration

`watch.config.json`:

| Field | Default | Description |
| --- | --- | --- |
| `watchRoots` | `["."]` | Roots to watch, relative to the project root |
| `ignore` | see below | gitignore-style ignore patterns |
| `archMap` | `./arch.map.json` | Architecture layer mapping |
| `annotationFile` | `./.file-watch/events.jsonl` | Optional source annotations |
| `changeLog` | `./.file-watch/changes.jsonl` | Append-only change log used for history replay |
| `debounceMs` | `80` | Event debounce window in ms |
| `stabilityMs` | `100` | Write stability window in ms |
| `activeTtlMs` | `3000` | Maximum lifetime of the *writing* state in ms |

Default ignores: `.git/**`, `node_modules/**`, `dist/**`, `build/**`, `.next/**`, `coverage/**`, `.file-watch/**`, `*.lock`, `package-lock.json`, `*.tmp`, `*.swp`, `*~`.

`arch.map.json` maps globs to architecture layers; unmatched paths fall into `fallback`.

### UI layout

- **Top row 1**: title and live connection status, watched path, `A/M/W/D/R` stat buttons (click for an explanation dialog), folder re-selection.
- **Top row 2**: path search, filter (all / changed / writing), architecture map, three themes (light / blue / dark).
- **Left**: architecture layer → folder → file tree; folders are rendered as rounded pills with a file count; changed files are sorted first.
- **Right**: details — status, byte delta, operation timeline, diff.

### Agent integration (optional)

Directory watching alone covers every agent; source annotations are an optional layer. Built-in presets in `src/adapters/presets/`: `claude-code`, `codex`, `workbuddy`, `pi`, `deepseek-harness` and the generic `generic`. Pipe a tool event JSON into the emitter to append an annotation:

```bash
<hook event JSON> | npm run emit -- --preset claude-code
npm run emit -- --list
```

### Project layout

```
src/core/          watcher, ignore rules, state machine & stats, config, history replay
src/server/        local HTTP/WS server, folder browse & architecture scan, line diff
src/web/           React panel (virtualized tree, filters, details, picker, help dialogs)
src/adapters/      declarative mapping from tool events to source annotations
vscode-extension/  VS Code extension shell
tests/             unit tests and three end-to-end scripts
scripts/           demo script
```

### HTTP API

| Endpoint | Description |
| --- | --- |
| `GET /snapshot?token=` | Full file list, change states, events, cursor, history count |
| `GET /diff?token=&path=` | Line diff for one file |
| `GET /api/browse?token=&path=` | Browse folders |
| `POST /api/select?token=` | Switch the watched root and rescan |
| `GET /api/scan?token=&path=` | Generate the architecture map |
| `GET /health` | Liveness check (token required) |
| `WS /stream?token=` | Live patch stream; send `after:<cursor>` to resume |

### Tests

- `npm test`: 18 unit tests (rules, state machine, adapters, history replay).
- `npm run test:e2e`: 25 events, diff stats, folder browse/select.
- `node tests/history-e2e.mjs`: two-pass history replay.
- `node tests/framework-e2e.mjs`: full file listing and cache invalidation after switching roots.

### License

MIT, see [LICENSE](LICENSE).
