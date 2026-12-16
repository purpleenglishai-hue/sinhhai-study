import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState, useEffect, useCallback } from 'react'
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
  StorageReference,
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

interface FileItem {
  name: string
  url: string
  size: string
  fullPath: string
  isImage: boolean
}

interface ChatMessage {
  id: string
  role: 'ai' | 'user'
  text: string
  modeUsed?: AiModelModeId
  sourceUsed?: 'paid_plan' | 'free_fallback'
}

const MODE_SHORT_LABELS: Record<AiModelModeId, string> = {
  economy: 'Nhanh',
  balanced: 'Cân bằng',
  deep: 'Chuyên sâu',
}

const OPENROUTER_MODELS_BY_MODE: Record<AiModelModeId, string[]> = {
  economy: [
    (import.meta.env.VITE_OPENROUTER_MODEL_ECONOMY || '').trim(),
    'google/gemini-2.5-flash-lite',
    'openai/gpt-4o-mini',
    'openrouter/free',
  ].filter(Boolean),
  balanced: [
    (import.meta.env.VITE_OPENROUTER_MODEL_BALANCED || '').trim(),
    'google/gemini-2.5-flash',
    'anthropic/claude-3.5-haiku',
    'openai/gpt-4o-mini',
  ].filter(Boolean),
  deep: [
    (import.meta.env.VITE_OPENROUTER_MODEL_DEEP || '').trim(),
    'anthropic/claude-3.7-sonnet',
    'google/gemini-2.5-pro',
    'openai/gpt-4o',
  ].filter(Boolean),
}

const FREE_FALLBACK_MODELS = [
  (import.meta.env.VITE_OPENROUTER_MODEL_FREE || '').trim(),
  'openrouter/free',
  'google/gemma-3-27b-it:free',
].filter(Boolean)

