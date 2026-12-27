import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState, useEffect, useCallback, useRef } from 'react'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import {
  Sparkles,
  FileText,
  Loader2,
  ExternalLink,
  Trash2,
  Send,
  LayoutGrid,
  List,
  BookOpen,
  HelpCircle,
  FileSpreadsheet,
  Copy,
  Check,
  Download,
  Save,
  AlertTriangle,
  ArrowRight,
  HardDrive,
  Lock,
} from 'lucide-react'
import { toast } from 'sonner'

// Import Firebase chuẩn từ dự án
import { storage, auth } from '@/firebase'
import {
  ref,
  uploadBytesResumable,
  uploadBytes,
  getDownloadURL,
  listAll,
  deleteObject,
  type StorageReference,
} from 'firebase/storage'

// Import hệ thống Gói cước & Quota
import {
  AI_MODEL_MODES,
  type AiModelModeId,
} from '@/features/billing/data/plans'
import {
  checkAiQuotaForMode,
  consumeAiCredits,
  getUserSubscription,
  type UserSubscription,
} from '@/features/billing/lib/quota'

export const Route = createFileRoute('/_authenticated/storage/')({
  component: StoragePage,
})

interface FileItem {
  name: string
  url: string
  size: string
  sizeBytes?: number
  fullPath: string
  isImage: boolean
  isAudioOrVideo: boolean
  ext: string
}

interface ChatMessage {
  id: string
  role: 'ai' | 'user'
  text: string
  modeUsed?: AiModelModeId
  sourceUsed?: 'paid_plan' | 'free_fallback' | 'cache'
}

interface ExtractedDocResult {
  content: string
  note: string
  fetchFailed: boolean
  isBinaryUnparsedPdf: boolean
}

interface CachedAnalysisEntry {
  answer: string
  modeUsed: AiModelModeId
  savedAt: number
}

const CACHE_TTL_MS = 1000 * 60 * 60 * 24 // 24 giờ
const LOCAL_CACHE_PREFIX = 'sinhhai_storage_ai_cache_v1:'

const MODE_SHORT_LABELS: Record<AiModelModeId, string> = {
  economy: 'Nhanh',
  balanced: 'Cân bằng',
  deep: 'Chuyên sâu',
}

const OPENROUTER_MODELS_BY_MODE: Record<AiModelModeId, string[]> = {
  economy: [
    (import.meta.env.VITE_OPENROUTER_MODEL_ECONOMY || '').trim(),
    'openai/gpt-4.1-mini',
    'openai/gpt-4o-mini',
    'deepseek/deepseek-v4.1-flash',
    'mistralai/mistral-5-flash',
  ].filter(Boolean),
  balanced: [
    (import.meta.env.VITE_OPENROUTER_MODEL_BALANCED || '').trim(),
    'google/gemini-3.8-flash',
    'anthropic/claude-haiku-5.5',
    'deepseek/deepseek-v4.1-flash-1214',
    'openai/gpt-4.1',
  ].filter(Boolean),
  deep: [
    (import.meta.env.VITE_OPENROUTER_MODEL_DEEP || '').trim(),
    'anthropic/claude-opus-5.5',
    'anthropic/claude-sonnet-5.5',
    'google/gemini-4-hydrogen',
    'openai/gpt-5',
  ].filter(Boolean),
}

const FREE_FALLBACK_MODELS = [
  (import.meta.env.VITE_OPENROUTER_MODEL_FREE || '').trim(),
  'openrouter/free',
].filter(Boolean)

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.jfif', '.gif'])
const MEDIA_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.mp4', '.mov', '.webm'])
const TEXT_EXTS = new Set([
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.xml',
  '.log',
  '.tsv',
  '.html',
  '.js',
  '.ts',
  '.tsx',
  '.py',
])

