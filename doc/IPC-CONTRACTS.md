# IPC 契约（Backend-API 边界）

与 `packages/shared/ipc-channels.ts` 同步。Main 实现见 `src/main/ipc/handlers/`。

## 类型边界

- `registerHandler(channel, fn)` — `IpcInvokeBody` 为文档类型；**settings 等 handler 在实现内用 `keyof StoreSchema` 窄化**（见 `handlers/settings.ts`）。
- Renderer 仅通过 preload allowlist `invoke(channel, body)`。

## 高频 channel

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:settings.get` | `{ key?: keyof StoreSchema }` | `{ settings: Partial<StoreSchema> }` |
| `ipc:settings.set` | `{ key: keyof StoreSchema; value: StoreSchema[key] }` | `{ key, value }` |
| `ipc:runtime.getState` | `{}` | Worker/runtime 快照 |
| `ipc:session.list` | workspace 相关字段 | 会话列表 |

## SSH 运行环境

SSH 使用本机 OpenSSH。主机列表读取 `~/.ssh/config` 中的具体 `Host` 条目，并叠加应用保存的连接参数。应用只保存私钥文件路径。

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:ssh.listHosts` | `{}` | `{ hosts, activeHost, runtime }` |
| `ipc:ssh.saveHost` | `{ host, label?, hostName?, user?, port?, identityFile?, remotePath? }` | `{ ok, hosts }` |
| `ipc:ssh.removeHost` | `{ host }` | `{ ok, hosts }` |
| `ipc:ssh.probeHost` | `{ host, refresh? }` | `{ result }`，包含远端 Node、SDK 和 Git 状态 |
| `ipc:ssh.listRemoteDir` | `{ host, path? }` | `{ ok, cwd, parent, dirs, error? }` |
| `ipc:ssh.connect` | `{ enabled: true, host, remotePath? }` 或 `{ enabled: false }` | `{ ok, enabled?, activeHost?, runtime?, workspacePath?, remotePath?, hosts, error? }` |

SSH 工作区在桌面端用 `\\\\wsl.localhost\\ssh@<host>\\...` 表示。文件列表、读取、搜索、新建和重命名由当前 SSH 主机的预览进程处理，路径必须属于该运行环境。

## 内置浏览器（`ipc:browser.*`，实验）

Main 在第一次 `tabs.open` 时才创建 `BrowserHost`；没有打开过标签时，其余 channel 都是空操作。类型见 `packages/shared/browser-types.ts`。

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:browser.tabs.list` | `{}` | `{ tabs: BrowserTabInfo[]; activeTabId: string \| null }` |
| `ipc:browser.tabs.open` | `{ url?: string; profileId?: string }` | `{ tab: BrowserTabInfo }` |
| `ipc:browser.tabs.close` / `ipc:browser.tabs.focus` | `{ tabId }` | `{ ok: true }` |
| `ipc:browser.navigate` | `{ tabId; url }` 或 `{ tabId; history: 'back' \| 'forward' \| 'reload' \| 'stop' }` | `{ ok: true }`；非 http(s) 地址会被拒绝 |
| `ipc:browser.viewBounds` | `BrowserViewBounds`（占位元素的 client rect + `visible`） | `{ ok: true }` |
| `ipc:browser.capture` | `{ tabId }` | `{ dataUrl: string \| null }`（被弹层遮挡时用作占位图） |
| `ipc:browser.find` | `{ tabId, text, forward?, findNext? }` | `{ ok }`；结果以 `find-result` 事件返回（`findNext=true` 表示在当前查找中移动） |
| `ipc:browser.find.stop` | `{ tabId }` | `{ ok }` |
| `ipc:browser.downloads.list` | — | `{ downloads: BrowserDownloadInfo[] }` |
| `ipc:browser.downloads.cancel` | `{ id }` | `{ ok }`（aria2 下载会删除未完成文件和 .aria2 控制文件） |
| `ipc:browser.downloads.reveal` | `{ id }` | `{ ok }` |
| `ipc:browser.downloads.clear` | — | `{ downloads }`（清除已结束的条目） |
| `ipc:browser.downloader.status` | `{ aria2Path? }` | `{ path: string \| null, version: string \| null }` |
| `ipc:browser.inspectPoint` | `{ tabId; x; y; deep?: boolean }` | `{ element: ElementDescriptor \| null }`；在隔离 world 中执行，`deep` 且为开发地址时额外在主 world 读取框架源码位置 |
| `ipc:browser.pageContext` | `{ tabId; saveText?: boolean }` | `PageContextResult`（不含 `text`）+ `path`（`saveText` 时正文写成 `.md` 临时文件） |
| `ipc:browser.logs` | `{ tabId; max?: number }` | `{ entries: BrowserLogEntry[] }`（console 错误/警告、失败请求或状态码 ≥ 400 的请求） |
| `ipc:browser.scroll` | `{ tabId; x; y; deltaY }` | `{ ok: true }`（真实滚轮输入） |
| `ipc:browser.hideAll` / `ipc:browser.shutdown` | `{}` | `{ ok: true }` |
| `ipc:browser.profile.clear` | `{ profileId?: string }` | `{ ok: true }` |

Main → Renderer 的事件走 `ipc:browser-event`（`BrowserEvent`：`tab-updated` / `tab-closed` / `tab-focused` / `download` / `shortcut`）。

Renderer 内部事件 `pi-desktop:composer-attach-files` 的 `detail` 为 `{ files?: {path,name,kind}[]; text?: string }`：`text` 插在附件之前，可以只带 `text`。浏览器的截图、页面正文、批注、日志都通过这个事件放进输入框，**不会自动发送**。

## Google AI Ultra 方案（`ipc:googleAiPlan.*`，预览）

扩展代码来自上游 PR 的 head 提交（通常在作者的 fork 上），安装后以 pi 扩展的全部权限运行，所以安装必须经用户按提交确认。

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:googleAiPlan.status` | `{}` | `GoogleAiPlanStatus` |
| `ipc:googleAiPlan.previewSync` | `{}` | `GoogleAiPlanSyncPreviewResponse`：`upstream` 给出将要下载的仓库和完整提交号；拿不到确切提交号（GitHub API 不可达）时 `sha` 为 `null`。只查询，不下载 |
| `ipc:googleAiPlan.syncExtension` | `{ sha }`（用户在预览中确认的提交） | `GoogleAiPlanActionResponse`；PR head 已不是该提交时返回 `UPSTREAM_CHANGED`，拿不到确切提交号时返回 `UPSTREAM_SHA_UNAVAILABLE`，都不安装 |
| `ipc:googleAiPlan.removeExtension` | `{}` | `GoogleAiPlanActionResponse` |
| `ipc:googleAiPlan.loginStart` | `{}` | `GoogleAiPlanActionResponse`；未安装扩展时返回 `EXTENSION_NOT_INSTALLED`，从不自行下载 |
| `ipc:googleAiPlan.loginSubmitUrl` | `{ callbackUrl }` | `GoogleAiPlanActionResponse` |
| `ipc:googleAiPlan.loginCancel` / `ipc:googleAiPlan.logout` | `{}` | `GoogleAiPlanActionResponse` |

