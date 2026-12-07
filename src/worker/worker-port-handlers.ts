import type { WorkerIncomingMessage } from './worker-port-types.js'
import type { WorkerReply } from './worker-handler-types.js'
import * as Turn from './handlers/worker-handlers-turn.js'
import * as Session from './handlers/worker-handlers-session.js'
import * as Catalog from './handlers/worker-handlers-catalog.js'
import * as PiSettings from './handlers/worker-handlers-pi-settings.js'
import * as Cli from './handlers/worker-handlers-cli.js'
import * as Polish from './handlers/worker-handlers-polish.js'
import { handleSetCapabilities } from './worker-capabilities.js'
import {
  handleInspectBackgroundTask,
  handleKillBackgroundTask,
  handleListBackgroundTasks,
} from './worker-background-tasks.js'
import { handleReloadModelRouters } from './worker-model-routers.js'
import { handleBrowserToolResponse } from './worker-browser-tools.js'
import { handleCanvasToolResponse } from './worker-canvas-tools.js'

const dispatch: Record<string, (msg: WorkerIncomingMessage, reply: WorkerReply) => Promise<void>> = {
  'init': Turn.handleInit,
  'prompt': Turn.handlePrompt,
  'abort': Turn.handleAbort,
  'steer': Turn.handleSteer,
  'followUp': Turn.handleFollowup,
  'clearQueue': Turn.handleClearqueue,
  'extension-ui-response': Turn.handleExtensionUiResponse,
  'extension-ui-cancel': Turn.handleExtensionUiCancel,
  'dispose': Turn.handleDispose,
  'ping': Turn.handlePing,
  'setModel': Session.handleSetmodel,
  'setThinkingLevel': Session.handleSetthinkinglevel,
  'setCapabilities': handleSetCapabilities,
  'listBackgroundTasks': handleListBackgroundTasks,
  'inspectBackgroundTask': handleInspectBackgroundTask,
  'killBackgroundTask': handleKillBackgroundTask,
  'reloadModelRouters': handleReloadModelRouters,
  'browser-tool-response': handleBrowserToolResponse,
  'canvas-tool-response': handleCanvasToolResponse,
  'newSession': Session.handleNewsession,
  'listSessions': Session.handleListsessions,
  'loadSession': Session.handleLoadsession,
  'sessionRenameFile': Session.handleSessionrenamefile,
  'sessionEditMessage': Session.handleSessioneditmessage,
  'sessionDeleteFile': Session.handleSessiondeletefile,
  'getSessionTree': Session.handleGetsessiontree,
  'navigateTree': Session.handleNavigatetree,
  'fork': Session.handleFork,
  'clone': Session.handleClone,
  'getForkMessages': Session.handleGetforkmessages,
  'compact': Session.handleCompact,
  'runExtensionCommand': Session.handleRunextensioncommand,
  'getMessages': Session.handleGetmessages,
  'reloadModels': Catalog.handleReloadmodels,
  'getModels': Catalog.handleGetmodels,
  'getClassifierModels': Catalog.handleGetclassifiermodels,
  'getModelSettingsSnapshot': Catalog.handleGetmodelsettingssnapshot,
  'getCommands': Catalog.handleGetcommands,
  'getSessionContextPreview': Catalog.handleGetsessioncontextpreview,
  'getSkillsList': Catalog.handleGetskillslist,
  'applySkillOverrides': Catalog.handleApplyskilloverrides,
  'writeSkillDescription': Catalog.handleWriteskilldescription,
  'transferSkill': Catalog.handleTransferskill,
  'skillDeleteTarget': Catalog.handleSkilldeletetarget,
  'getPromptTemplatesList': Catalog.handleGetprompttemplateslist,
  'getContextPrompts': Catalog.handleGetcontextprompts,
  'reloadResources': Catalog.handleReloadresources,
  'refreshAdapters': Catalog.handleRefreshadapters,
  'getExtensionCapabilities': Catalog.handleGetextensioncapabilities,
  'getCommandCompletions': Catalog.handleGetcommandcompletions,
  'getState': Catalog.handleGetstate,
  'getPiSettings': PiSettings.handleGetpisettings,
  'setPiSettings': PiSettings.handleSetpisettings,
  'applyHttpConnectTimeout': PiSettings.handleApplyhttpconnecttimeout,
  'runBash': Cli.handleRunBash,
  'abortBash': Cli.handleAbortBash,
  'exportSession': Cli.handleExportSession,
  'sessionInfo': Cli.handleSessionInfo,
  'lastAssistantText': Cli.handleLastAssistantText,
  'importSession': Cli.handleImportSession,
  'shareSession': Cli.handleShareSession,
  'promptPolishStart': Polish.handlePromptPolishStart,
  'promptPolishCancel': Polish.handlePromptPolishCancel,
}

export async function handleWorkerPortMessage(
  msg: WorkerIncomingMessage,
  reply: WorkerReply,
): Promise<void> {
  try {
    const type = msg.type
    const handler = type ? dispatch[type] : undefined
    if (!handler) {
      reply({ type: 'error', error: `Unknown message type: ${String(type)}` })
      return
    }
    await handler(msg, reply)
  } catch (error) {
    reply({ type: 'error', error: String(error), stack: (error as Error)?.stack })
  }
}
