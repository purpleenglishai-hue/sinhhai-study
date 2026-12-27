export interface Env {
  GEMINI_API_KEY: string
  OPENROUTER_API_KEY?: string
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

const GEMINI_MODELS: Record<Mode, string> = {
  economy: 'gemini-2.5-flash-lite',
  balanced: 'gemini-2.5-flash',
  deep: 'gemini-2.5-pro',
}

const OPENROUTER_MODELS: Record<Mode, string> = {
  economy: 'openai/gpt-4o-mini',
  balanced: 'google/gemini-2.5-flash',
  deep: 'openai/gpt-4.1',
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
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  })
}

function inferMimeType(ext: string, fallback?: string): string {
  if (fallback) return fallback
  const map: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.m4a': 'audio/mp4',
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
  return map[ext.toLowerCase()] || 'application/octet-stream'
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
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${apiKey}`,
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
  if (!startRes.ok) {
    throw new Error(`Gemini Files start failed: ${await startRes.text()}`)
  }
  const uploadUrl = startRes.headers.get('x-goog-upload-url')
  if (!uploadUrl) throw new Error('Missing Gemini upload URL')

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'X-Goog-Upload-Command': 'upload, finalize',
      'X-Goog-Upload-Offset': '0',
      'Content-Type': mimeType,
    },
    body: bytes,
  })
  if (!uploadRes.ok) {
    throw new Error(`Gemini Files upload failed: ${await uploadRes.text()}`)
  }
  const uploaded = (await uploadRes.json()) as {
    file?: { uri?: string; mimeType?: string }
  }
  if (!uploaded.file?.uri) throw new Error('Gemini Files missing URI')
  return { uri: uploaded.file.uri, mimeType: uploaded.file.mimeType || mimeType }
}

async function callGemini(
  apiKey: string,
  model: string,
  payload: AnalyzePayload
): Promise<string> {
  const parts: Array<Record<string, unknown>> = []

  if (payload.file?.url) {
    const fileRes = await fetch(payload.file.url, { cache: 'no-store' })
    if (!fileRes.ok) {
      throw new Error(`Không tải được tệp từ Storage (HTTP ${fileRes.status})`)
    }
    const mimeType = inferMimeType(payload.file.ext, payload.file.mimeType)
    const sizeBytes = payload.file.sizeBytes ?? Number(fileRes.headers.get('content-length') || 0)

    // <= 15MB dùng inline_data, lớn hơn dùng Gemini Files API
    if (sizeBytes > 0 && sizeBytes <= 15 * 1024 * 1024) {
      const bytes = new Uint8Array(await fileRes.arrayBuffer())
      parts.push({
        inline_data: { mime_type: mimeType, data: toBase64(bytes) },
      })
    } else {
      const bytes = new Uint8Array(await fileRes.arrayBuffer())
      const uploaded = await uploadToGeminiFilesApi(apiKey, bytes, mimeType, payload.file.name)
      parts.push({
        file_data: { file_uri: uploaded.uri, mimeType: uploaded.mimeType },
      })
    }
  }

  const historyText = (payload.history || [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'AI'}: ${m.content}`)
    .join('\n')

  parts.push({
    text: [
      payload.file ? `Tệp đang phân tích: ${payload.file.name} (${payload.file.ext})` : '',
      historyText ? `Ngữ cảnh hội thoại gần đây:\n${historyText}` : '',
      `Yêu cầu: ${payload.prompt}`,
      'Chỉ trả lời dựa trên nội dung có thật trong tệp; không bịa số liệu.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  })

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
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

  const data = (await res.json()) as {
    error?: { message?: string }
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
  }
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gemini API error ${res.status}`)
  }

  const text =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('')
      .trim() || ''

  if (!text) throw new Error('Gemini trả về nội dung rỗng')
  return text
}

async function callOpenRouterFallback(
  apiKey: string,
  model: string,
  payload: AnalyzePayload
): Promise<string> {
  const messages = [
    {
      role: 'system',
      content:
        'Bạn là trợ lý phân tích tài liệu của sinhHAI. Trả lời tiếng Việt rõ ràng, chính xác.',
    },
    ...(payload.history || []).slice(-6),
    {
      role: 'user',
      content: payload.file
        ? `Tệp: ${payload.file.name} (${payload.file.url})\nYêu cầu: ${payload.prompt}`
        : payload.prompt,
    },
  ]

  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://sinhhai.com',
      'X-Title': 'sinhHAI Storage AI',
    },
    body: JSON.stringify({ model, messages }),
  })
  const data = (await res.json()) as {
    error?: { message?: string }
    choices?: Array<{ message?: { content?: string } }>
  }
  if (!res.ok) throw new Error(data?.error?.message || 'OpenRouter failed')
  return data?.choices?.[0]?.message?.content?.trim() || ''
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() })
  }
  if (request.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405)
  }

  const authHeader = request.headers.get('Authorization') || ''
  if (!authHeader.startsWith('Bearer ')) {
    return json({ error: 'Thiếu Firebase ID token' }, 401)
  }

  const payload = (await request.json()) as AnalyzePayload
  if (!payload?.prompt?.trim()) {
    return json({ error: 'Thiếu nội dung yêu cầu phân tích' }, 400)
  }

  const mode: Mode = payload.mode || 'balanced'
  const geminiModel = GEMINI_MODELS[mode]

  try {
    if (!env.GEMINI_API_KEY) {
      throw new Error('Chưa cấu hình GEMINI_API_KEY secret trên Cloudflare')
    }
    const text = await callGemini(env.GEMINI_API_KEY, geminiModel, payload)
    return json({
      text,
      provider: 'gemini' as const,
      modelUsed: geminiModel,
      idempotencyKey: payload.idempotencyKey,
    })
  } catch (geminiErr) {
    // Fallback sang OpenRouter paid nếu có key (đặc biệt cho câu hỏi text/không phải media nặng)
    if (env.OPENROUTER_API_KEY) {
      try {
        const orModel = OPENROUTER_MODELS[mode]
        const text = await callOpenRouterFallback(env.OPENROUTER_API_KEY, orModel, payload)
        return json({
          text,
          provider: 'openrouter' as const,
          modelUsed: orModel,
          idempotencyKey: payload.idempotencyKey,
        })
      } catch (orErr) {
        return json(
          {
            error: `Gemini lỗi: ${(geminiErr as Error).message} | OpenRouter lỗi: ${(orErr as Error).message}`,
          },
          502
        )
      }
    }
    return json({ error: (geminiErr as Error).message }, 502)
  }
}
