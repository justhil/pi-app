import { z } from 'zod'
import { referenceSpansSchema } from '../../../packages/shared/workbench-reference.ts'
import {
  ACCENT_PRESENCES,
  BACKDROP_PRESETS,
  FRAME_STYLES,
  MESSAGE_STYLES,
  normalizeFontName,
  SHIKI_THEME_IDS,
  SURFACE_MATERIALS,
  THEME_DENSITIES,
  WINDOW_MATERIALS,
} from '../../../packages/shared/custom-theme.ts'
import { ICON_THEMES } from '../../../packages/shared/icon-theme.ts'
import { BROWSER_SEARCH_ENGINE_IDS, type BrowserSearchEngine } from '../../../packages/shared/browser-types.ts'
import {
  AGENT_PURGE_MODES,
  PURGE_CIPHER_LEVELS,
  PURGE_HISTORY_MODES,
  PURGE_THINKING_GUIDANCES,
} from '../../../packages/shared/agent-purge.ts'
import { CAPABILITY_IDS } from '../../../packages/shared/capabilities.ts'
import { TIMELINE_USER_MESSAGE_STYLES } from '../../../packages/shared/timeline-settings.ts'
import { normalizeUiCustomization } from '../../../packages/shared/ui-customization.ts'

export const shellOpenPathSchema = z.object({
  path: z.string(),
})

export const shellShowItemSchema = z.object({
  path: z.string(),
})

export const workspaceFsListDirSchema = z.object({
  workspaceRoot: z.string(),
  path: z.string().optional(),
  includeDotfiles: z.boolean().optional(),
})

export const workspaceFsSearchSchema = z.object({
  workspaceRoot: z.string().min(1),
  query: z.string().max(512),
  maxResults: z.number().int().min(1).max(20).optional(),
})

export const workspaceFsReadTextSchema = z.object({
  snapshot: z.boolean().optional(),
  workspaceRoot: z.string(),
  path: z.string(),
  maxBytes: z.number().optional(),
})

export const workspaceFsRenameSchema = z.object({
  workspaceRoot: z.string(),
  relativePath: z.string(),
  newName: z.string(),
})

export const workspaceFsCreateSchema = z.object({
  workspaceRoot: z.string().min(1),
  relativePath: z.string().min(1),
  isDirectory: z.boolean().optional(),
})

export const sessionCompactSchema = z.object({
  sessionId: z.string().optional(),
  sessionFile: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1).optional(),
  customInstructions: z.string().optional(),
}).strict()

export const sessionExportSchema = z.object({
  format: z.enum(['json', 'markdown', 'html']).optional(),
  sessionFile: z.string().optional(),
})

export const sessionNavigateTreeSchema = z.object({
  targetId: z.string().min(1),
  sessionFile: z.string().optional(),
  summarize: z.boolean().optional(),
  label: z.string().optional(),
  abortIfBusy: z.boolean().optional(),
})

export const sessionTreeSchema = z
  .object({
    sessionFile: z.string().trim().min(1).optional(),
    workspaceId: z.string().trim().min(1).optional(),
  })
  .strict()

export const sessionGetMessagesSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    /** After navigateTree: force branch tip so history matches rewound leaf */
    leafId: z.string().nullable().optional(),
  })
  .strict()

export const sessionNewSchema = z.object({
  workspaceId: z.string().min(1),
})

export const sessionDeleteSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
  })
  .strict()

export const sessionEditMessageSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1).optional(),
    entryId: z.string().trim().min(1).max(256),
    text: z.string().max(1_000_000),
  })
  .strict()

export const sessionPrepareSchema = z.object({
  sessionFile: z.string().min(1),
  bind: z.boolean().optional(),
})

export const contextPreviewSchema = z
  .object({
    sessionFile: z.string().trim().min(1),
    workspaceId: z.string().trim().min(1),
  })
  .strict()

export const workspaceOpenSchema = z.object({
  path: z.string().min(1),
  awaitWorker: z.boolean().optional(),
})

export const workspaceSandboxDeleteSchema = z.object({
  path: z.string().min(1),
})

export const purgeStrategyPatchSchema = z
  .object({
    primerEnabled: z.boolean().optional(),
    scrubHistory: z.boolean().optional(),
    thinkingGuidance: z.enum(PURGE_THINKING_GUIDANCES).optional(),
    historyMode: z.enum(PURGE_HISTORY_MODES).optional(),
    toolOutputRelay: z.boolean().optional(),
    cipherLevel: z.enum(PURGE_CIPHER_LEVELS).optional(),
    autoRetry: z.boolean().optional(),
  })
  .strict()

