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
  Database,
  RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'

import { storage, auth } from '@/firebase'
import {
  ref,
  uploadBytesResumable,
  uploadBytes,
  getDownloadURL,
  getMetadata,
  listAll,
  deleteObject,
  type StorageReference,
} from 'firebase/storage'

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
  sourceUsed?: 'paid_plan' | 'free_fallback'
  fromCache?: boolean
}

interface TempDocCacheEntry {
  key: string
  filePath: string
  fileName: string
  ext: string
  chunkIndex: number
  extractedText: string
  extractionNote: string
  usableText: boolean
  cachedAt: number
  answers: Record<string, string>
}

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

const TEMP_CACHE_PREFIX = 'sinhhai_storage_temp_v2:'
const TEMP_CACHE_TTL_MS = 24 * 60 * 60 * 1000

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

function hashText(input: string): string {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

function buildTempCacheKey(file: FileItem, chunkIndex: number): string {
  const sizePart = String(file.sizeBytes || 0)
  return `${TEMP_CACHE_PREFIX}${hashText(`${file.fullPath}|${sizePart}|${chunkIndex}`)}`
}

function readTempCache(key: string): TempDocCacheEntry | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as TempDocCacheEntry
    if (!parsed || Date.now() - Number(parsed.cachedAt || 0) > TEMP_CACHE_TTL_MS) {
      window.localStorage.removeItem(key)
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function writeTempCache(entry: TempDocCacheEntry): void {
  if (typeof window === 'undefined') return
  try {
    const safeEntry: TempDocCacheEntry = {
      ...entry,
      extractedText: entry.extractedText.slice(0, 60000),
    }
    window.localStorage.setItem(entry.key, JSON.stringify(safeEntry))
  } catch {
    // Bỏ qua nếu đầy localStorage
  }
}

function clearTempCacheForFile(file: FileItem): void {
  if (typeof window === 'undefined') return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(TEMP_CACHE_PREFIX)) {
        const item = readTempCache(k)
        if (!item || item.filePath === file.fullPath) {
          keysToRemove.push(k)
        }
      }
    }
    keysToRemove.forEach((k) => window.localStorage.removeItem(k))
  } catch {
    // Bỏ qua
  }
}

async function fetchBufferWithFallback(
  url: string,
  startByte: number,
  endByte: number
): Promise<{ buffer: ArrayBuffer | null; totalSize: number; error?: string }> {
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
      return { buffer, totalSize }
    }
  } catch {
    // Fallback GET
  }

  try {
    const resGet = await fetch(url, { cache: 'no-store' })
    if (!resGet.ok) {
      return { buffer: null, totalSize: 0, error: `HTTP ${resGet.status}` }
    }
    const fullBuffer = await resGet.arrayBuffer()
    const sliced = fullBuffer.slice(
      startByte,
      Math.min(endByte + 1, fullBuffer.byteLength)
    )
    return { buffer: sliced, totalSize: fullBuffer.byteLength }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'CORS/Network error'
    return { buffer: null, totalSize: 0, error: msg }
  }
}

// Giải nén DEFLATE thô bằng DecompressionStream (hỗ trợ DOCX / XLSX / PPTX không cần thư viện ngoài)
async function inflateRawDeflate(bytes: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') return ''
  try {
    const ds = new DecompressionStream('deflate-raw')
    const writer = ds.writable.getWriter()
    await writer.write(bytes)
    await writer.close()
    const buf = await new Response(ds.readable).arrayBuffer()
    return new TextDecoder('utf-8', { fatal: false }).decode(buf)
  } catch {
    return ''
  }
}

