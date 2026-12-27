interface PagesContext<E> {
  request: Request
  env: E
}

type PagesFn<E> = (context: PagesContext<E>) => Promise<Response>

export interface Env {
  GEMINI_API_KEY: string
  FIREBASE_PROJECT_ID?: string
}

type Mode = 'economy' | 'balanced' | 'deep'

interface AnalyzePayload {
  idempotencyKey: string
  mode: Mode
  prompt: string
  forceRefresh?: boolean
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  file?: {
    name: string
    fullPath: string
    url: string
    ext: string
    sizeBytes?: number
    mimeType?: string
  }
}

const GEMINI_MODELS_BY_MODE: Record<Mode, string[]> = {
  economy: ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'],
  balanced: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'],
  deep: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Idempotency-Key',
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders() },
  })
}

function decodeJwtPayload(token: string): { sub?: string; aud?: string; exp?: number } | null {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const pad = base64.length % 4 ? '='.repeat(4 - (base64.length % 4)) : ''
    return JSON.parse(atob(base64 + pad))
  } catch {
    return null
  }
}

function inferMimeType(ext: string, fallback?: string): string {
  if (fallback) return fallback
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.jfif': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.mov': 'video/quicktime',
    '.webm': 'video/webm',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
  }
  return map[(ext || '').toLowerCase()] || 'application/octet-stream'
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return copy.buffer
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

async function uploadToGeminiFilesApi(
  apiKey: string,
  bytes: Uint8Array,
  mimeType: string,
  displayName: string
): Promise<{ uri: string; mimeType: string }> {
  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    }
  )
  const startText = await startRes.text()
  if (!startRes.ok) {
    throw new Error(`Files API start (${startRes.status}): ${startText.slice(0, 240)}`)
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  if (!uploadUrl) throw new Error('Thiếu x-goog-upload-url từ Gemini Files API')

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Command': 'upload, finalize',
      'X-Goog-Upload-Offset': '0',
      'Content-Type': mimeType,
    },
    body: toArrayBuffer(bytes),
  })
  const uploadText = await uploadRes.text()
  if (!uploadRes.ok) {
    throw new Error(`Files API upload (${uploadRes.status}): ${uploadText.slice(0, 240)}`)
  }

  const uploaded = JSON.parse(uploadText) as {
    file?: { uri?: string; mimeType?: string }
  }
  if (!uploaded.file?.uri) throw new Error('Gemini Files API không trả về file.uri')
  return { uri: uploaded.file.uri, mimeType: uploaded.file.mimeType || mimeType }
}

async function callGeminiWithModel(
  apiKey: string,
  model: string,
  payload: AnalyzePayload,
  filePart: Record<string, unknown> | null
): Promise<string> {
  const parts: Array<Record<string, unknown>> = []
  if (filePart) parts.push(filePart)

  const historyText = (payload.history || [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'AI'}: ${m.content}`)
    .join('\n')

  parts.push({
    text: [
      payload.file
        ? `Tệp đang phân tích: ${payload.file.name} (${payload.file.ext})`
        : '',
      historyText ? `Ngữ cảnh hội thoại gần đây:\n${historyText}` : '',
      `Yêu cầu: ${payload.prompt}`,
      'Trả lời bằng tiếng Việt rõ ràng, chính xác theo nội dung có thật trong tệp; không bịa số liệu.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  })

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: payload.mode === 'deep' ? 0.2 : 0.35,
          maxOutputTokens: payload.mode === 'deep' ? 8192 : 4096,
        },
      }),
    }
  )

  const rawText = await res.text()
  let data: {
    error?: { message?: string }
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  } = {}
  try {
    data = rawText ? JSON.parse(rawText) : {}
  } catch {
    throw new Error(`Gemini trả về không phải JSON (${res.status}): ${rawText.slice(0, 200)}`)
  }

  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini HTTP ${res.status}`)
  }

  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || ''
  if (!text) throw new Error('Gemini trả về nội dung rỗng')
  return text
}

export const onRequest: PagesFn<Env> = async (context) => {
  const { request, env } = context
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405)
  }

  const authHeader = request.headers.get('Authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  const claims = decodeJwtPayload(token)
  const nowSec = Math.floor(Date.now() / 1000)
  if (!claims?.sub || (claims.exp && claims.exp < nowSec)) {
    return json({ error: 'Firebase ID token không hợp lệ hoặc hết hạn' }, 401)
  }
  if (env.FIREBASE_PROJECT_ID && claims.aud && claims.aud !== env.FIREBASE_PROJECT_ID) {
    return json({ error: 'Sai project Firebase ID token' }, 401)
  }

  if (!env.GEMINI_API_KEY?.trim()) {
    return json({ error: 'Thiếu Secret GEMINI_API_KEY trên Cloudflare Pages' }, 500)
  }

  let payload: AnalyzePayload
  try {
    payload = (await request.json()) as AnalyzePayload
  } catch {
    return json({ error: 'Payload JSON không hợp lệ' }, 400)
  }

  if (!payload?.prompt?.trim()) {
    return json({ error: 'Thiếu nội dung yêu cầu phân tích' }, 400)
  }

  let filePart: Record<string, unknown> | null = null
  if (payload.file?.url) {
    const fileRes = await fetch(payload.file.url, { cache: 'no-store' })
    if (!fileRes.ok) {
      return json(
        { error: `Không tải được tệp từ Firebase Storage (HTTP ${fileRes.status})` },
        502
      )
    }
    const mimeType = inferMimeType(payload.file.ext, payload.file.mimeType)
    const bytes = new Uint8Array(await fileRes.arrayBuffer())
    const sizeBytes = payload.file.sizeBytes ?? bytes.byteLength

    try {
      if (sizeBytes <= 15 * 1024 * 1024) {
        filePart = {
          inline_data: { mime_type: mimeType, data: toBase64(bytes) },
        }
      } else {
        const uploaded = await uploadToGeminiFilesApi(
          env.GEMINI_API_KEY.trim(),
          bytes,
          mimeType,
          payload.file.name
        )
        filePart = {
          file_data: { file_uri: uploaded.uri, mime_type: uploaded.mimeType },
        }
      }
    } catch (fileErr) {
      return json(
        { error: `Lỗi nạp tệp lên Gemini: ${(fileErr as Error).message}` },
        502
      )
    }
  }

  const mode: Mode = payload.mode || 'balanced'
  const candidateModels = GEMINI_MODELS_BY_MODE[mode]
  const errors: string[] = []

  for (const modelName of candidateModels) {
    try {
      const text = await callGeminiWithModel(
        env.GEMINI_API_KEY.trim(),
        modelName,
        payload,
        filePart
      )
      return json({
        text,
        provider: 'gemini' as const,
        modelUsed: modelName,
        idempotencyKey: payload.idempotencyKey || '',
      })
    } catch (err) {
      errors.push(`${modelName}: ${(err as Error).message}`)
    }
  }

  return json(
    { error: `Gemini API lỗi: ${errors.join(' | ')}` },
    502
  )
}