export const promptTextSchema = z.object({
  text: z.string(),
  references: referenceSpansSchema.optional(),
  sessionFile: z.string().optional(),
  /** Session capabilities switched on in the composer; omitted = leave the worker's set unchanged. */
  capabilities: z.array(z.enum(CAPABILITY_IDS)).max(8).optional(),
  /** First-turn Agent Purge activation for a brand-new conversation (ignored on existing sessions). */
  agentPurge: z
    .object({
      enabled: z.boolean(),
      personaId: z.string().max(128).optional(),
      mode: z.enum(AGENT_PURGE_MODES).optional(),
      strategy: purgeStrategyPatchSchema.optional(),
    })
    .optional(),
})

const CLIPBOARD_IMAGE_MAX_BYTES = 64 * 1024 * 1024

export const clipboardWriteTempImageSchema = z
  .object({
    data: z.string().min(1),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']),
  })
  .superRefine((req, ctx) => {
    const bytes = Buffer.from(req.data, 'base64')
    if (bytes.length > CLIPBOARD_IMAGE_MAX_BYTES) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'image too large', path: ['data'] })
    }
  })

export const clipboardReadTempImageSchema = z.object({
  path: z.string().min(1),
})

export const piSettingsSetSchema = z.object({
  patch: z.record(z.unknown()),
})

export const shellReadImagePreviewSchema = z.object({
  workspaceRoot: z.string().min(1),
  path: z.string().min(1),
})

export const reviewMutationSchema = z.object({
  cwd: z.string().optional(),
  files: z
    .array(
      z.object({
        path: z.string(),
        hunkPatches: z.array(z.string()),
      }),
    )
    .optional(),
})

export const sdkInstallSchema = z.object({
  version: z.string().min(1),
})

const hexColorSchema = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/)
const fontNameSchema = z
  .string()
  .max(80)
  .refine((value) => normalizeFontName(value) === value, 'invalid local font name')

const themeVariantSchema = z
  .object({
    preset: z.string().nullable(),
    accent: hexColorSchema,
    surface: hexColorSchema,
    ink: hexColorSchema,
    contrast: z.number().min(0).max(100),
    fontUi: fontNameSchema.nullable(),
    fontCode: fontNameSchema.nullable(),
    translucentSidebar: z.boolean(),
    diffAdded: hexColorSchema.optional(),
    diffRemoved: hexColorSchema.optional(),
    colors: z
      .object({
        sidebar: hexColorSchema.optional(),
        chat: hexColorSchema.optional(),
        userBubble: hexColorSchema.optional(),
        codeBg: hexColorSchema.optional(),
        border: hexColorSchema.optional(),
        frame: hexColorSchema.optional(),
      })
      .strict()
      .optional(),
    fontDisplay: fontNameSchema.nullable().optional(),
    proseFont: z.enum(['ui', 'display']).optional(),
    chatFontSize: z.number().min(12).max(18).optional(),
    chatLineHeight: z.number().min(1.3).max(2).optional(),
    radius: z.number().min(0).max(20).optional(),
    shadow: z.number().min(0).max(100).optional(),
    frameStyle: z.enum(FRAME_STYLES).optional(),
    messageStyle: z.enum(MESSAGE_STYLES).optional(),
    contentWidth: z.union([z.literal(0), z.number().min(640).max(1400)]).optional(),
    density: z.enum(THEME_DENSITIES).optional(),
    accentPresence: z.enum(ACCENT_PRESENCES).optional(),
    surfaceMaterial: z.enum(SURFACE_MATERIALS).optional(),
    windowMaterial: z.enum(WINDOW_MATERIALS).optional(),
    glassRefraction: z.number().min(0).max(48).optional(),
    glassFrost: z.number().min(0).max(28).optional(),
    glassTintAlpha: z.number().min(0.15).max(0.96).optional(),
    glassSpecular: z.number().min(0).max(1).optional(),
    glassDispersion: z.boolean().optional(),
    backdropPreset: z.enum(BACKDROP_PRESETS).optional(),
    backdropIntensity: z.number().min(0.05).max(1).optional(),
    codeTheme: z.enum(SHIKI_THEME_IDS).optional(),
  })
  .strict()

