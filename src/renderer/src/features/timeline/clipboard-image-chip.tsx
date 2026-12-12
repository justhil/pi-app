import { useState } from 'react'
import { useImagePreview } from './use-image-preview'
export { rememberImagePreviewDataUrl } from './use-image-preview'
import { useUIStore } from '@renderer/stores/ui-store'
import { AttachmentChip } from '@renderer/features/composer/attachment-chip'
import { ImageLightbox } from '@renderer/components/ui/image-lightbox'

export function ClipboardImageChip({ path, name, className }: { path: string; name: string; className?: string }) {
  const currentWorkspace = useUIStore((s) => s.currentWorkspace)
  const dataUrl = useImagePreview(currentWorkspace, path)
  const [previewOpen, setPreviewOpen] = useState(false)

  if (!dataUrl) {
    return <AttachmentChip attachment={{ path, name, kind: 'image' }} openable className={className} />
  }

  return (
    <>
      <AttachmentChip
        attachment={{ path, name, kind: 'image' }}
        previewSrc={dataUrl}
        onPreview={() => setPreviewOpen(true)}
        className={className}
      />
      {previewOpen && <ImageLightbox src={dataUrl} alt={name} onClose={() => setPreviewOpen(false)} />}
    </>
  )
}
