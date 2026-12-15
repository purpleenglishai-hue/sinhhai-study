import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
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
  BookmarkPlus,
  AlertTriangle,
} from 'lucide-react'
import { toast } from 'sonner'

// Import Firebase chuẩn từ dự án
import { storage, auth } from '@/firebase'
import {
  ref,
  uploadBytesResumable,
  getDownloadURL,
  listAll,
  deleteObject,
  uploadString,
  type StorageReference,
} from 'firebase/storage'

// Import hệ thống gói cước, chế độ model & quota
import {
  AI_MODEL_MODES,
  type AiModelModeId,
  getAiModeConfig,
} from '@/features/billing/data/plans'
import {
  checkAiQuotaForMode,
  consumeAiCredits,
  type QuotaAccessSource,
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
  modeLabel?: string
  sourceLabel?: string
}

const DEFAULT_OPENROUTER_MODELS: Record<AiModelModeId, string[]> = {
  economy: [
    'google/gemini-2.5-flash-lite',
    'openai/gpt-4o-mini',
    'google/gemini-2.0-flash-lite-001',
  ],
  balanced: [
    'google/gemini-2.5-flash',
    'openai/gpt-4.1-mini',
    'anthropic/claude-3.5-haiku',
  ],
  deep: [
    'google/gemini-2.5-pro',
    'anthropic/claude-3.7-sonnet',
    'openai/gpt-4.1',
  ],
}

