import { auth } from './auth'

const GITHUB_OWNER = process.env.GITHUB_OWNER!
const GITHUB_REPO = process.env.GITHUB_REPO!
const GITHUB_PAT = process.env.GITHUB_PAT!

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

async function getSession(req: Request) {
  const s = await (auth as any).api.getSession({ headers: req.headers })
  return s?.user ? s.user : null
}

export default async (req: Request): Promise<Response> => {
  try {
    const user = await getSession(req)
    if (!user) return json({ error: 'Unauthorized' }, 401)
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

    const body = await req.json().catch(() => ({}))
    const postId = String(body?.post_id || '').trim()
    if (!postId) return json({ error: 'post_id wajib diisi.' }, 400)

    if (!GITHUB_OWNER || !GITHUB_REPO || !GITHUB_PAT) {
      return json({ error: 'GITHUB_OWNER / GITHUB_REPO / GITHUB_PAT belum diset di environment.' }, 400)
    }

    const ghRes = await fetch(`https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${GITHUB_PAT}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        event_type: 'export_post_gdrive',
        client_payload: { post_id: postId },
      }),
    })

    if (!ghRes.ok) {
      const errText = await ghRes.text()
      return json({ error: `GitHub Dispatch gagal: ${errText}` }, 502)
    }

    return json({ ok: true, dispatched: true, post_id: postId })
  } catch (e: any) {
    console.error('[gdrive-dispatch] error:', e)
    return json({ error: e?.message || String(e) }, 500)
  }
}