import { getEnv } from './_env'
import { igAuthorizeUrl, igExchangeCode, exchangeLongLivedToken } from './_publish'

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { 'Content-Type': 'application/json' } })
}

/**
 * Alur OAuth Instagram Login (tanpa Facebook Page).
 * - GET tanpa ?code  -> redirect ke halaman otorisasi Instagram.
 * - GET ?code=...    -> tukar code jadi token panjang + user_id (tampil di layar).
 *
 * Daftarkan Redirect URI di Meta App (Instagram API with Instagram Login):
 *   https://<situs>/.netlify/functions/instagram-auth
 *   (dev: http://localhost:8888/.netlify/functions/instagram-auth)
 */
export default async (req: Request): Promise<Response> => {
  try {
    const url = new URL(req.url)
    const redirectUri = getEnv('INSTAGRAM_REDIRECT_URI') || `${url.origin}/.netlify/functions/instagram-auth`
    const code = url.searchParams.get('code')

    if (!code) {
      const auth = igAuthorizeUrl(redirectUri)
      return Response.redirect(auth, 302)
    }

    const short = await igExchangeCode(code, redirectUri)
    let long: any = null
    try {
      long = await exchangeLongLivedToken(short.access_token)
    } catch (e: any) {
      long = { error: e?.message || String(e) }
    }
    return json({
      user_id: short.user_id,
      permissions: short.permissions,
      short_lived: short.access_token,
      long_lived: long?.access_token || null,
      expires_in: long?.expires_in || null,
      note: 'Salin long_lived ke INSTAGRAM_ACCESS_TOKEN dan user_id ke INSTAGRAM_USER_ID di .env.local / Netlify.',
    })
  } catch (e: any) {
    console.error('[instagram-auth] error:', e)
    return json({ error: e?.message || String(e) }, 500)
  }
}