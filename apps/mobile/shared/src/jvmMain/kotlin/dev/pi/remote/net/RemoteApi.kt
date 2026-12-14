package dev.pi.remote.net

import dev.pi.remote.protocol.Accepted
import dev.pi.remote.protocol.ReviewDiffParams
import dev.pi.remote.protocol.ReviewDiffResult
import dev.pi.remote.protocol.AbortResult
import dev.pi.remote.protocol.DequeueResult
import dev.pi.remote.protocol.SessionStatsResult
import dev.pi.remote.protocol.BranchesResult
import dev.pi.remote.protocol.Empty
import dev.pi.remote.protocol.ForkResult
import dev.pi.remote.protocol.RewindParams
import dev.pi.remote.protocol.SwitchBranchParams
import dev.pi.remote.protocol.RewindResult
import dev.pi.remote.protocol.CommandListResult
import dev.pi.remote.protocol.FileListParams
import dev.pi.remote.protocol.FileListResult
import dev.pi.remote.protocol.FileSearchParams
import dev.pi.remote.protocol.FileSearchResult
import dev.pi.remote.protocol.CacheWarmingValue
import dev.pi.remote.protocol.CanvasAssetGetParams
import dev.pi.remote.protocol.CanvasAssetGetResult
import dev.pi.remote.protocol.CanvasAssetUploadParams
import dev.pi.remote.protocol.CanvasAssetUploadResult
import dev.pi.remote.protocol.CanvasBoardBg
import dev.pi.remote.protocol.CanvasCloseParams
import dev.pi.remote.protocol.CanvasCloseResult
import dev.pi.remote.protocol.CanvasCreateParams
import dev.pi.remote.protocol.CanvasCreateResult
import dev.pi.remote.protocol.CanvasEphemeralFrame
import dev.pi.remote.protocol.CanvasListParams
import dev.pi.remote.protocol.CanvasListResult
import dev.pi.remote.protocol.CanvasNodeWire
import dev.pi.remote.protocol.CanvasOpenParams
import dev.pi.remote.protocol.CanvasOpenResult
import dev.pi.remote.protocol.CanvasPageFrame
import dev.pi.remote.protocol.CanvasPatchBody
import dev.pi.remote.protocol.CanvasPatchParams
import dev.pi.remote.protocol.CanvasPatchResult
import dev.pi.remote.protocol.CanvasStroke
import dev.pi.remote.protocol.CanvasUnwatchParams
import dev.pi.remote.protocol.CanvasCaptureRespondParams
import dev.pi.remote.protocol.LinkConfigureParams
import dev.pi.remote.protocol.LinkConfigureResult
import dev.pi.remote.protocol.TransferDownloadChunkParams
import dev.pi.remote.protocol.TransferDownloadChunkResult
import dev.pi.remote.protocol.TransferUploadChunkParams
import dev.pi.remote.protocol.TransferUploadChunkResult
import dev.pi.remote.protocol.CapabilityList
import dev.pi.remote.protocol.CapabilitySetParams
import dev.pi.remote.protocol.CapabilitySetResult
import dev.pi.remote.protocol.CreateParams
import dev.pi.remote.protocol.CreateResult
import dev.pi.remote.protocol.DeleteResult
import dev.pi.remote.protocol.DequeueParams
import dev.pi.remote.protocol.FileReadParams
import dev.pi.remote.protocol.FileReadResult
import dev.pi.remote.protocol.HostBrowseParams
import dev.pi.remote.protocol.HostBrowseResult
import dev.pi.remote.protocol.PurgeGetParams
import dev.pi.remote.protocol.PurgeSend
import dev.pi.remote.protocol.PurgeSetParams
import dev.pi.remote.protocol.PurgeStateResult
import dev.pi.remote.protocol.RenameParams
import dev.pi.remote.protocol.RenameResult
import dev.pi.remote.protocol.UsageSummaryParams
import dev.pi.remote.protocol.UsageSummaryResult
import dev.pi.remote.protocol.Cursor
import dev.pi.remote.protocol.ModelListResult
import dev.pi.remote.protocol.ModelSetParams
import dev.pi.remote.protocol.ModelSetResult
import dev.pi.remote.protocol.OpenParams
import dev.pi.remote.protocol.OpenResult
import dev.pi.remote.protocol.PageParams
import dev.pi.remote.protocol.PageResult
import dev.pi.remote.protocol.ProjectList
import dev.pi.remote.protocol.SendParams
import dev.pi.remote.protocol.SendResult
import dev.pi.remote.protocol.SessionKeyParams
import dev.pi.remote.protocol.SessionList
import dev.pi.remote.protocol.ThinkingSetParams
import dev.pi.remote.protocol.AttachmentGetParams
import dev.pi.remote.protocol.AttachmentGetResult
import dev.pi.remote.protocol.UploadParams
import dev.pi.remote.protocol.UploadResult
import dev.pi.remote.protocol.ThinkingSetResult
import dev.pi.remote.protocol.ToolDetailParams
import dev.pi.remote.protocol.ToolDetailResult
import dev.pi.remote.protocol.UiCancelParams
import dev.pi.remote.protocol.UiResponse
import dev.pi.remote.protocol.WatchListParams