function getFileExt(name: string): string {
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx).toLowerCase() : ''
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / Math.pow(1024, i)).toFixed(i >= 2 ? 2 : 0)} ${units[i]}`
}

function isPaidSubscriptionActive(sub: UserSubscription | null): boolean {
  if (!sub) return false
  const anySub = sub as Record<string, unknown>
  const status = String(anySub.status || '').toLowerCase()
  const planId = String(anySub.planId || anySub.tier || '').toLowerCase()
  const isActiveStatus =
    status === 'active' || status === 'trialing' || status === 'paid'
  const isPaidPlan =
    Boolean(planId) &&
    planId !== 'free' &&
    planId !== 'none' &&
    planId !== 'guest'
  return isActiveStatus && isPaidPlan
}

function hashPrompt(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function buildCacheKey(
  uid: string,
  fullPath: string,
  mode: AiModelModeId,
  chunkIndex: number,
  promptText: string
): string {
  return `${uid}|${fullPath}|${mode}|c${chunkIndex}|${hashPrompt(promptText.trim().toLowerCase())}`
}

function readLocalCache(key: string): CachedAnalysisEntry | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(`${LOCAL_CACHE_PREFIX}${key}`)
    if (!raw) return null
    const parsed = JSON.parse(raw) as CachedAnalysisEntry
    if (!parsed?.answer || !parsed?.savedAt) return null
    if (Date.now() - parsed.savedAt > CACHE_TTL_MS) {
      window.localStorage.removeItem(`${LOCAL_CACHE_PREFIX}${key}`)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function writeLocalCache(key: string, entry: CachedAnalysisEntry): void {
  if (typeof window === 'undefined') return
  try {
    const serialized = JSON.stringify(entry)
    // Tránh lưu bản ghi quá lớn vào localStorage
    if (serialized.length > 180_000) return
    window.localStorage.setItem(`${LOCAL_CACHE_PREFIX}${key}`, serialized)
  } catch {
    // Bỏ qua nếu đầy bộ nhớ trình duyệt
  }
}

// Giải nén DEFLATE bằng Web Streams API (không cần thư viện ngoài)
async function inflateRawDeflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined') return null
  try {
    const stream = new Blob([bytes.buffer as ArrayBuffer])
      .stream()
      .pipeThrough(new DecompressionStream('deflate-raw'))
    const out = await new Response(stream).arrayBuffer()
    return new Uint8Array(out)
  } catch {
    return null
  }
}

// Đọc nhanh các entry XML bên trong file ZIP (.docx/.xlsx/.pptx)
async function extractDocxXmlFromZip(buffer: ArrayBuffer): Promise<string> {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const collected: string[] = []

  let offset = 0
  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true)
    if (sig !== 0x04034b50) break // Local file header signature

    const compressionMethod = view.getUint16(offset + 8, true)
    const compressedSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)

    const nameStart = offset + 30
    const nameEnd = nameStart + nameLen
    if (nameEnd > bytes.length) break

    const entryName = decoder.decode(bytes.subarray(nameStart, nameEnd))
    const dataStart = nameEnd + extraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.length) break

    const isTargetXml =
      entryName === 'word/document.xml' ||
      /^word\/(header|footer)\d*\.xml$/.test(entryName)

    if (isTargetXml) {
      const slice = bytes.subarray(dataStart, dataEnd)
      let xmlBytes: Uint8Array | null = null

      if (compressionMethod === 0) {
        xmlBytes = slice
      } else if (compressionMethod === 8) {
        xmlBytes = await inflateRawDeflate(slice)
      }

      if (xmlBytes) {
        const xmlText = decoder.decode(xmlBytes)
        const paragraphs = xmlText.split(/<\/w:p>/g)
        for (const p of paragraphs) {
          const runs = Array.from(p.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)).map(
            (m) => m[1]
          )
          const line = runs.join('').trim()
          if (line) collected.push(line)
        }
      }
    }

    offset = dataEnd
  }

  return collected.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// Lọc văn bản từ file RTF (bỏ bảng font/màu/header)
function extractRtfText(raw: string): string {
  const withoutTables = raw
    .replace(/\{\\fonttbl[\s\S]*?\}\s*/g, '')
    .replace(/\{\\colortbl[\s\S]*?\}\s*/g, '')
    .replace(/\{\\stylesheet[\s\S]*?\}\s*/g, '')

  const decodedHex = withoutTables.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => {
    const code = parseInt(hex, 16)
    return String.fromCharCode(code)
  })

  const decodedUnicode = decodedHex.replace(/\\u(-?\d+)\??/g, (_, num) => {
    const code = Number(num)
    return code >= 0 ? String.fromCharCode(code) : ''
  })

  return decodedUnicode
    .replace(/\\par[d]?/g, '\n')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Trích xuất text thô từ PDF stream không nén (nếu có)
function extractPlainPdfText(buffer: ArrayBuffer): string {
  const decoder = new TextDecoder('latin1')
  const raw = decoder.decode(buffer)
  const parts: string[] = []

  const matches = Array.from(raw.matchAll(/\(([^()\\]{2,200})\)/g))
  for (const m of matches) {
    const chunk = m[1]
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, ' ')
      .replace(/\\\(/g, '(')
      .replace(/\\\)/g, ')')
      .trim()
    if (/[A-Za-zÀ-ỹ0-9]{2,}/.test(chunk)) {
      parts.push(chunk)
    }
  }
  return parts.join(' ').replace(/\s{2,}/g, ' ').trim()
}

async function fetchBufferWithFallback(
  url: string,
  startByte: number,
  endByte: number
): Promise<{
  buffer: ArrayBuffer | null
  fullBuffer: ArrayBuffer | null
  totalSize: number
  error?: string
}> {
  // Với file ZIP/DOCX cần đọc từ đầu để giải nén đúng header
  const resGet = await fetch(url, { cache: 'no-store' }).catch(() => null)
  if (resGet && resGet.ok) {
    const fullBuffer = await resGet.arrayBuffer()
    const sliced = fullBuffer.slice(
      startByte,
      Math.min(endByte + 1, fullBuffer.byteLength)
    )
    return { buffer: sliced, fullBuffer, totalSize: fullBuffer.byteLength }
  }

  try {
    const resRange = await fetch(url, {
      headers: { Range: `bytes=${startByte}-${endByte}` },
      cache: 'no-store',
    })
    if (resRange.ok || resRange.status === 206) {
      const buffer = await resRange.arrayBuffer()
      const totalHeader = resRange.headers.get('content-range')
      const totalSize = totalHeader?.includes('/')
        ? Number(totalHeader.split('/').pop()) || buffer.byteLength
        : buffer.byteLength
      return { buffer, fullBuffer: null, totalSize }
    }
    return { buffer: null, fullBuffer: null, totalSize: 0, error: `HTTP ${resRange.status}` }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'CORS/Network error'
    return { buffer: null, fullBuffer: null, totalSize: 0, error: msg }
  }
}

async function extractFileContentForAI(
  file: FileItem,
  maxChars: number,
  chunkIndex = 0
): Promise<ExtractedDocResult> {
  const ext = file.ext || getFileExt(file.name)

  if (IMAGE_EXTS.has(ext)) {
    return {
      content: '',
      note: `Tệp hình ảnh (${ext || 'image'}). Phân tích trực tiếp qua vision.`,
      fetchFailed: false,
      isBinaryUnparsedPdf: false,
    }
  }

  if (MEDIA_EXTS.has(ext)) {
    return {
      content: '',
      note: `Tệp đa phương tiện (${ext}, ${file.size}).`,
      fetchFailed: false,
      isBinaryUnparsedPdf: false,
    }
  }

  const chunkSizeBytes = 2 * 1024 * 1024
  const startByte = chunkIndex * chunkSizeBytes
  const endByte = startByte + chunkSizeBytes - 1

  const { buffer, fullBuffer, totalSize, error } = await fetchBufferWithFallback(
    file.url,
    startByte,
    endByte
  )

  if (!buffer && !fullBuffer) {
    return {
      content: '',
      note: `Không thể tải trực tiếp nội dung tệp từ Storage (${error || 'CORS blocked'}).`,
      fetchFailed: true,
      isBinaryUnparsedPdf: false,
    }
  }

  if (ext === '.docx') {
    const sourceBuffer = fullBuffer || buffer!
    const docxText = await extractDocxXmlFromZip(sourceBuffer)
    if (docxText.length > 0) {
      const start = chunkIndex * maxChars
      const sliced = docxText.slice(start, start + maxChars)
      return {
        content: sliced,
        note: `DOCX đã giải nén (${formatBytes(totalSize)}), tổng ${docxText.length.toLocaleString('vi-VN')} ký tự.`,
        fetchFailed: false,
        isBinaryUnparsedPdf: false,
      }
    }
  }

  if (ext === '.rtf') {
    const sourceBuffer = fullBuffer || buffer!
    const rawRtf = new TextDecoder('utf-8', { fatal: false }).decode(sourceBuffer)
    const rtfText = extractRtfText(rawRtf)
    if (rtfText.length > 0) {
      const start = chunkIndex * maxChars
      const sliced = rtfText.slice(start, start + maxChars)
      return {
        content: sliced,
        note: `RTF đã lọc mã định dạng (${formatBytes(totalSize)}).`,
        fetchFailed: false,
        isBinaryUnparsedPdf: false,
      }
    }
  }

  if (ext === '.pdf') {
    const sourceBuffer = fullBuffer || buffer!
    const pdfText = extractPlainPdfText(sourceBuffer)
    if (pdfText.length >= 120) {
      const start = chunkIndex * maxChars
      return {
        content: pdfText.slice(start, start + maxChars),
        note: `PDF trích xuất văn bản (${formatBytes(totalSize)}).`,
        fetchFailed: false,
        isBinaryUnparsedPdf: false,
      }
    }
    return {
      content: '',
      note: `PDF nén/scan (${formatBytes(totalSize)}) — chưa có lớp giải mã PDF phía trình duyệt.`,
      fetchFailed: false,
      isBinaryUnparsedPdf: true,
    }
  }

  const targetBuf = buffer || fullBuffer!
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const text = decoder.decode(targetBuf)
  const cleaned = TEXT_EXTS.has(ext)
    ? text
    : text.replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF\n\r\t]/g, ' ')

  const note =
    totalSize > chunkSizeBytes
      ? `Tệp lớn (${formatBytes(totalSize)}) — phân đoạn #${chunkIndex + 1}.`
      : `Tệp ${formatBytes(totalSize)}.`

  return {
    content: cleaned.trim().slice(0, maxChars),
    note,
    fetchFailed: false,
    isBinaryUnparsedPdf: false,
  }
}

