import { useEffect, useState } from 'react'
import { Toaster } from 'sonner'

const rootIsDark = () => document.documentElement.classList.contains('dark')

/** Follow the app's own light/dark class; Sonner otherwise stays light and rich colors render white in dark mode. */
function useDocumentTheme(): 'light' | 'dark' {
  const [dark, setDark] = useState(rootIsDark)
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(rootIsDark()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    setDark(rootIsDark())
    return () => observer.disconnect()
  }, [])
  return dark ? 'dark' : 'light'
}

/** 全局唯一 Sonner 实例，避免重复挂载导致重复提示音 */
export function AppToaster() {
  const theme = useDocumentTheme()
  return (
    <Toaster
      theme={theme}
      position="bottom-right"
      richColors
      closeButton
      visibleToasts={4}
      expand={false}
      toastOptions={{ duration: 2800 }}
    />
  )
}