/** Typed facade over [HostConnection] — one function per gateway method. */
class RemoteApi(private val c: HostConnection) {
    suspend fun projectList() = c.typedCall("project.list", Empty.serializer(), Empty(), ProjectList.serializer())
    suspend fun projects() = projectList().projects
    suspend fun browseHostDir(path: String? = null, dotfiles: Boolean = false) =
        c.typedCall("host.browseDir", HostBrowseParams.serializer(), HostBrowseParams(path, dotfiles.takeIf { it }), HostBrowseResult.serializer())
    suspend fun watchList(projectId: String? = null) = c.typedCall("session.watchList", WatchListParams.serializer(), WatchListParams(projectId), SessionList.serializer()).sessions
    suspend fun open(sessionKey: String, cursor: Cursor?) = c.typedCall("session.open", OpenParams.serializer(), OpenParams(sessionKey, cursor), OpenResult.serializer())
    suspend fun close(sessionKey: String) = c.typedCall("session.close", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), Empty.serializer())
    suspend fun page(sessionKey: String, before: String, limit: Int = 20) = c.typedCall("turn.page", PageParams.serializer(), PageParams(sessionKey, before, limit), PageResult.serializer())
    suspend fun toolDetail(sessionKey: String, toolCallId: String) = c.typedCall("turn.toolDetail", ToolDetailParams.serializer(), ToolDetailParams(sessionKey, toolCallId), ToolDetailResult.serializer())
    suspend fun send(
        sessionKey: String, text: String, mode: String, clientMessageId: String, agentPurge: PurgeSend? = null,
        canvasBoardId: String? = null,
    ) = c.typedCall("turn.send", SendParams.serializer(),
        SendParams(sessionKey, text, mode, clientMessageId, agentPurge, canvasBoardId), SendResult.serializer())
    suspend fun abort(sessionKey: String) = c.typedCall("turn.abort", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), AbortResult.serializer())
    suspend fun commands(sessionKey: String) = c.typedCall("command.list", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), CommandListResult.serializer()).commands
    suspend fun listFiles(sessionKey: String, path: String, dotfiles: Boolean = false) =
        c.typedCall("file.list", FileListParams.serializer(), FileListParams(sessionKey, path, dotfiles.takeIf { it }), FileListResult.serializer())
    suspend fun searchFiles(sessionKey: String, query: String) =
        c.typedCall("file.search", FileSearchParams.serializer(), FileSearchParams(sessionKey, query), FileSearchResult.serializer()).entries
    suspend fun readFile(sessionKey: String, path: String) =
        c.typedCall("file.read", FileReadParams.serializer(), FileReadParams(sessionKey, path), FileReadResult.serializer())
    suspend fun usageSummary(days: Int = 30) =
        c.typedCall("usage.summary", UsageSummaryParams.serializer(), UsageSummaryParams(days), UsageSummaryResult.serializer())
    suspend fun branches(sessionKey: String) = c.typedCall("session.branches", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), BranchesResult.serializer()).branches
    suspend fun switchBranch(sessionKey: String, leafId: String) = c.typedCall("session.switchBranch", SwitchBranchParams.serializer(), SwitchBranchParams(sessionKey, leafId), Empty.serializer())
    suspend fun fork(sessionKey: String, anchor: String) = c.typedCall("session.fork", RewindParams.serializer(), RewindParams(sessionKey, anchor), ForkResult.serializer())
    suspend fun rewind(sessionKey: String, anchor: String) = c.typedCall("turn.rewind", RewindParams.serializer(), RewindParams(sessionKey, anchor), RewindResult.serializer())
    suspend fun reviewDiff(sessionKey: String, scope: String, turnId: String? = null, path: String? = null) =
        c.typedCall("review.diff", ReviewDiffParams.serializer(), ReviewDiffParams(sessionKey, scope, turnId, path), ReviewDiffResult.serializer())
    suspend fun stats(sessionKey: String) = c.typedCall("session.stats", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), SessionStatsResult.serializer())
    suspend fun dequeue(sessionKey: String, index: Int? = null) =
        c.typedCall("turn.dequeue", DequeueParams.serializer(), DequeueParams(sessionKey, index), DequeueResult.serializer())
    suspend fun create(projectId: String, capabilities: List<String>? = null) = c.typedCall("session.create", CreateParams.serializer(), CreateParams(projectId, capabilities), CreateResult.serializer())
    suspend fun renameSession(sessionKey: String, title: String) = c.typedCall("session.rename", RenameParams.serializer(), RenameParams(sessionKey, title), RenameResult.serializer())
    suspend fun deleteSession(sessionKey: String) = c.typedCall("session.delete", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), DeleteResult.serializer())
    suspend fun models(sessionKey: String) = c.typedCall("model.list", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), ModelListResult.serializer())
    suspend fun setModel(sessionKey: String, modelId: String) = c.typedCall("model.set", ModelSetParams.serializer(), ModelSetParams(sessionKey, modelId), ModelSetResult.serializer())
    /** Uploads can be several MB: give them a longer timeout than ordinary calls. */
    suspend fun upload(name: String, mime: String, base64: String) =
        c.typedCall("attachment.upload", UploadParams.serializer(), UploadParams(name, mime, base64), UploadResult.serializer(), timeoutMs = 60_000)
    suspend fun attachment(path: String) =
        c.typedCall("attachment.get", AttachmentGetParams.serializer(), AttachmentGetParams(path), AttachmentGetResult.serializer(), timeoutMs = 60_000)
    suspend fun setThinking(sessionKey: String, level: String) = c.typedCall("thinking.set", ThinkingSetParams.serializer(), ThinkingSetParams(sessionKey, level), ThinkingSetResult.serializer())
    suspend fun capabilities(sessionKey: String) = c.typedCall("capability.list", SessionKeyParams.serializer(), SessionKeyParams(sessionKey), CapabilityList.serializer()).capabilities
    suspend fun setCapability(sessionKey: String, id: String, on: Boolean) = c.typedCall("capability.set", CapabilitySetParams.serializer(), CapabilitySetParams(sessionKey, id, on), CapabilitySetResult.serializer())
    suspend fun purge(sessionKey: String? = null) = c.typedCall("purge.get", PurgeGetParams.serializer(), PurgeGetParams(sessionKey), PurgeStateResult.serializer())
    suspend fun setPurge(sessionKey: String, enabled: Boolean, personaId: String? = null, mode: String? = null) =
        c.typedCall("purge.set", PurgeSetParams.serializer(), PurgeSetParams(sessionKey, enabled, personaId, mode), PurgeStateResult.serializer())
    suspend fun cacheWarming() = c.typedCall("settings.cacheWarming.get", Empty.serializer(), Empty(), CacheWarmingValue.serializer()).mode
    suspend fun setCacheWarming(mode: String) = c.typedCall("settings.cacheWarming.set", CacheWarmingValue.serializer(), CacheWarmingValue(mode), CacheWarmingValue.serializer()).mode
    suspend fun respondUi(response: UiResponse) = c.typedCall("ui.respond", UiResponse.serializer(), response, Accepted.serializer()).accepted
    suspend fun cancelUi(id: String) = c.typedCall("ui.cancel", UiCancelParams.serializer(), UiCancelParams(id), Accepted.serializer()).accepted

    // ── Spatial Canvas RPCs ──
    suspend fun canvasList(sessionKey: String, allSessions: Boolean? = null) =
        c.typedCall("canvas.list", CanvasListParams.serializer(), CanvasListParams(sessionKey, allSessions), CanvasListResult.serializer())
    suspend fun canvasOpen(sessionKey: String, boardId: String, cursor: Cursor? = null) =
        c.typedCall("canvas.open", CanvasOpenParams.serializer(), CanvasOpenParams(sessionKey, boardId, cursor), CanvasOpenResult.serializer())
    suspend fun canvasUnwatch(boardId: String? = null) =
        c.typedCall("canvas.unwatch", CanvasUnwatchParams.serializer(), CanvasUnwatchParams(boardId), Empty.serializer())
    suspend fun canvasCreate(
        sessionKey: String,
        title: String,
        boardId: String? = null,
        subtitle: String? = null,
        pinned: Boolean? = null,
        background: CanvasBoardBg? = null,
        nodes: List<CanvasNodeWire>? = null,
        pages: List<CanvasPageFrame>? = null,
        strokes: List<CanvasStroke>? = null,
        watch: Boolean? = null,
    ) = c.typedCall(
        "canvas.create",
        CanvasCreateParams.serializer(),
        CanvasCreateParams(sessionKey, boardId, title, subtitle, pinned, background, nodes, pages, strokes, watch),
        CanvasCreateResult.serializer(),
    )
    suspend fun canvasPatch(sessionKey: String, boardId: String, patch: CanvasPatchBody) =
        c.typedCall("canvas.patch", CanvasPatchParams.serializer(), CanvasPatchParams(sessionKey, boardId, patch), CanvasPatchResult.serializer())
    suspend fun canvasClose(sessionKey: String, boardId: String? = null, clearNonPinned: Boolean? = null) =
        c.typedCall("canvas.close", CanvasCloseParams.serializer(), CanvasCloseParams(sessionKey, boardId, clearNonPinned), CanvasCloseResult.serializer())
    suspend fun canvasUploadAsset(sessionKey: String, name: String, mime: String, base64: String) =
        c.typedCall("canvas.asset.upload", CanvasAssetUploadParams.serializer(), CanvasAssetUploadParams(sessionKey, name, mime, base64), CanvasAssetUploadResult.serializer(), timeoutMs = 90_000)
    suspend fun canvasGetAsset(sessionKey: String, path: String) =
        c.typedCall("canvas.asset.get", CanvasAssetGetParams.serializer(), CanvasAssetGetParams(sessionKey, path), CanvasAssetGetResult.serializer(), timeoutMs = 60_000)
    suspend fun canvasEphemeral(frame: CanvasEphemeralFrame) =
        c.typedCall("canvas.ephemeral", CanvasEphemeralFrame.serializer(), frame, Accepted.serializer(), timeoutMs = 5_000).accepted
    suspend fun canvasCaptureRespond(requestId: String, mime: String? = null, base64: String? = null) =
        c.typedCall("canvas.capture.respond", CanvasCaptureRespondParams.serializer(), CanvasCaptureRespondParams(requestId, mime, base64), Accepted.serializer(), timeoutMs = 30_000).accepted

    // ── Adaptive Link & Resumable Chunked Transfers ──
    suspend fun linkConfigure(tier: Int, rttMs: Int? = null, patchFlushMs: Int? = null) =
        c.typedCall("link.configure", LinkConfigureParams.serializer(), LinkConfigureParams(tier, rttMs, patchFlushMs), LinkConfigureResult.serializer(), timeoutMs = 10_000)

    suspend fun uploadChunk(params: TransferUploadChunkParams) =
        c.typedCall("transfer.uploadChunk", TransferUploadChunkParams.serializer(), params, TransferUploadChunkResult.serializer(), timeoutMs = 45_000)

    suspend fun downloadChunk(params: TransferDownloadChunkParams) =
        c.typedCall("transfer.downloadChunk", TransferDownloadChunkParams.serializer(), params, TransferDownloadChunkResult.serializer(), timeoutMs = 45_000)
}
