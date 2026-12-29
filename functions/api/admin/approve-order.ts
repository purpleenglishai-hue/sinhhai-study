interface Env {
  FIREBASE_PROJECT_ID: string
  FIREBASE_WEB_API_KEY: string
  FIREBASE_SERVICE_ACCOUNT_JSON?: string
  ADMIN_EMAILS?: string
}

interface ApprovePayload {
  orderCode: string
  uid: string
  billingCycle?: 'monthly' | 'yearly'
}

const DEFAULT_ADMIN_EMAILS = ['thaisinhtran82@gmail.com']

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

async function verifyFirebaseIdToken(idToken: string, apiKey: string) {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  )
  if (!res.ok) return null
  const data = (await res.json()) as {
    users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>
  }
  return data.users?.[0] || null
}

function toFirestoreValue(val: unknown): Record<string, unknown> {
  if (val === null || val === undefined) return { nullValue: null }
  if (typeof val === 'boolean') return { booleanValue: val }
  if (typeof val === 'number') {
    return Number.isInteger(val)
      ? { integerValue: String(val) }
      : { doubleValue: val }
  }
  if (typeof val === 'string') return { stringValue: val }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } }
  }
  if (typeof val === 'object') {
    const fields: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v)
    }
    return { mapValue: { fields } }
  }
  return { stringValue: String(val) }
}

function fromFirestoreFields(fields?: Record<string, any>): Record<string, any> {
  if (!fields) return {}
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(fields)) {
    if ('stringValue' in v) out[k] = v.stringValue
    else if ('integerValue' in v) out[k] = Number(v.integerValue)
    else if ('doubleValue' in v) out[k] = Number(v.doubleValue)
    else if ('booleanValue' in v) out[k] = v.booleanValue
    else if ('nullValue' in v) out[k] = null
    else if ('mapValue' in v) out[k] = fromFirestoreFields(v.mapValue?.fields)
  }
  return out
}

// Tạo OAuth2 access token từ Service Account JSON (Web Crypto RS256)
function base64UrlEncode(input: Uint8Array | string): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '')
  const bin = atob(b64)
  const buf = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
  return buf.buffer
}