function StoragePage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<typeof auth.currentUser>(
    auth.currentUser
  )
  const [subscription, setSubscription] = useState<UserSubscription | null>(null)
  const [loadingSub, setLoadingSub] = useState<boolean>(true)
  const [uploading, setUploading] = useState<boolean>(false)
  const [progress, setProgress] = useState<number>(0)
  const [files, setFiles] = useState<FileItem[]>([])

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [selectedMode, setSelectedMode] = useState<AiModelModeId>('balanced')
  const [chunkIndex, setChunkIndex] = useState<number>(0)
  const [extractInfo, setExtractInfo] = useState<string>('')
  const [quotaNotice, setQuotaNotice] = useState<{
    message: string
    suggestAddon: boolean
    isFallback?: boolean
  } | null>(null)

  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null)
  const [analyzing, setAnalyzing] = useState<boolean>(false)
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([])
  const [userPrompt, setUserPrompt] = useState<string>('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  // Bộ nhớ tạm trong phiên để truy xuất tức thì không tốn token/credit
  const memoryCacheRef = useRef>(new Map())

  const hasPaidPlan = isPaidSubscriptionActive(subscription)

  const storageQuotaGb = subscription?.storageQuotaGb
    ? Number(subscription.storageQuotaGb)
    : 1
  const maxUploadBytes = Math.max(1, storageQuotaGb) * 1024 * 1024 * 1024

  const getOpenRouterApiKey = () => {
    return (import.meta.env.VITE_OPENROUTER_API_KEY || '').trim()
  }

  const fetchUserFiles = useCallback(
    async (uid: string, quotaGbLabel = storageQuotaGb) => {
      try {
        const listRef = ref(storage, `documents/${uid}/`)
        const res = await listAll(listRef)
        const filePromises = res.items.map(async (itemRef: StorageReference) => {
          const url = await getDownloadURL(itemRef)
          const originalName = itemRef.name.includes('_')
            ? itemRef.name.substring(itemRef.name.indexOf('_') + 1)
            : itemRef.name

          const ext = getFileExt(originalName)
          const isImage = IMAGE_EXTS.has(ext)
          const isAudioOrVideo = MEDIA_EXTS.has(ext)

          return {
            name: originalName,
            url,
            size: `Hạn mức ${quotaGbLabel} GB`,
            fullPath: itemRef.fullPath,
            isImage,
            isAudioOrVideo,
            ext,
          }
        })
        const resolvedFiles = await Promise.all(filePromises)
        setFiles(resolvedFiles)
      } catch (error) {
        console.error('Lỗi khi tải danh sách file cá nhân:', error)
      }
    },
    [storageQuotaGb]
  )

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(async (user) => {
      setCurrentUser(user)
      setLoadingSub(true)
      if (user) {
        const sub = await getUserSubscription(user.uid)
        setSubscription(sub)
        const quotaGb = sub?.storageQuotaGb ? Number(sub.storageQuotaGb) : 1
        await fetchUserFiles(user.uid, quotaGb)
      } else {
        setSubscription(null)
        setFiles([])
        setSelectedFile(null)
      }
      setLoadingSub(false)
    })
    return () => unsubscribe()
  }, [fetchUserFiles])

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !currentUser) {
      toast.error('Vui lòng đăng nhập lại để tải tài liệu lên kho cá nhân.')
      return
    }

    if (file.size > maxUploadBytes) {
      toast.error(
        `Tài liệu (${formatBytes(file.size)}) vượt quá hạn mức ${storageQuotaGb} GB của gói hiện tại.`
      )
      return
    }

    setUploading(true)
    const storageRef = ref(
      storage,
      `documents/${currentUser.uid}/${Date.now()}_${file.name}`
    )
    const uploadTask = uploadBytesResumable(storageRef, file)

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        const prog = (snapshot.bytesTransferred / snapshot.totalBytes) * 100
        setProgress(Math.round(prog))
      },
      (error: Error) => {
        console.error('Upload failed:', error)
        toast.error('Không thể tải tài liệu lên kho lưu trữ.')
        setUploading(false)
      },
      async () => {
        setUploading(false)
        setProgress(0)
        toast.success(`Đã tải lên "${file.name}" (${formatBytes(file.size)})`)
        fetchUserFiles(currentUser.uid)
      }
    )
  }

  const handleDeleteFile = async (fileItem: FileItem) => {
    if (!confirm(`Bạn có chắc chắn muốn xóa tài liệu "${fileItem.name}" không?`))
      return

    try {
      const fileRef = ref(storage, fileItem.fullPath)
      await deleteObject(fileRef)
      if (selectedFile?.name === fileItem.name) {
        setSelectedFile(null)
        setChatHistory([])
        setExtractInfo('')
      }
      if (currentUser) {
        fetchUserFiles(currentUser.uid)
      }
      toast.success('Đã xóa tài liệu khỏi kho.')
    } catch (error) {
      console.error('Lỗi khi xóa file:', error)
      toast.error('Không thể xóa tài liệu này.')
    }
  }

  const callOpenRouterWithStorageFile = async (
    file: FileItem,
    promptText: string,
    mode: AiModelModeId,
    isFreeFallback: boolean,
    extracted: ExtractedDocResult
  ): Promise<string> => {
    const apiKey = getOpenRouterApiKey()
    if (!apiKey) {
      return '⚠️ Chưa cấu hình VITE_OPENROUTER_API_KEY trên Cloudflare Pages.'
    }
    if (!apiKey.startsWith('sk-or-')) {
      return '⚠️ VITE_OPENROUTER_API_KEY chưa đúng định dạng OpenRouter (cần bắt đầu bằng "sk-or-").'
    }

    const userContent: Array<Record<string, unknown>> = []
    if (file.isImage && !isFreeFallback) {
      userContent.push({
        type: 'image_url',
        image_url: { url: file.url },
      })
    }

    const instruction = file.isImage
      ? `Hãy phân tích kỹ hình ảnh "${file.name}" và thực hiện yêu cầu: ${promptText}`
      : extracted.content
        ? `Tệp: "${file.name}" (${extracted.note}).\nNội dung trích xuất:\n"""\n${extracted.content}\n"""\n\nYêu cầu: ${promptText}`
        : `Tệp: "${file.name}" (${extracted.note}). Không tự bịa nội dung tài liệu nếu chưa có văn bản; chỉ trả lời ngắn gọn trạng thái và hướng dẫn tiếp theo.`

    userContent.push({
      type: 'text',
      text: instruction,
    })

    const modelsToTry = isFreeFallback
      ? FREE_FALLBACK_MODELS
      : OPENROUTER_MODELS_BY_MODE[mode]

    let lastErrorMessage = 'Lỗi kết nối OpenRouter API'

    for (const modelName of modelsToTry) {
      try {
        const response = await fetch(
          'https://openrouter.ai/api/v1/chat/completions',
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
              'HTTP-Referer':
                typeof window !== 'undefined'
                  ? window.location.origin
                  : 'https://sinhhai.com',
              'X-Title': 'sinhHAI Storage AI',
            },
            body: JSON.stringify({
              model: modelName,
              max_tokens: mode === 'deep' ? 4096 : 2048,
              messages: [
                {
                  role: 'system',
                  content:
                    'Bạn là trợ lý phân tích tài liệu của sinhHAI. Chỉ phân tích dựa trên nội dung thực tế được cung cấp, tuyệt đối không bịa hoặc giả lập nội dung tệp. Trả lời rõ ràng bằng tiếng Việt.',
                },
                {
                  role: 'user',
                  content: userContent,
                },
              ],
            }),
          }
        )

        const data = await response.json()
        if (response.ok) {
          const content = data?.choices?.[0]?.message?.content?.trim()
          if (content) return content
        }

        lastErrorMessage =
          data?.error?.message || `Model ${modelName} không phản hồi`
      } catch (err: unknown) {
        lastErrorMessage =
          err instanceof Error ? err.message : 'Lỗi mạng khi gọi OpenRouter'
      }
    }

    throw new Error(lastErrorMessage)
  }

  const executeDocumentAnalysis = async (
    file: FileItem,
    promptText: string,
    appendUserMsg: boolean,
    overrideChunk = chunkIndex
  ) => {
    if (!currentUser?.uid) {
      toast.error('Vui lòng đăng nhập để sử dụng AI phân tích tài liệu.')
      return
    }

    if (!hasPaidPlan) {
      setQuotaNotice({
        message:
          'Tính năng Phân tích tài liệu AI chỉ mở cho tài khoản đã đăng ký gói cước trả phí.',
        suggestAddon: true,
      })
      toast.error(
        'Vui lòng đăng ký gói cước để mở khóa 3 chế độ Nhanh / Cân bằng / Chuyên sâu.'
      )
      return
    }

    if (appendUserMsg) {
      setChatHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}-u`,
          role: 'user',
          text: promptText,
        },
      ])
    }

    setAnalyzing(true)

    try {
      const cacheKey = buildCacheKey(
        currentUser.uid,
        file.fullPath,
        selectedMode,
        overrideChunk,
        promptText
      )

      // 1. Kiểm tra bộ nhớ tạm (RAM -> localStorage) trước khi trừ Credit
      const memCached = memoryCacheRef.current.get(cacheKey)
      const localCached = memCached || readLocalCache(cacheKey)
      if (localCached) {
        memoryCacheRef.current.set(cacheKey, localCached)
        setQuotaNotice(null)
        setChatHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}-cache`,
            role: 'ai',
            text: localCached.answer,
            modeUsed: localCached.modeUsed,
            sourceUsed: 'cache',
          },
        ])
        toast.info('Đã tải từ bộ nhớ tạm (không tốn Credit)')
        return
      }

      // 2. Kiểm tra quota/credit thật
      const quotaCheck = await checkAiQuotaForMode(
        currentUser.uid,
        selectedMode,
        1,
        'storage_ai'
      )

      if (!quotaCheck.allowed) {
        setQuotaNotice({
          message:
            quotaCheck.reason ||
            'Hết credit/hạn mức kỳ này. Vui lòng mua thêm gói bổ sung để tiếp tục.',
          suggestAddon: quotaCheck.shouldSuggestAddon ?? true,
        })
        setChatHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}-err`,
            role: 'ai',
            text: `⚠️ ${quotaCheck.reason || 'Hết credit phân tích tài liệu.'}`,
          },
        ])
        return
      }

      const effectiveMode: AiModelModeId =
        quotaCheck.source === 'free_fallback' ? 'economy' : selectedMode

      const maxChars =
        effectiveMode === 'deep'
          ? 36000
          : effectiveMode === 'balanced'
            ? 20000
            : 10000

      const extracted = await extractFileContentForAI(
        file,
        maxChars,
        overrideChunk
      )
      setExtractInfo(extracted.note)

      if (extracted.isBinaryUnparsedPdf && !file.isImage) {
        setChatHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}-pdf`,
            role: 'ai',
            text: `⚠️ Tệp "${file.name}" là PDF nén/scan nên trình duyệt chưa trích xuất trực tiếp được văn bản thuần (tránh trả lời suy đoán sai). Bạn có thể bấm "Mở tài liệu gốc" hoặc dùng tài liệu DOCX/RTF/TXT/ảnh.`,
            modeUsed: effectiveMode,
          },
        ])
        return
      }

      const answer = await callOpenRouterWithStorageFile(
        file,
        promptText,
        effectiveMode,
        quotaCheck.source === 'free_fallback',
        extracted
      )

      await consumeAiCredits(
        currentUser.uid,
        quotaCheck.requiredCredits,
        quotaCheck.source
      )

      const updatedSub = await getUserSubscription(currentUser.uid)
      setSubscription(updatedSub)
      setQuotaNotice(null)

      const entry: CachedAnalysisEntry = {
        answer,
        modeUsed: effectiveMode,
        savedAt: Date.now(),
      }
      memoryCacheRef.current.set(cacheKey, entry)
      writeLocalCache(cacheKey, entry)

      setChatHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}-ai`,
          role: 'ai',
          text: answer,
          modeUsed: effectiveMode,
          sourceUsed:
            quotaCheck.source === 'free_fallback' ? 'free_fallback' : 'paid_plan',
        },
      ])
    } catch (error: unknown) {
      console.error('Lỗi khi phân tích tài liệu qua OpenRouter:', error)
      const message =
        error instanceof Error ? error.message : 'Vui lòng thử lại.'
      setChatHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: 'ai',
          text: `⚠️ Lỗi phân tích tài liệu: ${message}`,
        },
      ])
    } finally {
      setAnalyzing(false)
    }
  }

  const handleStartAnalysis = async (file: FileItem) => {
    setSelectedFile(file)
    setChunkIndex(0)
    setChatHistory([])
    setExtractInfo('')
    await executeDocumentAnalysis(
      file,
      'Phân tích chi tiết tài liệu này theo yêu cầu, tóm tắt cấu trúc, điểm cốt lõi, số liệu quan trọng và đề xuất hành động.',
      false,
      0
    )
  }

  const sendAIRequest = async (promptText: string) => {
    if (!promptText.trim() || !selectedFile || analyzing) return
    await executeDocumentAnalysis(
      selectedFile,
      promptText.trim(),
      true,
      chunkIndex
    )
  }

  const handleSendPrompt = (e: React.FormEvent) => {
    e.preventDefault()
    if (!userPrompt.trim() || analyzing) return
    const q = userPrompt
    setUserPrompt('')
    sendAIRequest(q)
  }

  const handleCopyResult = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text)
      setCopiedId(msg.id)
      toast.success('Đã sao chép nội dung phân tích')
      setTimeout(() => setCopiedId(null), 2000)
    } catch {
      toast.error('Không thể sao chép nội dung.')
    }
  }

  const handleDownloadResult = (msg: ChatMessage) => {
    const baseName = (selectedFile?.name || 'phan-tich-tai-lieu').replace(
      /\.[^/.]+$/,
      ''
    )
    const blob = new Blob([msg.text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${baseName}-ai.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    toast.success('Đã tải tệp phân tích về máy')
  }

  const handleSaveToStorage = async (msg: ChatMessage) => {
    if (!currentUser?.uid) {
      toast.error('Vui lòng đăng nhập để lưu vào Kho tài liệu.')
      return
    }
    setSavingId(msg.id)
    try {
      const baseName = (selectedFile?.name || 'tai-lieu').replace(
        /\.[^/.]+$/,
        ''
      )
      const saveFileName = `${baseName}-tom-tat-AI.txt`
      const storageRef = ref(
        storage,
        `documents/${currentUser.uid}/${Date.now()}_${saveFileName}`
      )
      const blob = new Blob([msg.text], { type: 'text/plain;charset=utf-8' })
      await uploadBytes(storageRef, blob)
      toast.success(`Đã lưu "${saveFileName}" vào Kho tài liệu`)
      fetchUserFiles(currentUser.uid)
    } catch (error) {
      console.error('Lỗi lưu vào kho:', error)
      toast.error('Không thể lưu vào Kho tài liệu lúc này.')
    } finally {
      setSavingId(null)
    }
  }

  return (
    <>
      <Header fixed>
        <Search />
        <div className='ml-auto flex items-center space-x-2 sm:space-x-4'>
          <ThemeSwitch />
          <ProfileDropdown />
        </div>
      </Header>

      <Main className='flex min-w-0 flex-1 flex-col gap-6 p-4 sm:p-6'>
        <div className='flex flex-col justify-between gap-4 sm:flex-row sm:items-center'>
          <div className='min-w-0'>
            <h1 className='text-xl font-bold tracking-tight sm:text-2xl'>
              Thư viện & Kho tài liệu AI
            </h1>
            <p className='text-xs text-muted-foreground sm:text-sm'>
              Kho lưu trữ {storageQuotaGb} GB & phân tích đa định dạng có bộ nhớ tạm không tốn Credit.
            </p>
          </div>

          <div className='flex flex-wrap items-center gap-2 sm:gap-3'>
            <Button
              type='button'
              variant='outline'
              onClick={() => navigate({ to: '/pricing' as never })}
              className='h-9 gap-1.5 border-purple-600/40 bg-background px-3.5 text-sm font-medium text-foreground shadow-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
            >
              <HardDrive className='size-4' />
              <span>Nâng Cấp Dung Lượng</span>
            </Button>
            <label className='flex h-9 cursor-pointer items-center gap-2 rounded-md border border-purple-600/40 bg-background px-4 text-sm font-medium text-foreground shadow-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'>
              {uploading ? <Loader2 className='size-4 animate-spin' /> : null}
              {uploading
                ? `Đang tải lên (${progress}%)...`
                : '+ Tải tài liệu lên'}
              <input
                type='file'
                className='hidden'
                onChange={handleFileUpload}
                disabled={uploading}
                accept='.pdf,.doc,.docx,.rtf,.xls,.xlsx,.ppt,.pptx,.txt,.md,.csv,.json,.epub,.png,.jpg,.jpeg,.webp,.mp3,.mp4'
              />
            </label>
          </div>
        </div>

        {quotaNotice && (
          <div className='flex flex-col justify-between gap-3 rounded-xl border border-purple-600/35 bg-purple-50/60 p-3.5 text-xs dark:bg-purple-950/30 sm:flex-row sm:items-center sm:text-sm'>
            <div className='flex items-start gap-2.5'>
              <AlertTriangle className='mt-0.5 size-4 shrink-0 text-purple-600' />
              <span className='text-foreground'>{quotaNotice.message}</span>
            </div>
            {quotaNotice.suggestAddon && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => navigate({ to: '/pricing' as never })}
                className='shrink-0 gap-1.5 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
              >
                <span>Đăng ký / Gia hạn gói</span>
                <ArrowRight className='size-3.5' />
              </Button>
            )}
          </div>
        )}

        <div className='grid min-w-0 flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-12'>
          {/* Cột danh sách file */}
          <div className='flex min-h-[420px] min-w-0 flex-col rounded-xl border border-purple-600/30 bg-card p-4 shadow-xs dark:border-purple-400/30 sm:p-5 lg:col-span-4 lg:h-[680px]'>
            <div className='mb-3 flex items-center justify-between border-b pb-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold'>
                <BookOpen className='size-4 text-purple-600' /> Thư viện của tôi ({files.length})
              </h2>
              <div className='flex items-center rounded-md bg-muted p-1'>
                <Button
                  size='icon'
                  variant={viewMode === 'grid' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'grid' ? 'bg-purple-600 text-white hover:bg-purple-700' : ''}`}
                  onClick={() => setViewMode('grid')}
                >
                  <LayoutGrid size={13} />
                </Button>
                <Button
                  size='icon'
                  variant={viewMode === 'list' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'list' ? 'bg-purple-600 text-white hover:bg-purple-700' : ''}`}
                  onClick={() => setViewMode('list')}
                >
                  <List size={13} />
                </Button>
              </div>
            </div>

            {files.length === 0 ? (
              <div className='flex flex-1 flex-col items-center justify-center p-4 text-center text-muted-foreground'>
                <BookOpen className='mb-2 size-10 text-purple-300' />
                <p className='text-xs'>Chưa có tài liệu nào trong thư viện.</p>
              </div>
            ) : (
              <div className='flex-1 overflow-y-auto pr-1'>
                {viewMode === 'grid' ? (
                  <div className='grid grid-cols-2 gap-3'>
                    {files.map((file, index) => (
                      <div
                        key={index}
                        className={`flex cursor-pointer flex-col justify-between rounded-xl border bg-background p-3 shadow-2xs transition-all hover:border-purple-500 ${
                          selectedFile?.name === file.name
                            ? 'bg-purple-50/20 ring-2 ring-purple-600'
                            : 'border-purple-600/20'
                        }`}
                        onClick={() => handleStartAnalysis(file)}
                      >
                        <div className='flex flex-col items-center pb-2 text-center'>
                          {file.isImage ? (
                            <div className='mb-2 flex h-24 w-full items-center justify-center overflow-hidden rounded-md border bg-muted'>
                              <img
                                src={file.url}
                                alt={file.name}
                                className='h-full w-full object-cover'
                              />
                            </div>
                          ) : (
                            <div className='relative mb-2 flex h-20 w-14 flex-col items-center justify-center overflow-hidden rounded-md border border-purple-400/30 bg-gradient-to-br from-purple-700 to-indigo-900 p-1 text-white shadow-md'>
                              <FileText size={20} className='mb-1 text-purple-200' />
                              <span className='w-full truncate px-1 text-center text-[8px] font-bold tracking-wider text-purple-100 uppercase'>
                                {file.ext.replace('.', '') || 'FILE'}
                              </span>
                            </div>
                          )}
                          <span className='line-clamp-2 w-full text-xs font-semibold' title={file.name}>
                            {file.name}
                          </span>
                        </div>

                        <div className='mt-auto flex items-center justify-between border-t pt-2 text-[10px] text-muted-foreground'>
                          <span className='max-w-[75%] truncate'>{file.size}</span>
                          <Button
                            size='icon'
                            variant='ghost'
                            className='h-6 w-6 text-destructive hover:bg-destructive/10'
                            onClick={(e) => {
                              e.stopPropagation()
                              handleDeleteFile(file)
                            }}
                          >
                            <Trash2 size={12} />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className='space-y-3'>
                    {files.map((file, index) => (
                      <div
                        key={index}
                        className='flex flex-col gap-2 rounded-lg border border-purple-600/20 bg-background p-3'
                      >
                        <div className='flex items-center gap-2 overflow-hidden'>
                          <FileText className='size-4 shrink-0 text-purple-600' />
                          <span className='block truncate text-xs font-medium'>{file.name}</span>
                        </div>
                        <div className='flex items-center justify-between border-t pt-1'>
                          <span className='text-[10px] text-muted-foreground'>{file.size}</span>
                          <div className='flex items-center gap-1'>
                            <Button
                              size='sm'
                              variant='outline'
                              className='h-7 border-purple-600/35 px-2.5 text-xs hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                              onClick={() => handleStartAnalysis(file)}
                            >
                              <Sparkles className='mr-1 size-3' />
                              {selectedFile?.name === file.name ? 'Đang chọn' : 'Phân tích'}
                            </Button>
                            <a href={file.url} target='_blank' rel='noopener noreferrer'>
                              <Button size='icon' variant='ghost' className='h-7 w-7'>
                                <ExternalLink className='size-3.5 text-muted-foreground' />
                              </Button>
                            </a>
                            <Button
                              size='icon'
                              variant='ghost'
                              className='h-7 w-7 text-destructive hover:bg-destructive/10'
                              onClick={() => handleDeleteFile(file)}
                            >
                              <Trash2 className='size-3.5' />
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Cột phân tích AI */}
          <div className='relative flex min-h-[540px] min-w-0 flex-col rounded-xl border border-purple-600/30 bg-card p-4 shadow-xs dark:border-purple-400/30 sm:p-6 lg:col-span-8 lg:h-[680px]'>
            <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold text-purple-700 dark:text-purple-300 sm:text-lg'>
                <Sparkles className='size-5 shrink-0' /> Trợ lý AI đọc tài liệu chuyên sâu
              </h2>
              {selectedFile && (
                <a href={selectedFile.url} target='_blank' rel='noopener noreferrer'>
                  <Button
                    size='sm'
                    variant='outline'
                    className='h-7 gap-1 border-purple-600/35 text-xs hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  >
                    <ExternalLink size={12} /> Mở tài liệu gốc
                  </Button>
                </a>
              )}
            </div>

            {!loadingSub && !hasPaidPlan && (
              <div className='mb-3 flex flex-col justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs sm:flex-row sm:items-center'>
                <div className='flex items-center gap-2'>
                  <Lock className='size-4 shrink-0 text-amber-600' />
                  <span>
                    Tài khoản chưa có gói trả phí đang hoạt động. Đăng ký gói để mở 3 chế độ <strong>Nhanh / Cân bằng / Chuyên sâu</strong>.
                  </span>
                </div>
                <Button
                  size='sm'
                  onClick={() => navigate({ to: '/pricing' as never })}
                  className='shrink-0 bg-purple-600 text-white hover:bg-purple-700'
                >
                  Kích hoạt gói
                </Button>
              </div>
            )}

            {/* Bộ chọn 3 chế độ model */}
            <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
              <div className='flex flex-wrap items-center gap-1.5'>
                <span className='mr-1 text-[11px] font-semibold text-muted-foreground'>
                  Chế độ AI:
                </span>
                {AI_MODEL_MODES.map((m) => {
                  const active = selectedMode === m.id
                  return (
                    <button
                      key={m.id}
                      type='button'
                      disabled={!hasPaidPlan}
                      onClick={() => setSelectedMode(m.id)}
                      className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-all ${
                        !hasPaidPlan
                          ? 'cursor-not-allowed opacity-50'
                          : active
                            ? 'border-purple-600 bg-purple-600 text-white'
                            : 'border-purple-600/30 bg-background hover:border-purple-600'
                      }`}
                    >
                      {MODE_SHORT_LABELS[m.id] || m.name}
                    </button>
                  )
                })}
              </div>

              {selectedFile && !selectedFile.isImage && (
                <div className='flex items-center gap-1.5 text-[11px]'>
                  <span className='text-muted-foreground'>Phân đoạn:</span>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-6 px-2 text-[11px]'
                    disabled={chunkIndex === 0 || analyzing}
                    onClick={() => {
                      const next = Math.max(0, chunkIndex - 1)
                      setChunkIndex(next)
                      executeDocumentAnalysis(
                        selectedFile,
                        'Tiếp tục phân tích phân đoạn trước.',
                        true,
                        next
                      )
                    }}
                  >
                    Trước
                  </Button>
                  <span className='font-semibold'>#{chunkIndex + 1}</span>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-6 px-2 text-[11px]'
                    disabled={analyzing}
                    onClick={() => {
                      const next = chunkIndex + 1
                      setChunkIndex(next)
                      executeDocumentAnalysis(
                        selectedFile,
                        'Đọc tiếp phân đoạn nặng kế tiếp và tổng hợp.',
                        true,
                        next
                      )
                    }}
                  >
                    Kế tiếp
                  </Button>
                </div>
              )}
            </div>

            {extractInfo && (
              <div className='mb-2 text-[11px] text-muted-foreground'>
                {extractInfo} · Bộ nhớ tạm 24h bật
              </div>
            )}

            {selectedFile && hasPaidPlan && (
              <div className='mb-3 flex flex-wrap gap-1.5'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 gap-1 text-xs'
                  disabled={analyzing}
                  onClick={() =>
                    sendAIRequest('Tóm tắt nhanh các ý chính và kết luận.')
                  }
                >
                  <FileSpreadsheet className='size-3.5' /> Tóm tắt nhanh
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 gap-1 text-xs'
                  disabled={analyzing}
                  onClick={() =>
                    sendAIRequest(
                      'Trích xuất từ khóa, thuật ngữ và thực thể quan trọng.'
                    )
                  }
                >
                  <BookOpen className='size-3.5' /> Trích xuất từ khóa
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 gap-1 text-xs'
                  disabled={analyzing}
                  onClick={() =>
                    sendAIRequest('Tạo bộ câu hỏi ôn tập kèm đáp án giải thích.')
                  }
                >
                  <HelpCircle className='size-3.5' /> Tạo câu hỏi ôn tập
                </Button>
              </div>
            )}

            <div className='mb-3 flex-1 space-y-3 overflow-y-auto rounded-lg border bg-muted/30 p-3'>
              {analyzing && (
                <div className='flex items-center gap-2 text-xs text-purple-600'>
                  <Loader2 className='size-4 animate-spin' /> Đang đọc & phân tích
                  tài liệu...
                </div>
              )}

              {chatHistory.length === 0 && !analyzing ? (
                <p className='text-xs text-muted-foreground'>
                  {hasPaidPlan
                    ? 'Chọn một tài liệu bên trái để bắt đầu phân tích.'
                    : 'Vui lòng đăng ký gói cước để sử dụng phân tích tài liệu AI.'}
                </p>
              ) : (
                chatHistory.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-lg p-3 text-xs sm:text-sm ${
                      msg.role === 'user'
                        ? 'ml-8 bg-purple-600 text-white'
                        : 'border bg-background text-foreground'
                    }`}
                  >
                    {msg.role === 'ai' && msg.sourceUsed === 'cache' && (
                      <div className='mb-1 text-[10px] font-medium text-purple-600'>
                        Từ bộ nhớ tạm (không tốn Credit)
                      </div>
                    )}
                    <div className='whitespace-pre-wrap'>{msg.text}</div>
                    {msg.role === 'ai' && (
                      <div className='mt-2 flex flex-wrap items-center gap-1.5 border-t pt-2'>
                        <Button
                          type='button'
                          size='sm'
                          variant='ghost'
                          className='h-6 gap-1 px-2 text-[11px]'
                          onClick={() => handleCopyResult(msg)}
                        >
                          {copiedId === msg.id ? (
                            <Check className='size-3' />
                          ) : (
                            <Copy className='size-3' />
                          )}
                          Sao chép
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='ghost'
                          className='h-6 gap-1 px-2 text-[11px]'
                          onClick={() => handleDownloadResult(msg)}
                        >
                          <Download className='size-3' /> Tải .txt
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='ghost'
                          className='h-6 gap-1 px-2 text-[11px]'
                          disabled={savingId === msg.id}
                          onClick={() => handleSaveToStorage(msg)}
                        >
                          <Save className='size-3' /> Lưu vào Kho
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSendPrompt} className='flex gap-2'>
              <input
                type='text'
                value={userPrompt}
                onChange={(e) => setUserPrompt(e.target.value)}
                disabled={!selectedFile || analyzing || !hasPaidPlan}
                placeholder={
                  !hasPaidPlan
                    ? 'Đăng ký gói cước để mở khóa hỏi đáp tài liệu...'
                    : 'Nhập câu hỏi hoặc yêu cầu xử lý tệp này...'
                }
                className='h-10 flex-1 rounded-md border bg-background px-3 text-sm outline-none focus:border-purple-600'
              />
              <Button
                type='submit'
                disabled={
                  !selectedFile || analyzing || !hasPaidPlan || !userPrompt.trim()
                }
                className='h-10 gap-1.5 bg-purple-600 text-white hover:bg-purple-700'
              >
                <Send className='size-4' /> Gửi
              </Button>
            </form>
          </div>
        </div>
      </Main>
    </>
  )
}
