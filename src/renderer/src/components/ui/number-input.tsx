import { forwardRef, useImperativeHandle, useRef, type InputHTMLAttributes } from 'react'
import { ChevronDown } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'

type NumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  /** Classes for the wrapper; width classes on `className` (w-full) are mirrored automatically. */
  wrapperClassName?: string
}

/**
 * `<input type="number">` with themed step buttons instead of the native spinner (hidden in
 * globals.css). Steps go through `stepUp`/`stepDown` plus a bubbling `input` event, so the
 * caller's `onChange` sees them exactly like typing and min/max/step still apply.
 */
export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(function NumberInput(
  { className, wrapperClassName, disabled, readOnly, ...props },
  ref,
) {
  const inner = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => inner.current as HTMLInputElement)

  const bump = (dir: 1 | -1) => {
    const el = inner.current
    if (!el || el.disabled || el.readOnly) return
    // Like the native spinner: focus the field, so callers that commit on blur still commit.
    el.focus()
    try {
      if (dir > 0) el.stepUp()
      else el.stepDown()
    } catch {
      // step="any" or an empty field: fall back to ±1 within the bounds.
      const n = (Number(el.value) || 0) + dir
      const min = el.min === '' ? -Infinity : Number(el.min)
      const max = el.max === '' ? Infinity : Number(el.max)
      el.value = String(Math.min(max, Math.max(min, n)))
    }
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }

  const full = /\bw-full\b/.test(className ?? '')
  return (
    <span className={cn('number-input group/num relative', full ? 'flex w-full' : 'inline-flex', wrapperClassName)}>
      <input
        ref={inner}
        type="number"
        disabled={disabled}
        readOnly={readOnly}
        className={cn(className, 'pr-6')}
        {...props}
      />
      {!disabled && !readOnly ? (
        <span className="number-input-steps" aria-hidden>
          <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => bump(1)}>
            <ChevronDown className="h-2.5 w-2.5 rotate-180" strokeWidth={2.2} />
          </button>
          <button type="button" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={() => bump(-1)}>
            <ChevronDown className="h-2.5 w-2.5" strokeWidth={2.2} />
          </button>
        </span>
      ) : null}
    </span>
  )
})
