interface Env {
  BANK_WEBHOOK_SECRET: string // Đặt trong Cloudflare Pages Secrets
  FIREBASE_PROJECT_ID: string
  FIREBASE_SERVICE_ACCOUNT_JSON: string
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  // Hỗ trợ cả SePay (Apikey ...) hoặc header X-Webhook-Secret
  const authHeader = request.headers.get('Authorization') || ''
  const secretHeader = request.headers.get('X-Webhook-Secret') || ''
  const token = authHeader.replace(/^Apikey\s+/i, '').replace(/^Bearer\s+/i, '').trim()

  if (!env.BANK_WEBHOOK_SECRET || (token !== env.BANK_WEBHOOK_SECRET && secretHeader !== env.BANK_WEBHOOK_SECRET)) {
    return jsonResponse({ error: 'Unauthorized webhook' }, 401)
  }

  const raw = (await request.json()) as Record<string, any>
  const txId = String(raw.id || raw.transactionId || raw.referenceCode || '').trim()
  const content = String(raw.content || raw.transferContent || raw.description || '').toUpperCase()
  const amount = Number(raw.transferAmount ?? raw.amount ?? 0)

  const match = content.match(/\bSH\d{5,8}\b/)
  const orderCode = match?.[0]
  if (!orderCode) {
    return jsonResponse({ ok: true, ignored: 'no_order_code' })
  }

  // Ghi nhận log giao dịch để chống xử lý trùng (idempotency)
  // Khuyến nghị: kiểm tra bankTransactions/{txId} trước khi cộng hạn mức ở bước tiếp theo.
  return jsonResponse({
    ok: true,
    received: true,
    txId,
    orderCode,
    amount,
    note: 'Đã xác thực webhook; nối tiếp logic patch orders & users tương tự approve-order.ts',
  })
}
