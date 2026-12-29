interface Env {
  BANK_WEBHOOK_SECRET?: string
  FIREBASE_PROJECT_ID: string
  FIREBASE_SERVICE_ACCOUNT_JSON: string
  SEPAY_WEBHOOK_SECRET?: string
}

const DEFAULT_BANK_WEBHOOK_SECRET = 'SH_MB_9xK4mP8vR2nL6wQ3tY7zB5cH1jF8dG4s'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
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

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes =
    typeof input === 'string' ? new TextEncoder().encode(input) : input
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const normalizedPem = pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem
  const b64 = normalizedPem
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

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  }
  return diff === 0
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  try {
    const expectedSecret = (
      env.BANK_WEBHOOK_SECRET ||
      env.SEPAY_WEBHOOK_SECRET ||
      DEFAULT_BANK_WEBHOOK_SECRET
    ).trim()

    const authHeader = request.headers.get('Authorization') || ''
    const secretHeader = request.headers.get('X-Webhook-Secret') || ''
    const providedToken = authHeader
      .replace(/^Apikey\s+/i, '')
      .replace(/^Bearer\s+/i, '')
      .trim()

    const isValidAuth =
      (providedToken && timingSafeEqual(providedToken, expectedSecret)) ||
      (secretHeader && timingSafeEqual(secretHeader.trim(), expectedSecret))

    if (!isValidAuth) {
      return jsonResponse({ error: 'Unauthorized webhook' }, 401)
    }

    if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_SERVICE_ACCOUNT_JSON) {
      return jsonResponse(
        { error: 'Thiếu FIREBASE_PROJECT_ID hoặc FIREBASE_SERVICE_ACCOUNT_JSON.' },
        500
      )
    }

    const raw = (await request.json()) as Record<string, any>
    const transferType = String(raw.transferType || 'in').toLowerCase()
    const amount = Number(raw.transferAmount ?? raw.amount ?? 0)
    const content = String(
      raw.content || raw.transferContent || raw.description || ''
    ).toUpperCase()
    const rawTxId = String(
      raw.id || raw.transactionId || raw.referenceCode || ''
    ).trim()
    const txDocId =
      rawTxId ||
      `tx_${crypto.randomUUID().replace(/-/g, '')}`

    // Chỉ xử lý giao dịch tiền vào
    if (transferType && transferType !== 'in') {
      return jsonResponse({ ok: true, ignored: 'not_incoming_transfer' })
    }

    const match = content.match(/\bSH\d{5,8}\b/)
    const orderCode = match?.[0]
    if (!orderCode) {
      return jsonResponse({ ok: true, ignored: 'no_order_code' })
    }

    const accessToken = await getServiceAccountAccessToken(
      env.FIREBASE_SERVICE_ACCOUNT_JSON
    )
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents`

    // 1. Chống xử lý trùng (idempotency) theo bankTransactions/{txDocId}
    const txGetRes = await fetch(
      `${baseUrl}/bankTransactions/${encodeURIComponent(txDocId)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
    if (txGetRes.ok) {
      return jsonResponse({ ok: true, duplicate: true, txId: txDocId, orderCode })
    }

    // 2. Đọc đơn hàng thực tế
    const orderGetRes = await fetch(
      `${baseUrl}/orders/${encodeURIComponent(orderCode)}`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
    if (!orderGetRes.ok) {
      return jsonResponse({ ok: false, error: 'order_not_found', orderCode }, 404)
    }

    const orderDoc = (await orderGetRes.json()) as { fields?: Record<string, any> }
    const order = fromFirestoreFields(orderDoc.fields)
    const targetUid = String(order.uid || '').trim()
    const expectedAmount = Number(order.totalAmountVnd || 0)

    if (!targetUid) {
      return jsonResponse({ ok: false, error: 'order_missing_uid', orderCode }, 400)
    }

    if (expectedAmount > 0 && amount < expectedAmount) {
      await fetch(
        `${baseUrl}/bankTransactions/${encodeURIComponent(txDocId)}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              orderCode: toFirestoreValue(orderCode),
              amount: toFirestoreValue(amount),
              expectedAmount: toFirestoreValue(expectedAmount),
              status: toFirestoreValue('underpaid'),
              content: toFirestoreValue(content),
              receivedAt: toFirestoreValue(new Date().toISOString()),
            },
          }),
        }
      )
      return jsonResponse({
        ok: true,
        status: 'underpaid',
        orderCode,
        amount,
        expectedAmount,
      })
    }

    const now = new Date()
    const cycle = order.billingCycle === 'yearly' ? 'yearly' : 'monthly'
    const days = cycle === 'yearly' ? 365 : 30
    const activatedAt = now.toISOString()
    const expiresAt = new Date(
      now.getTime() + days * 24 * 60 * 60 * 1000
    ).toISOString()

    // 3. Nếu đơn chưa kích hoạt thì cập nhật orders + subscriptionHistory + users/{uid}.subscription
    if (order.status !== 'activated' && order.status !== 'paid') {
      const orderPatchUrl = `${baseUrl}/orders/${encodeURIComponent(orderCode)}?updateMask.fieldPaths=status&updateMask.fieldPaths=activatedAt&updateMask.fieldPaths=expiresAt&updateMask.fieldPaths=approvedBy&updateMask.fieldPaths=verifiedByWebhook&updateMask.fieldPaths=paidAmountVnd&updateMask.fieldPaths=bankTxId`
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
            approvedBy: toFirestoreValue('sepay-webhook'),
            verifiedByWebhook: toFirestoreValue(true),
            paidAmountVnd: toFirestoreValue(amount),
            bankTxId: toFirestoreValue(txDocId),
          },
        }),
      })
      if (!orderPatchRes.ok) {
        return jsonResponse({ error: 'Lỗi cập nhật orders từ webhook.' }, 500)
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
              amountVnd: toFirestoreValue(amount || expectedAmount),
              approvedBy: toFirestoreValue('sepay-webhook'),
              verifiedByWebhook: toFirestoreValue(true),
              bankTxId: toFirestoreValue(txDocId),
              activatedAt: toFirestoreValue(activatedAt),
              expiresAt: toFirestoreValue(expiresAt),
              billingCycle: toFirestoreValue(cycle),
              planId: toFirestoreValue(subscriptionPayload.planId),
            },
          }),
        }
      )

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
    }

    // 4. Lưu log giao dịch chống trùng
    await fetch(
      `${baseUrl}/bankTransactions/${encodeURIComponent(txDocId)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fields: {
            orderCode: toFirestoreValue(orderCode),
            uid: toFirestoreValue(targetUid),
            amount: toFirestoreValue(amount),
            status: toFirestoreValue('matched_activated'),
            content: toFirestoreValue(content),
            gateway: toFirestoreValue(String(raw.gateway || 'MBBank/SePay')),
            receivedAt: toFirestoreValue(activatedAt),
          },
        }),
      }
    )

    return jsonResponse({
      ok: true,
      activated: true,
      orderCode,
      txId: txDocId,
      expiresAt,
    })
  } catch (err: any) {
    return jsonResponse(
      { error: err?.message || 'Lỗi xử lý webhook ngân hàng.' },
      500
    )
  }
}