## 终端 pi 命令（`ipc:session.*` / `ipc:pi.*` / `ipc:auth.*`）

桌面端对应终端 pi 的 `!`、`!!`、`/export`、`/import`、`/share`、`/session`、`/copy`、`/reload`、`/changelog`、`/login`、`/logout`。会话类 channel 先经 `authorizeTrustedSessionFile` 校验，再交给持有该会话的 Worker 执行。

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:session.bash` | `{ sessionFile, workspaceId?, command, excludeFromContext? }` | `{ ok, output, exitCode, cancelled, truncated, fullOutputPath, error? }`；`!!` 传 `excludeFromContext: true`，最长运行 6 小时，用户可停止 |
| `ipc:session.abortBash` | `{ sessionFile, workspaceId? }` | `{ ok }` |
| `ipc:session.exportFile` | `{ sessionFile, workspaceId?, format: 'html' \| 'jsonl' }` | `{ ok, path?, cancelled?, error? }`；保存位置由 Main 的保存对话框决定 |
| `ipc:session.info` | `{ sessionFile, workspaceId? }` | `{ ok, info }`（`getSessionStats()` 加名称、目录、模型） |
| `ipc:session.lastAssistantText` | `{ sessionFile, workspaceId? }` | `{ ok, text }` |
| `ipc:session.importFile` | `{ sessionFile, workspaceId? }` | `{ ok, sessionFile?, cancelled?, error? }`；文件由 Main 的打开对话框选择，复制进当前项目的会话目录 |
| `ipc:session.share` | `{ sessionFile, workspaceId? }` | `{ ok, url, gistUrl?, via, error? }`；按 `sessionShareDestination` 走 Radius 或私密 gist |
| `ipc:pi.reload` | `{}` | `{ ok, error? }`（有会话在运行时返回 `SESSION_BUSY`） |
| `ipc:pi.changelog` | `{}` | `{ ok, version, markdown }`（当前 SDK 最近 6 个版本） |
| `ipc:auth.providers` | `{}` | `{ ok, providers: { id, name, apiKey, oauth, configured, source }[] }` |
| `ipc:auth.login` | `{ providerId, type: 'api_key' \| 'oauth' }` | `{ ok, loginId }` |
| `ipc:auth.next` | `{ loginId }` | `{ ok, step }`；长轮询，`step` 为 `prompt` / `event` / `done` / `idle` |
| `ipc:auth.respond` | `{ loginId, promptId, value: string \| null }` | `{ ok }`；`null` 表示取消 |
| `ipc:auth.cancel` | `{ loginId }` | `{ ok }` |
| `ipc:auth.logout` | `{ providerId }` | `{ ok, error? }` |

登录在 Main 中用当前 SDK 的 `ModelRuntime` 读写 agent 目录的 `auth.json`，成功后通知 Worker 重新加载模型。WSL 模式返回 `WSL_UNSUPPORTED`。登录链接只在用户点击“在浏览器中打开”时才打开。

## pi 包管理（`ipc:packages.*` / `ipc:models.refreshCatalog`）

对应终端的 `pi list`、`pi install`、`pi remove`、`pi update`、`pi update --models`。实际工作由预览进程（原生或 WSL）里的 SDK `DefaultPackageManager` 完成，git / npm 输出被收集起来，不会弹出提示。安装、卸载、更新和推荐列表安装共用一个串行队列。

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:packages.list` | `{ workspaceId? }` | `{ ok, project, projectTrusted, packages: { source, scope: 'user' \| 'project', filtered, installedPath }[] }` |
| `ipc:packages.install` | `{ source, scope: 'global' \| 'project', workspaceId? }` | `{ ok, log?, error? }`；最长 15 分钟 |
| `ipc:packages.remove` | `{ source, scope: 'global' \| 'project', workspaceId? }` | `{ ok, error? }`；找不到时返回 `PACKAGE_NOT_FOUND` |
| `ipc:packages.update` | `{ source?, workspaceId? }` | `{ ok, updated: string[], log?, error? }`；不传 `source` 表示全部更新 |
| `ipc:packages.checkUpdates` | `{ workspaceId? }` | `{ ok, updates: { source, displayName, type, scope }[] }` |
| `ipc:packages.search` | `{ query }` | `{ ok, packages: { name, version, description, weeklyDownloads, homepage, publisher, updated }[], error? }`；Main 用 `net.fetch` 查 npm 上带 `pi-package` 关键词的包（官方包库 pi.dev/packages 也是这么收录的），只发出搜索词，15 秒超时 |
| `ipc:models.refreshCatalog` | `{ workspaceId? }` | `{ ok, warnings: string[], error? }`；成功后通知 Worker 重新加载模型 |