function parseXmlText(xml: string): string {
  return xml
    .replace(/<\/(?:w:p|a:p|row|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Đọc nhanh các entry XML bên trong file ZIP của Office (.docx, .xlsx, .pptx)
async function extractZipOfficeText(buffer: ArrayBuffer): Promise<string> {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const chunks: string[] = []
  let offset = 0

  while (offset + 30 < view.byteLength) {
    const sig = view.getUint32(offset, true)
    if (sig !== 0x04034b50) break

    const method = view.getUint16(offset + 8, true)
    const compSize = view.getUint32(offset + 18, true)
    const nameLen = view.getUint16(offset + 26, true)
    const extraLen = view.getUint16(offset + 28, true)

    const nameStart = offset + 30
    const nameEnd = nameStart + nameLen
    const dataStart = nameEnd + extraLen
    const dataEnd = dataStart + compSize
    if (dataEnd > view.byteLength) break

    const fileName = new TextDecoder().decode(bytes.slice(nameStart, nameEnd))
    const isTargetXml =
      fileName === 'word/document.xml' ||
      fileName === 'xl/sharedStrings.xml' ||
      /^ppt\/slides\/slide\d+\.xml$/i.test(fileName)

    if (isTargetXml) {
      const payload = bytes.slice(dataStart, dataEnd)
      let xml = ''
      if (method === 0) {
        xml = new TextDecoder('utf-8', { fatal: false }).decode(payload)
      } else if (method === 8) {
        xml = await inflateRawDeflate(payload)
      }
      if (xml) {
        const parsed = parseXmlText(xml)
        if (parsed) chunks.push(parsed)
      }
    }

    offset = dataEnd
  }

  return chunks.join('\n\n').trim()
}

function decodeRtfToPlainText(rawRtf: string): string {
  const bodyStart = rawRtf.search(/\\pard|\\sectd|\\plain/i)
  const source = bodyStart > 0 ? rawRtf.slice(bodyStart) : rawRtf

  const withHex = source.replace(/\\'([0-9a-fA-F]{2})/g, (_, hex: string) => {
    const code = parseInt(hex, 16)
    return Number.isFinite(code) ? String.fromCharCode(code) : ' '
  })

  return withHex
    .replace(/\\u(-?\d+)\??/g, (_, codeStr: string) => {
      const code = Number(codeStr)
      if (!Number.isFinite(code)) return ' '
      const normalized = code < 0 ? code + 65536 : code
      return String.fromCharCode(normalized)
    })
    .replace(/\\par\b/gi, '\n')
    .replace(/\\line\b/gi, '\n')
    .replace(/\\[a-zA-Z]+-?\d* ?/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF\n\r\t]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function extractPdfReadableText(buffer: ArrayBuffer): string {
  const raw = new TextDecoder('latin1').decode(buffer)
  const parts: string[] = []

  const textBlocks = raw.matchAll(/\(([^()\\]{2,200})\)/g)
  for (const m of textBlocks) {
    const candidate = m[1].replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF]/g, ' ').trim()
    if (candidate.length >= 2) parts.push(candidate)
  }

  return parts.join(' ').replace(/\s{2,}/g, ' ').trim()
}

function isMostlyBinaryNoise(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 30) return true
  const hasPdfStream =
    trimmed.includes('endstream') ||
    trimmed.includes('obj <<') ||
    trimmed.includes('%PDF-')
  const hasRtfHeaderOnly =
    trimmed.includes('fonttbl') &&
    !/[a-zA-ZÀ-ỹ]{4,}\s+[a-zA-ZÀ-ỹ]{4,}/.test(trimmed)

  const tokens = trimmed.split(/\s+/)
  const words = tokens.filter((w) => /[a-zA-ZÀ-ỹ]{2,}/.test(w))
  const readableRatio = words.length / Math.max(1, tokens.length)

  return (hasPdfStream && readableRatio < 0.35) || hasRtfHeaderOnly || readableRatio < 0.16
}