async function getServiceAccountAccessToken(serviceAccountJson: string) {
  const sa = JSON.parse(serviceAccountJson) as {
    client_email: string
    private_key: string
    token_uri?: string
  }
  const now = Math.floor(Date.now() / 1000)
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claim = base64UrlEncode(
    JSON.stringify({
      iss: sa.client_email,
      sub: sa.client_email,
      aud: sa.token_uri || 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
      scope: 'https://www.googleapis.com/auth/datastore',
    })
  )
  const signingInput = `${header}.${claim}`
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  )
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`

  const res = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
  })
  if (!res.ok) throw new Error('Không lấy được OAuth2 token từ Service Account')
  const data = (await res.json()) as { access_token: string }
  return data.access_token
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_WEB_API_KEY) {
      return jsonResponse({ error: 'Thiếu cấu hình Firebase Project/API Key.' }, 500)
    }

    const authHeader = request.headers.get('Authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    if (!token) return jsonResponse({ error: 'Thiếu Bearer token.' }, 401)

    const caller = await verifyFirebaseIdToken(token, env.FIREBASE_WEB_API_KEY)
    const callerEmail = (caller?.email || '').toLowerCase()
    const allowedAdmins = (env.ADMIN_EMAILS || DEFAULT_ADMIN_EMAILS.join(','))
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)

    if (!caller?.localId || !allowedAdmins.includes(callerEmail)) {
      return jsonResponse({ error: 'Không có quyền duyệt đơn quản trị.' }, 403)
    }

    const body = (await request.json()) as ApprovePayload
    const orderCode = (body.orderCode || '').trim()
    if (!orderCode) return jsonResponse({ error: 'Thiếu orderCode.' }, 400)

    if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      return jsonResponse(
        { error: 'Thiếu FIREBASE_SERVICE_ACCOUNT_JSON trên Cloudflare Pages.' },
        500
      )
    }

    const accessToken = await getServiceAccountAccessToken(
      env.FIREBASE_SERVICE_ACCOUNT_JSON
    )
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`

    // 1. Đọc đơn hàng thực tế
    const orderGetRes = await fetch(`${baseUrl}/orders/${encodeURIComponent(orderCode)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    if (!orderGetRes.ok) {
      return jsonResponse({ error: 'Không tìm thấy đơn hàng.' }, 404)
    }
    const orderDoc = (await orderGetRes.json()) as { fields?: Record<string, any> }
    const order = fromFirestoreFields(orderDoc.fields)
    const targetUid = (body.uid || order.uid || '').trim()
    if (!targetUid) return jsonResponse({ error: 'Đơn thiếu uid khách hàng.' }, 400)

    const now = new Date()
    const cycle = body.billingCycle || order.billingCycle || 'monthly'
    const days = cycle === 'yearly' ? 365 : 30
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString()
    const activatedAt = now.toISOString()

    // Idempotent: nếu đã kích hoạt rồi thì trả OK
    if (order.status === 'activated' || order.status === 'paid') {
      return jsonResponse({ ok: true, alreadyActivated: true, orderCode })
    }

    // 2. Cập nhật orders/{orderCode}
    const orderPatchUrl = `${baseUrl}/orders/${encodeURIComponent(orderCode)}?updateMask.fieldPaths=status&updateMask.fieldPaths=activatedAt&updateMask.fieldPaths=expiresAt&updateMask.fieldPaths=approvedBy&updateMask.fieldPaths=verifiedByWebhook`
    const orderPatchRes = await fetch(orderPatchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fields: {
          status: toFirestoreValue('activated'),
          activatedAt: toFirestoreValue(activatedAt),
          expiresAt: toFirestoreValue(expiresAt),
          approvedBy: toFirestoreValue(callerEmail),
          verifiedByWebhook: toFirestoreValue(false),
        },
      }),
    })
    if (!orderPatchRes.ok) {
      return jsonResponse({ error: 'Lỗi cập nhật trạng thái đơn hàng.' }, 500)
    }

    const subscriptionPayload = {
      planId: order.planId || 'basic',
      planName: order.planName || 'Gói dịch vụ',
      billingCycle: cycle,
      addonId: order.addonId || null,
      addonName: order.addonName || null,
      storageQuotaGb: Number(order.totalStorageGb || 0),
      bandwidthQuotaGb: Number(order.totalBandwidthGb || 0),
      aiCreditsMonthly: Number(order.totalCreditsMonthly || 0),
      aiCreditsRemaining: Number(order.totalCreditsMonthly || 0),
      lastOrderCode: orderCode,
      status: 'active',
      activatedAt,
      expiresAt,
      updatedAt: activatedAt,
    }

    // 3. Ghi lịch sử users/{uid}/subscriptionHistory/{orderCode}
    await fetch(
      `${baseUrl}/users/${encodeURIComponent(targetUid)}/subscriptionHistory/${encodeURIComponent(orderCode)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            orderCode: toFirestoreValue(orderCode),
            amountVnd: toFirestoreValue(Number(order.totalAmountVnd || 0)),
            approvedBy: toFirestoreValue(callerEmail),
            activatedAt: toFirestoreValue(activatedAt),
            expiresAt: toFirestoreValue(expiresAt),
            billingCycle: toFirestoreValue(cycle),
            planId: toFirestoreValue(subscriptionPayload.planId),
          },
        }),
      }
    )

    // 4. Cập nhật users/{uid}.subscription
    await fetch(
      `${baseUrl}/users/${encodeURIComponent(targetUid)}?updateMask.fieldPaths=subscription`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            subscription: toFirestoreValue(subscriptionPayload),
          },
        }),
      }
    )

    return jsonResponse({ ok: true, orderCode, expiresAt })
  } catch (err: any) {
    return jsonResponse(
      { error: err?.message || 'Lỗi nội bộ khi duyệt đơn.' },
      500
    )
  }
}