- `source` 不能以 `-` 开头，也不能含换行，避免被当成命令行选项。
- 选“仅当前项目”安装或卸载，等同于终端的 `pi install -l --approve`，是用户在界面上的明确操作。
- 列表、更新和检查更新只信任已保存的项目信任记录，和 `pi update` 一致。
- 装、删、更新后，Main 会清掉扩展探测缓存，并让运行中的会话重新加载资源。

## 删除扩展与 Skill（`ipc:extensions.delete` / `ipc:skills.delete`）

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:extensions.delete` | `{ extensionId, workspaceId? }` | `{ ok, error? }`；只接受 `global:<名称>` / `project:<名称>`，不合规时返回 `EXTENSION_DELETE_NOT_ALLOWED` |
| `ipc:skills.delete` | `{ key }` | `{ ok, name?, error? }`；只删用户或项目里的顶层 Skill，包里带的返回 `SKILL_READ_ONLY` |

- 路径由 Main / Worker 按扩展目录或 Skill 目录重新算出，不接受界面传来的路径；扩展只会是 `~/.pi/agent/extensions` 或项目 `.pi/extensions` 的直接子项。
- 文件用 `shell.trashItem` 移到回收站，可以还原。Skill 文件夹若是 git 仓库或 Skill 根目录本身，返回 `SKILL_DELETE_UNSAFE`，不删。
- 包里的扩展跟着包一起卸载（`ipc:packages.remove`）。删除后 Main 让运行中的会话重新加载资源。

## GitHub 登录状态（`ipc:github.accountStatus`）

| Channel | Request | Response |
|---------|---------|----------|
| `ipc:github.accountStatus` | 无 | `{ ok, gh: { installed, version?, accounts: { host, login, active, ok, tokenSource?, scopes, gitProtocol? }[], error? }, git: { installed, userName?, userEmail?, credentialHelper? } }` |

- Main 只读运行 `gh --version`、`gh auth status --json hosts`（旧版 gh 退回解析 `gh auth status` 文本）和 `git config --get user.name / user.email / credential.helper`，不读也不返回令牌。
- 反映的是本机（Windows 主机）上的 git / gh，也就是 Agent 执行 git、gh 命令时用的登录。
- 测试可用环境变量 `PI_DESKTOP_GITHUB_STATUS_FIXTURE`（JSON）代替真实检测。

## 回归

`scripts/tests/ipc-channel-sync.test.mjs` — allowlist ↔ `registerHandler` 双向一致。
