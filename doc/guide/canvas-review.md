# Review engineering snapshots in AI Canvas

[简体中文](./canvas-review.zh-CN.md)

Already have a `.pi-review` file? Choose **AI Canvas → Canvas options → Open review snapshot…** or click the folder icon on an empty canvas. Select several files to put a schematic, PCB and mechanical assembly on one new board. Drag card titles to arrange the views. Opening a snapshot neither requires nor launches the design application. Reviewing never edits the originals.

## Revisit, compare and recover

- **Find the previous version.** A later delivery of the same result increments the version on its tab. Select the version to open an earlier one or compare two versions. Each side has independent navigation and selection. New results have separate tabs.
- **Reopen a closed tab.** The ×, middle-click and close-all actions leave the work in **Session canvases**. After the last tab closes, recent work is also available in the empty view.
- **Recover a deletion.** Choose **Session canvases → Recently deleted → Restore**, then reopen the item. Versions and deleted items stay until you remove them permanently. Select older versions or deleted items and use **Preview deletion** to review the affected versions and estimated space. Permanent deletion cannot be undone.
- **Check an external file.** Newly saved static review snapshots keep a local copy. Linked media still depends on the original file. If the saved bytes cannot be verified, check the warning and open the current file separately. Cleanup leaves external originals untouched.
- **Ask about a board.** Open **Ask** from the + menu to stage a question with the current view. Quick actions send the visible view immediately and preserve an unsent draft. Static review views have a dedicated quote control. Live windows cannot be attached.

## Let the agent choose a view

Enable **AI Canvas** in the composer’s tools. Use `canvas_present` with workspace-relative snapshot paths. Reuse the ID for a later delivery of the same result. Use a new ID for an independent result. The app handles placement and framing.

1. **Native first.** The agent prefers a Blender scene, KiCad drawings, verified LCEDA review data or CAD parts over a window picker. Blender can also provide an offscreen view. Snapshots never track unsaved editor changes.
2. **Without a suitable adapter**, try available images, video, documents or tables. When the process itself matters, a unique, separate window launched by this desktop turn can connect automatically. Pre-existing, ambiguous or unattributed windows require your local choice. With no output or window, the agent cannot fall back to capturing the entire desktop.
3. **Take over at any time.** Automatic projection ends with the turn; snapshots remain available. **Stop** prevents automatic reconnection for the rest of the turn. For a manual view, choose **AI Canvas → Canvas options → Live application view → Choose application window…** without enabling automatic mode. A minimized, hidden or headless application may not produce a window image.

Only you see the selected window, including its UI. The model gets neither frames nor a window list, and cannot control the mouse or keyboard through this feature. A projected image has no native object, layer or dimension data.

## Blender: watch a window and inspect a separate scene

**Window only**: on Windows x64, open Blender, then choose **AI Canvas → Canvas options → Live Blender view → Choose Blender window…**. Pick a window in the local menu. No export is needed. This shows the selected window including its UI, without audio or input forwarding. Each desktop window supports one stream. Stop, hide the view, switch boards or close the source to disconnect. Reconnecting requires a new choice. Live frames cannot be quoted, replayed or shared with mobile.

**Inspect the model too**: use Blender's Python to run the [exporter](../../scripts/blender-review.py) (tested with Blender 5.2.1). From the source tree, run the command below on a saved project. In an installation, point the script argument at `resources/scripts/blender-review.py` under the installation directory. Substitute the full Blender executable path if needed.

```sh
blender --background --factory-startup --disable-autoexec ./assembly.blend --python-exit-code 1 --python ./scripts/blender-review.py -- -o ./assembly-r1.pi-review
```

For the model alone, add `--native` after `--` to export just **Scene** and **Objects**. A Windows background task can use `--preview 60` instead to also serve timeline frames on demand for up to 60 seconds (range 1–600). A live connection must come from that turn. Opening the exported file never starts playback. The 960 × 540 view is drawn by Blender offscreen with GPU readback, not a screenshot or a zero-copy path.

Open the default export for three views. A wide panel puts the window and scene side by side; narrower panels stack them. Drag to rearrange.

- **Blender**: choose the live window as above. It is independent of the file. The image does not establish model identity or revision.
- **Scene**: orbit, zoom, isolate, explode and measure the exported frame's visible geometry (approximate distances in Blender units, BU). This uses glTF materials, not a Cycles render. Bake procedural materials first. The camera is independent. Export again to inspect changes.
- **Objects**: select from the table or the scene by node within the revision, even for shared meshes. Quoting a static view adds a screenshot and the selected object's name, node, data block, parent and materials to your draft. Review it before sending.

