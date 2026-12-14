# Changelog

面向仓库的完整版本记录。发版时由 `scripts/generate-release-notes.mjs` 从对应章节生成 **GitHub Release 正文**（用户可读更新说明，应用内「发现新版本」弹窗展示）。发布与应用内更新流程见 [doc/RELEASE.md](doc/RELEASE.md)。

## [Unreleased]

## [0.8.4] — 2026-12-15

[v0.8.3 → v0.8.4](https://github.com/justhil/pi-app/compare/v0.8.3...v0.8.4)：画布新增三维、电路与 CAD 审查视口及实时任务窗口投射，保留同一成果的各次交付版本并支持误删恢复，同时升级 Android 端文档阅读、图表与桌面小组件。

### 新增

- **三维、电路与 CAD 只读审查视口**：在画布直接打开或由 AI 投射 `.pi-review` 快照，可旋转、分解、隔离零件和两点测距查看 Blender 场景与多件 STL 装配体，或联查 KiCad、立创 EDA 原理图与 PCB（点击元件或网络在原理图、版图和对象表间同步高亮定位）。展开视口后可锁定观察帧手写批注，并将截图与所选对象一并引用回对话
- **任务窗口与 Blender 实时视口（Windows）**：在输入框工具菜单开启「自主投射任务窗口」后，AI 可将本轮任务新启动的唯一应用窗口或后台 Blender 建模与动画画面只读投射到画布；也可在画布菜单手动选择本机已打开的窗口观看。实时画面仅留在本机，不录音、不缓存历史帧，也不向模型发送画面像素
- **Android 桌面小组件与外部隐私开关**：手机桌面新增 pi Remote 小组件，提供进入收件箱与直达画布列表两个快捷入口，并优先展示当前待回答（含子任务提问）与运行中的任务；断线时标明上次同步状态。可在设置中隐藏桌面小组件与系统通知上的会话标题和项目名
- **Android 长文档选页、图表与差异阅读**：支持为本地长 PDF 按目录或关键词选页导入画布并离线撤销、重做；补齐雷达图、环形进度、漏斗图、散点图、跨多年份的甘特图、千行分页排序与冻结首列表格、带跳转分支的多选题，以及长文本单处增删对比和统一大图缩放查看器

### 使用变化

- **画布单标签多版本与并排对比**：同一成果连续交付现在归入同一标签并保留各次正式版本，不再覆盖此前的卡片排版、手写笔迹和聊天引用。可随时切换旧版，或在宽栏并排、窄栏切换对比任意两版；正在书写、回看旧版、展开对比或手动切到其他标签时，新结果只提示「有新版」而不会抢走当前画面
- **关闭只收起，删除可跨重启恢复**：点标签上的 `×`、鼠标中键或执行批量关闭现在仅将画布收起，关掉最后一个标签后仍可从「本会话画布」重开。明确删除的内容移入「最近删除」，重启后仍可连同各版本、笔迹与托管附件恢复；正式版本与最近删除均不按时间或数量自动清理，永久清理前会先预览涉及版本、共享附件与预计释放空间
- **画板与内嵌视口的手势边界**：未激活内嵌视口时滚轮缩放外层画板；点击或按 `Tab` 进入图纸、三维模型或表格后，滚轮与拖拽仅作用于该视口且滚到边界不穿透。中键拖动、`Ctrl` 加左拖或按住空格左拖始终平移整张画板；落第一笔批注即固定当前视角，`Esc` 每次只退一级（内部操作 → 展开视口 → 版本对比）
- **画布主动调用与默认上下文开销**：桌面端开启「AI 画布投射」主开关即可导出离线三维、电路与 CAD 快照并按视觉产出类型主动投射，无需每次再打开实时窗口捕捉子开关。精简了工具声明与默认摘要回执，日常展示只需一次提交，模型不再为计算摆放坐标而反复读板或请求截图
- **Android 跨端防冲突与防误发**：手机离线书写期间若电脑已交付新版，重连后会保留未同步修改并支持另存为独立画布副本；画布提问在发送前核对物理版本，失效目标自动退回队列和输入框继续编辑。跨端使用建议将 pi Desktop 与 pi Remote 同步更新到 0.8.4。代码审查与文件批注改为先插入输入框草稿，不再从审阅页直接发送

### 优化与修复

- **大文件流式加载与预览上限**：桌面端超过 2 MiB 的图片自动走 `pi-canvas-media://` 原生流式读取，不再经主进程转 Base64 传输；托管素材上限提升至 128 MiB、剪贴板图片至 64 MiB、HTML/SVG 文本卡片至 32 MiB、`.pi-review` 审查快照至 192 MiB（Blender 导出遇到超大贴图时自动在内存中降采样并压缩，不改动原 `.blend` 文件）。桌面超 16 MiB 的原图同步到手机时自动转码高清 WebP 预览，并将超限错误与文件损坏提示明确分开
- **书写性能、历史引用与移动端稳定性**：优化千笔手写画板与多版本目录的加载和落盘耗时；同名源文件重新导出或移走后，聊天中的历史引用仍可回到当时的审查版本。修复手机端关闭弹层后快速连点误触发送键、短横屏软键盘挤压待办编辑框、从设置添加小组件后点「画布」被旧面板遮挡、应用内切换语言后画布提示未即时刷新，以及 Android 9（API 28）设备检测外接手写笔时的兼容问题

---

### English

[v0.8.3 → v0.8.4](https://github.com/justhil/pi-app/compare/v0.8.3...v0.8.4): Review 3D, circuit and CAD snapshots or live task windows on the canvas, keep and compare every delivered version of a board, and catch up from Android with upgraded readers, charts and a home-screen widget.

#### New

- **Read-only 3D, circuit and CAD review viewports**: Open or let AI present `.pi-review` snapshots directly on a board. Orbit, explode, isolate parts and measure point-to-point distances across Blender scenes and multi-part STL assemblies, or cross-probe KiCad and EasyEDA Pro schematics and PCBs with synchronized highlighting across drawings and object tables. Expand a view to lock the frame for handwriting and quote the view with its selected object back into chat
- **Live task-window and Blender viewports (Windows)**: Enable **Autonomous task-window projection** in the composer tools menu to let AI project a unique window launched in the current turn or an offscreen Blender viewport onto the board, or pick an open local window manually from the canvas menu. Live frames stay local—never recorded, cached in history or sent to the model
- **Android home-screen widget and privacy toggle**: Added a pi Remote home-screen widget with direct shortcuts to the inbox and canvas list, surfacing the top two tasks that need input (including sub-agent questions) or are currently running, with offline cache status indicators. Turn on external name masking in settings to hide session and project titles on the home screen and in system notifications
- **Android PDF page selection, charts and diff readers**: Import selected page ranges from long local PDFs by table of contents or search with offline undo and redo. Added radar, radial progress, funnel and scatter charts, multi-year Gantt schedules, paginated thousand-row tables with a pinned first column, branching multi-select quizzes, single-edit diffs across large text files and a unified full-screen image viewer

#### What changed

- **Versioned boards and side-by-side comparison**: Repeated deliveries of the same artifact now stay under a single tab and retain every formal version instead of overwriting your card layout, ink or chat references. Revisit any earlier version or compare two versions side by side (or toggle in a narrow panel). New deliveries show an update cue without stealing focus while you are writing, comparing, reading an older version or viewing another tab
- **Closing hides tabs; deleted boards recover across restarts**: Clicking `×`, middle-clicking or batch-closing tabs now hides boards instead of discarding them—even after closing the last tab, reopen them from **Session canvases**. Deleted items move to **Recently deleted** and remain recoverable with their versions, ink and managed assets across restarts. Versions and deleted items never auto-expire; permanent cleanup previews affected versions, shared assets and reclaimable space first
- **Layered board and embedded-viewport gestures**: Scrolling over an inactive viewport zooms the outer board; click or press `Tab` to enter a drawing, 3D model or table so wheel and drag stay inside that viewport without scrolling through at the boundary. Middle-drag, `Ctrl` + drag and `Space` + drag always pan the board. The first annotation stroke locks the current frame, and `Esc` backs out one level at a time (inner action → expanded view → comparison)
- **Proactive canvas prompts and leaner default context**: Turning on **AI Canvas** on desktop now includes headless 3D, circuit and CAD snapshot export commands and clear visual-deliverable triggers without requiring the live window-capture sub-switch. Trimmed tool schemas and default summary receipts so routine deliveries finish in one call without extra board reads or layout screenshots
- **Android conflict recovery and draft-first reviews**: If the desktop advances to a new board version while you are writing offline on Android, reconnecting preserves your unsent edits so you can save them as a separate board copy, and canvas questions verify the physical board version before sending—returning stale targets to the queue and composer for editing. Update both pi Desktop and pi Remote to 0.8.4 for shared boards. Code review and file annotations now insert into the composer draft instead of sending immediately

#### Improvements & fixes

- **Streaming large images and raised preview budgets**: Desktop images over 2 MiB now stream directly over `pi-canvas-media://` instead of Base64 IPC transfers. Raised desktop limits to 128 MiB for managed assets, 64 MiB for clipboard images, 32 MiB for HTML/SVG text cards and 192 MiB for `.pi-review` snapshots (Blender exports automatically downscale oversized textures in memory without modifying source `.blend` files). Desktop images over 16 MiB automatically transcode to WebP previews when syncing to Android, and size-limit messages are now separated from corrupt-file errors
- **Ink performance, historic quotes and Android stability**: Faster loading and saving for thousand-stroke boards and multi-version catalogs; chat references still open the exact reviewed revision after same-path source files are re-exported or moved. Fixed rapid double-tap accidental sends after closing sheets on Android, landscape soft-keyboard clipping in the todo editor, stale settings sheets covering widget canvas launches, in-app language switches not refreshing canvas toasts immediately and external stylus detection on Android 9 (API 28)

## [0.8.3] — 2026-12-13

[v0.8.2 → v0.8.3](https://github.com/justhil/pi-app/compare/v0.8.2...v0.8.3)：空间画板支持手写和跨端同步，输入框新增提示词润色，对话中的引用可保留发送时的快照。

### 新增

- **画板手写与批注（#158、#163）**：用压感笔在画板或放大的卡片上书写。支持六种笔刷、荧光笔、渐隐激光笔、停笔规整图形、整笔擦和局部擦。套索可一起移动、缩放笔迹与卡片，也可圈选内容让 AI 在原板上批注
- **画板文件与独立窗口（#158）**：画板按会话自动保存，不在项目里生成文件。可另存为 `.canvas.json` 文件并重新打开，也可将画布移到副屏、置顶或召回主窗口
- **Android 画板与桌面同步**：在会话顶部点「画板」或输入 `/canvas`，拍照、插入图片或导入多页 PDF，圈题提问或请 AI 检查推导。用笔书写、单指平移、双指缩放，兼容设备可自定义笔身双击和侧键。断网时暂存修改，重连后补发。跨端使用请将 pi Desktop 和 pi Remote 都更新到 0.8.3
- **提示词润色（#158）**：在输入框按 `Alt+P`，选择精简、结构化、消歧或深入，预览草稿改动。可指定润色模型，选择是否参考最近对话和 Git 变更文件名。按 `Tab` 采纳或 `Esc` 放弃。采纳后保留 `@文件` 引用，不会自动发送，也可撤销
- **带来源的对话引用**：网页选区、批注截图、项目文件、画布选区和对话摘录都可作为引用插入输入框。发送前可更新文件引用，发送后重开会话仍可查看当时的快照，点「回到来源」再看原件。网页批注也可以直接放到画布上

### 使用变化

- **浏览器控制**：打开网页或引用网页内容不再自动让 AI 控制浏览器。需要 AI 操作时，在浏览器面板的「控制」菜单选择内置浏览器或 Chrome
- **右侧栏**：点 `+` 可直接搜索并打开项目文件，也可从最近打开的文件中选择。右键标签可将常用面板置顶到选择器。文件面板较窄时，文件树和正文改为切换显示
- **插件中心**：按「已安装」「可添加」「独立面板」筛选，在详情中查看扩展的显示位置和适配诊断。同名扩展的项目与全局开关互不影响。npm 搜索和 GitHub 账号各有独立入口，本地搜索词不再自动发往 npm
- **模型设置（#158、#162、#164）**：在「设置 → 模型」可直接登录供应商账号、管理密钥，登录后自动刷新状态。新增 Atlas Cloud 渠道预设。模型路由新增三种配置模板：按任务难度分流、首次编辑后换用轻量模型、请求失败时切换备用模型
- **窗口缩放（#160）**：从 90%、100%、110% 三档扩展到 70%–150% 九档。支持 `Ctrl/⌘` 配合 `+`、`-`、`0` 或滚轮调整，也可点击浮动缩放控件
- **运行与消息队列（#161、#163）**：运行面板显示当前工具、耗时与超时上限。转向消息会注明在等哪条命令；队列增加「拉回编辑」和「停止并编辑」按钮。修复并行调用时运行状态提前消失的问题
- **回答中的文件路径（#163）**：现在也能点开反引号内的文件名和正文中的 Windows 绝对路径。点击 `src/main.ts:42` 这样的路径可定位到指定行。右键可复制路径或在文件夹中显示；Office 文档、PDF、音视频和压缩包用系统默认应用打开

### 优化与修复

- **长会话**：切换时先显示最近内容，减少重复读盘。右侧刻度现在覆盖当前分支的全部提问，不再局限于已加载的消息。拖到早期提问时，松手再加载并定位。修复拖动后跳回上一条，以及新回复错排到已完成的工具调用之前的问题
- **公式与图片（#163）**：修复安装版中积分、分式和矩阵显示为红字或源码的问题，以及 Windows 临时目录使用别名时图片无法预览的问题。历史消息里的图片附件可以点击放大
- **侧栏与输入（#158、#163）**：长分支名优先截断，给项目名留出空间。修复快速折叠时列表跳动、搜索框按 `Tab` 丢焦点、隐藏侧栏仍可聚焦，以及回退会话后模型和思考等级显示错误。没有 `fd` 也能用 `@` 搜索文件
- **启动与 Git（#158、#159）**：按窗口和语言加载界面资源，限制 Git 快照读取未跟踪文件的数量和大小。WSL 模式下按所选发行版读取 GitHub 和 Git 账号信息，修复创建、移除工作树时的路径转换错误
- **适配器**：单份声明损坏不再阻断其他适配器加载。修复声明更新后仍用旧配置、问卷超时字段被误拒的问题。关闭媒体预览只影响桌面显示，保留文件操作，不改写插件共享设置
- **Android 连接**：应用切到后台后，空闲连接的保留时间从 30 秒延长到 3 分钟。弱网下自动调整图片质量和传输频率，大附件上传短暂中断后可续传，回到同一局域网时优先尝试直连

---

### English

[v0.8.2 → v0.8.3](https://github.com/justhil/pi-app/compare/v0.8.2...v0.8.3): Write on a shared board, polish a draft in the composer and revisit a snapshot of what you quoted in chat.

#### New

- **Handwriting and annotations (#158, #163)**: Write on a board or an expanded card with a pressure-sensitive pen. Choose from six brushes, a highlighter, a fading laser pointer, hold-to-snap shapes, and stroke or partial erasing. Lasso ink and cards to move or resize them together, or ask AI to annotate a selection on the same board
- **Board files and pop-out windows (#158)**: Boards autosave per session, outside your project. Open and save `.canvas.json` files, move a board to a second display, keep it on top or bring it back to the main window
- **Android boards and desktop sync**: Open a board from the chat header or with `/canvas`. Take a photo, insert an image or import a multi-page PDF, then circle a problem to ask a question or have AI check your work. Write with a pen, pan with a finger and pinch to zoom. Compatible pens support custom double-tap and side-button actions. Offline edits sync on reconnect. Update both pi Desktop and pi Remote to 0.8.3 to work on the same board
- **Prompt polish (#158)**: Press `Alt+P` to preview a rewrite in one of four styles: Concise, Structured, Clarify or Deep. Compare changes, pick a dedicated model and choose whether to include recent chat context and the names of files changed in Git. Press `Tab` to accept or `Esc` to discard. Accepting preserves `@file` references, supports undo and never sends the message
- **Source references in chat**: Insert web selections, annotated screenshots, project files, board selections or chat excerpts as references. Refresh a file reference before sending. Reopen the chat to see the snapshot you sent, or choose **Go to source** to see the original. You can also send web annotations straight to a board

#### What changed

- **Browser control**: Opening or quoting a page no longer enables AI browser control. To let AI interact with pages, select the built-in browser or Chrome from **Control** in the browser panel
- **Right sidebar**: Click `+` to search project files or reopen recent ones. Right-click a tab to pin its panel in the picker. In a narrow Files panel, switch between the file tree and the document instead of squeezing them side by side
- **Plugins**: Browse installed extensions, available integrations and standalone panels. Check where each appears and diagnose adapter issues. Project and global switches are independent. npm search and GitHub accounts have separate views, and local searches are no longer sent to npm automatically
- **Model settings (#158, #162, #164)**: Sign in or manage keys directly in **Settings → Models**. Status refreshes after sign-in. Added an Atlas Cloud provider preset and three routing templates: choose a model by task difficulty, switch to a lighter model after the first edit or fall back to another model on errors
- **Window zoom (#160)**: Expanded from three levels (90%, 100%, 110%) to nine (70%–150%). Use `Ctrl/⌘` with `+`, `-`, `0` or the mouse wheel, or use the floating controls
- **Run panel and queue (#161, #163)**: See the active tool, elapsed time and timeout. Steering messages show which command they are waiting for. New buttons bring queued messages back for editing with or without stopping the run. Fixed active tools disappearing during parallel calls
- **File paths in replies (#163)**: File detection now covers names in backticks, absolute Windows paths in prose and line numbers such as `src/main.ts:42`. Right-click to copy a path or reveal a file. Office documents, PDFs, media and archives open in the default app

#### Improvements & fixes

- **Long chats**: Switching sessions shows recent content first and avoids repeated history reads. The timeline now marks every prompt on the current branch, not just loaded messages. Older turns load when you release the scrubber. Fixed jumps back to the previous prompt and replies appearing before completed tools
- **Math and images (#163)**: Fixed integrals, fractions and matrices appearing in red or as raw source in packaged builds. Fixed image previews for aliased Windows temp directories. Click image attachments in chat history to enlarge them
- **Sidebar and input (#158, #163)**: Long branch names truncate before project names. Fixed jumps during rapid toggles, lost focus on `Tab` in search, hidden sidebars taking focus and incorrect model or thinking levels after rewinding. `@` file search works without `fd`
- **Startup and Git (#158, #159)**: Load UI resources by window and language. Git snapshots limit the number and total size of untracked files read. WSL uses the selected distribution for GitHub and Git account details and converts paths correctly when creating or removing worktrees
- **Adapters**: One broken definition no longer blocks other adapters. Fixed stale definitions and rejected questionnaire timeouts. Disabling media previews keeps file actions available and leaves shared plugin settings untouched
- **Android connectivity**: Idle connections stay open in the background for three minutes instead of 30 seconds. Image quality and transfer frequency adapt to weak links. Large uploads can resume after a brief interruption, and pi Remote tries a direct connection when back on the same LAN

## [0.8.2] — 2026-12-01

### 新增

- **内置 Pi SDK 升级至 `1.7.0` 与终端 CLI 命令对齐（#156）**：内置 `@earendil-works/pi-coding-agent` 升级至 `1.7.0`（自动加载内置 `llama.cpp` 扩展），并在桌面端完整打通终端 Pi 常用命令。输入框支持 `!cmd`（执行 Shell 命令并纳入上下文）与 `!!cmd`（执行但排除出上下文），时间线原生展示命令输出、退出码并支持随时中断；支持 `/export`（导出 HTML / JSONL）、`/import`（导入 JSONL 会话）、`/share`（分享至 Radius 或私有 GitHub Gist）、`/session`（会话统计详情）、`/copy`（复制上一条回复）、`/reload`、`/changelog`、`/login` / `/logout`（可视化引导 Provider API Key / OAuth / Device Code 登录）以及 `/name`、`/bug`
- **Pi 包管理、npm 搜索与插件中心（#152、#156）**：在设置页与新增的独立「插件中心（Plugins）」全屏页中接入 SDK 原生 `DefaultPackageManager`（原生与 WSL 均可用），支持全局/项目级 `pi install`、`pi remove`、`pi update`、`pi list`、检查更新与模型目录刷新，与终端 Pi 共享同一份 `settings.json` 与安装目录；支持直接检索 npm 上的 `pi-package` 生态包并标注已配置项；新增 11 个附带中/英/俄/日四语前置配置说明的推荐扩展（含 Atlassian、Figma、GitHub PR / Watch / App Auth、Gmail `@guquan-2002/pi-gmail`、Lark、Linear、Notion、Slack、Web Access 等，内置适配器增至 57 个）；插件页新增只读「本机账号」卡片，展示当前 `gh` 登录账号、`git` 提交作者与凭据助手（不读取或回传 Token）；支持对用户/项目级扩展与 Skill 二次确认移入系统回收站，在插件页点击左侧栏当前会话可直接切回对话
- **SSH 远程工作区与运行环境（#152）**：新增 SSH 远程运行时与远程工作区支持，可在「设置 → 连接 → SSH 远程」管理主机配置并在右侧栏与对话中直连远端项目环境
- **AI 画布 v2、空间多模态画板与零拷贝本地媒体流**：AI 画布升级支持离线 React / Tailwind 沙盒、实时 ADB 设备画面流、图表 2× 高清 PNG 导出与划选局部改写；新增可自由排版连线的**空间画板（Spatial Board）**与自定义 `pi-canvas-media://` 本地流式媒体协议，支持拖入或挂载本地音频、视频、图片零拷贝直接流式播放，并补齐四语本地化
- **交互式 Live UI 块与新图表引擎**：`pi-ui` 新增响应式 Live 面板、函数图像（`function-plot`）、图片画廊（`gallery`）、雷达图、漏斗图与环形进度图，引入流式渲染引擎与按需懒加载 KaTeX 样式
- **日语界面完整支持与土耳其语文档（#153、#154）**：新增日语（`ja`）全量桌面端界面、主进程托盘/提示与全部 57 个内置适配器翻译；新增土耳其语 README（`README.tr.md`）
- **设置页重构与侧栏升级（#152、#155）**：外观、运行时、人设注入（Purge）升级为分标签页（Tabs）布局并统一自定义数字步进器、复选框与主题化下拉框；「移动连接」与「SSH 远程」归并至「连接」分组；新增 Claude 风格侧栏导航、项目与会话拖拽排序、主页 Token 用量概览与输入框项目选择器；内置终端新增右键菜单并修复双粘贴问题
- **插件交互与适配器增强**：新增 `pi-decide` 与 `pi-plan-mode` 内置适配器，支持问卷弹窗回停靠为输入框上方内联卡片、实时倒计时与编辑器弹窗

### 优化与修复

- **视觉与排版打磨**：统一代码块与工具预览卡片在自定义壁纸下的毛玻璃层次与边缘渐隐；精简思考强度选择器，优化窄窗口与俄语长文案的自适应布局；Sonner 通知气泡同步跟随应用深浅色主题并在设置页补齐挂载；移除重复的下拉框样式规则并区分 Review 与 Worktrees 图标
- **浏览器、快捷键与跨平台加固**：修复内置浏览器在 UI 缩放（90% / 110%）下因双重缩放乘法导致的视口偏移与裁切；支持 `Esc` 关闭弹层并收起铺满态浏览器，切换标签时地址栏同步刷新；修复 `Pi SDK` 浅拷贝 `uiContext` 导致 `DesktopUIBridge` 丢失的问题；加固 SSH 路径参数、扩展删除工作区鉴权与 WSL 异步删除/路径双向转换；修复 Google AI Plan 已处于目标修订时仍重复提示更新的问题；校准 `timeline-scrubber` 滚动判定线并修复 Linux Xvfb E2E 与 Vitest 清理竞态（#157）
- **启动性能优化**：图标主题、内置终端与 KaTeX 样式改为按需懒加载，缩短冷启动耗时

### 重要变更

- **移除内置语音输入（`codex-asr`）（#155）**：移除内置语音录制与转写（`codex-asr`）及相关设置页以精简桌面端体积与依赖；启动时会自动清理旧版遗留配置项

---

### English

#### New

- **Bundled Pi SDK `1.7.0` & Terminal CLI Parity (#156)**: Upgraded bundled `@earendil-works/pi-coding-agent` to `1.7.0` (including the built-in `llama.cpp` extension) and brought terminal Pi commands into the desktop. The composer now supports `!cmd` (run shell command with context) and `!!cmd` (run excluded from context) with live output, exit codes, and cancellation in the timeline, plus `/export` (HTML / JSONL), `/import` (JSONL), `/share` (Radius or private GitHub Gist), `/session`, `/copy`, `/reload`, `/changelog`, `/login` / `/logout` (guided provider API key / OAuth / device-code flows), `/name`, and `/bug`
- **Pi Package Manager, npm Search & Plugins Hub (#152, #156)**: Integrated the SDK's native `DefaultPackageManager` (native and WSL) in Settings and the new full-page **Plugins** hub for user/project `pi install`, `pi remove`, `pi update`, `pi list`, update checks, and model catalog refresh—sharing one `settings.json` and install folder with terminal Pi. Added live npm search (`keywords:pi-package`), 11 new recommended extension adapters (57 built-in adapters total) with setup guidance in `zh`/`en`/`ru`/`ja` (Atlassian, Figma, GitHub PR / Watch / App Auth, Gmail `@guquan-2002/pi-gmail`, Lark, Linear, Notion, Slack, Web Access), a read-only **"Accounts on this computer"** card showing `gh` sign-in, `git` author, and credential helper without reading tokens, two-click Recycle Bin deletion for user/project extensions and skills, and sidebar navigation back from Plugins when clicking the active session
- **SSH Remote Runtimes & Workspaces (#152)**: Added SSH remote runtime and workspace support with host management under **Settings → Connections → SSH remote** and a dedicated right-panel workflow
- **AI Canvas v2, Spatial Multimodal Board & Zero-Copy Local Media**: Upgraded AI Canvas with offline React/Tailwind sandbox previews, live ADB device frame streaming, 2× high-res PNG chart export, and partial-selection rewrites. Added a freeform **Spatial Board** and a custom `pi-canvas-media://` zero-copy streaming protocol so local audio, video, and images can be dropped or mounted directly without copying source files, fully localized across all four UI languages
- **Reactive Live UI Blocks & New Charts**: Extended `pi-ui` with reactive live panels, function plots (`function-plot`), image galleries (`gallery`), radar/funnel/radial progress charts, a streaming render engine, and lazy-loaded KaTeX stylesheets
- **Japanese Localization & Turkish README (#153, #154)**: Added full Japanese (`ja`) localization across the renderer, main-process labels/tray, and all 57 built-in adapters, plus a Turkish translation of the README (`README.tr.md`)
- **Reorganized Settings & Sidebar Enhancements (#152, #155)**: Grouped Appearance, Runtime, and Agent Purge into tabbed layouts with unified themed selects, checkboxes, and number steppers; consolidated Mobile and SSH under **Connections**; added Claude-style sidebar navigation, drag-to-reorder projects and conversations, home token usage overview, composer project picker, and a terminal context menu with single-paste fix
- **Extension UI & Adapter Improvements**: Added `pi-decide` and `pi-plan-mode` built-in adapters, docking questionnaire modals back into the inline composer card, live countdowns, and editor dialogs

#### Improvements & Fixes

- **Visual & Layout Polish**: Unified frosted code block and tool preview surfaces over custom wallpapers; streamlined the thinking-level picker; improved narrow-window and Russian label wrapping; synced Sonner toasts with active light/dark themes and mounted toasts inside Settings; removed duplicate custom-select CSS rules and gave Review and Worktrees distinct icons
- **Browser, Keyboard & Cross-Platform Hardening**: Fixed built-in browser double-scaling under UI zoom (`90%` / `110%`) where `getBoundingClientRect()` compounded with `html { zoom }`; `Esc` now closes popovers and collapses the expanded browser view while the address bar stays synced across tab switches; preserved `DesktopUIBridge` across Pi SDK `uiContext` shallow clones; guarded SSH path arguments, extension-delete workspace authorization, and WSL async deletion & bidirectional path translation; stopped Google AI Plan from re-prompting updates when already on the selected revision; aligned the timeline scrubber reading line and fixed Linux Xvfb E2E & Vitest teardown races (#157)
- **Startup Performance**: Lazy-loaded icon themes, the built-in terminal, and KaTeX CSS on demand

#### Breaking / Removed

- **Voice Input Removed (#155)**: Removed the built-in `codex-asr` voice transcription pipeline and Voice settings panel to keep the desktop core lean; legacy voice config keys are automatically cleaned up on startup

## [0.8.1] — 2026-11-27

### 新增

- **Google AI Ultra 订阅抢先体验（上游 PR #12614）**：在「设置 → 模型」新增 **Google AI Ultra 订阅** 卡片，支持按需从上游 `earendil-works/pi#12614` 拉取非侵入式本地兼容扩展，无需等待或升级内置 Pi SDK 即可一键登录并使用 Gemini 4 系列模型（`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-4-carbon`、`gemini-3.5-flash-lite`）；采用系统代理感知的 PKCE + DPoP OAuth 授权流（提供手动粘贴回调 URL 兜底），并在后续升级到原生内置 `google-ai-plan` 的 Pi SDK 后自动检测并清理旧版抢先扩展，同时保留已有登录凭据
- **四栏工作台重构、AI 画布（AI Canvas）与外观引擎升级**：桌面端重构为无缝 L 型四栏工作台（48px 对齐顶栏、极简左侧活动栏、固定序侧栏与无损收藏置顶、按需打开且支持中键关闭的右侧多标签工作坞、Codex 风格新标签启动台）；新增 **AI 画布（Canvas）** 与 `canvas_*` 主机工具，支持沙盒 HTML、结构化 UI 块、图表、Markdown、委派树与设备画面流渲染（默认保持干净空白）；升级 4 标签页实时外观调校与工作台预览，新增极光/网格底衬、Codex Light / Nord / Catppuccin 主题及面板显隐与预设布局切换
- **会话分支树（Tree）全面重做（#150）**：用「轮次聚合微卡片 + 彩色缩进分支轨」取代旧版泳道图，直接展示每轮提问、回复摘要与工具步数；筛选时完整保留全部分叉锚点，支持按分支折叠、一键聚焦当前分支、实时关键词搜索与快速定位当前节点
- **侧栏长会话列表自动折叠（#151）**：项目会话较多时自动折叠并支持展开/收起切换与键盘导航，保持侧栏清爽紧凑

### 优化与修复

- **右键菜单与窄侧栏弹出层防裁切（#149）**：按 UI 缩放比例精确测量菜单尺寸，贴近窗口边缘自动向上或向左翻转，低视口高度自动启用内部滚动；窄右侧栏下拉菜单统一通过 Portal 挂载至 `document.body`，消除宽度裁切与遮挡
- **侧栏与右侧栏交互优化**：侧栏「已置顶」区块移至项目列表最上方；点击已展开的项目名支持直接折叠收起；侧栏展开项目会话列表统一使用悬浮滚动条；右侧栏关闭最后一个业务标签页后保留「新标签页」启动台不自动收起，仅在关闭新标签页本身时收起右侧栏

## [0.8.0] — 2026-11-23

### 新增

- **可拖拽上下组合右侧栏（Right Dock）与浏览器回归**：右侧栏升级为默认单栏、可自由拖拽拆分为上下双窗格的解耦工作坞，支持同栏 Tab 拖拽重排、拖入下半区热区自动分栏、上下互拖、一键分栏/对调/合并与面板快选菜单；内置浏览器回归右侧栏一等面板，自动分别记忆常规面板宽度与浏览器宽档宽度，保留一键铺满主对话区、0ms 拖拽静帧防撕裂、跨会话持久页签、起始页（本机 DevServer 探测 + 最近访问 + 书签速拨）、Omnibox 融合联想、持久化书签与下载记录、三轨登录态同步（含 Chrome 扩展 v1.3 绕过 Windows v20 加密），以及 Cursor Design Mode 级元素标注（`↑/↓` 切换父子节点、`Shift` 多选与图形涂鸦）
- **并行 Worktrees 看板、GitHub PR / Issue 面板与侧栏分支切换**：右侧栏新增 **Worktrees** 并行指挥台（仓库级串行锁防 `.git/config.lock` 冲突、支持指定基准分支与后台并发派发独立会话、直达运行中会话、打开终端/目录、一键清理闲置 Worktree）；新增 **GitHub** 面板（零依赖复用本地 `gh` 凭据，支持 PR / Issues 列表筛选与搜索、CI Checks 分组、最新 Review 与评论流、`git fetch origin pull/<N>/head` 真实检出 PR 代码到隔离 Worktree）；左侧栏项目名旁新增「幽灵分支胶囊」，无需切换工作区即可查看/搜索/新建/切换分支或一键跳转已检出的 Worktree
- **左侧栏高密度重做与会话收藏置顶**：支持对任意项目会话与临时对话一键「收藏置顶」，持久化完整元数据快照跨项目与冷重启不丢失，在侧栏顶部「已置顶」区集中展示且原列表去重；补齐非项目（临时/沙盒）对话与活跃会话抽屉的完整 9 项右键菜单；左栏升级为 30px 紧凑单行会话/项目行与融底无框搜索胶囊，无活跃会话时自动隐藏底部空抽屉
- **声明式插件状态栏协议（`statusBar`）与后台任务查看器**：扩展适配器新增声明式 `statusBar` 协议与内置终端任务查看器，支持外部扩展按契约向底部状态栏注入状态槽位并进一步解耦扩展运行时
- **交互式工作台定制与全域 CSS 插槽**：在「设置 → 外观」与实时外观调校抽屉中开放 Composer 底栏控件拖拽排序、显隐与显示形态、上下文条（Worktree / 分支）停靠位置与样式、对话中间步骤文字样式三档配置、用户消息气泡/左对齐提示卡切换，并挂载 25+ 处稳定 `[data-pi-slot]` 语义插槽与实时拾取高亮
- **模型渠道重构与 models.dev 目录自动补全**：接入 `models.dev` 上游模型目录自动补全与精简双层模型编辑器；重构「添加模型渠道」支持自定义渠道标识 ID 与在位重命名，新建渠道初始 0 默认模型，并自动检测与 Pi SDK 内置厂商同名 ID 的默认模型混入冲突
- **俄语界面完整支持（#144）**：新增俄语（`ru`）全量桌面端本地化与布局校验，完善中/英/俄三语人设、扩展与主进程文案
- **对话原地编辑、划选工具条与内联提问卡片**：支持在不回退对话树的情况下原地编辑历史消息与工具步回退；对话区新增划选「复制 / 引用」浮动工具条；`AskUserQuestion` 升级为悬浮在输入框上方的内联可折叠卡片，支持纯键盘导航与 FIFO 请求队列防覆盖
- **Pi Remote Android 重大更新（#147 / #148）**：新增本地持久化缓存、离线发件箱、无限制主机目录浏览与文件预览、用量统计抽屉、桌面小组件与人设切换控制；新增「显示中间消息」设备开关（感谢 @blurman-ai），支持在运行中与结束后按序完整查看智能体中间说明

### 优化与修复

- **冷启动回退根治**：消除冷启动拉起 Worker 时的双倍初始化与在途历史水合覆盖竞态，正确识别叶子节点 no-op 回退与前景通知绑定，无工具行确认弹窗取消时不再挂起卡死 Worker
- **阅读排版与视觉微动效**：正文阅读列宽收紧至 800px（基准字号 14.5px），修复 Markdown `h1–h4` 标题层级与 CJK 引号字形；24 行以内代码块默认展开且不锁纵滚；运行指示器升级为无灰底有机流动九宫格微点，完成通知卡收紧为紧凑透明圆角卡片
- **Chrome 扩展 v1.3 与 `browser_*` 工具体验**：重做自适应深浅色双语 Chrome 扩展 Popup（一键借出当前标签、立即释放调试黄条、归还全部），右侧栏新增 Chrome 标签借用快选器；时间线新增全部 `browser_*` 专属图标、自然语言摘要与分段/截图预览卡片，补齐点击/悬停 CDP 目标高亮框
- **人设注入（Purge）与用量性能**：新增 4 模式 CoT 思考引导、会话中途切换人设与 v2 预设模板；用量页引入持久化 v2 磁盘索引与分窗口异步扫描大幅提速；时间线向上分页加载引入元素锚定消除跳动
- **多处稳定性修复**：链接预览零依赖按页面字符集（UTF-8/16、GBK、Shift_JIS、Big5、EUC-KR）解码并正确解析 `<base href>`（#145）；保留超过 10 个项目、排除临时沙盒并修复符号链接移除匹配（#141、#143）；修复解包版 Pi SDK 入口识别（#140）；修复设置模型页清空渠道名称被旧磁盘值覆盖复活的问题

## [0.7.8] — 2026-11-16

### 新增

- **单会话人设注入（参考 [agent-purge](https://github.com/ZiChuanLan/agent-purge)）**：输入框工具栏新增「人设」开关，支持为当前新对话首轮独立启用人设注入并在发送后自动锁定，不修改全局配置；「设置 → 人设注入」提供换身份 / 追加 / 只留人设三种改写模式，内置 `agent-purge` 预设模板与自定义人设库管理
- **光学渲染引擎与实时外观调校**：内置悬浮层真边缘折射「液态光学（Liquid Glass）」、硬件高光微倒角（Bevel）、程序化底衬场（微光 / 点阵 / 网格 / 颗粒）以及 Windows 11 云母/亚克力、macOS Vibrancy 原生窗口材质；支持切换工作台构图（纸面 / 悬浮岛 / 锐利平铺）、消息版式（右侧气泡 / Amp 左标通栏 / 独立卡片）、对话阅读列宽与 15 套按需加载 Shiki 语法高亮；新增 **Amp**、**液态光学**、**Linear**、**Rosé Pine**、**Tokyo Night** 内置主题、本地主题包库（支持导入/导出 `.json`）、支持 `/* @settings */` 自动生成滑杆与色盘的 CSS Snippets，以及可在聊天界面侧边边调边看的「实时外观调校」悬浮面板
- **用量日志与本地原文排查**：用量页新增对标 AxonHub 的 TTFT（首字延迟，桌面端零新文件直接写入原会话 `.jsonl`）、流式/端到端吞吐（TPS）、缓存读写命中率及分项成本统计，并提供多维筛选、可排序分页请求日志（含页码直跳）与侧滑详情抽屉，直接基于本地 `.jsonl` 原地还原当次请求的完整上下文与回复原文
- **活跃会话抽屉与工作区能力**：侧栏底部新增可拉起的「活跃会话」抽屉（集中查看运行中、未读及近 1 小时会话）；支持项目自定义别名与 Git worktree 管理；内置浏览器支持按会话隔离标签页、多标签固定阅读及登录兼容；新增原生 `codemode` 工具预览、嵌套 `edit`/`write` 行数统计及自动重试状态提示；远程控制支持自选公网端点（FRP / 端口转发）配置

### 优化与修复

- **时间线交互与崩溃收口**：自动折叠中断、报错、用户插话及无正文纯工具轮次，新轮次启动时不再误将历史中断空节点显示为加载骨架；点击代码块即激活独立滚动，收紧失败/中止后的状态收敛
- **Review、Tree 与背景透光**：修复从「活跃会话」跨项目切入后无法查看 Review 的问题，补齐超 80 条消息长会话与未跟踪新目录的本对话改动统计；修复 Tree 面板报错状态粘滞与窄栏工具栏文字遮挡、徽标截断问题；修复开启自定义背景图时被程序化底衬遮挡及多层高不透明度叠加偏灰的问题，放宽面板不透明度至 15% 并支持设置页实时透光预览；修复 Pi 1.5+ SDK 路径识别、Windows 锁文件噪音、箭头图标方向及多处跨会话状态竞态

## [0.7.7] — 2026-10-25

### 修复

- **分屏会话**：Windows 上从侧栏 Ctrl+点击，在旁边打开另一个会话时，原窗格不再被一起替换，左右窗格保持各自的会话
- **回复截断**：长回复输出时切走再切回，不再只显示开头一部分；刷新历史时也会保留已经收到的完整内容（#130）
- **会话切换**：消息、运行状态、模型与思考强度、排队消息等按会话分别保存，减少切换时内容和状态串到其他会话的问题；删除会话或草稿转为正式会话后，也会清理旧状态（#129）
- **Windows MCP**：启动命令不存在时明确提示缺失的命令，不再只显示连接关闭；修复可执行文件扩展名大小写导致的命令识别问题
- **依赖安全**：更新 DOMPurify，修复已知安全问题（#131）

### 优化

- **代码高亮加载**：语法和主题资源拆分为按需加载，不再全部打进同一个高亮资源包

## [0.7.6] — 2026-10-19

### 优化

- **上下文用量**：输入框、运行面板和 Context 面板统一使用 pi SDK 返回的 token 用量与模型容量，不再按字符数估算已加载会话的占用；切换模型后会刷新容量，压缩后用量暂未确定时不再显示旧数字

### 修复

- **Windows SDK 升级**：设置里选择版本后点「升级并切换」没有反应、独立 SDK 始终安装不上；现在能正确启动系统 npm，安装失败后也可以重试（#125）
- **会话切换与新对话**：切换会话后仍显示上一个会话的运行状态、发送被阻塞；创建新对话或运行中刷新历史时串入其他会话的内容；回到已回退的会话后丢失当前分支
- **完成通知**：点击通知回到当前会话时，正在输出的回复不再停住；只读子会话点击「继续」也能正常退出预览状态
- **排队消息**：已经处理的消息，切走再回来后不再重新显示为排队
- **思考强度**：在新会话中调整强度不再误改后台运行中的会话；手动选择的强度不再被延迟返回的默认值覆盖
- **斜杠命令**：恢复输入框的命令菜单，`/compact` 会真正压缩当前会话，而不是只显示完成提示
- **活动标题**：Worker 退出后，活动列表里的会话标题仍能正确恢复
- **WSL Git**：打开 WSL 会话后能正确识别项目仓库，分支选择器正常列出分支
- **网页粘贴**：从 GitHub 等网页复制日志到输入框时，不再插入多余空行

## [0.7.5] — 2026-10-12

### 新增

- **链接右键菜单与悬停预览**：回复里的网页链接可以右键在外部浏览器打开或复制地址，鼠标停留片刻会弹出卡片，显示域名、网页标题、摘要和分享图；文件链接右键可以打开文件、在文件夹中显示或复制路径，悬停卡片显示文件名和完整路径。工作区内的文件在 Files 面板里预览并定位到引用的行，工作区外的文件用系统默认程序打开；Windows、WSL 路径以及带中文、空格的文件名都能识别

### 修复

- 冷启动后点开输入框的模型选择器，经常显示「无可用模型」：启动初期模型列表还没准备好时拿到的空结果不再被当成最终结果，会自动重试几次；等待期间显示「正在加载模型…」
- 新对话发送第一条消息时卡住不动（项目有未提交改动并开启 Dirty Repo Guard 时会多弹一次确认）；发送失败或取消后，已清空的输入和附件现在会恢复到输入框
- 从别的项目点进另一个项目的「新会话」，之前写好的草稿不显示，要再进一次才出现
- 新对话里删光文字后继续按退格，空行越删越多，后面输入的内容落到提示文字下方

## [0.7.4] — 2026-10-08

### 新增

- **我的 Chrome**：Agent 可以直接操作你自己的 Chrome，用上你已有的登录状态和扩展。在「设置 → 浏览器」里加载 pi 扩展、粘贴配对码即可；Agent 的标签页开在单独的 pi 窗口里，不打扰你正在用的窗口，借用你已打开的标签页需要你确认，用完交还给你。遇到 Cloudflare 这类人机验证的网站，用自己的 Chrome 更容易通过。输入框工具菜单里可以三选一：关闭 / 内置浏览器 / 我的 Chrome；右侧浏览器面板会标明当前用的是哪个
- **Agent 请你帮忙**：遇到验证码、登录或需要你拍板的操作（付款、发帖、删除等），Agent 会在浏览器面板上方（用自己的 Chrome 时显示在输入框上方，并弹出 Chrome 通知）请你处理，你点「完成」或「允许 / 拒绝」后它接着做
- **站点笔记**：Agent 在某个网站上摸索出的经验（比如某个按钮要先悬停才出现）会记下来，下次访问同一网站时自动带上；可在「设置 → 浏览器」查看和删除
- **浏览器新能力**：能操作跨域 iframe 里的元素、看到一闪而过的提示消息、识别并应答页面弹窗（alert / confirm）；悬停才出现的菜单可以自动探测；整页截图、按截图坐标点击、下载文件、保存 PDF、模拟手机尺寸；查看网络请求和控制台；一次调用连续执行多步操作

### 优化

- **浏览器更省 token**：长列表自动折叠成「… 还有 N 项」，操作后只返回页面变化的部分，文章可按纯文本读取。实测 Hacker News 首页的页面内容缩到原来的约 1/7，Wikipedia 长条目缩到约 1/3（纯文本模式约 1/4）；每次请求附带的浏览器工具说明从约 1600 token 降到约 1300。长会话里较早的页面状态不再反复发给模型（会话记录仍完整保留），超大页面可以整页存成文件再按需读取
- **工具调用折叠**：折叠后的工具组只占一行，失败的调用以数量显示在这一行上，不再在下面列出好几行
- **扩展适配器**：按常用扩展的当前版本重写：pi-goal-x 新增适配（目标的任务列表显示在输入框上方，设置页可改自主续跑、任务、审核模型等）；pi-cache-optimizer 的开关改为写入扩展真正读取的配置文件（之前只存在桌面本地、不生效）；pi-search 搜索模式改为当前的 auto / coding_docs 等，新增 API 协议、思考等级和 Context7 缓存时长；pi-image-gen 去掉已移除的审图开关；magic-context 覆盖全部 ctx_* 工具和命令；pi-subagents 可设置默认后台运行、子代理上下文和 worktree；/context 直接打开桌面 Context 面板；带参数的扩展命令（如 `/image-gen generate …`、`/cache-optimizer status`）不再被设置页拦截
- **MCP 工具调用**：时间线里显示为「服务器/工具 · 参数摘要」并带插头图标，不再是 `mcp__服务器__工具` 原名；展开可看调用参数和结果（JSON 自动格式化），输出过长被截断时给出完整输出文件并可直接打开；恢复旧会话、服务器未连接时也按同样方式显示

### 修复

- 新对话时打开底部终端，输入框会被顶到标题上面：现在输入框按聊天区居中
- 长回复进行中切换会话，回来后自己发的消息不见了；向上加载历史时正在输出的消息丢失；切换会话后残留上一个会话的历史
- 从托盘图标或系统通知无法恢复已最小化 / 隐藏的主窗口
- 回复里指向本地 Markdown 文件的链接现在在工作区预览中打开；引用来源可以点开，并高亮对应的行
- 「活动」里跨项目的会话标题显示不对、点了跳不过去

### 注意

- 「我的 Chrome」需要在 Chrome 里手动加载 pi 扩展（设置页有「打开扩展文件夹」按钮），开启后 Chrome 顶部会显示「正在调试此浏览器」，这是正常的

## [0.7.3] — 2026-10-07

### 新增

- **内置终端**：按 Ctrl+`（或点状态栏右下角的终端图标）从聊天区下方拉出终端，可拖动调整高度；支持多标签，每个标签最多左右并排 4 栏，分隔线可拖动调宽，分栏时可用每栏的 ✕ 或 Ctrl+Shift+W（macOS 为 ⌘W）单独关闭一栏；收起后进程和输出都还在，已退出的终端按 Enter 原地重启。默认使用 pi 执行命令时用的同一个外壳（Windows 上为 Git Bash），PATH 里带上 pi 自带的工具；也可以从「+」菜单选择 PowerShell 7、Windows PowerShell、命令提示符、各个 WSL 发行版，或 zsh、fish 等。GPU 渲染、配色跟随主题，中文和 emoji 对齐；Ctrl+Shift+C / V 复制粘贴，有选区时 Ctrl+C 也是复制，Ctrl+Shift+F 查找，链接可点击；粘贴图片会存成文件并输入路径；选中的输出可以一键放进输入框。还有终端在运行时关闭窗口会先确认
- **用量页**：「设置 → 用量」统计本机所有 pi 会话的 token 与费用（终端 pi 的会话和自定义 `sessionDir` 也算在内，复制进分叉会话的回复只计一次），可选今天、7 天、30 天、90 天、一年或全部：总费用、token、请求数、缓存命中率、日均与单次平均、有使用的天数、费用最高的一天；按天的输入 / 缓存 / 输出堆叠柱状图（悬停可看每一层的占比，图例可开关），日历热力图和按星期 × 小时的热力图，以及按模型、按项目、费用最高的会话排行，点击会话可直接打开。费用按模型条目里设置的价格计算
- **手机在外网也能连**：电脑和手机加入同一个 Tailscale、ZeroTier 或 WireGuard 网络后，离开家里或办公室的局域网也能连接。二维码会带上组网地址（包括 macOS 上的 Tailscale）和 Tailscale 的 `*.ts.net` 域名；手机的主机列表可以手动添加地址；「设置 → 手机连接」会标注每个地址是局域网还是组网
- **手机查看改动**：会话面板的「改动」查看整个工作区相对上次提交的改动，点回复下方的文件可查看本轮对它的改动；diff 带行号和增删底色。长按某一行开始选择，点其他行扩大范围后写批注，可以写多条，最后一起放进输入框，不会自动发送
- **手机端分支与分叉**：会话面板的「分支」列出回退或改写后留下的各个分支（最后的提问和回复、轮数、从哪里分出），点一下就能切换；长按自己的消息选择「从这里分叉」，会在新会话里接着这条之前的内容继续
- **手机会话费用**：会话面板显示本会话的累计费用和请求数
- **分支切换**：状态栏左侧显示当前项目的分支、未提交改动和领先 / 落后数；点开可以搜索本地和远端分支、切换或新建分支（命令面板里也有「切换分支…」）。改动能带过去时直接带到新分支；会被覆盖时可以先暂存，回到原分支时提示恢复。项目里有会话在运行时会先确认
- **主题重做**：外观设置改为预设卡片，新增内置 **Claude** 主题（浅色暖米白、深色暖炭灰，标题和回复用衬线体）。可单独设置侧栏、聊天区、你的消息、代码块、边框的颜色，标题 / 回复字体，聊天字号和行高，圆角和阴影；这些都是 CSS 变量，自定义 CSS 旁边列出了可用变量。主题字符串会带上这些新设置
- **背景图**：「设置 → 外观 → 背景图」可以在窗口后面放一张图片，浅色深色分开或共用。图片可调强度、模糊、亮度、饱和度和暗角，以及适配方式；面板可选磨砂、液态玻璃或通透三种材质，并调整不透明度和模糊。默认聊天区和右侧栏几乎不透明，打开「透出整个界面」后背景会透过所有面板；还可以单独调整聊天区和右侧栏的不透明度、材质和模糊。菜单、弹窗和代码块始终保持不透明
- **手机 App 语言**：默认英文、跟随系统语言，菜单里可以单独选「跟随系统 / English / 简体中文」；Android 13 及以上与系统的「应用语言」设置同步
- **手机首页下拉刷新**：在会话列表下拉即可重新同步会话状态，电脑上做过但没自动推送到手机的改动也会补上；未连接时下拉会立即重连

### 优化

- **手机 App 发布**：APK 改为在 CI 中构建并正式签名，安装包 `pi-remote-0.7.3-android-arm64.apk` 与桌面安装包一起附在本版 Release 中，并列入 SHA256SUMS
- **README**：重新整理，补充内置终端、分支、用量、主题与背景图、手机 App 的演示

### 修复

- **CI**：Windows 检出时，行尾差异不再导致构建产物检查失败；分栏的端到端测试与当前布局一致；Node 25 及以上版本可直接运行单元测试
- **依赖安全**：升级了一批有安全修复的依赖
- 手机会话面板刚配对后偶尔为空：现在会等连接就绪并自动重试
- 手机端展开待办列表时会把对话往上推：现在列表浮在对话上层，按返回键可收起
- 手机端模型名过长会把发送键挤出屏幕：输入框下方工具栏现在优先保留停止和发送键，窄屏时思考档位只显示图标，模型名过长时用省略号截断；首页主机名、会话页副标题、待办标题同样不会再挤掉旁边的按钮

### 注意

- **手机 App 需要卸载重装**：手机 App 从调试签名改为正式签名，从 0.7.1 升级时需要先卸载旧版再安装新版，然后重新扫码配对；以后的版本可以直接覆盖升级
- 手机 App 和桌面端请同时升级到 0.7.3，查看改动、分支与分叉、会话费用等新功能需要两端版本一致
- 在外网使用需要两端都装好并登录同一个组网工具；pi 不提供中继服务器，也不支持直接连公网地址

## [0.7.1] — 2026-10-06

### 新增

- **手机远程控制（pi Remote，Android）**：在「设置 → 手机连接」打开后，用手机 App 扫码配对，即可在同一局域网内查看和继续驱动电脑上的会话。连接全程端到端加密，不经过任何服务器；可给设备设为「可操作」或「只读」，随时解绑。安装包 `pi-remote-0.7.1-android-arm64.apk` 附在本版 Release 中
- **手机端会话**：会话列表可按状态或项目分组，最近的会话分为今天、昨天、本周、更早；临时对话单独归为一组。时间线与桌面一致：思维链可展开、工具调用和文件改动、Markdown 与代码高亮、公式（原生排版，与桌面支持的写法相同）、Mermaid、pi-ui 图表，右侧刻度可拖动跳转
- **手机端输入**：切换模型和思考等级（滑块），按会话开关工具与能力；可拍照、选图或选文件作为附件，也能从其他 App 分享内容进来；运行中发送即 steer，长按发送键排队 follow-up
- **`/` 命令与 `@` 文件**：`/` 按键打开命令面板（应用 · 提示词 · 扩展命令，Skills 单独折叠），行首输入 `/` 时自动联想，选中后只插入不发送；`@` 按键打开当前项目的文件浮窗，支持逐级浏览、搜索、多选，插入为 `@路径`
- **手机端中断与回退**：停止时排队中的消息自动放回输入框，也可以只撤回队列；长按消息可「回退到这条之前」，该轮及之后移出当前分支，原消息放回输入框，电脑端会同步刷新
- **会话面板**：在对话页向左滑出侧面板，显示运行状态、上下文占用（按系统 / 用户 / 助手 / 工具分段）、轮次、工具调用、文件改动、待办和排队
- **提问与通知**：扩展提问在手机上可直接作答（多题导航、单选自动下一题、稍后作答）；任务完成、失败或需要回答时发通知，点开直接进入该会话
- **其他**：深色 / 浅色 / 跟随系统主题；已配对设备换了网络地址也能自动重连，无需重新扫码

### 修复

- **新建对话**：新对话草稿正确显示保存的默认模型；新建后的第一条消息始终发到刚创建的会话
- **时间线**：手动刷新后丢弃已结束的实时缓存；重试成功的回复不再显示「未完成」提示

### 注意

- 手机 App 目前只提供 Android（arm64）版本，使用调试签名，安装时系统可能提示来源未知；需要电脑和手机在同一局域网，Windows 首次使用需在防火墙中允许 pi Desktop 访问专用网络
- 手机和电脑需同时升级到本版，旧版 App 与新版桌面端的协议不兼容
- 本版通过 Linux 自动化检查与 Android 模拟器验证；真机和 Windows / macOS 实机检查未完成

## [0.7.0] — 2026-10-04

### 新增

- **pi 1.0 内核**：内置 pi 升级到 1.0.2。桌面会话现在也能用上 pi 的 codemode、工具搜索和 MCP（之前 SDK 会话不会加载它们）
- **MCP 设置页**：添加、编辑、删除 MCP 服务器，支持从 Claude Desktop / Cursor / VS Code 的配置直接粘贴导入；可设置暴露方式（codemode / 按需加载 / 直接 / 隐藏）、全局或仅本项目启停；一键检查连接状态（工具数、错误原因），HTTP 服务器可在设置里完成 OAuth 登录和退出
- **模型编排**：在「设置 → 模型编排」用画布搭建虚拟模型 `router/<id>`：可选分类模型（如 TypeSafe Jev）把会话分到不同分支，每个分支指定模型和思考等级；另有默认分支、「首次编辑后切到更便宜的模型」、「失败时换模型重试」。画布上方用一句话说明当前路由逻辑，未选模型的节点会直接标出
- **会话分栏**：像 tmux 一样把多个会话放在一起看，最多 4 个：左右、上下、主窗格加侧栏、四宫格都可以。Ctrl+\ 向右拆、Ctrl+Shift+\ 向下拆，Ctrl+Alt+方向键在窗格间移动；拖分隔线会在 1/3、1/2、2/3 处吸附并显示比例；把会话拖到窗格边缘会预览新窗格的位置，拖窗格标题到另一个窗格中间可交换位置；较小的窗格显示状态卡片（运行状态、最后的问题和回复），太窄时自动切成标签
- **时间线刻度**：对话右侧的刻度标出你的每条消息，悬停预览、点击或拖动跳转，Alt+↑/↓ 逐条切换；当前位置按你正在读的消息高亮
- **按轮次折叠历史**：长对话默认只显示最近 10 轮（你的消息及其回复），向上滚动再加载；轮数可在「设置 → 外观」调整
- **内置浏览器（实验）**：在「设置 → 右侧面板」打开「浏览器」栏目后，可在右侧栏浏览网页：多标签、地址栏（网址或搜索）、地址建议与历史、后退 / 前进 / 刷新、页内查找（Ctrl/⌘+F）、缩放、固定视口尺寸，还能展开到聊天区；登录状态保存在独立的浏览器配置里，可一键清除。下载可用 aria2 多线程（可选），工具栏有下载列表
- **AI 操作浏览器**：在「工具」菜单开启「浏览器操控」后，AI 可以读取和操作内置浏览器。工具与 Playwright MCP 一致（共 21 个：点击、输入、填表、拖拽、上传、滚动、查找、截图、存 PDF 等）；页面快照沿用 Playwright 格式，每次操作只返回变化部分；所有点击和键盘都是真实输入。默认只常驻 6 个常用工具，其余由 AI 按需加载，省 token
- **把网页交给 AI / 网页批注**：浏览器工具栏可把截图、页面正文、选中文字、控制台和网络错误放进输入框；批注模式（Ctrl/⌘+Shift+A）下点选元素或框选区域写评论，完成后把带编号的截图和元素信息插入输入框，本地开发页面会附上组件名和源码位置
- **「工具」菜单**：按会话开关附加能力（pi-ui 可视化、浏览器操控），新会话默认全部关闭，菜单标出每项每次请求增加的 token；底部是「缓存保活」快捷开关（关闭 / 运行时 / 空闲也保活）
- **运行时设置**：新增「工具」区（默认启用哪些内置工具、codemode、工具搜索）、思考预算、按模型单独设置压缩预算
- **模型条目**：分组为基本、能力、价格（输入 / 输出 / 缓存读取 / 缓存写入，美元每百万 token）、提示词缓存（缓存寿命、是否接受对话中途的系统消息）和高级（采样参数及按思考等级覆盖、图片输入上限、OpenAI 兼容接口的兼容项）
- **输入框改版**：模型和思考等级改为向上展开的菜单，思考等级改成滑块，等级名在各语言下都用英文；todo 贴在输入框顶部；上下文用量改成发送按钮旁的小圆环
- **状态栏内存**：右下角显示应用当前占用的内存

### 优化

- **能力开关不再打断缓存**：开关能力时，对支持「对话中途系统消息」的模型只在对话后面追加一条更新，已缓存的提示词前缀保持不变
- **设置页**：页面底色与卡片分层更清楚，次要文字和边框加深一档，统一输入框和分段选择样式；删掉设置项下方的英文键名、终端专用选项和重复说明，文案更短
- **模型页**：内置供应商改为紧凑列表，已登录的排在前面；模型折叠时一行显示能力、上下文和价格
- **右侧栏**：默认收起，可在设置里选择收起时保留图标栏
- **侧栏**：项目标题旁的加号用来打开文件夹，原刷新按钮合并到右上角
- **其他**：标签栏支持滚轮横向滚动，中键关闭标签；批注模式滚动更顺滑；工具调用按规则折叠；会话树改为分段筛选；深色模式下各分段选择的选中状态更清楚

### 修复

- **token 估算**：能力增加的 token 数计入工具定义，与实际请求一致
- **时间线刻度**：从磁盘打开的旧会话也能正确跟随阅读位置；滚到底部时高亮最后一条
- **分栏**：窗格始终铺满中间区域
- **内置浏览器**：中键不再把剪贴板内容粘进地址栏；切换标签时地址栏草稿复位
- **界面**：几处提示文字因缺少颜色定义显示为纯黑的问题

### 注意

- MCP、codemode、工具搜索和模型编排需要 pi 0.99 及以上（内置版本为 1.0.2）；WSL 运行模式暂不支持 MCP 管理
- 「浏览器操控」需先在「设置 → 右侧面板」开启「浏览器」栏目
- 「开关不打断缓存」取决于模型是否支持对话中途的系统消息；内置目录里的 Anthropic、OpenAI、GitHub Copilot 等多数模型支持，自定义模型可在模型条目的「提示词缓存」里开启
- 本版通过 Linux 自动化检查与真实 Electron 验证；Windows / macOS 实机检查未完成

## [0.6.2] — 2026-10-02

### 新增

- **Mermaid 图表**：回复中的 `mermaid` 代码块渲染为流程图、时序图等图表，颜色跟随浅色 / 深色主题；生成过程中先显示源码，语法有误时显示源码和错误原因，也可随时切换查看源码
- **扩展提问对话框**：顶部题目导航显示作答状态并可直接跳题；单选后自动进入下一题，最后一题不会误触即提交；「其他」作为独立选项填写自定义答案；支持数字键选择、Enter 下一题或提交；「稍后作答」再继续时保留已填内容

### 修复

- **LaTeX 公式**：`\[ … \]` 与 `\( … \)` 写法的公式正常渲染，不再显示成方括号加公式源码
- **默认界面语言**：首次启动按系统语言选择，非中文环境默认英文；已有用户的语言设置保持不变
- **英文界面残留中文**：会话树、分叉对话框、行引用按钮、扩展对话框、MCP 与技能面板、工具卡片及内置适配器说明均已本地化
- **工具输出颜色码**：会话树与 Context 预览不再显示 ANSI 颜色控制字符
- **连续提问串状态**：扩展连续发起提问或输入请求时，新对话框不再带上一次的选择和输入
- **依赖安全**：更新 Electron、HTML 清理及网络请求等依赖的安全修复版本，Pi SDK 版本保持不变
- **字体依赖**：直接使用仓库内的字体和许可文件，移除多余字体包及其间接引入的 Next.js
- **发布检查**：正式发布前执行依赖安全审计，严重漏洞或审计失败时不创建 Release

### 优化

- **扩展对话框**：选择、确认、输入对话框支持键盘操作和自动聚焦，确认内容改为正文字号显示
- **README**：新增功能总览图、架构图和更多真实应用录屏，中英文同步

### 注意

- Mermaid 首次出现时按需加载，之后的图表即时显示
- 本版通过 Linux 自动化检查与真实 Electron 验证；Windows / macOS 实机检查未完成

## [0.6.0] — 2026-10-01

### 新增

- **结构化回复**：支持图表、表格、指标、卡片、代码差异、决策树、测验和甘特图，可直接在对话中查看和交互
- **按项目覆盖适配器**：内置、用户与项目适配器分层加载，支持不绑定插件的只读面板；项目切换时不会混入旧项目结果
- **模型思考等级**：按模型能力绑定思考等级，支持 `max`

### 修复

- **#100 返回设置后模型显示错误**：按当前会话读取实际模型，并保留该会话已确认的模型信息，不再误显示全局默认模型
- **#99 后台会话完成后显示旧内容**：切回已完成会话时刷新历史，正确合并实时内容，保持工具结果和最终回复顺序，无需手动刷新
- **#97 Intel Mac 下载错误安装包**：应用内更新按处理器架构选择安装包，Intel 与 Apple Silicon 不再混用
- **#94 删除会话后输入框偶发失去焦点**：删除确认改为应用内对话框，避免 Windows 原生确认弹窗导致后续键盘输入失效
- **#46 查看历史误触回退**：会话树单击只定位对应消息，双击或明确操作才回退，查看与修改分开
- **会话身份错位**：加载失败或被扩展取消时保留原会话；分叉、克隆等待期间切换会话，不会把结果分配给新选中的会话
- **会话删除与并发请求**：删除已绑定会话后清理旧身份；删除离线会话不启动 Agent；同一冷会话的并发请求只创建一个 Worker
- **文件范围检查**：拒绝跨盘、跨共享和经符号链接访问工作区外文件，保留合法预览、UTF-8 截断与图片大小限制
- **预览进程故障**：进程终止时结束其全部待处理请求；无响应 Worker 的停止请求使用短等待期限
- **Git 暂存与工作副本刷新**：差异块异步写入，同一索引的操作按顺序执行；监听工作副本真实元数据目录
- **WSL 模型隔离**：WSL 预览失败时不会回退到宿主模型与认证信息
- **干净检出的测试**：结构化回复测试样例随仓库提交，不再依赖本机未跟踪的文档

### 优化

- **启动与会话切换**：延后 SDK 预热，独立进程读取模型和历史；会话列表增量读取，流式事件合并发送
- **WSL 启动准备**：代码同步、SDK 探测和会话列表异步处理，共用文件按发行版顺序写入
- **大型目录**：目录先排序截断，再读取最多 2500 项元信息，减少主线程同步文件操作
- **设置与文档**：调整模型、运行时设置和 Review 界面，更新双语 README、真实截图与一键截图流程

### 注意

- Review 已移除生成提交信息的入口
- 从 0.5.8 或更早版本升级的 Intel Mac 用户，请手动下载 `x64` 安装包；旧版本的应用内下载选择逻辑仍可能误选 `arm64`
- 本版仍不开放远程客户端或手机配对；子 Agent 详细视图依赖对应插件适配器提供进度与会话信息
- 本轮后端收尾通过 Linux 自动化检查与真实 Electron 验证；Windows/WSL 实机检查未完成，不代表跨平台完全验收
- WSL 下 `pi-rewind` 的跨盘 Git 快照耗时未在本轮处理；停止仍可能等待已在进行的启动任务

## [0.5.8] — 2026-09-06

### 新增

- **工作台状态底栏与通知收件箱**：底部显示在跑会话、内存和更新；完成通知可回看，支持未读加粗与快捷聚焦最新通知
- **会话四态与子会话树**：侧栏用工作中 / 等你 / 已完成 / 空闲区分会话，并按 Pi 父子关系折叠显示子会话
- **工作副本分组**：已有 git 工作副本按仓库分组显示，便于从侧栏继续对应会话
- **Files 预览与行评打回**：大文件可先看前缀再按需加载；Git 中文路径正确解码；Review 行评可发给当前会话
- **设置搜索与快捷键**：设置页可搜索分类；完成通知支持独立快捷键

### 修复

- **设置页无法打开**：中英文设置文案缺逗号导致类型检查和前端启动失败
- **后台扩展问答清不掉**：后台会话超时或取消后，弹窗和等待状态会正确关闭，不再挡住前台
- **跨项目继续会话错位**：从侧栏右键继续其他项目的会话时，会同时切到该项目，Files 与 Git 不再留在旧项目
- **文件夹内搜索整树为空**：在文件夹中搜索不再把祖先目录滤掉
- **新建文件点了没反应**：Electron 不支持系统 prompt，已改为应用内对话框，并阻止经符号链接写出工作区
- **新会话 Review 发到旧对话**：点了新会话后再发送行评，会先创建真实会话，而不是打到前台旧 Worker
- **已完成会话点开仍加粗**：打开会话后清除未读完成标记
- **设置高级项打不开**：会话进程高级设置的展开按钮不再被空分区样式藏掉
- **大文件与 HTML 预览**：超限文本返回前缀而不是直接拒绝；完整 HTML 才允许脚本，且不同源隔离

### 优化

- **侧栏项目身份**：Git 工作副本与最近项目按真实目录过滤，避免把已删除或可清理的检出算进当前仓库
- **语音按住说话**：按住录音时不会叠两个麦克风流

### 注意

- 手机配对入口仍未开放，本版不包含遥控客户端
- 工作副本只识别本机已有 git 检出，不会自动创建隔离目录

## [0.5.7] — 2026-08-12

### 新增

- **WSL 原生运行时**：支持在指定 WSL 发行版内启动 Pi Worker、读取会话与资源并执行 Git / Preview；设置页可探测、切换和诊断发行版，Host / WSL 切换时会安全停止旧运行时
- **子 Agent 运行可视化**：Composer、Timeline 与侧栏展示子 Agent 的运行进度、预览与结果，支持从父会话只读定位子会话，同时保持后台会话继续运行
- **侧栏项目固定顺序**：可选择固定项目排列；默认仍保留最近使用顺序

### 修复

- **#48 冷启动与首次点击卡顿**：会话列表、历史消息和会话树解析移至独立 Preview utility process，Review Git 快照改为异步；大历史会话与大仓库加载不再阻塞 Electron Main
- **#51 `/skill` 正文污染消息**：模型仍接收完整 Skill 上下文，但 Timeline、历史、排队与输入恢复只显示原始 `/skill:name` 命令；Skill 读取改为“载入 Skill 上下文”语义，不再伪装成普通文件工具
- **#82 内层滚轮被外层抢走**：代码块、Markdown 代码、思考内容及 Context 展开消息拥有独立滚动边界，鼠标滚轮不再带动外层 Timeline / 面板
- **#41 更新检查与系统代理**：手动检查明确区分“有更新 / 已是最新 / 检查失败”，更新包下载统一使用 Electron 网络栈，遵循系统代理与 PAC
- **#40 模型设置与当前 Pi SDK 不一致**：默认模型和 Composer 只显示用户配置或已登录可用模型；用户供应商与 Pi SDK 只读目录分层展示，避免混淆
- **无 Worker 时设置无法保存**：冷启动后未打开会话也可保存 Pi 默认模型和全局设置；Host、global / user SDK 与 WSL 均使用 SDK `SettingsManager` 的合并和锁语义
- **系统提示词预览误启动 Worker**：Worker 未启动时改由隔离的 Preview utility 在内存中组装最终提示词；不占用 Session Worker 池，不创建会话、认证或模型文件，也不执行扩展、安装 package 或发起模型网络请求
- **多 Worker Extension UI 串话**：问答弹窗按请求来源路由响应与取消；后台 Worker 不再覆盖前台弹窗，无法展示的后台交互会立即取消而非永久等待，Worker 退出和会话切换会清理悬挂请求
- **会话状态隔离**：瞬时 Worker 状态查询失败不再误判 idle；切换会话、Home 或新会话时清除旧运行快照，停止按钮和运行标记不再跨会话复活
- **会话树旧数据回填**：打开或切空会话时刷新请求代际，迟到的旧会话树不会覆盖当前视图
- **长输入光标不可见**：Composer 超过最大高度后保持 caret 可见，并消除 MutationObserver / caret probe 的反馈循环
- **小窗口布局覆盖用户偏好**：窄窗仅临时压缩左右面板，放大后恢复持久化宽度

### 优化

- **模型列表即时打开**：应用启动后预热共享可用模型缓存；Composer、`/model` 与默认模型下拉立即显示缓存并后台刷新，失败时保留旧选项
- **大型会话列表性能**：读取会话标题和工作区信息时只扫描 JSONL 头部，不再加载整个 transcript
- **项目切换体验**：按工作区缓存会话列表，减少切换时清空、闪烁与排序跳动；新建或 Fork 后优先使用实时列表
- **SDK 安装与切换安全性**：user SDK 使用独立 generation 路径避免 ESM 旧模块缓存；验证失败可回滚到原 user generation，并同步刷新 Preview 与模型目录

### 注意

- WSL 模式需要目标发行版内可用的 Node.js 与 Pi SDK；切换发行版后会重启相关 Worker / Preview 进程
- “用户配置的供应商”仍只写 `~/.pi/agent/models.json`；“当前 Pi SDK 供应商”是脱敏只读目录，不会回写 `auth.json` 或 `models-store.json`

## [0.5.6] — 2026-08-03

### 修复

- **模型管理页显示未登录模型**：修复 `0.5.5` 将 Pi 支持的完整内置目录全部列出的问题；现在只显示 `models.json` 中用户明确配置的模型，以及当前 Pi SDK 明确认定为可用的模型
- **重复模型显示**：用户配置与 SDK 可用列表存在同一 provider / model 时只显示一次，并以用户配置为准

### 优化

- **模型来源语义对齐**：模型管理页现在与 Composer 一样使用 Pi 的可用模型判断，不再把目录缓存误当作登录状态
- **配置与缓存继续隔离**：SDK 可用模型只作为展示和添加候选，保存时仍只写用户编辑的 `models.json`

### 注意

- `models-store.json` 是 Pi SDK 管理的动态目录缓存，不等同于登录状态；Desktop 不会直接编辑或按文件是否存在判断模型可用性
- `models.json` 中显式配置的 provider 与模型仍会全部显示，即使它们当前未登录

## [0.5.5] — 2026-08-02

### 修复

- **#40 模型目录与 Pi CLI 不一致**：设置页现在通过当前 Pi SDK 读取完整模型目录；即使 `models.json` 不存在、模型只保存在 `models-store.json`，或配置文件只有 overrides，供应商与模型仍会正常显示，无需复制或重命名文件
- **模型配置保存丢失高级字段**：编辑基础字段后，不再删除 Pi 支持的 `oauth`、headers、compat、cost、modelOverrides，以及 `thinkingLevelMap` 中明确设置的 `null`；未来 SDK 新增且校验通过的字段也会原样保留
- **模型配置写入与重载诊断**：损坏的原配置不会被草稿覆盖，非法配置不会落盘；写入成功但运行中的 Worker 重载失败时会单独报告，避免把部分成功误报为完整成功

### 优化

- **Pi 0.83 运行时兼容**：内置 `@earendil-works/pi-coding-agent` 升级至 `0.83.0`，模型切换、可用模型目录与配置重载统一使用 Pi 的 `ModelRuntime`，修复使用新版全局 / 用户 SDK 时的模型列表与刷新异常
- **模型目录与用户配置分离**：设置页可浏览 SDK 完整目录，但只保存用户实际编辑的 `models.json`；缓存目录不会被反写进配置，重复模型也会自动去重
- **模型配置安全性**：保存继续由 Main 进程负责 SDK 校验、同目录临时文件与原子替换；API key 不会出现在错误提示或测试快照中

### 注意

- 设置页中的 catalog-only 供应商和模型默认只读；需要自定义时请先添加供应商或把模型加入用户配置
- 模型管理页展示完整目录，Composer 仍只显示 Pi SDK 明确认定为可用的模型，两处列表用途不同

## [0.5.4] — 2026-08-02

### 修复

- **模型配置与 SDK 环境切换**：供应商配置恢复可保存，并兼容当前与旧版 Pi SDK 的校验接口；独立 / 全局 SDK 切换会等待 Main 与 Worker 确认，失败时明确提示并回滚，不再出现假成功或无效操作
- **模型目录与当前会话模型**：设置页从 active SDK 读取完整模型目录，Composer 只展示已登录或已配置的可用模型；当前会话切换以 Worker 实际状态为准，包含 `/` 的模型 ID 与新会话首条消息也能使用正确模型
- **设置页清空 Composer 草稿**：打开设置再返回后，未发送文字与附件顺序仍保留；草稿按会话隔离，发送或手动清空后不会错误恢复
- **历史查看误报回退**：单击历史节点只查看，双击、Enter 或明确按钮才执行回退；查看、回退和 Fork 不再混淆
- **启动语言与设置页文案**：补强首屏语言恢复回归门禁，确保已保存语言仍在 React 挂载前生效；移除设置页标题前多余圆点和重复标题
- **Windows 系统托盘**：恢复 Tray 图标，支持左键显示并聚焦窗口，右键显示 / 隐藏窗口或退出应用

### 优化

- **macOS 双架构安装包**：Release 同时构建 Intel x64 与 Apple Silicon arm64 的 DMG / ZIP
- **模型选择可信度**：无法确认当前鉴权状态时不再用完整模型目录冒充可用列表，避免选到未登录 Provider
- **发布门禁**：修正 IPC schema、UI store 持久化与平台相关测试契约，并拆分过大的 UI store 壳状态，确保类型检查、单元测试、脚本契约与构建通过
- **README 赞助入口**：中英文 README 增加项目赞助二维码

### 注意

- 设置页的模型目录用于浏览和配置，可包含尚未登录的 Provider；Composer 模型选择器只显示 Pi SDK 明确认定为可用的模型
- macOS unsigned 构建仍可能被 Gatekeeper 拦截；签名与公证取决于 Release 环境是否配置 Apple 凭据

## [0.5.3] — 2026-07-30

### 修复

- **会话切换后 Composer 模型与上下文不刷新**：切换 session 后立即把目标 session 绑定到 Worker，输入框显示的模型和上下文统计随当前会话更新，不再显示上一个会话的状态
- **对话前选的模型被默认设置覆盖**：新会话建立时会同步 UI 中已选择的模型和思考等级，不再回退为设置页默认值
- **思考时长越用越大**：assistant 流结束时记录真实 thinking 耗时，完成后显示固定秒数，每次打开应用不再继续累加
- **Worker 未启动时无法切换模型/思考等级**：未打开项目时选择模型或 thinking level 不再报 `Worker not started` 错误，选择会在开始会话后生效
- **右侧面板被拖到无法展开**：本地持久化的右侧布局状态默认重置，避免宽度被拖到 0 后无法恢复

### 新增

- **右侧边栏支持拉满主对话区**：带鱼屏用户可将右侧面板拖到更宽，方便查看文件、Review 与 Run 面板内容
- **仓库添加 MIT LICENSE**：根目录加入 MIT 许可证文件，明确项目授权

### 优化

- **右侧面板拖拽保留安全间距**：右栏拉到最大时与左侧边栏保留 120px 间距，避免拖拽手柄被完全盖住无法恢复
- **检查更新改为非阻塞并行**：启动后后台检查 GitHub Release，结果通过 IPC 事件推送，不阻塞主窗口加载
- **设置页增加 GitHub 主页按钮**：一键访问项目仓库

## [0.5.2] — 2026-07-28

### 新增

- **自定义浅色 / 深色主题**：可分别配置两套主题，支持内置预设、手动调整主色、背景、文字、对比度与界面字体，并随系统主题自动切换
- **主题导入与导出**：支持复制和导入 `pi-theme-v1` 字符串，也兼容 `codex-theme-v1`；导入前会展示预览与不支持字段数量，确认后一次性应用
- **高级自定义 CSS**：可在外观设置中独立启用、停用或清空 CSS 覆盖，不影响结构化主题配置

### 优化

- **设置页信息架构**：导航按应用、Agent 与资源重新分组，统一页面标题、表单控件、按钮、图标与字体层级，减少视觉噪声
- **主题启动体验**：主题与自定义 CSS 在首帧前恢复，降低启动闪烁；浅色与深色配置互不覆盖
- **差异与状态颜色**：Review 与 Timeline 共用语义化增删色，在默认主题和自定义主题下保持一致

### 注意

- 代码高亮仍由 Shiki 主题控制，不会跟随自定义界面主题；导入时会忽略 `codeThemeId` 和 `semanticColors.skill` 等暂不支持字段
- 若错误的自定义 CSS 导致界面不可用，可使用 `--disable-custom-theme` 启动应用，再进入设置修正或清空配置

## [0.5.1] — 2026-07-27

### 修复

- **流式输出时切换会话丢失刚发的消息**：切出再切回后，最后一条已发送的用户消息不再消失。合并链路不再丢弃尚未落盘的乐观消息行，已流出的部分回答文本同样保留
- **会话结束后状态残留**：流式中切走再切回、本轮在前台结束后，过期的「运行中」缓存不再复活——不再出现运行角标误亮、发送被误路由到 steering 队列导致消息无响应、以及发送后乐观显示缺失的问题

## [0.5.0] — 2026-07-26

### 新增

- **#31 Composer `@` 项目文件搜索**：在消息开头或空白后输入 `@`，即可模糊搜索当前项目文件和目录；支持键盘、鼠标、目录继续补全、hidden 文件、`.gitignore`、symlink，以及空格 / Unicode / Windows 路径

### 修复

- **模型设置页国际化失效**：模型供应商页面的标题、按钮、提示和校验信息恢复中英文翻译，不再直接显示 i18n key
- **Global / User SDK 模型配置崩溃**：模型配置校验与可用模型读取同时兼容内置 SDK 0.80.7 和新版 `ModelRuntime` API，不再出现读取 `.create` 的异常
- **聊天框模型选择被默认设置覆盖**：设置页默认模型仅用于新会话，保存设置不再切换当前会话已选择的模型
- **#30 模型配置保存后仍提示未保存**：保存成功后会同步清除设置页脏状态；保存失败仍保留未保存提示
- **#32 手动检查更新无法读取 GitHub Releases**：更新请求改用 Electron Chromium 网络栈，兼容系统代理和 PAC；保留 token、超时及 latest 404 fallback 行为
- **#33 macOS 提示应用已损坏**：Apple 凭据齐全时自动签名、公证并执行 Gatekeeper 验证；凭据缺失时仍发布 unsigned DMG / ZIP，不再阻塞整次 Release
- **中文输入法 Enter 误发送**：IME 组词期间的 Enter 不再触发补全或发送
- **流式 Markdown 表格延迟成型**：流式尾部出现表格等块级语法时改用 Markdown 渲染
- **思考内容滚动串联**：展开的思考内容拥有独立滚动区，鼠标滚轮不再带动整条 Timeline
- **窄窗启动后输入框高度异常**：Composer 会在窗口、侧栏或中心列宽度变化后重新测量内容高度；程序化填充、清空和历史恢复也会自动复位，不再保留窄窗下的异常多行高度

### 优化

- **对话区宽度与思考可读性**：侧栏收起后对话区按中心列自适应放宽；思考正文提升字号、行高和对比度
- **文件引用兼容性**：项目文件以现有附件 chip 展示，发送保持 `@path`；含空格路径使用引号，避免引用被截断

### 注意

- macOS 构建若未配置 Apple Developer ID 与公证凭据，下载到的 unsigned 版本仍可能被 Gatekeeper 拦截；需要签名版本时请等待带签名资产或手动移除 quarantine

## [0.4.20] — 2026-07-20

### 修复

- **#24 关闭扩展按钮无效**：扩展启停规则改为以 Pi settings 资源根为基准，正确写入 `-extensions/...`，与 pi-coding-agent 的资源加载路径保持一致
- **#25 macOS GUI 环境变量不完整**：Finder / Dock 启动时同步 login shell 环境，provider key、代理及工具链变量会传递给 Worker 和后续子进程；保留启动器显式变量并过滤 Electron 控制变量
- **#26 启动首屏语言错误**：首次 React 渲染前恢复已保存语言，不再需要进入设置页后才切回中文；同时同步 HTML 文档语言

### 优化

- **Pi 运行时兼容性**：内置 `@earendil-works/pi-coding-agent` 更新至 0.80.7
- **主进程测试门禁**：Vitest 纳入 `src/main` 单元测试，并补充扩展路径、login shell 环境与启动语言回归用例

## [0.4.19] — 2026-07-12

### 修复

- **#19 历史会话模型被静默换成 Claude**：会话保存的模型无法恢复时，SDK 会 fallback；现将 `modelFallbackMessage` 以 toast 明确提示，不再只写 Worker 日志
- **绑定后 Composer 模型展示**：Worker 已绑定当前会话时，以 runtime 模型为准，JSONL / lastModel 不再盖住真实发送模型

## [0.4.18] — 2026-07-12

### 新增

- **软件内更新提醒与一键升级**：启动后后台检查 GitHub Releases（不阻塞 UI；失败静默）；有更新时弹窗展示 Release 更新说明，支持 **本次忽略** / **忽略本版本** / **更新**（下载安装包并自动启动安装程序）
- **Release 正文生成**：CI 从 CHANGELOG 生成用户可读 Release body，禁止仅放 CHANGELOG 链接占位；应用内公告即该正文
- **侧栏代码预览高亮**：内置更多语言的 Shiki 高亮（按需加载）；预览不再自动折叠长文件

### 修复

- **#21 更新后会话列表为空**：打包不再用 `!**/doc/**` 误删 `yaml` 运行时 `dist/doc/directives.js`，修复 `session.list` / Worker 初始化 `MODULE_NOT_FOUND`
- **更新检查竞态**：检查结果可在 renderer 订阅前缓冲，挂载后通过 pending 拉取，避免漏弹窗

### 注意

- 从 0.4.15–0.4.17 受 #21 影响的安装包请升级到本版本；磁盘上会话文件一般仍在，升级后即可重新列出

## [0.4.17] — 2026-07-12

### 新增

- **Paper Agent 时间线节奏**：开段工具/思考平铺展示，后续正文出现后再折叠为汇总行（flat-then-seal）
- **Files Changed 卡片**：仅挂在最后一轮已完成输出；文件过多可折叠展开；右侧 Review 入口
- **工具行 +N/−M**：edit/write/insert 摘要行显示高对比 diff 统计；汇总行同步徽章
- **流式字尖淡显**：正文流式保留源文本实时性，仅对尾部 ≤2 字做软淡入

### 优化

- **时间线密度**：去掉正文消息固定 32px 操作占位；悬停时行内展开操作区
- **消息操作范围**：同一回合只在「最后一段正文」显示复制/回退，中间桥接正文不再挂操作条
- **工具自动展开预算**：`timelineMaxAutoExpandedTools` 对本 run 最近 N 个工具生效（含已完成）
- **显示壳视觉**：活动行/正文/Markdown 表格与段落间距收紧，折叠段与上下文更贴合

### 修复

- **误报「回复未完成」**：工具桥接空 assistant 不再标 incomplete / interrupted
- **工具折叠无法展开**：折叠组与单工具改为条件渲染 + 本地展开状态，点击可靠
- **折叠闪烁**：开段不提前建层级；密封后稳定 groupId；展开策略不再因 phase 抖动收起

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.17/CHANGELOG.md)

## [0.4.16] — 2026-07-11

### 新增

- **Cursor 风格 Agent 时间线**：工具组活动摘要（Edited / explored / commands +diff）、回合结束「文件变更」卡片，可联动右侧 Files / Review
- **行引用附件**：Review / Files 行号 gutter「+」将 `path:line` 以附件 chip 形式插入输入框
- **右侧栏收起轨**：收起时保留窄图标轨与运行态指示，一键展开对应面板
- **Run 上下文构成**：上下文预览按 system / user / assistant / tool 等角色占比展示（环形图）

### 优化

- **时间线 / Markdown**：代码块与工具卡片背景、圆角与文案更克制；工具图标统一为中性字形
- **工具合并**：仅含 thinking 的助手气泡不再打断多工具合并组
- **Tree / Run 面板**：层级引导与状态条视觉整理；错误态弱化为柔和提示

### 修复

- **斜杠 `/skill:name`**：不再被 sticky 前缀误匹配到 Skills Manager 配置页；裸 `/skill` 仍打开配置，`/skill:enable` 与 `/goalfoo` 行为保持
- **Composer 附件 key**：同路径多 chip 使用稳定 `chipId`，避免 React 重复 key 警告

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.16/CHANGELOG.md)

## [0.4.15] — 2026-07-10

### 新增

- **会话 Fork / Clone 语义对齐 TUI**：Worker 迁到 `AgentSessionRuntime`；真实 `/fork`（新会话文件 + 原文 prefill）与 `/clone`（复制当前分支）
- **桌面入口**：`/fork`、`/clone`、双 Esc（`doubleEscapeAction=fork`）打开 Fork 选择器、用户消息 hover Fork、会话树用户节点 Fork；成功后自动切换到新会话

### 优化

- **pi-rewind 适配器**：`tier` 由 `none` 调整为 `partial`，设置页不再误标「仅终端」；说明桌面支持恢复文件/对话弹窗（`/rewind` 仍透传扩展）

### 修复

- **会话树 / 历史**：加载更多历史、lazy Worker 下 rewind 路径与 CI 契约测试加固（含 Windows TAP 计数）

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.15/CHANGELOG.md)

## [0.4.14]## [0.4.15] — 2026-07-10

### 新增

- **侧栏项目右键**：支持「在资源管理器中显示」，快速打开项目路径

### 优化

- **会话生命周期**：Session Shell 缓存（最多 12）、切会话即时绑定、磁盘优先读历史；流式切出切回保留更完整时间线
- **运行态按会话分桶**：Composer 停止键与顶栏「运行中」仅反映当前查看会话；停止/abort 路径与 Windows 路径规范化补强
- **回退与中断恢复**：leaf 覆盖、空/不完整助手气泡可回退；强制退出后尽量落盘中断状态
- **时间线跟滚**：上滑不强制贴底；近底再跟流；回底按钮与适中流式尾空白
- **CPU / 流畅度**：流式贴底 rAF 合并、结构派生缓存、后台 delta 批处理、窗口隐藏时暂停轮询
- **主题与外观**：深色启动 hydrate 与 VS Code Modern 相关体验整理

### 修复

- 流式输出时切出会话再切回卡住加载 / 少渲染 / 只剩当前流式一条
- 回退第一条后误显示加载动画；回退与会话切换卡顿
- 停止键无效、运行结束后输入框状态不更新
- 输入框 placeholder 在回退预填与输入空格时不消失
- 剪贴板图片保留等边界问题

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.14/CHANGELOG.md)

## [0.4.13] — 2026-07-06

### 修复

- **会话重命名与 pi TUI 对齐**：GUI 重命名写入会话 JSONL `session_info`（与 `/name`、TUI 会话列表 rename 相同）；侧栏标题优先读 pi `name`，TUI 改名后 GUI 刷新即同步；成功后清除旧版 `sessionDisplayNames` 覆盖，避免双标题

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.13/CHANGELOG.md)

## [0.4.12] — 2026-07-06

### 优化

- **流式正文渲染**：助手回复采用稳定 Markdown 前缀 + 尾部纯文本，减少整段重解析抖动；光标与行高更接近常见聊天产品观感
- **时间线**：按轮次分组与底部锚点；会话打开/切回时 live 时间线合并与同步策略补强
- **Review**：差异视图与行内评论交互整理
- **工具卡片**：原生工具预览与摘要展示小幅调整；当前 run 内仅最近 N 条工具自动展开详情（默认 15，**设置 → 常规 → 时间线** 可调 1–50），减轻长对话卡顿
- **时间线跟滚**：流式/工具增高时双帧贴底；Agent 运行中默认跟随底部，用户上滑后不再抢滚动
- **等宽字体**：内置 **Geist Mono**（SIL OFL 1.1）用于代码块、bash 输出、工具名与 diff；界面正文仍用系统 sans

### 修复

- **设置 · Pi**：进入 Pi 页不再因每次全量全局 SDK 探测 + npm registry 阻塞主进程 IPC 卡顿 5–10s；`sdk.status`/registry TTL 缓存，registry 后台补齐
- **Composer 停止键**：`composerTurnActive` 在本地 turn 活跃时不再因 worker 快照仍指旧会话而隐藏；运行中轮询 runtime；`loadHistoryItems` 保留当前会话 running
- **时间线工具顺序**：流式回合中工具先执行时，工具行插入空助手气泡之前，避免正文显示在工具卡片后面
- **流式正文夹杂 JSON**：`toolcall_delta` 的工具参数片段不再误并入助手气泡（`pi-message-update` 映射）
- 时间线 live 合并、历史 prepend、轮次耗时与底部锚点拆分；后台会话事件与时间线投影等边界用例补充测试
- **时间线 React key 冲突**：多条用户消息共用同一 `sessionEntryId` 时回合分组 key 重复；改为以用户消息 `id` 作为回合 id

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.12/CHANGELOG.md)

## [0.4.11] — 2026-07-06

### 新增

- **后台会话并行**：切到其它会话预览时，原会话 Agent 可在后台继续跑；回到该会话可恢复流式进度与排队状态
- **会话时间线离线预览**：未绑定 Worker 时也可从会话 JSONL 直接加载时间线分页，浏览历史分支与叶子节点
- **思维链展示**：助手消息中的 thinking 块按顺序拼接展示，与 pi TUI 行为对齐
- **时间线滚动指示条**：聊天时间线右侧显示可拖拽的细滚动条（右栏展开贴栏边、收起贴主列右缘）
- **会话树 Git 风格导引**：回溯树可选分支导引线与节点类型图标，大树自动退回纯列表以保证性能
- **扩展工具卡片**：搜索/子 Agent/生图/问卷等工具按通用模板（列表、树、媒体、键值）展示；支持工作区内联图片预览与导出文件快捷打开
- **Composer 粘贴图片**：支持从剪贴板粘贴图片为附件（含大小与临时文件策略）
- **发布物校验**：Release 流程可生成安装包校验和与 SBOM 清单（CI 配套脚本）

### 优化

- **会话事件路由**：以会话 JSONL 路径作为稳定键，切换预览会话时后台流式事件写入缓存，减少错会话、丢流式内容
- **工具输出安全**：代码高亮与工具摘要经 HTML 消毒后再渲染，降低恶意输出注入风险
- **设置页**：模型、Pi 配置、语音、扩展等面板拆分与交互整理，加载与保存更稳定
- **Review 差异视图**：代码审查侧栏 diff 展示组件化，便于大 diff 浏览
- **macOS 启动环境**：修正 GUI 应用下终端工具 PATH，改善语音/子进程调用外部命令的成功率
- **依赖升级**：同步 pi-coding-agent 0.80.3、Electron 43、better-sqlite3 12 等运行时与构建链

### 修复

- 设置侧栏「语音」导航文案显示异常（延续 0.4.10 补丁）
- 时间线与文件树「加载更多」条数插值显示异常（延续 0.4.10 补丁）
- 预览其它会话时后台运行状态与时间线不同步、切回后流式内容丢失或错位
- 扩展工具卡片在部分插件下仅显示原始 JSON、无法识别图片路径或子任务进度
- Linux CI / 本地 E2E 在无显示环境下启动 Electron 失败（`PI_E2E`、显式路径与 xvfb）
- **语音 Codex Token**：保存后重进设置被清空；仅改其它项保存时误删 safeStorage 中的 Token；界面增加「已保存」提示与清除入口
- **设置 · 扩展**：包内插件禁用后无法再次启用（开关未写入 `+` pattern）
- **设置 · Pi 全局 SDK**：全局版本检测改为多源（优先 `npm i -g` 的 list/prefix/root 与标准全局 `node_modules`，再 `where pi`、pi-node 布局）；打开 Pi 设置时刷新缓存；兼容 Windows `npm.cmd` 与仅 pi-node 安装、未写入 Roaming npm 的场景
- CI：`test:unit` 缺少 vitest setup、Worker parity 浅克隆、jest-dom 类型、Windows CRLF 契约测试、eslint 历史 fixture

### 质量保障

- 新增 Vitest 单元测试与大量契约/回归脚本（IPC 边界、会话路由、Worker 分发、剪贴板策略等）
- CI 使用 Node 22；Release 构建 `npm ci` 失败自动重试；质量流水线补充审计项

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.11/CHANGELOG.md)

## [0.4.10] — 2026-07-01

### 性能与稳定性

- 优化桌面端整体运行效率，减轻长时间会话下的界面与后台负载
- 提升应用启动、切换会话与消息流式展示时的稳定性
- 改进错误恢复与关键异常时的提示体验，减少无响应或静默失败

### 安全

- 加强本地凭据与语音相关配置的保护方式
- 默认采用更严格的渲染进程安全策略（调试可按文档临时关闭）

### 质量保障

- 扩充自动化检测与发布前检查，覆盖更多桌面环境
- 更新贡献与质量说明，便于后续版本维护

### 修复

- 设置侧栏「语音」导航文案显示异常
- 时间线与文件树「加载更多」条数显示异常

> GitHub Release 正文链接本文件：[CHANGELOG.md](https://github.com/justhil/pi-app/blob/v0.4.10/CHANGELOG.md)

## [0.4.9] — 2026-07-01

### 新增

- **文件预览多标签**：默认单文件替换预览；`Ctrl`/`⌘`+左键或右键「在新窗口打开」追加标签；左键切换、中键关闭、拖放排序；标签栏滚轮横滑与细滚动条（悬停显示）；标签右键复制路径
- **源码预览（VS Code 风格）**：JSON/TS/代码等行号槽 + Shiki；过大可「展开全部」并单次读全文件；Markdown 仍 Markdown 渲染；预览区铺满、无圆角卡片
- **展开预览到聊天区**：顶栏按钮将预览扩至主对话列宽度（再点收起）；内栏文件树不随展开自动收起
- **预览滚动**：与主对话相同的 Overlay 滚动条（纵/横可拖）
- **布局分隔线**：聊天列与右栏、预览与文件树接缝在常态与「展开预览」下均可见
- **预览刷新**：打开文件时每 2s 静默重载活动标签；磁盘删除或移走显示「文件已删除」

## [0.4.8] — 2026-07-01

### 新增

- **右栏「文件」Tab**：工作区只读文件管理（设置中可开关、排序）— 左侧预览、右侧文件树，顶栏显示当前路径并可收起内栏文件树
- **文件预览**：图片、Markdown、代码（Shiki）、HTML（sandbox）、纯文本；过大或二进制提示并在系统中打开
- **文件树**：懒加载目录、按名称搜索、大目录分页与条数上限（防卡顿）、文件夹/文件右键菜单（预览、附加到聊天、复制路径、重命名、在文件夹中显示）
- **拖放**：仅文件可拖入 Composer 附加聊天（`application/x-pi-file-path`）
- **IPC**：`workspace.fs.listDir` / `readText` / `rename`，路径沙箱限制在工作区根内
- **右栏宽度**：可拖至更宽（上限 720px），便于并排预览

## [0.4.7] — 2026-06-27

### 修复

- **首启无响应**：`pi.settings.get` 不再隐式 `workerManager.start`；无 Worker 时读 `~/.pi/agent/settings.json`；启动链减负（延后 catalog / session.list）

### 移除

- 设置中的启动诊断日志开关与「诊断」栏目（`startup.log` 相关 IPC 与模块）

## [0.4.6] — 2026-06-27

### 首启与诊断

- **默认新对话**：无持久化项目时启动进入临时「新对话」，Composer 可直接输入（首条发送再落盘）
- **启动诊断日志**：默认写入 `userData/logs/startup.log`（每次进程启动重置）；设置 → 常规可关闭；设置 → 诊断可查看/打开 logs 文件夹
- **启动链埋点**：Main / Renderer / Worker（init 超时、fatal 等）便于反馈「安装后无反应」类问题

## [0.4.5] — 2026-06-26

### Composer & Sessions

- **斜杠联想（预览态）**：`commands-catalog` 磁盘扫描 + adapter `slash`/`match.commands` + 扩展 probe（含 `pi.registerCommand`），无需等 session bind 全量列表
- **运行中可切会话**：后台 Worker 继续；预览其它会话且后台仍在跑时禁发；已停止可在预览会话发首条
- **切回 / 停止**：`workerLiveSnapshot` 与 `runtime.getState` 同步；单次 `prompt.abort` + 冷却，避免连点 clearQueue+abort
- **adapter `config-page` / `open-panel`**：发送前 `slash.resolve` 路由（如 `/fast-context-config`），不进 prompt，避免「Agent 启动中」卡死
- **斜杠 ok/error** 时清除乐观启动态

### 其它

- 删除 `expandConcatenatedSlashLine`（斜杠参数与 TUI 一致，须空格分参）

## [0.4.4] — 2026-06-26

### Composer & Timeline

- **Slash 发送对齐 TUI**：扩展斜杠整行走 `prompt.send`，去掉桌面侧 `slash.resolve` 分流；内建命令仍在本地执行
- **斜杠联想**：session 就绪后刷新命令表；菜单 Portal + 固定高度列表，滚轮与主对话区自绘滚动条一致，不再被主列裁切
- **排队 / 中止**：运行中 steer/followUp 与 TUI 一致；中止 `clearQueue` + `agent.abort()`，不发送 `/goal pause`
- **流式跟滚**：时间线流式输出时贴近底部自动跟随
- **思维链文案**：生成中 Thinking / 折叠后 Thought（i18n）
- **工具与扩展 UI**：交互工具 loading 同步；扩展 UI 阻塞时避免整页假死
- **斜杠发送**：与 TUI 一致，仅 `/cmd args`（空格分参）；`/goalxxx` 无空格时按普通用户消息交给模型

## [0.4.3] — 2026-06-25

### 文档

- **双语 README 精修**：面向用户重写，中英结构对齐；新增 Extensions（适配器/包生态兼容）与 Voice input（codex-asr 友链与设置说明）章节；图床截图
- **doc/ 目录整理**：用户指南 `doc/guide/`（中英）、适配器列表自动生成 `npm run docs:adapters`、适配器编写文档双语 `doc/README.md` / `doc/README.zh-CN.md`
- 源码注释中 `docs/` 路径引用修正为 `doc/`

### i18n

- 修复 `common` / `context` 命名空间中英双语遗漏与错误文案


## [0.3.12] — 2026-06-24

### 侧栏与会话

- **主栏 Reload**：主对话区右侧增加刷新按钮，同步侧栏列表与当前会话时间线（对齐 CLI 外部改动）
- **会话重命名**：显示名写入 `sessionDisplayNames`，不再修改 pi JSONL；Portal 对话框替代 `window.prompt`
- **项目列表**：磁盘项目支持右键「从列表移除」（不删文件夹）

### 设置 · 模型

- **models.json 规整**：加载/保存时 normalize，列表展示非致命 **warnings**
- **手动添加模型**：`ManualModelAddDialog` 支持批量与校验；目录搜索 Enter 快速添加

### 设置 · 提示词

- **全局 SYSTEM.md**：未创建时也可编辑并保存到 `~/.pi/agent/SYSTEM.md`，替换内置 harness（与终端 pi 一致）

### 设置 · 扩展

- **启停与 pi 同步**：开关写入 `~/.pi/agent/settings.json` 的 `packages[].extensions` / `extensions`（± 模式），列表显示 **pi 已启用/已停用**；切换后 reload Worker

### 修复

- 模型设置页 JSX 闭合、扩展页 `Toggle` 组件语法

## [0.3.11] — 2026-06-24

### 性能

- **历史会话快速切换**：点开会话仅拉取时间线尾部（pendingBind + tail），不再在切换时 `session.prepare` 全量 `loadSession`；首条发送、steer/followUp 或 Rewind 跳转时再绑定 Worker
- **Composer 模型展示**：预览未绑定会话时优先 JSONL / pi 默认，避免仍显示上一会话的 runtime 模型

## [0.3.10] — 2026-06-24

### 跨平台顶栏

- **macOS 红绿灯占位**：主对话 `ImmersiveChrome` 与设置页 `TopBar` 在 macOS 下于折叠按钮前增加 72px 占位，避免与 `hiddenInset` 交通灯重叠
- **平台工具复用**：新增 `src/renderer/src/lib/platform.ts`，统一 `isMac` / `isWindows` / `isLinux` 与占位样式，`WindowControls` 改为从该模块导入
- **Linux 无边框**：Linux 与 Windows/mac 一致使用无边框窗口 + 应用内顶栏拖拽与 `WindowControls`，消除系统标题栏与应用顶栏叠层

## [0.3.9] — 2026-06-24

### 修复

- **对话区只显示可恢复 session**：左侧「对话」区域不再把没有 `sessionFile` 的 sandbox 文件夹当作历史对话展示，避免点击后进入项目欢迎页
- **旧状态点击兜底**：如果 Renderer 里残留了无 `sessionFile` 的旧对话行，点击时会先重新查询该 sandbox 的 session；仍找不到就刷新列表并停止，不再切到“要在 … 中做什么？”欢迎页
- **session 选择收紧**：工作区切换只会选择带 `sessionFile` 的可恢复 session，防止无历史文件的占位项清空当前会话

## [0.3.8] — 2026-06-24

### 修复

- **对话区会话分区**：左侧「对话」区域的每个临时对话现在绑定真实 `sessionId/sessionFile`，点击已有对话直接加载对应 JSONL 历史，不再误进入项目 Home / 新对话页
- **Sandbox 会话恢复**：`workspace.sandbox.list` 会为旧 sandbox 自动回填最近 session 绑定，兼容 0.3.7 已创建的临时对话
- **显式 session 打开**：`activateWorkspace(path, { sessionId, sessionFile })` 即使 `session.list` 暂时为空，也会优先打开传入的 session，避免历史会话被空列表短路成新对话入口
- **Worker session 生命周期**：新会话恢复持久化 `SessionManager.create(cwd)`，保证 `session.new` 能拿到可恢复的 JSONL 文件；加载历史 session 后标记为已有 prompt 状态，后续新建会话会正确切分

## [0.3.7] — 2026-06-24

### 输入区富文本重构

- **contenteditable 富文本编辑器**：原生 textarea 替换为 contenteditable div，支持文中内联附件 chip（不可编辑节点），保留附件在文本中的精确位置
- **跨平台粘贴/拖放文件**：Ctrl+V/Cmd+V 从文件管理器粘贴文件、拖放文件、+ 按钮选择文件，均解析真实磁盘路径并插入内联 chip 占位
- **文件类型图标**：chip 根据扩展名显示对应 lucide 图标（代码/压缩包/PDF/文档/表格/音视频等）
- **延迟 tooltip 系统**：悬浮 chip 420ms 后显示完整路径，portal 到 body + fixed 定位避免被 overflow 容器裁剪；编辑器清空/发送时 `hideAllDelayedTooltips()` 立即清除残留 tooltip

### 剪贴板图片

- **改用 TUI 方式**：粘贴截图写入临时文件 `pi-clipboard-{uuid}.{ext}`，以裸路径发送（与 TUI 一致），不再走 base64 `sendWithImages`，避免 Vision Proxy consent 弹窗与 400 错误
- 占位文本简化为 `[image file]`
- 时间线中图片 chip 可点击用系统默认程序打开

### 时间线

- **附件 chip 渲染**：用户消息按 segments 渲染内联附件 chip，保留发送时的附件位置
- **修复 @ 误渲染**：历史消息不再用 `parseInlineAttachments` 扫描 `@path`（会误将邮箱/@提及渲染为文件 chip），改为仅从 optimistic segments 渲染

### 冷启动修复

- **promptSent 标志**：Worker 新增 `promptSent` 布尔值，`newSession` 在 `promptSent===false` 时跳过 dispose+re-init，避免刚创建的 session 被误销毁导致 `session.prompt()` 挂起
- **SessionManager.inMemory()**：恢复使用 `inMemory()` 而非 `create(cwd)`，session 持久化由 `session.new` IPC 处理
- **Sandbox 启动守卫**：`model.set`/`thinkingLevel.set` IPC 在 Worker 未运行且 fallback cwd 为 sandbox 路径时抛错，不再自动为旧 sandbox 启动 Worker
- **启动工作区解析**：`resolveBootWorkspaceState` 将持久化的 sandbox 路径解析为 ephemeral draft，跳过 Worker 启动

### 其他

- **EditorCursorAdapter**：输入历史从 textarea 专用 API 重构为适配器接口，兼容 contenteditable
- **TimelineItem.segments**：新增 segments 字段用于位置保持的附件渲染
- **拖放覆盖层动画**：拖入文件时显示半透明覆盖层，松手添加
## [0.3.6] — 2026-06-23

### 时间线 / 原生工具

- **edit / write**：多源 diff（`details.patch`、输出 unified diff、`edits[]` / `old_string`·`new_string`），默认展开 edit 行级绿红对比
- **read / grep / bash**：统一从工具输出抽取文本，预览折叠与摘要行改进

### 兼容层（扩展适配）

- 内置适配器 **Hashline Edit**（`@jerryan/pi-hashline-edit`）：`adapter.json` 声明 `toolCard.template: hashline` + `protocol: hashline-v1`
- 新增 `extension-compat/renderer/`：`hashline` 模板原语（列对齐 `LINE#HASH│`、unified diff、`toolDetails.diff` 优先），时间线经 catalog 查表渲染，**不在 App 源码写插件名分支**
- `insert` 纳入原生工具行展开路径

### 文档

- README：内置适配器列表补充 Hashline Edit；说明适配器 JSON 与工具卡模板关系

## [0.3.5] — 2026-06-23

### 输入区

- **发送历史**：`↑` / `↓` 调回当前工作区+会话下已发送内容（空框、顶格光标或全文选中时生效）
- 进入历史前暂存当前草稿（失焦或第一次 `↑` 时写入，非逐字）；`↓` 回到最新可恢复草稿
- `Alt+↑` 仍为拉回排队消息

### 修复

- 设置保存「默认模型」后，输入区展示与 Worker 实际请求模型一致（`model.set` / 展示优先 `runtime.getState`）

### 文档

- README 补充发送历史、模型配置页、默认模型同步等操作说明

## [0.3.4] — 2026-06-23

### 修复

- 设置「Pi → 默认模型」下拉误用 `model.list`（Worker 鉴权可用列表），切换项目后 Worker 重启导致只剩当前默认一项
- 默认模型下拉改为 `model.list` 的 `scope=catalog`，直接展开 `~/.pi/agent/models.json` 全部条目，与项目无关；切换工作区 / 回到窗口时刷新列表

## [0.3.3] — 2026-06-23

### 修复

- 重启后已恢复工作区目录但 Worker 未启动：设置提示需重开工作区、切换模型无效，需先对话一次才恢复
- 启动时自动 `ensureWorker`；同路径再进工作区、打开会话时绑定 Worker；`model.set` / Pi 设置在无 Worker 时按 `currentProject` 拉起

## [0.3.2] — 2026-06-23

### 模型配置

- 设置「模型」页文案精简，去掉冗余说明与外部项目引用

## [0.3.1] — 2026-06-23

### 公式渲染

- 对话与 Markdown 预览支持 **KaTeX**：`\( \)`、`\[ \]`、`$$ $$`、围栏 ` ```math ` / ` ```latex `
- 加载 **mhchem** 化学式（`\ce{}` 等）；常用数学宏 `\RR`、`\dd` 等
- 流式输出时自动闭合未写完的数学定界符；块级公式卡片样式与横向滚动
- 非流式可选单美元行内 `$...$`（流式开启以降低误解析）

### 模型配置

- 设置新增 **「模型」** 页：管理 `~/.pi/agent/models.json`
- 供应商列表可展开；**预设**（OpenAI、Anthropic、Gemini、Ollama 等）一键添加
- **拉取远端模型目录**，点击 **+** 加入本地；单模型可配置 name / reasoning / contextWindow 等
- IPC：`pi.models.get` / `set` / `fetch`；保存后 Worker `reloadModels`

### 其他

- 内置 SDK 手动升级/切换（与 0.3.0 进行中改动一并纳入本版）