async function extractFileContentForAI(
  file: FileItem,
  maxChars: number,
  chunkIndex = 0
): Promise<{
  content: string
  note: string
  fetchFailed: boolean
  usableText: boolean
}> {
  const ext = file.ext || getFileExt(file.name)

  if (IMAGE_EXTS.has(ext)) {
    return {
      content: '',
      note: `Hình ảnh (${ext || 'image'}) · phân tích trực tiếp`,
      fetchFailed: false,
      usableText: true,
    }
  }

  if (MEDIA_EXTS.has(ext)) {
    return {
      content: '',
      note: `Đa phương tiện (${ext}, ${file.size})`,
      fetchFailed: false,
      usableText: false,
    }
  }

  const chunkSizeBytes = 2 * 1024 * 1024
  const startByte = chunkIndex * chunkSizeBytes
  const endByte = startByte + chunkSizeBytes - 1

  const { buffer, totalSize, error } = await fetchBufferWithFallback(
    file.url,
    startByte,
    endByte
  )

  if (!buffer) {
    return {
      content: '',
      note: `Không tải được tệp (${error || 'CORS'})`,
      fetchFailed: true,
      usableText: false,
    }
  }

  if (ext === '.rtf') {
    const rawRtf = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
    const plain = decodeRtfToPlainText(rawRtf)
    return {
      content: plain.slice(0, maxChars),
      note: `RTF (${formatBytes(totalSize)}) · #${chunkIndex + 1}`,
      fetchFailed: false,
      usableText: !isMostlyBinaryNoise(plain),
    }
  }

  if (ext === '.docx' || ext === '.xlsx' || ext === '.pptx') {
    const zipText = await extractZipOfficeText(buffer)
    const fallbackXml = parseXmlText(
      new TextDecoder('utf-8', { fatal: false }).decode(buffer)
    )
    const combined = zipText || fallbackXml
    return {
      content: combined.slice(0, maxChars),
      note: `${ext.toUpperCase()} (${formatBytes(totalSize)}) · #${chunkIndex + 1}`,
      fetchFailed: false,
      usableText: !isMostlyBinaryNoise(combined),
    }
  }

  if (ext === '.pdf') {
    const pdfText = extractPdfReadableText(buffer)
    return {
      content: pdfText.slice(0, maxChars),
      note: `PDF (${formatBytes(totalSize)}) · #${chunkIndex + 1}`,
      fetchFailed: false,
      usableText: !isMostlyBinaryNoise(pdfText),
    }
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer)
  const cleaned = TEXT_EXTS.has(ext)
    ? text
    : text.replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF\n\r\t]/g, ' ')

  return {
    content: cleaned.trim().slice(0, maxChars),
    note:
      totalSize > chunkSizeBytes
        ? `Tệp lớn (${formatBytes(totalSize)}) · #${chunkIndex + 1}`
        : `Tệp ${formatBytes(totalSize)}`,
    fetchFailed: false,
    usableText: cleaned.trim().length >= 10,
  }
}

