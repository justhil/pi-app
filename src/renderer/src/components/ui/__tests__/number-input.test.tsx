import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { NumberInput } from '../number-input'

function Controlled({ onValue, max }: { onValue: (n: number) => void; max?: number }) {
  const [v, setV] = useState(3)
  return (
    <NumberInput
      aria-label="count"
      value={v}
      min={1}
      max={max}
      onChange={(e) => {
        const n = Number(e.target.value)
        setV(n)
        onValue(n)
      }}
    />
  )
}

const steps = (container: HTMLElement) => container.querySelectorAll<HTMLButtonElement>('.number-input-steps button')

describe('NumberInput', () => {
  it('steps through onChange like typing, within min and max', () => {
    const onValue = vi.fn()
    const { container } = render(<Controlled onValue={onValue} max={4} />)
    const [up, down] = steps(container)
    fireEvent.click(up)
    expect(onValue).toHaveBeenLastCalledWith(4)
    expect(screen.getByRole('spinbutton', { name: 'count' })).toHaveValue(4)
    fireEvent.click(up)
    expect(screen.getByRole('spinbutton', { name: 'count' })).toHaveValue(4)
    fireEvent.click(down)
    expect(onValue).toHaveBeenLastCalledWith(3)
  })

  it('focuses the field so blur-committed callers still commit', () => {
    const onBlur = vi.fn()
    const { container } = render(<NumberInput aria-label="n" defaultValue="5" onBlur={onBlur} />)
    fireEvent.click(steps(container)[0])
    const input = screen.getByRole('spinbutton', { name: 'n' })
    expect(input).toHaveFocus()
    expect(input).toHaveValue(6)
    input.blur()
    expect(onBlur).toHaveBeenCalledTimes(1)
  })

  it('has no step buttons when disabled', () => {
    const { container } = render(<NumberInput aria-label="n" defaultValue="1" disabled />)
    expect(steps(container)).toHaveLength(0)
  })
})