Use static, self-contained GLB triangle meshes with embedded PNG/JPEG textures. Limits include 4,096 nodes, 5 million triangles, 32 Mi texels total and 48 MiB per import. Hide unnecessary objects in large scenes. Raw `.blend` files are not snapshots. The exported scene works with WebGL even without Windows capture support.

An agent can place a disconnected selector with a new ID via `canvas_present({"id":"blender-live","title":"Blender","kind":"board","payload":{"reviewWindow":"blender"}})`, never select the source. In a Windows x64 development checkout, install Rust and run `npm run build:canvas-window` first. Windows packaging builds the module automatically.

## Export a hardware snapshot

Run the [exporter](../../scripts/canvas-review.py) from the pi-app source tree with [uv](https://docs.astral.sh/uv/) (Python 3.10+, pinned dependencies installed on first use). Pick the command for your input and substitute your paths. The output directory must exist. Use a new name per revision: a successful export replaces an existing output.

```sh
uv run scripts/canvas-review.py kicad ./board/main.kicad_sch -o ./main-r1.pi-review
uv run scripts/canvas-review.py lceda ./review/review.json -o ./routing-r1.pi-review
uv run scripts/canvas-review.py cad ./assembly/report.json -o ./assembly-r1.pi-review
```

| Input | What you can inspect | Limits |
|---|---|---|
| Single-sheet KiCad schematic and matching PCB | Symbol origins, board layers, BOM, pins and nets. Select verified parts in either drawing or the table. | Requires a trusted `kicad-cli` (tested with 10.0.8; override with `--cli`). Use `--board` for a differently named board under the schematic directory. Hierarchies are rejected. Unverified footprints show as Unlinked. Symbol spacing is not a physical measurement. |
| LCEDA Pro native review pipeline's `review.json` | Components, pins, nets, straight segments and vias. Click a pin/net link to inspect its geometry. | Requires matching committed and reopened records and passed native checks. A netlist is not a schematic page or a complete copper plot. Muted pins lack verified geometry. `native-checks-only` is not fabrication approval. |
| Parametric CAD pipeline's `report.json` with individual binary STLs in adjacent `parts/` | Pick, orbit, zoom, isolate or explode parts and inspect reported B-Rep interference pairs. | Mesh bounds are checked against the in-place millimetre coordinates. Mesh measurements are estimates, disabled while exploded. No component mapping is inferred from STEP names. |

Each command produces an independent snapshot. **Side by side does not imply a link.** Only verified objects within the same snapshot share selection. One import accepts up to **12 views and 48 MiB total**. Raw `.eprj`, `.step` and `preview.html` files are not supported. Snapshots can contain complete layers, netlists and meshes: protect them like the project itself.

## Inspect, annotate and revisit

1. Scroll on the board to zoom it. Click or Tab into a view to route scrolling to its drawing, model or table. Esc returns to the board. Use middle-drag or Space and drag to pan the board. In tables, use / to search, arrow keys to move and Page Up or Page Down to scroll. Selecting a row or marker highlights related objects. **Locate in unlocked views** centers them. **Duplicate view** keeps an overview alongside a detail.
2. Expand a view to draw. The first stroke fixes the frame until the annotations are erased. Use **Quote this view and selection** or lasso a region in an expanded view and choose **Quote in chat**. Check the attachment before sending. Selecting alone sends nothing. Use **Go to source** on a historical reference to revisit it.
3. A snapshot reflects the exported file. After exporting to the same path, choose **Verify and load new revision**. Views from that snapshot update together, keeping layout and compatible viewing positions. Choose **Open a clean version** to keep annotations on the original. Object selection and isolation are independent across versions. If a saved version is gone or fails verification, refer to the frozen image in the conversation.

## Present from an agent

Enable **AI Canvas** in the composer's tools. Use `canvas_present` with a new ID and workspace-relative paths, not file contents:

```json
{"id":"board-r1","title":"Board R1","kind":"board","payload":{"reviewFile":"main-r1.pi-review"}}
```

For a live Blender preview alongside the native snapshot, wait for `Blender viewport ready`, then use `{"reviewWindow":"blender","taskApp":"blender.exe","reviewFiles":["assembly-r1.pi-review"]}` in that turn. The executable name is a hint, not permission. Success means placed, not connected. For a generic manual picker use `{"reviewWindow":"app"}`.

To compare multiple sources, use `{"reviewFiles":["main-r1.pi-review","assembly-r1.pi-review"]}` as the payload. Pick files outside the workspace manually. Local reviews stay in the current desktop session even when pinned. They are excluded from remote board lists and `canvas_read`, including automatic screenshots. This does not change file access the agent already has through other tools.
