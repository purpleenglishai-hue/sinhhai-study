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

const INLINE_MAX_BYTES = 4 * 1024 * 1024
const FILES_API_MAX_BYTES = 20 * 1024 * 1024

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

function sanitizeErrorText(raw: string, maxLen = 180): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen)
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
  const clean = (fallback || '').split(';')[0].trim()
  if (clean && clean !== 'application/octet-stream') return clean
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
    '.csv': 'text/csv',
    '.txt': 'text/plain',
    '.md': 'text/markdown',
    '.json': 'application/json',
  }
  return map[(ext || '').toLowerCase()] || ''
}

function isGeminiDirectSupported(ext: string, mimeType: string): boolean {
  const e = (ext || '').toLowerCase()
  if (
    [
      '.pdf',
      '.png',
      '.jpg',
      '.jpeg',
      '.jfif',
      '.webp',
      '.gif',
      '.mp3',
      '.wav',
      '.m4a',
      '.ogg',
      '.mp4',
      '.mov',
      '.webm',
      '.csv',
      '.txt',
      '.md',
      '.json',
    ].includes(e)
  ) {
    return true
  }
  return (
    mimeType.startsWith('image/') ||
    mimeType.startsWith('audio/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('text/') ||
    mimeType === 'application/pdf'
  )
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

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20000): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

async function uploadToGeminiFilesApi(
  apiKey: string,
  bytes: Uint8Array,
  mimeType: string,
  displayName: string
): Promise<{ uri: string; mimeType: string }> {
  const startRes = await fetchWithTimeout(
    'https://generativelanguage.googleapis.com/upload/v1beta/files',
    {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(bytes.byteLength),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    },
    15000
  )
  const startText = await startRes.text()
  if (!startRes.ok) {
    throw new Error(`Files API start ${startRes.status}: ${sanitizeErrorText(startText, 120)}`)
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  if (!uploadUrl) throw new Error('Thiếu upload URL từ Files API')

  const uploadRes = await fetchWithTimeout(
    uploadUrl,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Command': 'upload, finalize',
        'X-Goog-Upload-Offset': '0',
        'Content-Type': mimeType,
      },
      body: toArrayBuffer(bytes),
    },
    25000
  )
  const uploadText = await uploadRes.text()
  if (!uploadRes.ok) {
    throw new Error(`Files API upload ${uploadRes.status}: ${sanitizeErrorText(uploadText, 120)}`)
  }
  const uploaded = JSON.parse(uploadText) as { file?: { uri?: string; mimeType?: string } }
  if (!uploaded.file?.uri) throw new Error('Thiếu file URI từ Files API')
  return { uri: uploaded.file.uri, mimeType: uploaded.file.mimeType || mimeType }
}

