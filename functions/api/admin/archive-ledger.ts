interface Env {
  FIREBASE_STORAGE_BUCKET: string // vd: purple-english-ai.firebasestorage.app
  FIREBASE_WEB_API_KEY: string
  ADMIN_EMAILS?: string
}

const DEFAULT_ADMIN_EMAILS = ['thaisinhtran82@gmail.com']

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const authHeader = request.headers.get('Authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  if (!token) return jsonResponse({ error: 'Thiếu Bearer token.' }, 401)

  const verifyRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: token }),
    }
  )
  if (!verifyRes.ok) return jsonResponse({ error: 'Token không hợp lệ.' }, 401)
  const vData = (await verifyRes.json()) as { users?: Array<{ email?: string }> }
  const email = (vData.users?.[0]?.email || '').toLowerCase()
  const admins = (env.ADMIN_EMAILS || DEFAULT_ADMIN_EMAILS.join(','))
    .split(',')
    .map((s) => s.trim().toLowerCase())
  if (!admins.includes(email)) return jsonResponse({ error: 'Forbidden' }, 403)

  const body = (await request.json()) as {
    period?: string
    payload?: unknown
  }
  const period = (body.period || new Date().toISOString().slice(0, 7)).replace(
    /[^0-9-]/g,
    ''
  )
  const objectPath = `ledger-archives/${period}/snapshot-${Date.now()}.json`
  const uploadUrl = `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(env.FIREBASE_STORAGE_BUCKET)}/o?uploadType=media&name=${encodeURIComponent(objectPath)}`

  const upRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body.payload ?? {}),
  })

  if (!upRes.ok) {
    const errText = await upRes.text()
    return jsonResponse(
      { error: `Upload Storage thất bại: ${errText.slice(0, 200)}` },
      502
    )
  }

  return jsonResponse({ ok: true, objectPath })
}
