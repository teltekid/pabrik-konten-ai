import { google } from 'googleapis'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { auth } from './auth'

const SCOPES = ['https://www.googleapis.com/auth/drive']
const FOLDER_MIME = 'application/vnd.google-apps.folder'
const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
const TZ = 'Asia/Jakarta'

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

async function getSession(req: Request) {
  const s = await (auth as any).api.getSession({ headers: req.headers })
  return s?.user ? s.user : null
}

function sanitize(name: string): string {
  return (name || '')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

// Ambil tanggal post (YYYY-MM-DD) di zona Jakarta dari scheduled_at/created_at.
function postDateParts(post: any): { ymd: string; dmy: string; monthName: string; hhmm: string } {
  const raw = post?.scheduled_at || post?.created_at || new Date().toISOString()
  const d = new Date(raw)
  const valid = !isNaN(d.getTime()) ? d : new Date()
  const ymd = valid.toLocaleDateString('en-CA', { timeZone: TZ })
  const [y, m, day] = ymd.split('-').map((x) => parseInt(x, 10))
  const dmy = `${pad(day)}-${pad(m)}-${y}`
  const monthName = `${MONTHS_ID[m - 1]} ${y}`
  const hhmm = valid.toLocaleTimeString('id-ID', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).replace('.', ':')
  return { ymd, dmy, monthName, hhmm }
}

function extFor(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg'
  if (mime.includes('webp')) return 'webp'
  if (mime.includes('gif')) return 'gif'
  if (mime.includes('mp4')) return 'mp4'
  if (mime.includes('quicktime') || mime.includes('mov')) return 'mov'
  if (mime.includes('webm')) return 'webm'
  return 'png'
}

function mimeFromUrl(url: string, fallback = 'image/png'): string {
  const m = url.toLowerCase().match(/\.(png|jpe?g|webp|gif|mp4|mov|webm|m4v)(\?|#|$)/)
  if (!m) return fallback
  const e = m[1]
  if (e === 'jpg' || e === 'jpeg') return 'image/jpeg'
  if (e === 'mp4' || e === 'm4v') return 'video/mp4'
  if (e === 'mov') return 'video/quicktime'
  if (e === 'webm') return 'video/webm'
  return `image/${e}`
}

function buildTxt(post: any, mediaNames: string[]): string {
  const lines: string[] = []
  lines.push('=== POSTINGAN INSTAGRAM ===')
  if (post.topic) lines.push(`Topik: ${post.topic}`)
  lines.push(`Tipe: ${post.post_type || 'image'}${post.slide_count ? ` (${post.slide_count} slide)` : ''}`)
  if (post.scheduled_at) lines.push(`Jadwal: ${new Date(post.scheduled_at).toLocaleString('id-ID', { timeZone: TZ })}`)
  lines.push('')
  lines.push('--- CAPTION ---')
  lines.push(post.caption || '(kosong)')
  if (post.hashtags && post.hashtags.length) {
    lines.push('')
    lines.push('--- HASHTAG ---')
    lines.push(post.hashtags.map((h: string) => (h.startsWith('#') ? h : `#${h}`)).join(' '))
  }
  if (post.first_comment) {
    lines.push('')
    lines.push('--- FIRST COMMENT ---')
    lines.push(post.first_comment)
  }
  if (post.location) {
    lines.push('')
    lines.push(`Lokasi: ${post.location}`)
  }
  if (post.tags && post.tags.length) {
    lines.push(`Tags: ${post.tags.join(', ')}`)
  }
  if (post.media_prompt) {
    lines.push('')
    lines.push('--- MEDIA PROMPT ---')
    lines.push(post.media_prompt)
  }
  if (mediaNames.length) {
    lines.push('')
    lines.push('--- FILE MEDIA ---')
    mediaNames.forEach((n, i) => lines.push(`${i + 1}. ${n}`))
  }
  return lines.join('\n')
}

export default async (req: Request): Promise<Response> => {
  try {
    const user = await getSession(req)
    if (!user) return json({ error: 'Unauthorized' }, 401)
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

    const rootFolderId = (process.env.GDRIVE_FOLDER_ID || '').trim()
    if (!rootFolderId) return json({ error: 'GDRIVE_FOLDER_ID belum diset (folder root tujuan).' }, 400)

    const body = await req.json().catch(() => ({}))
    const post = body?.post
    if (!post || !Array.isArray(post.media_urls)) return json({ error: 'post.media_urls wajib berupa array.' }, 400)

    // Auth: utamakan OAuth user (refresh token) — service account TIDAK punya storage quota
    // untuk My Drive biasa. Fallback ke service account hanya bila OAuth env tidak ada.
    const clientId = process.env.GDRIVE_CLIENT_ID
    const clientSecret = process.env.GDRIVE_CLIENT_SECRET
    const refreshToken = process.env.GDRIVE_REFRESH_TOKEN
    let authClient: any
    let authMode: 'oauth' | 'service_account'
    if (clientId && clientSecret && refreshToken) {
      const oauth2 = new google.auth.OAuth2(clientId, clientSecret)
      oauth2.setCredentials({ refresh_token: refreshToken })
      authClient = oauth2
      authMode = 'oauth'
    } else {
      let rawJson = process.env.GDRIVE_SERVICE_ACCOUNT_JSON
      // Fallback lokal: bila env kosong/rusak (mis. JSON multiline), baca file .local (gitignored).
      if (!rawJson || !rawJson.trim().startsWith('{')) {
        const alt = process.env.GDRIVE_SERVICE_ACCOUNT_FILE || join(process.cwd(), '.local', 'gdrive_service_account.json')
        if (existsSync(alt)) rawJson = readFileSync(alt, 'utf8')
      }
      if (!rawJson) {
        return json({ error: 'Kredensial Drive belum ada. Set GDRIVE_CLIENT_ID + GDRIVE_CLIENT_SECRET + GDRIVE_REFRESH_TOKEN (OAuth), atau GDRIVE_SERVICE_ACCOUNT_JSON (Shared Drive).' }, 400)
      }
      let creds: any
      try {
        creds = JSON.parse(rawJson)
      } catch {
        return json({ error: 'GDRIVE_SERVICE_ACCOUNT_JSON tidak valid (bukan JSON).' }, 400)
      }
      authClient = new google.auth.GoogleAuth({ credentials: creds, scopes: SCOPES })
      authMode = 'service_account'
    }
    const drive = google.drive({ version: 'v3', auth: authClient })

    async function ensureFolder(name: string, parentId: string): Promise<string> {
      const safe = sanitize(name)
      const q = `name = '${safe.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and '${parentId}' in parents and trashed = false`
      const list = await drive.files.list({ q, fields: 'files(id,name)', spaces: 'drive' })
      const found = list.data.files?.[0]
      if (found?.id) return found.id
      const created = await drive.files.create({
        requestBody: { name: safe, mimeType: FOLDER_MIME, parents: [parentId] },
        fields: 'id',
      })
      return created.data.id as string
    }

    const { dmy, monthName, hhmm } = postDateParts(post)
    const monthFolderId = await ensureFolder(monthName, rootFolderId)
    const dateFolderId = await ensureFolder(dmy, monthFolderId)

    const topic = sanitize(post.topic || post.caption || 'post').slice(0, 60) || 'post'
    const postFolderName = `${topic}_${hhmm.replace(':', '')}`
    const postFolderId = await ensureFolder(postFolderName, dateFolderId)

    const mediaNames: string[] = []
    let uploaded = 0
    for (let i = 0; i < post.media_urls.length; i++) {
      const url = String(post.media_urls[i] || '').trim()
      if (!url) continue
      try {
        const mime = mimeFromUrl(url)
        const res = await fetch(url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = Buffer.from(await res.arrayBuffer())
        const name = `${pad(i + 1)}_${sanitize(post.topic || 'media').slice(0, 30) || 'media'}.${extFor(mime)}`
        await drive.files.create({
          requestBody: { name, parents: [postFolderId] },
          media: { mimeType: mime, body: buf },
          fields: 'id',
        })
        mediaNames.push(name)
        uploaded++
      } catch (e: any) {
        mediaNames.push(`(gagal: ${url.slice(0, 60)})`)
      }
    }

    const txtName = `${dmy}.txt`
    await drive.files.create({
      requestBody: { name: txtName, mimeType: 'text/plain', parents: [postFolderId] },
      media: { mimeType: 'text/plain', body: buildTxt(post, mediaNames) },
      fields: 'id',
    })

    const link = `https://drive.google.com/drive/folders/${postFolderId}`
    return json({ ok: true, authMode, folderId: postFolderId, folderLink: link, uploaded, total: post.media_urls.length, txt: txtName })
  } catch (e: any) {
    console.error('[gdrive-export] error:', e)
    return json({ error: e?.message || String(e) }, 500)
  }
}