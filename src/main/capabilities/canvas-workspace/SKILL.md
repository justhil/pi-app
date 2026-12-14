---
name: canvas-workspace
description: Choose the best local view of meaningful work using existing canvas tools, without taking over the user's desktop.
---
# Canvas workspace — autonomous presentation

Prefer static headless .pi-review exports above; never open a GUI just for progress or reuse failed exports. Use the Desktop scripts path below for <scripts>.

1. Live Blender offscreen viewport (only for meaningful motion or active modeling checkpoints): run --preview SECONDS in the background instead of --native, or load blender-review.py via runpy.run_path and call Viewport().draw() on Blender's main thread. Wait for 'Blender viewport ready' or a checkpoint, then call canvas_present with kind="board" and payload={"reviewWindow":"blender","taskApp":"blender.exe","reviewFiles":["result.pi-review"]} (omit reviewFiles if unavailable; fall back to static output).
2. Live Windows task window (only when a native app window is required by this task): prefer no-activate launch and keep launch ancestors alive. Only a unique new window started in this desktop turn can auto-connect via payload={"reviewWindow":"app","taskApp":"mpv.exe"} (executable basename only; no PID, title or path). For existing, shared or ambiguous windows, omit taskApp for manual user selection.
3. Otherwise present a real file or enabled web preview; never create an empty view.

Placement does not confirm connection. To retarget a live card reuse id and selector without files. Live projection ends with this turn. Never retry a stopped projection or hide/move user windows. No window list, pixels, input, audio, polling or screenshots.