async function callGeminiWithModel(
  apiKey: string,
  model: string,
  payload: AnalyzePayload,
  filePart: Record<string, unknown> | null,
  fileNote?: string
): Promise<string> {
  const parts: Array<Record<string, unknown>> = []
  if (filePart) parts.push(filePart)

  const historyText = (payload.history || [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'AI'}: ${m.content}`)
    .join('\n')

  parts.push({
    text: [
      payload.file ? `Tệp: ${payload.file.name} (${payload.file.ext || 'file'})` : '',
      fileNote || '',
      historyText ? `Ngữ cảnh gần đây:\n${historyText}` : '',
      `Yêu cầu: ${payload.prompt}`,
      'Trả lời bằng tiếng Việt rõ ràng, mạch lạc, không bịa số liệu.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  })

  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: payload.mode === 'deep' ? 0.2 : 0.35,
          maxOutputTokens: payload.mode === 'deep' ? 4096 : 2048,
        },
      }),
    },
    25000
  )

  const rawText = await res.text()
  let data: {
    error?: { message?: string; status?: string }
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  } = {}
  try {
    data = rawText ? JSON.parse(rawText) : {}
  } catch {
    throw new Error(`Gemini HTTP ${res.status}: ${sanitizeErrorText(rawText, 120)}`)
  }

  if (!res.ok) {
    const detail = data?.error?.message || data?.error?.status || `HTTP ${res.status}`
    throw new Error(`Gemini ${res.status}: ${sanitizeErrorText(detail, 140)}`)
  }

  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || ''
  if (!text) throw new Error('Phản hồi rỗng từ Gemini')
  return text
}

export const onRequest: PagesFn<Env> = async (context) => {
  const { request, env } = context
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }
  if (request.method !== 'POST') {
    return json({ error: 'Phương thức không được hỗ trợ.' }, 405)
  }

  const authHeader = request.headers.get('Authorization') || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
  const claims = decodeJwtPayload(token)
  const nowSec = Math.floor(Date.now() / 1000)
  if (!claims?.sub || (claims.exp && claims.exp < nowSec)) {
    return json({ error: 'Phiên đăng nhập hết hạn, vui lòng đăng nhập lại.' }, 401)
  }
  if (env.FIREBASE_PROJECT_ID && claims.aud && claims.aud !== env.FIREBASE_PROJECT_ID) {
    return json({ error: `Sai FIREBASE_PROJECT_ID (aud=${claims.aud})` }, 401)
  }

  const apiKey = env.GEMINI_API_KEY?.trim()
  if (!apiKey) {
    return json({ error: 'Chưa cấu hình GEMINI_API_KEY trên máy chủ.' }, 500)
  }

  let payload: AnalyzePayload
  try {
    payload = (await request.json()) as AnalyzePayload
  } catch {
    return json({ error: 'Dữ liệu yêu cầu không hợp lệ.' }, 400)
  }

  if (!payload?.prompt?.trim()) {
    return json({ error: 'Vui lòng nhập yêu cầu phân tích.' }, 400)
  }

  let filePart: Record<string, unknown> | null = null
  let fileNote = ''

  if (payload.file?.url) {
    const mimeType = inferMimeType(payload.file.ext, payload.file.mimeType)
    const directSupported = isGeminiDirectSupported(payload.file.ext, mimeType)

    if (!directSupported) {
      fileNote =
        'Lưu ý: Định dạng tệp này chưa hỗ trợ đọc trực tiếp qua Gemini API; hãy nêu rõ giới hạn này và hỗ trợ theo yêu cầu/tên tệp nếu có.'
    } else {
      try {
        const fileRes = await fetchWithTimeout(payload.file.url, { cache: 'no-store' }, 15000)
        if (!fileRes.ok) {
          console.error('[storage/analyze] fetch file failed', fileRes.status, payload.file.fullPath)
          return json({ error: `Không tải được tệp (HTTP ${fileRes.status}).` }, 502)
        }
        const bytes = new Uint8Array(await fileRes.arrayBuffer())
        const sizeBytes = payload.file.sizeBytes ?? bytes.byteLength

        if (sizeBytes <= INLINE_MAX_BYTES) {
          filePart = {
            inline_data: { mime_type: mimeType, data: toBase64(bytes) },
          }
        } else if (sizeBytes <= FILES_API_MAX_BYTES) {
          const uploaded = await uploadToGeminiFilesApi(apiKey, bytes, mimeType, payload.file.name)
          filePart = {
            file_data: { file_uri: uploaded.uri, mime_type: uploaded.mimeType },
          }
        } else {
          fileNote =
            'Lưu ý: Tệp vượt giới hạn kích thước xử lý trực tiếp của máy chủ; hãy báo ngắn gọn để người dùng tách/nén tệp.'
        }
      } catch (fileErr) {
        const reason = fileErr instanceof Error ? fileErr.message : String(fileErr)
        console.error('[storage/analyze] file load error', payload.file.fullPath, reason)
        fileNote =
          'Lưu ý: Tạm thời không nạp được nội dung nhị phân của tệp; hãy phản hồi ngắn gọn và gợi ý thử lại.'
      }
    }
  }

  const mode: Mode = payload.mode || 'balanced'
  const candidateModels = GEMINI_MODELS_BY_MODE[mode]
  const errors: string[] = []

  for (const modelName of candidateModels) {
    try {
      const text = await callGeminiWithModel(apiKey, modelName, payload, filePart, fileNote)
      return json({
        text,
        provider: 'gemini' as const,
        modelUsed: modelName,
        idempotencyKey: payload.idempotencyKey || '',
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      console.error(`[storage/analyze] model ${modelName} failed:`, reason)
      errors.push(`${modelName}: ${sanitizeErrorText(reason, 120)}`)
    }
  }

  const summary = sanitizeErrorText(errors[0] || 'Dịch vụ phân tích đang bận, vui lòng thử lại.', 170)
  return json(
    {
      error: summary,
      details: errors,
    },
    502
  )
}
