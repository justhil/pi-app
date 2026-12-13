import { useLayoutEffect, useState } from 'react'
import { cn } from '@renderer/lib/utils'

/** Keep the grid mounted for the first expansion; release expensive session rows after exit. */
export function SidebarAnimatedCollapse({
  open,
  children,
  className,
}: {
  open: boolean
  children: React.ReactNode
  className?: string
}) {
  const [mounted, setMounted] = useState(open)

  useLayoutEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setMounted(false)
      return
    }
    // An ancestor may become hidden or a rapid reversal may skip transitionend.
    const fallback = window.setTimeout(() => setMounted(false), 300)
    return () => window.clearTimeout(fallback)
  }, [open, mounted])

  return (
    <div
      className={cn('sidebar-collapse', open && 'sidebar-collapse-open', className)}
      data-open={open ? 'true' : 'false'}
      aria-hidden={!open}
      {...(open ? {} : { inert: '' })}
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === 'grid-template-rows') setMounted(false)
      }}
    >
      <div className="sidebar-collapse-inner">{open || mounted ? children : null}</div>
    </div>
  )
}