const paneMaterialSchema = z.enum(['frosted', 'glass', 'clear'])

const backgroundImageSchema = z
  .object({
    file: z.string().regex(/^[a-f0-9]{16,64}\.(png|jpe?g|webp|gif|avif)$/),
    opacity: z.number().min(0.05).max(1),
    blur: z.number().min(0).max(24),
    uiOpacity: z.number().min(0.15).max(1),
    fit: z.enum(['cover', 'contain', 'tile', 'center']),
    position: z.enum(['center', 'top', 'bottom']),
    brightness: z.number().min(0.4).max(1.3).optional(),
    saturation: z.number().min(0).max(1.6).optional(),
    vignette: z.boolean().optional(),
    material: paneMaterialSchema.optional(),
    paneBlur: z.number().min(0).max(40).optional(),
    fullCover: z.boolean().optional(),
    content: z.object({ uiOpacity: z.number().min(0.15).max(1), paneBlur: z.number().min(0).max(40), material: paneMaterialSchema }).strict().optional(),
  })
  .strict()

const settingsValueSchemas: Record<string, z.ZodTypeAny> = {
  theme: z.enum(['light', 'dark', 'system']),
  iconTheme: z.enum(ICON_THEMES),
  customTheme: z
    .object({ light: themeVariantSchema.optional(), dark: themeVariantSchema.optional() })
    .strict()
    .nullable(),
  customCssOverride: z.object({ enabled: z.boolean(), css: z.string() }).strict(),
  background: z
    .object({
      shared: z.boolean(),
      light: backgroundImageSchema.optional(),
      dark: backgroundImageSchema.optional(),
    })
    .strict(),
  language: z.enum(['zh', 'en', 'ru', 'ja']),
  currentProject: z.string().nullable(),
  recentProjects: z.array(z.string()),
  recentProjectsFixedOrder: z.boolean(),
  autoOpenLastProject: z.boolean(),
  autoCheckRegistryUpdates: z.boolean(),
  includePrereleaseUpdates: z.boolean(),
  ignoredUpdateVersion: z.string(),
  alertSoundEnabled: z.boolean(),
  alertNotificationEnabled: z.boolean(),
  alertOnExtensionUi: z.boolean(),
  alertOnRunIdle: z.boolean(),
  alertOnBackgroundRunIdle: z.boolean(),
  alertOnRunFailed: z.boolean(),
  completionNotificationTimeoutSeconds: z.number().int().min(5).max(60),
  completionNotificationPreview: z.enum(['response', 'fixed']),
  completionNotificationOnlyWhenUnfocused: z.boolean(),
  completionNotificationDndUntil: z.number().nullable(),
  completionNotificationDelivery: z.enum(['auto', 'custom', 'system']),
  maxSessionWorkers: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sessionWorkerIdleTimeoutMinutes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  timelineMaxAutoExpandedTools: z.number().int().min(0).max(50),
  timelineVisibleTurns: z.number().int().min(1).max(200),
  timelineUserMessageStyle: z.enum(TIMELINE_USER_MESSAGE_STYLES),
  uiCustomization: z.record(z.string(), z.unknown()).transform((v) => normalizeUiCustomization(v)),
  rightPanelPrefs: z.record(z.boolean()),
  rightPanelOrder: z.array(z.string()),
  sessionDisplayNames: z.record(z.string()),
  projectDisplayNames: z.record(z.string()),
  pinnedSessions: z.array(z.string().max(2048)).max(500),
  pinnedSessionMeta: z.record(
    z.object({
      sessionFile: z.string().max(2048),
      sessionId: z.string().max(256),
      workspacePath: z.string().max(2048),
      title: z.string().max(500),
      kind: z.enum(['project', 'sandbox']),
      pinnedAt: z.number(),
    }),
  ),
  hiddenWorktrees: z.array(z.string()),
  extensionOverrides: z.record(z.boolean()),
  skillOverrides: z.record(z.boolean()),
  skillPresentation: z.record(z.object({ alias: z.string().optional(), icon: z.string().optional() }).strict()),
  extensionConfigs: z.record(z.record(z.unknown())),
  panelWidths: z
    .object({ sidebar: z.number(), right: z.number() })
    .nullable(),
  windowBounds: z
    .object({ width: z.number(), height: z.number(), x: z.number().optional(), y: z.number().optional() })
    .nullable(),
  sessionCapabilities: z.record(z.array(z.enum(CAPABILITY_IDS)).max(8)),
  agentPurgeConfig: z.record(z.unknown()),
  purgedSessions: z.record(z.record(z.unknown())),
  promptPolish: z
    .object({
      model: z.string().trim().min(1).max(200),
      defaultStyle: z.enum(['concise', 'structured', 'clarify', 'deep']),
      includeContext: z.boolean(),
    })
    .strict(),
  browserSearchEngine: z.enum(BROWSER_SEARCH_ENGINE_IDS as [BrowserSearchEngine, ...BrowserSearchEngine[]]),
  browserDownloader: z.enum(['auto', 'electron']),
  browserAria2Path: z.string().max(4096),
  browserAgentCdp: z.enum(['auto', 'off']),
  browserDownloadConnections: z.number().int().min(1).max(16),
  agentRuntime: z
    .object({
      mode: z.enum(['host', 'wsl']),
      distro: z.string().nullable(),
    })
    .strict(),
}

