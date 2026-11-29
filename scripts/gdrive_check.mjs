// Cek koneksi Google Drive untuk GDRIVE_SERVICE_ACCOUNT_JSON + GDRIVE_FOLDER_ID.
// Muat .env.local bila ada. Jalankan: node scripts/gdrive_check.mjs
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { google } from 'googleapis'

const __dirname = dirname(fileURLToPath(import.meta.url))

function loadEnvLocal() {
  const p = join(__dirname, '..', '.env.local')
  if (!existsSync(p)) return
  const lines = readFileSync(p, 'utf8').split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (!m) continue
    const key = m[1]
    let v = m[2].trim()
    const quoted = (v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))
    if (!quoted && (v.startsWith('{') || v.startsWith('['))) {
      let bal = 0
      const count = (s) => {
        for (const ch of s) {
          if (ch === '{' || ch === '[') bal++
          else if (ch === '}' || ch === ']') bal--
        }
      }
      count(v)
      while (bal > 0 && i + 1 < lines.length) {
        i++
        v += '\n' + lines[i]
        count(lines[i])
      }
    }
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (process.env[key] === undefined) process.env[key] = v
  }
}
loadEnvLocal()

const clientId = process.env.GDRIVE_CLIENT_ID
const clientSecret = process.env.GDRIVE_CLIENT_SECRET
const refreshToken = process.env.GDRIVE_REFRESH_TOKEN
const raw = process.env.GDRIVE_SERVICE_ACCOUNT_JSON
const folderId = (process.env.GDRIVE_FOLDER_ID || '').trim()

if (!folderId) {
  console.error('❌ GDRIVE_FOLDER_ID kosong. Isi folder root tujuan.')
  process.exit(2)
}
const useOAuth = clientId && clientSecret && refreshToken
if (!useOAuth && !raw) {
  console.error('❌ Belum bisa connect — kredensial belum lengkap:')
  console.error('   Butuh OAuth: GDRIVE_CLIENT_ID + GDRIVE_CLIENT_SECRET + GDRIVE_REFRESH_TOKEN')
  console.error('   ATAU service account (Shared Drive): GDRIVE_SERVICE_ACCOUNT_JSON')
  process.exit(2)
}

let auth
let mode
if (useOAuth) {
  const oauth2 = new google.auth.OAuth2(clientId, clientSecret)
  oauth2.setCredentials({ refresh_token: refreshToken })
  auth = oauth2
  mode = 'oauth'
} else {
  let creds
  try {
    creds = JSON.parse(raw)
  } catch {
    console.error('❌ GDRIVE_SERVICE_ACCOUNT_JSON bukan JSON valid.')
    process.exit(2)
  }
  auth = new google.auth.GoogleAuth({ credentials: creds, scopes: ['https://www.googleapis.com/auth/drive'] })
  mode = 'service_account'
}
const drive = google.drive({ version: 'v3', auth })

try {
  const folder = await drive.files.get({ fileId: folderId, fields: 'id,name,mimeType,webViewLink' })
  console.log(`✅ CONNECT OK (mode: ${mode})`)
  console.log(`   Folder root : ${folder.data.name} (${folderId})`)
  console.log(`   Link        : ${folder.data.webViewLink || 'https://drive.google.com/drive/folders/' + folderId}`)

  // Uji tulis (create + delete) untuk mendeteksi ketiadaan storage quota.
  const testName = `__conn_test__${Date.now()}.txt`
  let fileId
  try {
    const f = await drive.files.create({
      requestBody: { name: testName, mimeType: 'text/plain', parents: [folderId] },
      media: { mimeType: 'text/plain', body: 'ok' },
      fields: 'id',
    })
    fileId = f.data.id
    console.log('   Write test  : ✅ OK (bisa upload)')
  } catch (e) {
    const msg = String(e?.message || e)
    console.log('   Write test  : ❌ GAGAL —', msg.split('\n')[0])
    if (/storage quota/i.test(msg)) {
      console.log('   → Service account tidak punya quota My Drive. Pakai OAuth user (refresh token) atau Shared Drive.')
    }
  } finally {
    if (fileId) await drive.files.delete({ fileId }).catch(() => {})
  }
} catch (e) {
  console.error('❌ Gagal connect:', e?.message || e)
  if (String(e?.message || '').includes('404')) console.error('   → Folder ID tidak ditemukan / belum dibagikan.')
  if (String(e?.message || '').includes('403')) console.error('   → Akses ditolak. Bagikan folder / cek scope.')
  process.exit(1)
}