function StoragePage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [subscription, setSubscription] = useState<UserSubscription | null>(null)
  const [uploading, setUploading] = useState<boolean>(false)
  const [progress, setProgress] = useState<number>(0)
  const [files, setFiles] = useState<FileItem[]>([])

  // Trạng thái kiểu hiển thị: 'grid' (Bìa sách) hoặc 'list' (Danh sách)
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')

  // Chế độ model do người dùng chọn (Nhanh / Cân bằng / Chuyên sâu)
  const [selectedMode, setSelectedMode] = useState<AiModelModeId>('balanced')
  const [quotaNotice, setQuotaNotice] = useState<{
    message: string
    suggestAddon: boolean
    isFallback?: boolean
  } | null>(null)

  // Trạng thái cho tính năng AI đọc tài liệu & hỏi đáp sâu
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null)
  const [analyzing, setAnalyzing] = useState<boolean>(false)
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([])
  const [userPrompt, setUserPrompt] = useState<string>('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  const storageQuotaGb = subscription?.storageQuotaGb
    ? Number(subscription.storageQuotaGb)
    : 1
  const maxUploadBytes = Math.max(1, storageQuotaGb) * 1024 * 1024 * 1024

  const getOpenRouterApiKey = () => {
    return (import.meta.env.VITE_OPENROUTER_API_KEY || '').trim()
  }

  // Lấy danh sách tài liệu RIÊNG BIỆT theo UID của từng user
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

          const lowerName = originalName.toLowerCase()
          const isImage =
            lowerName.endsWith('.png') ||
            lowerName.endsWith('.jpg') ||
            lowerName.endsWith('.jpeg') ||
            lowerName.endsWith('.webp') ||
            lowerName.endsWith('.jfif')

          return {
            name: originalName,
            url,
            size: `Gói lưu trữ ${quotaGbLabel} GB`,
            fullPath: itemRef.fullPath,
            isImage,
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

  // Theo dõi trạng thái đăng nhập thực tế của user & gói cước
  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(async (user) => {
      setCurrentUser(user)
      if (user) {
        const sub = await getUserSubscription(user.uid)
        setSubscription(sub)
        const quotaGb = sub?.storageQuotaGb ? Number(sub.storageQuotaGb) : 1
        fetchUserFiles(user.uid, quotaGb)
      } else {
        setSubscription(null)
        setFiles([])
        setSelectedFile(null)
      }
    })
    return () => unsubscribe()
  }, [fetchUserFiles])

  // Tải file lên kho cá nhân theo hạn mức gói của user
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !currentUser) {
      toast.error('Vui lòng đăng nhập lại để tải tài liệu lên kho cá nhân.')
      return
    }

    if (file.size > maxUploadBytes) {
      toast.error(
        `Tài liệu vượt quá hạn mức ${storageQuotaGb} GB của gói hiện tại. Vui lòng nâng cấp dung lượng.`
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
        toast.success(`Đã tải lên "${file.name}"`)
        fetchUserFiles(currentUser.uid)
      }
    )
  }

  // Xóa tài liệu khỏi kho cá nhân trên Firebase Storage
  const handleDeleteFile = async (fileItem: FileItem) => {
    if (!confirm(`Bạn có chắc chắn muốn xóa tài liệu "${fileItem.name}" không?`))
      return

    try {
      const fileRef = ref(storage, fileItem.fullPath)
      await deleteObject(fileRef)
      if (selectedFile?.name === fileItem.name) {
        setSelectedFile(null)
        setChatHistory([])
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

  // Đọc dữ liệu thực từ file trên Firebase Storage và gửi tới OpenRouter API
  const callOpenRouterWithStorageFile = async (
    file: FileItem,
    promptText: string,
    mode: AiModelModeId,
    isFreeFallback: boolean
  ): Promise<string> => {
    const apiKey = getOpenRouterApiKey()
    if (!apiKey) {
      return '⚠️ Chưa cấu hình VITE_OPENROUTER_API_KEY trên Cloudflare Pages. Vui lòng thêm biến môi trường (dạng sk-or-...) và build lại ứng dụng.'
    }
    if (!apiKey.startsWith('sk-or-')) {
      return '⚠️ VITE_OPENROUTER_API_KEY chưa đúng định dạng OpenRouter (cần bắt đầu bằng "sk-or-"). Vui lòng kiểm tra lại biến môi trường trên Cloudflare Pages.'
    }

    let extractedText = ''
    if (!file.isImage) {
      try {
        const resFile = await fetch(file.url)
        if (resFile.ok) {
          const blob = await resFile.blob()
          const rawText = await blob.text()
          const cleaned = rawText
            .replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF\n\r\t]/g, ' ')
            .replace(/\s{3,}/g, ' ')
            .trim()
          const maxChars = isFreeFallback ? 4000 : 12000
          extractedText = cleaned.slice(0, maxChars)
        }
      } catch {
        extractedText = ''
      }
    }

    const userContent: any[] = []
    if (file.isImage && !isFreeFallback) {
      userContent.push({
        type: 'image_url',
        image_url: { url: file.url },
      })
    }

    const instruction = file.isImage
      ? `Hãy phân tích kỹ hình ảnh "${file.name}" trên Firebase Storage và thực hiện yêu cầu: ${promptText}`
      : extractedText
        ? `Tệp: "${file.name}". Nội dung trích xuất từ tệp:\n"""\n${extractedText}\n"""\n\nYêu cầu: ${promptText}`
        : `Tệp: "${file.name}". Hãy phân tích và hỗ trợ yêu cầu dựa trên tên tệp và thông tin tài liệu: ${promptText}`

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
              messages: [
                {
                  role: 'system',
                  content: isFreeFallback
                    ? 'Bạn là trợ lý đọc tài liệu của sinhHAI ở chế độ miễn phí cơ bản. Trả lời ngắn gọn, rõ ràng bằng tiếng Việt.'
                    : 'Bạn là trợ lý AI đọc và phân tích tài liệu/hình ảnh chuyên sâu của sinhHAI. Trả lời rõ ràng, mạch lạc, chính xác bằng tiếng Việt.',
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
      } catch (err: any) {
        lastErrorMessage = err?.message || 'Lỗi mạng khi gọi OpenRouter'
      }
    }

    throw new Error(lastErrorMessage)
  }

  // Thực thi phân tích tài liệu có kiểm tra & trừ Credit
const executeDocumentAnalysis = async (
    file: FileItem,
    promptText: string,
    appendUserMsg: boolean
  ) => {
    if (!currentUser?.uid) {
      toast.error('Vui lòng đăng nhập để sử dụng AI phân tích tài liệu.')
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
      const quotaCheck = await checkAiQuotaForMode(
        currentUser?.uid,
        selectedMode,
        1,
        'storage_ai'
      )

      if (!quotaCheck.allowed) {
        setQuotaNotice({
          message:
            quotaCheck.reason ||
            'Chưa đủ quyền hoặc hạn mức để chạy phân tích AI.',
          suggestAddon: quotaCheck.shouldSuggestAddon,
        })
        setChatHistory((prev) => [
          ...prev,
          {
            id: `${Date.now()}-err`,
            role: 'ai',
            text: `⚠️ ${quotaCheck.reason || 'Không thể thực hiện phân tích lúc này.'}`,
          },
        ])
        return
      }
      const effectiveMode: AiModelModeId =
        quotaCheck.source === 'free_fallback' ? 'economy' : selectedMode

      if (quotaCheck.source === 'free_fallback') {
        setQuotaNotice({
          message:
            quotaCheck.reason ||
            'Đang chạy ở chế độ miễn phí cơ bản do hết hạn mức gói chính trong kỳ.',
          suggestAddon: true,
          isFallback: true,
        })
      } else {
        setQuotaNotice(null)
      }

      const answer = await callOpenRouterWithStorageFile(
        file,
        promptText,
        effectiveMode,
        quotaCheck.source === 'free_fallback'
      )

      await consumeAiCredits(
        currentUser.uid,
        quotaCheck.requiredCredits,
        quotaCheck.source
      )

      const updatedSub = await getUserSubscription(currentUser.uid)
      setSubscription(updatedSub)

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
    } catch (error: any) {
      console.error('Lỗi khi phân tích tài liệu qua OpenRouter:', error)
      setChatHistory((prev) => [
        ...prev,
        {
          id: `${Date.now()}-err`,
          role: 'ai',
          text: `⚠️ Đã xảy ra lỗi khi kết nối AI phân tích: ${error?.message || 'Vui lòng thử lại.'}`,
        },
      ])
    } finally {
      setAnalyzing(false)
    }
  }

  // Bắt đầu phân tích tài liệu khi chọn file
  const handleStartAnalysis = async (file: FileItem) => {
    setSelectedFile(file)
    setChatHistory([])
    await executeDocumentAnalysis(
      file,
      'Hãy đọc, phân tích chi tiết nội dung/hình ảnh thực của tệp này, tóm tắt các ý chính và gợi ý câu hỏi khai thác thêm.',
      false
    )
  }

  // Gửi câu hỏi tùy chỉnh hoặc câu lệnh nhanh (Quick Prompt)
  const sendAIRequest = async (promptText: string) => {
    if (!promptText.trim() || !selectedFile || analyzing) return
    await executeDocumentAnalysis(selectedFile, promptText.trim(), true)
  }

  const handleSendPrompt = (e: React.FormEvent) => {
    e.preventDefault()
    if (!userPrompt.trim() || analyzing) return
    const q = userPrompt
    setUserPrompt('')
    sendAIRequest(q)
  }

  // Tiện ích 1: Sao chép kết quả AI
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

  // Tiện ích 2: Tải kết quả về máy (.txt)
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

  // Tiện ích 3: Lưu thẳng kết quả phân tích vào Kho tài liệu Firebase Storage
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
        {/* Phần đầu trang responsive */}
        <div className='flex flex-col justify-between gap-4 sm:flex-row sm:items-center'>
          <div className='min-w-0'>
            <h1 className='text-xl font-bold tracking-tight sm:text-2xl'>
              Thư viện & Kho tài liệu AI
            </h1>
            <p className='text-xs text-muted-foreground sm:text-sm'>
              Quản lý tài liệu cá nhân trên Firebase Storage và phân tích cùng
              AI qua OpenRouter.
            </p>
          </div>

          <div className='flex flex-wrap items-center gap-2 sm:gap-3'>
            <Button
              type='button'
              variant='outline'
              onClick={() => navigate({ to: '/pricing' as any })}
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
                accept='.pdf,.doc,.docx,.txt,.epub,.png,.jpg,.jpeg,.webp'
              />
            </label>
          </div>
        </div>

        {/* Thông báo dự phòng miễn phí / Gợi ý gói bổ sung */}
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
                onClick={() => navigate({ to: '/pricing' as any })}
                className='shrink-0 gap-1.5 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
              >
                <span>Đăng ký gói bổ sung</span>
                <ArrowRight className='size-3.5' />
              </Button>
            )}
          </div>
        )}

        {/* Bố cục Grid 12 cột */}
        <div className='grid min-w-0 flex-1 grid-cols-1 items-start gap-6 lg:grid-cols-12'>
          {/* Cột danh sách file (Chiếm 4 cột) */}
          <div className='flex min-h-[420px] min-w-0 flex-col rounded-xl border border-purple-600/30 bg-card p-4 shadow-xs dark:border-purple-400/30 sm:p-5 lg:col-span-4 lg:h-[680px]'>
            <div className='mb-3 flex items-center justify-between border-b pb-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold'>
                <BookOpen className='size-4 text-purple-600' /> Thư viện của
                tôi ({files.length})
              </h2>
              <div className='flex items-center rounded-md bg-muted p-1'>
                <Button
                  size='icon'
                  variant={viewMode === 'grid' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'grid' ? 'bg-purple-600 text-white hover:bg-purple-700' : ''}`}
                  onClick={() => setViewMode('grid')}
                  title='Hiển thị dạng Bìa sách'
                >
                  <LayoutGrid size={13} />
                </Button>
                <Button
                  size='icon'
                  variant={viewMode === 'list' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'list' ? 'bg-purple-600 text-white hover:bg-purple-700' : ''}`}
                  onClick={() => setViewMode('list')}
                  title='Hiển thị dạng Danh sách'
                >
                  <List size={13} />
                </Button>
              </div>
            </div>

            {files.length === 0 ? (
              <div className='flex flex-1 flex-col items-center justify-center p-4 text-center text-muted-foreground'>
                <BookOpen className='mb-2 size-10 text-purple-300' />
                <p className='text-xs'>
                  Chưa có tài liệu nào trong thư viện.
                </p>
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
                              <div className='absolute top-0 right-0 h-3 w-3 rounded-bl-full bg-white/20' />
                              <FileText
                                size={20}
                                className='mb-1 text-purple-200'
                              />
                              <span className='w-full truncate px-1 text-center text-[8px] font-bold tracking-wider text-purple-100 uppercase'>
                                Tài liệu
                              </span>
                            </div>
                          )}
                          <span
                            className='line-clamp-2 w-full text-xs font-semibold'
                            title={file.name}
                          >
                            {file.name}
                          </span>
                        </div>

                        <div className='mt-auto flex items-center justify-between border-t pt-2 text-[10px] text-muted-foreground'>
                          <span className='max-w-[75%] truncate' title={file.size}>
                            {file.size}
                          </span>
                          <Button
                            size='icon'
                            variant='ghost'
                            className='h-6 w-6 text-destructive hover:bg-destructive/10'
                            onClick={(e) => {
                              e.stopPropagation()
                              handleDeleteFile(file)
                            }}
                            title='Xóa'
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
                        className='flex flex-col gap-2 rounded-lg border border-purple-600/20 bg-background p-3 transition-colors hover:bg-accent/40'
                      >
                        <div className='flex items-center gap-2 overflow-hidden'>
                          <FileText className='size-4 shrink-0 text-purple-600' />
                          <span className='block truncate text-xs font-medium'>
                            {file.name}
                          </span>
                        </div>
                        <div className='flex items-center justify-between border-t pt-1'>
                          <span className='text-[10px] text-muted-foreground'>
                            {file.size}
                          </span>
                          <div className='flex items-center gap-1'>
                            <Button
                              size='sm'
                              variant='outline'
                              className='h-7 border-purple-600/35 px-2.5 text-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                              onClick={() => handleStartAnalysis(file)}
                            >
                              <Sparkles className='mr-1 size-3' />
                              {selectedFile?.name === file.name
                                ? 'Đang chọn'
                                : 'Phân tích'}
                            </Button>
                            <a
                              href={file.url}
                              target='_blank'
                              rel='noopener noreferrer'
                            >
                              <Button
                                size='icon'
                                variant='ghost'
                                className='h-7 w-7'
                                title='Xem / Tải'
                              >
                                <ExternalLink className='size-3.5 text-muted-foreground' />
                              </Button>
                            </a>
                            <Button
                              size='icon'
                              variant='ghost'
                              className='h-7 w-7 text-destructive hover:bg-destructive/10'
                              title='Xóa'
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

          {/* Cột hiển thị kết quả phân tích AI & Khung chat hỏi đáp (Chiếm 8 cột) */}
          <div className='flex min-h-[540px] min-w-0 flex-col rounded-xl border border-purple-600/30 bg-card p-4 shadow-xs dark:border-purple-400/30 sm:p-6 lg:col-span-8 lg:h-[680px]'>
            <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold text-purple-700 dark:text-purple-300 sm:text-lg'>
                <Sparkles className='size-5 shrink-0' /> Trợ lý AI đọc tài liệu
                chuyên sâu
              </h2>
              {selectedFile && (
                <a
                  href={selectedFile.url}
                  target='_blank'
                  rel='noopener noreferrer'
                >
                  <Button
                    size='sm'
                    variant='outline'
                    className='h-7 gap-1 border-purple-600/35 text-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  >
                    <ExternalLink size={12} /> Mở tài liệu gốc
                  </Button>
                </a>
              )}
            </div>

            {selectedFile ? (
              <p className='mb-3 truncate text-xs font-medium text-muted-foreground'>
                Đang làm việc với:{' '}
                <span className='font-semibold text-purple-600'>
                  {selectedFile.name}
                </span>
              </p>
            ) : (
              <p className='mb-3 text-xs text-muted-foreground'>
                Chọn tài liệu ở cột bên trái để AI đọc và phân tích nội dung.
              </p>
            )}

            {/* Bộ chọn chế độ model (Nhanh / Cân bằng / Chuyên sâu) */}
            <div className='mb-3 flex flex-wrap items-center gap-1.5'>
              <span className='mr-1 text-[11px] font-semibold text-muted-foreground'>
                Chế độ AI:
              </span>
              {AI_MODEL_MODES.map((m) => {
                const active = selectedMode === m.id
                return (
                  <button
                    key={m.id}
                    type='button'
                    onClick={() => setSelectedMode(m.id)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-all duration-200 ${
                      active
                        ? 'border-purple-600 bg-purple-600 text-white'
                        : 'border-purple-600/30 bg-background text-foreground hover:border-purple-600 hover:bg-purple-600/10'
                    }`}
                    title={m.description}
                  >
                    {MODE_SHORT_LABELS[m.id]}
                  </button>
                )
              })}
            </div>

            {selectedFile && (
              <div className='mb-3 flex items-center gap-2 overflow-x-auto pb-2'>
                <span className='text-[11px] font-semibold whitespace-nowrap text-muted-foreground'>
                  Tiện ích nhanh:
                </span>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 shrink-0 border-purple-600/30 bg-background text-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  onClick={() =>
                    sendAIRequest(
                      'Hãy tóm tắt toàn bộ ý chính cốt lõi và các chương quan trọng nhất của tài liệu này.'
                    )
                  }
                >
                  <Sparkles size={12} className='mr-1' /> Tóm tắt nhanh
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 shrink-0 border-purple-600/30 bg-background text-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  onClick={() =>
                    sendAIRequest(
                      'Hãy liệt kê các từ khóa quan trọng và giải thích ý nghĩa của từng từ khóa trong tài liệu.'
                    )
                  }
                >
                  <FileSpreadsheet size={12} className='mr-1' /> Trích xuất từ
                  khóa
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 shrink-0 border-purple-600/30 bg-background text-xs transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  onClick={() =>
                    sendAIRequest(
                      'Hãy soạn thảo 5 câu hỏi trắc nghiệm ôn tập kèm đáp án dựa trên nội dung tài liệu này.'
                    )
                  }
                >
                  <HelpCircle size={12} className='mr-1' /> Tạo câu hỏi ôn tập
                </Button>
              </div>
            )}

            <div className='mb-4 flex-1 space-y-4 overflow-y-auto rounded-lg border border-purple-600/20 bg-background p-3 sm:p-4'>
              {!selectedFile && (
                <div className='flex h-full flex-col items-center justify-center p-6 text-center text-muted-foreground'>
                  <BookOpen className='mb-2 size-12 text-purple-300' />
                  <p className='text-sm font-medium'>
                    Chưa chọn tài liệu nào từ thư viện.
                  </p>
                  <p className='mt-1 text-xs text-muted-foreground'>
                    Hãy bấm chọn một tệp bên trái để bắt đầu phân tích cùng AI.
                  </p>
                </div>
              )}

              {chatHistory.map((chat) => (
                <div
                  key={chat.id}
                  className={`max-w-full rounded-xl p-3.5 text-sm leading-relaxed break-words whitespace-pre-line shadow-2xs sm:p-4 ${
                    chat.role === 'user'
                      ? 'ml-4 rounded-br-none bg-purple-600 text-white sm:ml-12'
                      : 'mr-4 rounded-bl-none border border-purple-200/60 bg-purple-50/70 text-purple-950 dark:bg-purple-950/40 dark:text-purple-200 sm:mr-12'
                  }`}
                >
                  <div>{chat.text}</div>

                  {/* Các nút tiện ích sau khi AI xử lý xong */}
                  {chat.role === 'ai' && !chat.text.startsWith('⚠️') && (
                    <div className='mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-purple-600/15 pt-2.5 text-[11px]'>
                      <span className='text-muted-foreground'>
                        {chat.sourceUsed === 'free_fallback'
                          ? 'Chế độ miễn phí cơ bản'
                          : `Chế độ ${MODE_SHORT_LABELS[chat.modeUsed || 'balanced']}`}
                      </span>

                      <div className='flex flex-wrap items-center gap-1.5'>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          className='h-6 gap-1 border-purple-600/30 bg-background px-2 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                          onClick={() => handleCopyResult(chat)}
                        >
                          {copiedId === chat.id ? (
                            <Check className='size-3' />
                          ) : (
                            <Copy className='size-3' />
                          )}
                          <span>
                            {copiedId === chat.id ? 'Đã chép' : 'Copy'}
                          </span>
                        </Button>

                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          className='h-6 gap-1 border-purple-600/30 bg-background px-2 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                          onClick={() => handleDownloadResult(chat)}
                        >
                          <Download className='size-3' />
                          <span>Tải về máy</span>
                        </Button>

                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={savingId === chat.id}
                          className='h-6 gap-1 border-purple-600/30 bg-background px-2 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                          onClick={() => handleSaveToStorage(chat)}
                        >
                          {savingId === chat.id ? (
                            <Loader2 className='size-3 animate-spin' />
                          ) : (
                            <Save className='size-3' />
                          )}
                          <span>Lưu vào Kho</span>
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {analyzing && (
                <div className='flex items-center gap-2 p-2 text-xs text-muted-foreground'>
                  <Loader2 className='size-4 animate-spin text-purple-600' />
                  <span>
                    AI đang đọc tài liệu và phản hồi yêu cầu của bạn...
                  </span>
                </div>
              )}
            </div>

            {/* Form nhập câu hỏi & nút Gửi cân bằng trên mọi màn hình */}
            {selectedFile && (
              <form
                onSubmit={handleSendPrompt}
                className='mt-auto flex w-full items-center gap-2'
              >
                <input
                  type='text'
                  placeholder='Nhập câu hỏi cho AI về tài liệu này...'
                  value={userPrompt}
                  onChange={(e) => setUserPrompt(e.target.value)}
                  className='h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3.5 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden'
                />
                <Button
                  type='submit'
                  variant='outline'
                  className='h-10 shrink-0 gap-1.5 border-purple-600/40 bg-background px-4 text-sm font-medium text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  disabled={analyzing}
                >
                  <Send size={15} />
                  <span>Gửi</span>
                </Button>
              </form>
            )}
          </div>
        </div>
      </Main>
    </>
  )
}

export const Route = createFileRoute('/_authenticated/storage')({
  component: StoragePage,
})
