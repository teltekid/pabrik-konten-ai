export function isVideoUrl(u: string): boolean {
  return /\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(u)
}

function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim()
}

function triggerDownload(blob: Blob, filename: string) {
  const obj = document.createElement('a')
  obj.href = URL.createObjectURL(blob)
  obj.download = filename
  document.body.appendChild(obj)
  obj.click()
  obj.remove()
  setTimeout(() => URL.revokeObjectURL(obj.href), 4000)
}

function guessFilename(url: string): string {
  try {
    const u = new URL(url, window.location.origin)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
    if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return safeName(last)
  } catch {
    /* ignore */
  }
  return `media_${Date.now()}.png`
}

export async function downloadMedia(url: string, filename?: string): Promise<void> {
  const name = filename ? safeName(filename) : guessFilename(url)
  if (url.startsWith('data:')) {
    const a = document.createElement('a')
    a.href = url
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    return
  }
  try {
    const res = await fetch(url, { mode: 'cors' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    triggerDownload(blob, name)
  } catch {
    window.open(url, '_blank', 'noopener')
  }
}