export const settingsSetSchema = z
  .object({
    key: z.string().min(1),
    value: z.unknown(),
  })
  .superRefine((req, ctx) => {
    const schema = settingsValueSchemas[req.key]
    if (!schema) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'unknown settings key', path: ['key'] })
      return
    }
    const parsed = schema.safeParse(req.value)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ ...issue, path: ['value', ...issue.path] })
      }
    }
  })

/** Terminal-pi commands run against an open session (`!`, export, info, import, share). */
export const sessionCliSchema = z.object({
  sessionFile: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const sessionBashSchema = z.object({
  sessionFile: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1).optional(),
  command: z.string().trim().min(1).max(20_000),
  excludeFromContext: z.boolean().optional(),
}).strict()

export const sessionExportFileSchema = z.object({
  sessionFile: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1).optional(),
  format: z.enum(['html', 'jsonl']),
}).strict()

export const providerAuthLoginSchema = z.object({
  providerId: z.string().trim().min(1),
  type: z.enum(['api_key', 'oauth']),
}).strict()

export const providerAuthStepSchema = z.object({ loginId: z.string().trim().min(1) }).strict()

export const providerAuthRespondSchema = z.object({
  loginId: z.string().trim().min(1),
  promptId: z.string().trim().min(1),
  value: z.string().max(20_000).nullable(),
}).strict()

export const providerAuthLogoutSchema = z.object({ providerId: z.string().trim().min(1) }).strict()

/** `pi install|remove <source>`: npm:, git:, a URL or a local path; never an option flag. */
const packageSourceSchema = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .refine((v) => !v.startsWith('-') && !/[\r\n\0]/.test(v), { message: 'Invalid package source' })

export const extensionDeleteSchema = z.object({
  extensionId: z.string().trim().min(1).max(300),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const packageScopeSchema = z.object({ workspaceId: z.string().trim().min(1).optional() }).strict()

export const packageInstallSchema = z.object({
  source: packageSourceSchema,
  scope: z.enum(['global', 'project']),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const packageUpdateSchema = z.object({
  source: packageSourceSchema.optional(),
  workspaceId: z.string().trim().min(1).optional(),
}).strict()

export const packageSearchSchema = z.object({ query: z.string().max(200) }).strict()

export const promptPolishStartSchema = z
  .object({
    polishId: z.string().trim().min(1).max(120),
    draftContextKey: z.string().trim().min(1).max(2048),
    encodedDraft: z.string().min(1).max(40_000),
    anchorLegend: z.array(z.string().max(500)).max(64),
    stagedImageNames: z.array(z.string().max(260)).max(24),
    language: z.enum(['zh', 'en', 'ru', 'ja']),
    style: z.enum(['concise', 'structured', 'clarify', 'deep']),
    modelOverride: z.string().max(200).optional(),
    sessionModel: z.string().max(200).nullable().optional(),
    sessionFile: z.string().max(2048).nullable().optional(),
    workspaceId: z.string().max(2048).nullable().optional(),
    recentMessages: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant', 'summary']),
            text: z.string().max(1_500),
            tools: z.array(z.string().max(200)).max(16).optional(),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    includeContext: z.boolean().optional(),
    proseChars: z.number().int().min(0).max(50_000).optional(),
  })
  .strict()

export const promptPolishCancelSchema = z
  .object({
    polishId: z.string().trim().min(1).max(120),
  })
  .strict()
