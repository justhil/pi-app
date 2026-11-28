import { SshSettingsSection } from '@renderer/features/ssh/ssh-panel'
import { useSettingsDraft } from './settings-draft-context'

/** Settings → Connections → SSH remote: the one place that manages SSH hosts. */
export function SshSettingsPage() {
  const { setAgentRuntime } = useSettingsDraft()
  return <SshSettingsSection onRuntimeSynced={setAgentRuntime} />
}