function StoragePage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [uploading, setUploading] = useState<boolean>(false)
  const [progress, setProgress] = useState<number>(0)
  const [files, setFiles] = useState<FileItem[]>([])

  // Trạng thái kiểu hiển thị: 'grid' (Bìa sách) hoặc 'list' (Danh sách)
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')

  // Chế độ model do người dùng chọn: 'economy' | 'balanced' | 'deep'
  const [selectedMode, setSelectedMode] = useState<AiModelModeId>('balanced')
  const [quotaNotice, setQuotaNotice] = useState<{
    message: string
    suggestAddon: boolean
    isFallback: boolean
  } | null>(null)

  // Trạng thái cho tính năng AI đọc tài liệu & hỏi đáp sâu
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null)
  const [analyzing, setAnalyzing] = useState<boolean>(false)
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([])
  const [userPrompt, setUserPrompt] = useState<string>('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)

  const getOpenRouterApiKey = () => {
    return (
      import.meta.env.VITE_OPENROUTER_API_KEY ||
      import.meta.env.VITE_OPENAI_API_KEY ||
      ''
    ).trim()
  }

  const getCandidateModelsForMode = (
    mode: AiModelModeId,
    source: QuotaAccessSource
  ): string[] => {
    if (source === 'free_fallback') {
      const freeEnv = (import.meta.env.VITE_OPENROUTER_FREE_MODEL || '').trim()
      return freeEnv
        ? [freeEnv, 'openrouter/free', ...DEFAULT_OPENROUTER_MODELS.economy]
        : ['openrouter/free', ...DEFAULT_OPENROUTER_MODELS.economy]
    }

    const modeEnvMap: Record<AiModelModeId, string> = {
      economy: (import.meta.env.VITE_OPENROUTER_MODEL_ECONOMY || '').trim(),
      balanced: (import.meta.env.VITE_OPENROUTER_MODEL_BALANCED || '').trim(),
      deep: (import.meta.env.VITE_OPENROUTER_MODEL_DEEP || '').trim(),
    }
    const generalEnv = (
      import.meta.env.VITE_OPENROUTER_MODEL ||
      import.meta.env.VITE_OPENAI_MODEL ||
      ''
    ).trim()

    const list = [
      modeEnvMap[mode],
      generalEnv,
      ...DEFAULT_OPENROUTER_MODELS[mode],
    ].filter(Boolean)

    return Array.from(new Set(list))
  }

  // Theo dõi trạng thái đăng nhập thực tế của user
  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged((user) => {
      setCurrentUser(user)
      if (user) {
        fetchUserFiles(user.uid)
      } else {
        setFiles([])
        setSelectedFile(null)
      }
    })
    return () => unsubscribe()
  }, [])

  // Lấy danh sách tài liệu RIÊNG BIỆT theo UID của từng user
  const fetchUserFiles = async (uid: string) => {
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
          size: 'Hỗ trợ tệp lớn đến 1GB',
          fullPath: itemRef.fullPath,
          isImage,
        }
      })
      const resolvedFiles = await Promise.all(filePromises)
      setFiles(resolvedFiles)
    } catch (error) {
      console.error('Lỗi khi tải danh sách file cá nhân:', error)
    }
  }

  // Tải file lên kho cá nhân (Hỗ trợ tài liệu lớn đến 1GB)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !currentUser) {
      toast.error('Vui lòng đăng nhập lại để tải tài liệu lên kho cá nhân.')
      return
    }

    if (file.size > 1024 * 1024 * 1024) {
      toast.error(
        'Tài liệu vượt quá giới hạn 1GB! Vui lòng liên hệ nâng cấp gói lưu trữ chuyên sâu.'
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
        toast.error('Không thể tải tài liệu lên kho.')
        setUploading(false)
      },
      async () => {
        setUploading(false)
        setProgress(0)
        toast.success('Đã tải tài liệu lên kho thành công')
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
      toast.success('Đã xóa tài liệu khỏi kho')
    } catch (error) {
      console.error('Lỗi khi xóa file:', error)
      toast.error('Không thể xóa tài liệu này.')
    }
  }

  // Sao chép nội dung trả lời của AI
  const handleCopyText = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(msgId)
      toast.success('Đã sao chép nội dung')
      setTimeout(() => setCopiedId(null), 2000)
    } catch {
      toast.error('Không thể sao chép, vui lòng thử lại.')
    }
  }

  // Tải nội dung trả lời của AI về máy (.txt)
  const handleDownloadText = (fileTitle: string, text: string) => {
    const safeBase = (fileTitle || 'phan-tich-ai')
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9-_]+/g, '-')
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${safeBase}-sinhHAI.txt`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    toast.success('Đã tải kết quả về máy')
  }

  // Lưu kết quả phân tích thành file .txt vào Kho Firebase Storage
  const handleSaveToStorage = async (
    msgId: string,
    sourceFileName: string,
    text: string
  ) => {
    if (!currentUser) {
      toast.error('Vui lòng đăng nhập để lưu vào Kho tài liệu.')
      return
    }
    setSavingId(msgId)
    try {
      const cleanBase = sourceFileName
        .replace(/\.[^/.]+$/, '')
        .replace(/[^a-zA-Z0-9-_]+/g, '_')
      const fileName = `PhanTich_${cleanBase}_${Date.now()}.txt`
      const targetRef = ref(storage, `documents/${currentUser.uid}/${fileName}`)
      await uploadString(targetRef, text, 'raw', {
        contentType: 'text/plain;charset=utf-8',
      })
      await fetchUserFiles(currentUser.uid)
      toast.success(`Đã lưu "${fileName}" vào Kho tài liệu`)
    } catch (error) {
      console.error('Lỗi lưu kết quả vào Storage:', error)
      toast.error('Không thể lưu kết quả vào Kho tài liệu.')
    } finally {
      setSavingId(null)
    }
  }

  // Đọc dữ liệu thực từ file trên Firebase Storage và gửi qua OpenRouter API
  const callOpenRouterWithStorageFile = async (
    file: FileItem,
    promptText: string,
    effectiveMode: AiModelModeId,
    source: QuotaAccessSource
  ): Promise<string> => {
    const apiKey = getOpenRouterApiKey()
    if (!apiKey) {
      throw new Error(
        'Chưa cấu hình VITE_OPENROUTER_API_KEY trên Cloudflare Pages.'
      )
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
          const limitChars = effectiveMode === 'deep' ? 24000 : 12000
          extractedText = cleaned.slice(0, limitChars)
        }
      } catch {
        extractedText = ''
      }
    }

    const userContent: any[] = []
    if (file.isImage) {
      userContent.push({
        type: 'image_url',
        image_url: { url: file.url },
      })
    }

    const instruction = file.isImage
      ? `Hãy phân tích hình ảnh "${file.name}" trên Firebase Storage và thực hiện yêu cầu: ${promptText}`
      : extractedText
        ? `Tệp: "${file.name}". Nội dung trích xuất từ tệp:\n"""\n${extractedText}\n"""\n\nYêu cầu: ${promptText}`
        : `Tệp: "${file.name}". Hãy phân tích dựa trên thông tin tệp và thực hiện yêu cầu: ${promptText}`

    userContent.push({
      type: 'text',
      text: instruction,
    })

    const modelsToTry = getCandidateModelsForMode(effectiveMode, source)
    let lastErrorMessage = 'Lỗi gọi OpenRouter API'

    for (const modelName of modelsToTry) {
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
            'X-Title': 'sinhHAI',
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              {
                role: 'system',
                content:
                  'Bạn là trợ lý AI đọc và phân tích tài liệu/hình ảnh của sinhHAI. Trả lời rõ ràng, mạch lạc, chính xác bằng tiếng Việt.',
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
        return (
          data?.choices?.[0]?.message?.content?.trim() ||
          'Không thể phân tích nội dung tài liệu này.'
        )
      }

      const errMsg =
        data?.error?.message || data?.message || 'Lỗi gọi OpenRouter API'
      lastErrorMessage = errMsg
      const lower = errMsg.toLowerCase()
      const shouldTryNextModel =
        lower.includes('model') ||
        lower.includes('not found') ||
        lower.includes('endpoints') ||
        lower.includes('provider')
      if (!shouldTryNextModel) {
        throw new Error(errMsg)
      }
    }

    throw new Error(lastErrorMessage)
  }

  // Thực thi phân tích có kiểm tra & trừ quota theo chế độ
  const runQuotaProtectedAnalysis = async (
    file: FileItem,
    promptText: string,
    appendUserMessage: boolean
  ) => {
    if (!currentUser) {
      toast.error('Vui lòng đăng nhập để sử dụng tính năng phân tích AI.')
      return
    }

    if (appendUserMessage) {
      setChatHistory((prev) => [
        ...prev,
        {
          id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'user',
          text: promptText,
        },
      ])
    }

    setAnalyzing(true)
    setQuotaNotice(null)

    try {
      const quota = await checkAiQuotaForMode(currentUser.uid, selectedMode, 1)

      if (!quota.allowed) {
        setQuotaNotice({
          message:
            quota.reason ||
            'Hạn mức Credit AI hiện tại chưa đủ để thực hiện yêu cầu.',
          suggestAddon: quota.shouldSuggestAddon,
          isFallback: false,
        })
        setChatHistory((prev) => [
          ...prev,
          {
            id: `ai-err-${Date.now()}`,
            role: 'ai',
            text: `⚠️ ${quota.reason || 'Không thể chạy phân tích lúc này.'}`,
          },
        ])
        return
      }

      const effectiveMode: AiModelModeId =
        quota.source === 'free_fallback' ? 'economy' : selectedMode
      const modeCfg = getAiModeConfig(effectiveMode)

      if (quota.source === 'free_fallback' && quota.reason) {
        setQuotaNotice({
          message: quota.reason,
          suggestAddon: true,
          isFallback: true,
        })
      }

      const answer = await callOpenRouterWithStorageFile(
        file,
        promptText,
        effectiveMode,
        quota.source
      )

      await consumeAiCredits(
        currentUser.uid,
        quota.requiredCredits,
        quota.source
      )

      setChatHistory((prev) => [
        ...prev,
        {
          id: `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'ai',
          text: answer,
          modeLabel: modeCfg.name,
          sourceLabel:
            quota.source === 'free_fallback'
              ? 'Dự phòng miễn phí'
              : `-${quota.requiredCredits} Credit`,
        },
      ])
    } catch (error: any) {
      console.error('Lỗi phân tích tài liệu qua OpenRouter:', error)
      setChatHistory((prev) => [
        ...prev,
        {
          id: `ai-err-${Date.now()}`,
          role: 'ai',
          text: `⚠️ Đã xảy ra lỗi khi phân tích tài liệu: ${error?.message || 'Vui lòng kiểm tra cấu hình OpenRouter API.'}`,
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
    await runQuotaProtectedAnalysis(
      file,
      'Hãy đọc, phân tích chi tiết nội dung/hình ảnh thực của tệp này, tóm tắt các ý chính và gợi ý câu hỏi khai thác thêm.',
      false
    )
  }

  // Gửi câu hỏi tùy chỉnh hoặc câu lệnh nhanh
  const sendAIRequest = async (promptText: string) => {
    if (!promptText.trim() || !selectedFile || analyzing) return
    await runQuotaProtectedAnalysis(selectedFile, promptText, true)
  }

  const handleSendPrompt = (e: React.FormEvent) => {
    e.preventDefault()
    if (!userPrompt.trim() || analyzing) return
    const q = userPrompt
    setUserPrompt('')
    sendAIRequest(q)
  }

  return (
    <>
      <Header fixed>
        <Search />
        <div className='ms-auto flex items-center space-x-2 sm:space-x-4'>
          <ThemeSwitch />
          <ProfileDropdown />
        </div>
      </Header>

      <Main className='flex flex-1 flex-col gap-4 p-3 sm:gap-6 sm:p-6'>
        {/* Phần đầu trang responsive */}
        <div className='flex flex-col justify-between gap-3 sm:flex-row sm:items-center'>
          <div className='space-y-1'>
            <h1 className='text-xl font-bold tracking-tight sm:text-2xl'>
              Thư viện & Kho tài liệu AI
            </h1>
            <p className='text-xs text-muted-foreground sm:text-sm'>
              Quản lý tài liệu cá nhân (tới 1GB) và phân tích chuyên sâu qua
              OpenRouter.
            </p>
          </div>

          <div className='flex flex-wrap items-center gap-2 sm:gap-3'>
            <span className='rounded-full bg-purple-100 px-3 py-1 text-xs font-medium text-purple-700 dark:bg-purple-950 dark:text-purple-300'>
              Tối đa 1GB / tệp
            </span>
            <label className='flex cursor-pointer items-center gap-2 rounded-md bg-[#6d28d9] px-3.5 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-purple-800 sm:px-4 sm:text-sm'>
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

        {/* Thông báo quota / gợi ý thêm gói bổ sung */}
        {quotaNotice && (
          <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-600/35 bg-purple-50/60 p-3.5 text-xs dark:bg-purple-950/30 sm:text-sm'>
            <div className='flex items-start gap-2.5'>
              <AlertTriangle className='mt-0.5 size-4 shrink-0 text-purple-700 dark:text-purple-300' />
              <span className='text-foreground'>{quotaNotice.message}</span>
            </div>
            {quotaNotice.suggestAddon && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => navigate({ to: '/pricing' as any })}
                className='shrink-0 border-purple-600/40 bg-background text-xs text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
              >
                Đăng ký gói bổ sung
              </Button>
            )}
          </div>
        )}

        {/* Bố cục Grid 12 cột responsive */}
        <div className='grid flex-1 grid-cols-1 items-start gap-4 sm:gap-6 lg:grid-cols-12'>
          {/* Cột danh sách file (Chiếm 4 cột trên desktop) */}
          <div className='flex h-[340px] flex-col rounded-xl border border-purple-600/30 bg-card p-3.5 shadow-xs sm:h-[420px] sm:p-5 lg:col-span-4 lg:h-[680px]'>
            <div className='mb-3 flex items-center justify-between border-b pb-2'>
              <h2 className='flex items-center gap-2 text-sm font-semibold sm:text-base'>
                <BookOpen className='size-4 text-purple-600' /> Thư viện của
                tôi ({files.length})
              </h2>
              <div className='flex items-center rounded-md bg-muted p-1'>
                <Button
                  size='icon'
                  variant={viewMode === 'grid' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'grid' ? 'bg-[#6d28d9] text-white' : ''}`}
                  onClick={() => setViewMode('grid')}
                  title='Hiển thị dạng Bìa sách'
                >
                  <LayoutGrid size={13} />
                </Button>
                <Button
                  size='icon'
                  variant={viewMode === 'list' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'list' ? 'bg-[#6d28d9] text-white' : ''}`}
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
                <p className='text-xs'>Chưa có tài liệu nào trong thư viện.</p>
              </div>
            ) : (
              <div className='flex-1 overflow-y-auto pr-1'>
                {viewMode === 'grid' ? (
                  <div className='grid grid-cols-2 gap-2.5 sm:gap-3'>
                    {files.map((file, index) => (
                      <div
                        key={index}
                        className={`flex cursor-pointer flex-col justify-between rounded-xl border bg-background p-2.5 shadow-xs transition-all hover:border-purple-500 sm:p-3 ${
                          selectedFile?.name === file.name
                            ? 'bg-purple-50/20 ring-2 ring-purple-600'
                            : ''
                        }`}
                        onClick={() => handleStartAnalysis(file)}
                      >
                        <div className='flex flex-col items-center pb-2 text-center'>
                          {file.isImage ? (
                            <div className='mb-2 flex h-20 w-full items-center justify-center overflow-hidden rounded-md border bg-muted sm:h-24'>
                              <img
                                src={file.url}
                                alt={file.name}
                                className='h-full w-full object-cover'
                              />
                            </div>
                          ) : (
                            <div className='relative mb-2 flex h-16 w-12 flex-col items-center justify-center overflow-hidden rounded-md border border-purple-400/30 bg-gradient-to-br from-purple-700 to-indigo-900 p-1 text-white shadow-sm sm:h-20 sm:w-14'>
                              <FileText
                                size={18}
                                className='mb-1 text-purple-200'
                              />
                              <span className='w-full truncate px-1 text-center text-[8px] font-bold uppercase tracking-wider text-purple-100'>
                                Tệp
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
                  <div className='space-y-2.5'>
                    {files.map((file, index) => (
                      <div
                        key={index}
                        className='flex flex-col gap-2 rounded-lg border bg-background p-3 transition-colors hover:bg-accent/40'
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
                              variant={
                                selectedFile?.name === file.name
                                  ? 'default'
                                  : 'outline'
                              }
                              className={`h-7 px-2.5 text-xs ${
                                selectedFile?.name === file.name
                                  ? 'bg-[#6d28d9] text-white'
                                  : 'border-purple-200 text-purple-700 hover:bg-purple-50'
                              }`}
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
          <div className='flex min-h-[420px] flex-col rounded-xl border border-purple-600/30 bg-card p-3.5 shadow-xs sm:p-6 lg:col-span-8 lg:h-[680px]'>
            <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
              <h2 className='flex items-center gap-2 text-base font-semibold text-purple-700 sm:text-lg'>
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
                    className='h-7 gap-1 border-purple-200 text-xs text-purple-700'
                  >
                    <ExternalLink size={12} /> Mở tài liệu gốc
                  </Button>
                </a>
              )}
            </div>

            {/* Bộ chọn chế độ AI cho người dùng đã thanh toán */}
            <div className='mb-3 flex flex-wrap items-center gap-1.5 sm:gap-2'>
              <span className='text-xs font-medium text-muted-foreground'>
                Chế độ AI:
              </span>
              {AI_MODEL_MODES.map((modeItem) => {
                const active = selectedMode === modeItem.id
                return (
                  <button
                    key={modeItem.id}
                    type='button'
                    onClick={() => setSelectedMode(modeItem.id)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-all duration-200 ${
                      active
                        ? 'border-purple-600 bg-purple-600 text-white shadow-2xs'
                        : 'border-purple-600/35 bg-background text-foreground hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                    }`}
                  >
                    {modeItem.name}
                  </button>
                )
              })}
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
                Chọn tài liệu ở cột bên trái để bắt đầu phân tích cùng AI.
              </p>
            )}

            {selectedFile && (
              <div className='mb-3 flex flex-wrap items-center gap-1.5 sm:gap-2'>
                <span className='text-[11px] font-semibold text-muted-foreground'>
                  Tiện ích nhanh:
                </span>
                <Button
                  size='sm'
                  variant='outline'
                  disabled={analyzing}
                  className='h-7 border-purple-200 bg-purple-50 text-xs text-purple-700 hover:bg-purple-100'
                  onClick={() =>
                    sendAIRequest(
                      'Hãy tóm tắt toàn bộ ý chính cốt lõi và các phần quan trọng nhất của tài liệu này.'
                    )
                  }
                >
                  <Sparkles size={12} className='mr-1' /> Tóm tắt nhanh
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  disabled={analyzing}
                  className='h-7 border-purple-200 bg-purple-50 text-xs text-purple-700 hover:bg-purple-100'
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
                  disabled={analyzing}
                  className='h-7 border-purple-200 bg-purple-50 text-xs text-purple-700 hover:bg-purple-100'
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

            {/* Khung nội dung trả lời responsive */}
            <div className='mb-4 flex-1 space-y-3 overflow-y-auto rounded-lg border bg-background p-3 sm:space-y-4 sm:p-4'>
              {!selectedFile && (
                <div className='flex h-full flex-col items-center justify-center p-4 text-center text-muted-foreground sm:p-6'>
                  <BookOpen className='mb-2 size-10 text-purple-300 sm:size-12' />
                  <p className='text-sm font-medium'>
                    Chưa chọn tài liệu nào từ thư viện.
                  </p>
                  <p className='mt-1 text-xs text-muted-foreground'>
                    Chọn một tài liệu bên trái để bắt đầu phân tích với AI.
                  </p>
                </div>
              )}

              {chatHistory.map((chat) => (
                <div
                  key={chat.id}
                  className={`flex flex-col ${
                    chat.role === 'user' ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    className={`max-w-[94%] rounded-xl p-3 text-xs leading-relaxed whitespace-pre-line shadow-2xs sm:max-w-[88%] sm:p-4 sm:text-sm ${
                      chat.role === 'user'
                        ? 'rounded-br-none bg-purple-600 text-white'
                        : 'rounded-bl-none border border-purple-200/60 bg-purple-50/70 text-purple-950 dark:bg-purple-950/40 dark:text-purple-200'
                    }`}
                  >
                    {chat.role === 'ai' && (chat.modeLabel || chat.sourceLabel) && (
                      <div className='mb-2 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-purple-700 dark:text-purple-300'>
                        {chat.modeLabel && (
                          <span className='rounded bg-purple-200/70 px-2 py-0.5 dark:bg-purple-900/60'>
                            {chat.modeLabel}
                          </span>
                        )}
                        {chat.sourceLabel && (
                          <span className='rounded bg-background/80 px-2 py-0.5 text-muted-foreground'>
                            {chat.sourceLabel}
                          </span>
                        )}
                      </div>
                    )}
                    <div>{chat.text}</div>
                  </div>

                  {/* Các nút tiện ích sau khi AI xử lý xong */}
                  {chat.role === 'ai' && (
                    <div className='mt-1.5 flex flex-wrap items-center gap-1.5'>
                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        onClick={() => handleCopyText(chat.id, chat.text)}
                        className='h-7 gap-1 border-purple-600/35 bg-background px-2.5 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                      >
                        {copiedId === chat.id ? (
                          <Check className='size-3' />
                        ) : (
                          <Copy className='size-3' />
                        )}
                        <span>{copiedId === chat.id ? 'Đã chép' : 'Sao chép'}</span>
                      </Button>

                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        onClick={() =>
                          handleDownloadText(
                            selectedFile?.name || 'ket-qua-ai',
                            chat.text
                          )
                        }
                        className='h-7 gap-1 border-purple-600/35 bg-background px-2.5 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                      >
                        <Download className='size-3' />
                        <span>Tải về máy</span>
                      </Button>

                      <Button
                        type='button'
                        variant='outline'
                        size='sm'
                        disabled={savingId === chat.id}
                        onClick={() =>
                          handleSaveToStorage(
                            chat.id,
                            selectedFile?.name || 'tai-lieu',
                            chat.text
                          )
                        }
                        className='h-7 gap-1 border-purple-600/35 bg-background px-2.5 text-[11px] text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                      >
                        {savingId === chat.id ? (
                          <Loader2 className='size-3 animate-spin' />
                        ) : (
                          <BookmarkPlus className='size-3' />
                        )}
                        <span>Lưu vào Kho</span>
                      </Button>
                    </div>
                  )}
                </div>
              ))}

              {analyzing && (
                <div className='flex items-center gap-2 p-2 text-xs text-muted-foreground'>
                  <Loader2 className='size-4 animate-spin text-purple-600' />
                  <span>
                    AI đang phân tích tài liệu qua OpenRouter và xử lý yêu cầu...
                  </span>
                </div>
              )}
            </div>

            {selectedFile && (
              <form
                onSubmit={handleSendPrompt}
                className='mt-auto flex flex-col gap-2 sm:flex-row'
              >
                <input
                  type='text'
                  placeholder='Nhập câu hỏi hoặc yêu cầu AI phân tích sâu hơn về tài liệu này...'
                  value={userPrompt}
                  onChange={(e) => setUserPrompt(e.target.value)}
                  className='h-10 flex-1 rounded-md border border-input bg-background px-3.5 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden'
                />
                <Button
                  type='submit'
                  className='h-10 shrink-0 gap-2 bg-[#6d28d9] px-4 font-medium text-white hover:bg-purple-800 sm:px-5'
                  disabled={analyzing}
                >
                  <Send size={15} />
                  <span>Gửi yêu cầu</span>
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
