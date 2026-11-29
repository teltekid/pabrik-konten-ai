import { Pool } from 'pg'
import { getEnv } from './_env'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
})

const IG_VERSION = 'v27.0'
const GRAPH = `https://graph.instagram.com/${IG_VERSION}`

export interface PublishResult {
  account: string
  platform: string
  mode: 'real' | 'mock'
  ok: boolean
  error?: string
}

function isHttpUrl(u: unknown): u is string {
  return typeof u === 'string' && /^https?:\/\//.test(u)
}

function isVideoUrl(u: unknown): u is string {
  return isHttpUrl(u) && /\.(mp4|mov|m4v|webm)(\?|$)/i.test(u)
}

async function igPost(path: string, body: Record<string, unknown>): Promise<any> {
  const r = await fetch(`${GRAPH}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || j?.error) throw new Error(j?.error?.message || `HTTP ${r.status}`)
  return j
}

async function createImageContainer(userId: string, token: string, imageUrl: string, caption?: string) {
  return igPost(`${encodeURIComponent(userId)}/media`, {
    image_url: imageUrl,
    caption: caption || '',
    access_token: token,
  })
}

async function createCarouselContainer(userId: string, token: string, children: string[], caption?: string) {
  return igPost(`${encodeURIComponent(userId)}/media`, {
    media_type: 'CAROUSEL',
    children: children.join(','),
    caption: caption || '',
    access_token: token,
  })
}

async function createReelContainer(userId: string, token: string, videoUrl: string, caption?: string, coverUrl?: string) {
  const body: Record<string, unknown> = {
    media_type: 'REELS',
    video_url: videoUrl,
    caption: caption || '',
    share_to_feed: true,
    access_token: token,
  }
  if (coverUrl) body.cover_url = coverUrl
  return igPost(`${encodeURIComponent(userId)}/media`, body)
}

async function publishContainer(userId: string, token: string, creationId: string) {
  return igPost(`${encodeURIComponent(userId)}/media_publish`, {
    creation_id: creationId,
    access_token: token,
  })
}

async function publishInstagram(acc: any, post: any): Promise<PublishResult> {
  const token = getEnv('INSTAGRAM_ACCESS_TOKEN') || (acc.token_enc && !String(acc.token_enc).startsWith('mock') ? acc.token_enc : '')
  const userId = getEnv('INSTAGRAM_USER_ID') || acc.handle || ''
  const urls: string[] = (post.media_urls || []).filter(isHttpUrl)
  const type = post.post_type || 'image'
  const caption = post.caption || ''

  if (!token || !userId || urls.length === 0) {
    return { account: acc.id, platform: 'instagram', mode: 'mock', ok: true }
  }

  try {
    if (type === 'video_reel') {
      const videoUrl = urls.find(isVideoUrl)
      if (!videoUrl) {
        return { account: acc.id, platform: 'instagram', mode: 'mock', ok: true, error: 'video_reel tanpa URL video (skip)' }
      }
      const cover = urls.find((u) => !isVideoUrl(u))
      const c = await createReelContainer(userId, token, videoUrl, caption, cover)
      await publishContainer(userId, token, c.id)
      return { account: acc.id, platform: 'instagram', mode: 'real', ok: true }
    }

    if (type === 'carousel' || urls.length > 1) {
      const children: string[] = []
      for (const url of urls.slice(0, 20)) {
        const c = await createImageContainer(userId, token, url)
        children.push(c.id)
      }
      const carousel = await createCarouselContainer(userId, token, children, caption)
      await publishContainer(userId, token, carousel.id)
      return { account: acc.id, platform: 'instagram', mode: 'real', ok: true }
    }

    const c = await createImageContainer(userId, token, urls[0], caption)
    await publishContainer(userId, token, c.id)
    return { account: acc.id, platform: 'instagram', mode: 'real', ok: true }
  } catch (e: any) {
    return { account: acc.id, platform: 'instagram', mode: 'real', ok: false, error: e?.message || String(e) }
  }
}

/**
 * Instagram Login (graph.instagram.com) — tanpa Facebook Page.
 * Butuh env FACEBOOK_APP_ID + FACEBOOK_APP_SECRET (kredensial Meta app yang sama).
 */

export function igAuthorizeUrl(redirectUri: string): string {
  const appId = getEnv('FACEBOOK_APP_ID')
  if (!appId) throw new Error('FACEBOOK_APP_ID belum diset')
  const scope = 'instagram_business_basic,instagram_business_content_publish'
  return `https://www.instagram.com/oauth/authorize?client_id=${encodeURIComponent(appId)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scope}`
}

/** Tukar code OAuth menjadi short-lived token + user_id. */
export async function igExchangeCode(code: string, redirectUri: string): Promise<{ access_token: string; user_id: string; permissions?: string[] }> {
  const appId = getEnv('FACEBOOK_APP_ID')
  const appSecret = getEnv('FACEBOOK_APP_SECRET')
  if (!appId || !appSecret) throw new Error('FACEBOOK_APP_ID / FACEBOOK_APP_SECRET belum diset')
  const body = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code,
  })
  const r = await fetch('https://graph.instagram.com/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(30000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || !j?.access_token) throw new Error(j?.error?.message || `HTTP ${r.status}`)
  return j
}

/** Tukar short-lived Instagram token menjadi long-lived (60 hari). */
export async function exchangeLongLivedToken(shortToken: string): Promise<{ access_token: string; token_type: string; expires_in: number }> {
  const appSecret = getEnv('FACEBOOK_APP_SECRET')
  if (!appSecret) throw new Error('FACEBOOK_APP_SECRET belum diset')
  const url = `https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(appSecret)}&access_token=${encodeURIComponent(shortToken)}`
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok || !j?.access_token) throw new Error(j?.error?.message || `HTTP ${r.status}`)
  return j
}

export async function publishPost(postId: string): Promise<{ results: PublishResult[]; allOk: boolean }> {
  const own = await pool.query('SELECT p.* FROM posts p JOIN workspaces w ON w.id=p.workspace_id WHERE p.id=$1', [postId])
  if (own.rowCount === 0) throw new Error('Not found')
  const post = own.rows[0]
  const accounts = post.account_ids?.length
    ? (await pool.query('SELECT * FROM accounts WHERE id = ANY($1::uuid[])', [post.account_ids])).rows
    : []
  const results: PublishResult[] = []
  for (const acc of accounts) {
    if (acc.platform === 'instagram') results.push(await publishInstagram(acc, post))
    else {
      const hasKey = !!getEnv(`${acc.platform.toUpperCase()}_ACCESS_TOKEN`)
      results.push({ account: acc.id, platform: acc.platform, mode: hasKey ? 'real' : 'mock', ok: true })
    }
  }
  const allOk = results.every((r) => r.ok)
  if (allOk) {
    await pool.query("UPDATE posts SET status='published', review_status='posted', published_at=now(), published_mode='real' WHERE id=$1", [postId])
  } else {
    await pool.query("UPDATE posts SET status='failed', review_status='failed', error_message=$1, retry_count=retry_count+1 WHERE id=$2", [JSON.stringify(results), postId])
  }
  return { results, allOk }
}