function StoragePage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState(auth.currentUser)
  const [subscription, setSubscription] = useState<UserSubscription | null>(null)
  const [loadingSub, setLoadingSub] = useState<boolean>(true)
  const [uploading, setUploading] = useState<boolean>(false)
  const [progress, setProgress] = useState<number>(0)
  const [files, setFiles] = useState<FileItem[]>([])

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [selectedMode, setSelectedMode] = useState<AiModelModeId>('balanced')
  const [chunkIndex, setChunkIndex] = useState<number>(0)
  const [cacheStatusLabel, setCacheStatusLabel] = useState<string>('')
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

  const memoryCacheRef = useRef<Record<string, TempDocCacheEntry>>({})

  const hasPaidPlan = isPaidSubscriptionActive(subscription)
  const storageQuotaGb = subscription?.storageQuotaGb
    ? Number(subscription.storageQuotaGb)
    : 1
  const maxUploadBytes = Math.max(1, storageQuotaGb) * 1024 * 1024 * 1024

  const getOpenRouterApiKey = () => {
    return (import.meta.env.VITE_OPENROUTER_API_KEY || '').trim()
  }

  const getOrCreateTempCache = async (
    file: FileItem,
    currentChunk: number,
    maxChars: number,
    forceRefresh = false
  ): Promise<TempDocCacheEntry> => {
    const key = buildTempCacheKey(file, currentChunk)

    if (!forceRefresh) {
      const memHit = memoryCacheRef.current[key]
      if (memHit) return memHit

      const diskHit = readTempCache(key)
      if (diskHit) {
        memoryCacheRef.current[key] = diskHit
        return diskHit
      }
    }

    const extracted = await extractFileContentForAI(file, maxChars, currentChunk)
    const entry: TempDocCacheEntry = {
      key,
      filePath: file.fullPath,
      fileName: file.name,
      ext: file.ext,
      chunkIndex: currentChunk,
      extractedText: extracted.content,
      extractionNote: extracted.fetchFailed
        ? `${extracted.note} (CORS)`
        : extracted.note,
      usableText: extracted.usableText,
      cachedAt: Date.now(),
      answers: {},
    }

    memoryCacheRef.current[key] = entry
    writeTempCache(entry)
    return entry
  }

  const fetchUserFiles = useCallback(
    async (uid: string, quotaGbLabel = storageQuotaGb) => {
      try {
        const listRef = ref(storage, `documents/${uid}/`)
        const res = await listAll(listRef)
        const filePromises = res.items.map(async (itemRef: StorageReference) => {
          const [url, meta] = await Promise.all([
            getDownloadURL(itemRef),
            getMetadata(itemRef).catch(() => null),
          ])
          const originalName = itemRef.name.includes('_')
            ? itemRef.name.substring(itemRef.name.indexOf('_') + 1)
            : itemRef.name

          const ext = getFileExt(originalName)
          const isImage = IMAGE_EXTS.has(ext)
          const isAudioOrVideo = MEDIA_EXTS.has(ext)
          const sizeBytes = meta?.size ? Number(meta.size) : undefined

          return {
            name: originalName,
            url,
            size: sizeBytes ? formatBytes(sizeBytes) : `Hạn mức ${quotaGbLabel} GB`,
            sizeBytes,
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
      clearTempCacheForFile(fileItem)
      if (selectedFile?.fullPath === fileItem.fullPath) {
        setSelectedFile(null)
        setChatHistory([])
        setCacheStatusLabel('')
      }
      if (currentUser) {
        fetchUserFiles(currentUser.uid)
      }
      toast.success('Đã xóa tài liệu và bộ nhớ tạm liên quan.')
    } catch (error) {
      console.error('Lỗi khi xóa file:', error)
      toast.error('Không thể xóa tài liệu này.')
    }
  }

  const callOpenRouterWithTempCache = async (
    file: FileItem,
    promptText: string,
    mode: AiModelModeId,
    isFreeFallback: boolean,
    currentChunk: number,
    forceRefresh = false
  ): Promise<{ text: string; fromCache: boolean }> => {
    const maxChars = mode === 'deep' ? 40000 : mode === 'balanced' ? 24000 : 12000
    const cacheEntry = await getOrCreateTempCache(
      file,
      currentChunk,
      maxChars,
      forceRefresh
    )

    setCacheStatusLabel(`${cacheEntry.extractionNote} · Bộ nhớ tạm 24h`)

    const answerKey = `${mode}:${hashText(promptText.trim().toLowerCase())}`
    if (!forceRefresh && cacheEntry.answers[answerKey]) {
      return { text: cacheEntry.answers[answerKey], fromCache: true }
    }

    if (!file.isImage && !cacheEntry.usableText) {
      return {
        text:
          `⚠️ Chưa trích xuất được văn bản đọc hiểu từ "${file.name}" (${cacheEntry.extractionNote}). ` +
          `Hệ thống đã chặn trả lời suy đoán từ tên file. Thử chuyển phân đoạn kế tiếp hoặc bấm Làm mới cache.`,
        fromCache: false,
      }
    }

    const apiKey = getOpenRouterApiKey()
    if (!apiKey) {
      return {
        text: '⚠️ Chưa cấu hình VITE_OPENROUTER_API_KEY trên Cloudflare Pages.',
        fromCache: false,
      }
    }
    if (!apiKey.startsWith('sk-or-')) {
      return {
        text: '⚠️ VITE_OPENROUTER_API_KEY chưa đúng định dạng OpenRouter.',
        fromCache: false,
      }
    }

    const userContent: Array<Record<string, unknown>> = []
    if (file.isImage && !isFreeFallback) {
      userContent.push({
        type: 'image_url',
        image_url: { url: file.url },
      })
    }

    const instruction = file.isImage
      ? `Phân tích trực tiếp hình ảnh "${file.name}" theo yêu cầu: ${promptText}`
      : `Tệp: "${file.name}" (${cacheEntry.extractionNote}).\nNội dung trích xuất:\n"""\n${cacheEntry.extractedText.slice(0, maxChars)}\n"""\n\nYêu cầu: ${promptText}`

    userContent.push({ type: 'text', text: instruction })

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
                    'Bạn là trợ lý phân tích tài liệu của sinhHAI. Chỉ trả lời dựa trên dữ liệu có thật trong tệp/bộ nhớ tạm; tuyệt đối không bịa hoặc suy đoán nội dung khi thiếu dữ liệu. Trình bày tiếng Việt rõ ràng.',
                },
                { role: 'user', content: userContent },
              ],
            }),
          }
        )

        const data = await response.json()
        if (response.ok) {
          const content = data?.choices?.[0]?.message?.content?.trim()
          if (content) {
            cacheEntry.answers[answerKey] = content
            memoryCacheRef.current[cacheEntry.key] = cacheEntry
            writeTempCache(entryOrSave(cacheEntry))
            return { text: content, fromCache: false }
          }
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

  function entryOrSave(entry: TempDocCacheEntry): TempDocCacheEntry {
    return entry
  }

  const executeDocumentAnalysis = async (
    file: FileItem,
    promptText: string,
    appendUserMsg: boolean,
    overrideChunk = chunkIndex,
    forceRefresh = false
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
      toast.error('Vui lòng đăng ký gói cước để mở khóa 3 chế độ AI.')
      return
    }

    if (appendUserMsg) {
      setChatHistory((prev) => [
        ...prev,
        { id: `${Date.now()}-u`, role: 'user', text: promptText },
      ])
    }

    setAnalyzing(true)

    try {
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
            'Hết credit/hạn mức kỳ này. Vui lòng mua thêm gói bổ sung.',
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

      const result = await callOpenRouterWithTempCache(
        file,
        promptText,
        effectiveMode,
        quotaCheck.source === 'free_fallback',
        overrideChunk,
        forceRefresh
      )

      if (!result.fromCache) {
        await consumeAiCredits(
          currentUser.uid,
          quotaCheck.requiredCredits,
          quotaCheck.source
        )
        const updatedSub = await getUserSubscription(currentUser.uid)
        setSubscription(updatedSub)
      }

      setQuotaNotice(null)
      setChatHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}-ai`,
          role: 'ai',
          text: result.text,
          modeUsed: effectiveMode,
          sourceUsed:
            quotaCheck.source === 'free_fallback' ? 'free_fallback' : 'paid_plan',
          fromCache: result.fromCache,
        },
      ])
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Vui lòng thử lại.'
      console.error('Lỗi khi phân tích tài liệu:', error)
      setChatHistory((prev) => [
        ...prev,
        { id: `${Date.now()}-err`, role: 'ai', text: `⚠️ Lỗi phân tích: ${msg}` },
      ])
    } finally {
      setAnalyzing(false)
    }
  }

  const handleStartAnalysis = async (file: FileItem) => {
    setSelectedFile(file)
    setChunkIndex(0)
    setChatHistory([])
    await executeDocumentAnalysis(
      file,
      'Tóm tắt cấu trúc, ý chính, số liệu quan trọng và đầu việc có thật trong tài liệu.',
      false,
      0,
      false
    )
  }

  const sendAIRequest = async (promptText: string, forceRefresh = false) => {
    if (!promptText.trim() || !selectedFile || analyzing) return
    await executeDocumentAnalysis(
      selectedFile,
      promptText.trim(),
      true,
      chunkIndex,
      forceRefresh
    )
  }

  const handleSendPrompt = (e: React.FormEvent) => {
    e.preventDefault()
    if (!userPrompt.trim() || analyzing) return
    const q = userPrompt
    setUserPrompt('')
    sendAIRequest(q, false)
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
              Kho lưu trữ {storageQuotaGb} GB · Bộ nhớ tạm 24h không tốn token khi truy xuất lại.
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
                accept='.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.rtf,.txt,.md,.csv,.json,.epub,.png,.jpg,.jpeg,.webp,.mp3,.mp4'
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
                    {files.map((file) => (
                      <div
                        key={file.fullPath}
                        className={`flex cursor-pointer flex-col justify-between rounded-xl border bg-background p-3 shadow-2xs transition-all hover:border-purple-500 ${
                          selectedFile?.fullPath === file.fullPath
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
                    {files.map((file) => (
                      <div
                        key={file.fullPath}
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
                              {selectedFile?.fullPath === file.fullPath ? 'Đang chọn' : 'Phân tích'}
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

          <div className='relative flex min-h-[540px] min-w-0 flex-col rounded-xl border border-purple-600/30 bg-card p-4 shadow-xs dark:border-purple-400/30 sm:p-6 lg:col-span-8 lg:h-[680px]'>
            <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold text-purple-700 dark:text-purple-300 sm:text-lg'>
                <Sparkles className='size-5 shrink-0' /> Trợ lý AI đọc tài liệu chuyên sâu
              </h2>
              <div className='flex items-center gap-2'>
                {selectedFile && (
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={analyzing}
                    onClick={() => {
                      clearTempCacheForFile(selectedFile)
                      executeDocumentAnalysis(
                        selectedFile,
                        'Đọc lại tệp mới nhất và tóm tắt cấu trúc, ý chính.',
                        false,
                        chunkIndex,
                        true
                      )
                    }}
                    className='h-7 gap-1 border-purple-600/35 text-xs'
                  >
                    <RotateCcw size={12} /> Làm mới cache
                  </Button>
                )}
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
                        'Tóm tắt phân đoạn trước.',
                        true,
                        next,
                        false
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
                        'Tóm tắt phân đoạn kế tiếp.',
                        true,
                        next,
                        false
                      )
                    }}
                  >
                    Kế tiếp
                  </Button>
                </div>
              )}
            </div>

            {cacheStatusLabel && (
              <div className='mb-2 flex items-center gap-1.5 text-[11px] text-muted-foreground'>
                <Database className='size-3.5 text-purple-600' />
                <span>{cacheStatusLabel}</span>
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
                  onClick={() => sendAIRequest('Tóm tắt nhanh các ý chính và kết luận.')}
                >
                  <FileSpreadsheet className='size-3.5' /> Tóm tắt nhanh
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 gap-1 text-xs'
                  disabled={analyzing}
                  onClick={() => sendAIRequest('Trích xuất từ khóa, thuật ngữ và thực thể quan trọng.')}
                >
                  <BookOpen className='size-3.5' /> Trích xuất từ khóa
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  className='h-7 gap-1 text-xs'
                  disabled={analyzing}
                  onClick={() => sendAIRequest('Tạo bộ câu hỏi ôn tập kèm đáp án giải thích.')}
                >
                  <HelpCircle className='size-3.5' /> Tạo câu hỏi ôn tập
                </Button>
              </div>
            )}

            <div className='mb-3 flex-1 space-y-3 overflow-y-auto rounded-lg border bg-muted/30 p-3'>
              {analyzing && (
                <div className='flex items-center gap-2 text-xs text-purple-600'>
                  <Loader2 className='size-4 animate-spin' /> Đang đọc & phân tích tài liệu...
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
                    {msg.role === 'ai' && msg.fromCache && (
                      <div className='mb-1.5 inline-flex items-center gap-1 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-medium text-purple-800 dark:bg-purple-900/50 dark:text-purple-200'>
                        <Database className='size-3' /> Từ bộ nhớ tạm (không tốn credit)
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
                          {copiedId === msg.id ? <Check className='size-3' /> : <Copy className='size-3' />}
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
                disabled={!selectedFile || analyzing || !hasPaidPlan || !userPrompt.trim()}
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
