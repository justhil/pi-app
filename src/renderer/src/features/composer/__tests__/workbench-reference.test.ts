// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import type { ReferenceSpan } from '@shared/workbench-reference'
import { segmentsToPromptPayload } from '../attachment-text'
import { renderRichFromSegments, serializeRichInput, type AttachmentMeta } from '../attachments'
import { quoteOrigin, type ReferenceAttachment } from '../workbench-reference'
import { useUIStore } from '@renderer/stores/ui-store'
import { beginSessionNavigation } from '@renderer/lib/session-navigation'

function roundTrip(attachment: AttachmentMeta) {
  const editor = document.createElement('div')
  renderRichFromSegments(editor, [{ type: 'file', attachment }, { type: 'text', text: '解释这部分' }])
  return serializeRichInput(editor)
}

describe('workbench references', () => {
  it('keeps the captured image rather than sending a live board or desktop-only identifiers', () => {
    const attachment: ReferenceAttachment = { path: 'C:/work/pi-clipboard-snapshot.png', kind: 'image', name: '选区',
      reference: { text: '引用 <a> & b', format: 'image', source: { type: 'canvas', surfaceId: 'canvas-id', title: 'A',
        nodeIds: ['opaque-node'], updatedAt: 12, region: { minX: 10, maxX: 100, minY: 40, maxY: 90 } } } }
    const result = roundTrip(attachment)
    expect(result.attachments[0].reference).toEqual(attachment.reference)
    expect(result.payload).toBe('引用 <a> & b\nC:/work/pi-clipboard-snapshot.png\n解释这部分')
    attachment.reference.text = 'edited'
    expect(result.attachments[0].reference?.text).not.toBe('edited')
  })
  it('sends a text selection without an @URL or a desktop locator', () => {
    const { payload } = roundTrip({ path: 'entry-23', kind: 'file', name: '工具输出',
      reference: { format: 'text', text: '> result', source: { type: 'timeline', entryId: 'entry-23' } } })
    expect(payload).toBe('> result\n解释这部分')
  })
  it('locates adjacent references by UTF-16 offsets in the trimmed Pi message', () => {
    const spans: ReferenceSpan[] = []
    const payload = segmentsToPromptPayload([
      { type: 'text', text: '  🔎 review this paragraph ' },
      { type: 'file', attachment: { name: 'answer', path: 'm1', reference: {
        source: { type: 'timeline', entryId: 'm1' }, text: 'answer text', format: 'text',
      } } },
      { type: 'file', attachment: { name: 'Page', path: '/tmp/pi-clipboard-frozen.md', reference: {
        source: { type: 'browser', url: 'https://example.org/', capture: 'page', tabId: 'tab1' },
        text: 'Page: example.org', format: 'document',
      } } },
    ], spans)
    expect(spans.map(({ start, end }) => payload.slice(start, end))).toEqual([
      'answer text', 'Page: example.org\n/tmp/pi-clipboard-frozen.md',
    ])
  })
  it('rejects an asynchronous result after navigation, including a switch back', () => {
    const previous = useUIStore.getState().currentWorkspace
    const current = quoteOrigin()
    expect(current()).toBe(true)
    useUIStore.setState({ currentWorkspace: 'D:/other-project' })
    expect(current()).toBe(false)
    beginSessionNavigation()
    useUIStore.setState({ currentWorkspace: previous })
    expect(current()).toBe(false)
  })
})
