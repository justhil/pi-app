import { useTranslation } from 'react-i18next'
import { Activity, ExternalLink, FileText, Upload } from '@renderer/components/icons'
import { exportSession, importSession, shareSession, showSessionInfo } from './cli-actions'

const itemCls = 'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]'

/** Session menu entries for the terminal-pi commands /session, /export, /share and /import. */
export function SessionCliMenuItems({ onPick }: { onPick: () => void }) {
  const { t } = useTranslation()
  const items = [
    { key: 'info', icon: Activity, label: t('composer:cli.menu.info'), run: () => showSessionInfo() },
    { key: 'html', icon: FileText, label: t('composer:cli.menu.exportHtml'), run: () => exportSession('html') },
    { key: 'jsonl', icon: FileText, label: t('composer:cli.menu.exportJsonl'), run: () => exportSession('jsonl') },
    { key: 'share', icon: ExternalLink, label: t('composer:cli.menu.share'), run: () => shareSession() },
    { key: 'import', icon: Upload, label: t('composer:cli.menu.import'), run: () => importSession() },
  ]
  return (
    <>
      {items.map(({ key, icon: Icon, label, run }) => (
        <button
          key={key}
          type="button"
          role="menuitem"
          data-pi-slot={`session-menu-${key}`}
          onClick={() => {
            onPick()
            void run()
          }}
          className={itemCls}
        >
          <Icon className="h-3.5 w-3.5 opacity-75" />
          <span>{label}</span>
        </button>
      ))}
    </>
  )
}
