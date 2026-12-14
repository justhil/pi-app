import { decodeReview } from './review-format'

self.onmessage = (event: MessageEvent<Uint8Array>) => {
  try {
    const views = decodeReview(event.data)
    const transfer = views.flatMap(v => v.kind === 'assembly' ? v.parts.map(p => p.binary) : v.kind === 'scene' ? [v.binary] : [])
    self.postMessage(views, { transfer })
  } catch (err) {
    self.postMessage(err instanceof Error && err.message === 'review_size' ? { error: 'tooLarge' } : null)
  }
}
