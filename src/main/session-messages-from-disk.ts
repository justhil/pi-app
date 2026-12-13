import { buildTimelinePageFromSessionFile, type SessionTimelinePage } from '@shared/session-jsonl-timeline'
import { extractBranchTouchedFiles, timelineItemsFromBranchPath } from '../worker/worker-timeline.js'
import { prepareAdapterCatalog } from '../extension-compat/adapter-loader'
import { backgroundExitMessageTypes } from '../extension-compat/status-bar-adapters'

/** Preview timeline from JSONL without a live Worker RPC (same branch/leaf rules as Worker getMessages). */
export type DiskSessionMessages = SessionTimelinePage

export async function getSessionMessagesFromDisk(
  sessionFile: string,
  offset?: number,
  limit?: number,
  leafId?: string | null,
  activeSdkPath?: string | null,
  projectDir?: string,
): Promise<DiskSessionMessages> {
  // An unreadable adapter directory must not prevent opening history; fall back to the last snapshot.
  await prepareAdapterCatalog(projectDir).catch(() => undefined)
  return buildTimelinePageFromSessionFile(
    sessionFile,
    { offset, limit, leafId, activeSdkPath, statusMessageTypes: backgroundExitMessageTypes(projectDir) },
    timelineItemsFromBranchPath,
    extractBranchTouchedFiles,
  )
}