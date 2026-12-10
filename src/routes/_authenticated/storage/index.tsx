import { createFileRoute } from '@tanstack/react-router'
import { useState, useEffect } from 'react'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import { Sparkles, FileText, Loader2, ExternalLink, Trash2, Send, LayoutGrid, List, BookOpen, HelpCircle, FileSpreadsheet, KeyRound } from 'lucide-react'

// Import Firebase chuẩn từ dự án
import { storage, auth } from '@/firebase'
import { ref, uploadBytesResumable, getDownloadURL, listAll, deleteObject, StorageReference } from 'firebase/storage'

interface FileItem {
  name: string
  url: string
  size: string
  fullPath: string
  isImage: boolean
}

const OPENAI_KEY_STORAGE_KEY = 'sinhhai_temp_openai_api_key'

function StoragePage() {
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [uploading, setUploading] = useState<boolean>(false)
  const [progress, setProgress] = useState<number>(0)
  const [files, setFiles] = useState<FileItem[]>([])

  // API key tạm để test demo trước khi dùng API thương mại cho user
  const [tempApiKey, setTempApiKey] = useState<string>(() => {
    try {
      return localStorage.getItem(OPENAI_KEY_STORAGE_KEY) || ''
    } catch {
      return ''
    }
  })

  // Trạng thái kiểu hiển thị: 'grid' (Bìa sách) hoặc 'list' (Danh sách)
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')

  // Trạng thái cho tính năng AI đọc tài liệu & hỏi đáp sâu
  const [selectedFile, setSelectedFile] = useState<FileItem | null>(null)
  const [analyzing, setAnalyzing] = useState<boolean>(false)
  const [chatHistory, setChatHistory] = useState<{ role: 'ai' | 'user'; text: string }[]>([])
  const [userPrompt, setUserPrompt] = useState<string>('')

  const getActiveOpenAIKey = () => {
    return (tempApiKey || import.meta.env.VITE_OPENAI_API_KEY || '').trim()
  }

  const handleSaveTempKey = (val: string) => {
    setTempApiKey(val)
    try {
      if (val.trim()) {
        localStorage.setItem(OPENAI_KEY_STORAGE_KEY, val.trim())
      } else {
        localStorage.removeItem(OPENAI_KEY_STORAGE_KEY)
      }
    } catch {
      // Bỏ qua nếu trình duyệt chặn localStorage
    }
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
        const originalName = itemRef.name.includes('_') ? itemRef.name.substring(itemRef.name.indexOf('_') + 1) : itemRef.name

        const lowerName = originalName.toLowerCase()
        const isImage = lowerName.endsWith('.png') || lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerName.endsWith('.webp') || lowerName.endsWith('.jfif')

        return {
          name: originalName,
          url,
          size: 'Cao cấp (Hỗ trợ tài liệu lớn đến 1GB)',
          fullPath: itemRef.fullPath,
          isImage,
        }
      })
      const resolvedFiles = await Promise.all(filePromises)
      setFiles(resolvedFiles)
    } catch (error) {
      console.error("Lỗi khi tải danh sách file cá nhân:", error)
    }
  }

  // Tải file lên kho cá nhân (Hỗ trợ tài liệu lớn đến 1GB)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !currentUser) {
      alert("Vui lòng đăng nhập lại để tải tài liệu lên kho cá nhân.")
      return
    }

    if (file.size > 1024 * 1024 * 1024) {
      alert("⚠️ Tài liệu vượt quá giới hạn 1GB! Vui lòng liên hệ nâng cấp gói lưu trữ chuyên sâu đặc biệt.")
      return
    }

    setUploading(true)
    const storageRef = ref(storage, `documents/${currentUser.uid}/${Date.now()}_${file.name}`)
    const uploadTask = uploadBytesResumable(storageRef, file)

    uploadTask.on(
      'state_changed',
      (snapshot) => {
        const prog = (snapshot.bytesTransferred / snapshot.totalBytes) * 100
        setProgress(Math.round(prog))
      },
      (error: Error) => {
        console.error("Upload failed:", error)
        setUploading(false)
      },
      async () => {
        setUploading(false)
        setProgress(0)
        fetchUserFiles(currentUser.uid)
      }
    )
  }

  // Xóa tài liệu khỏi kho cá nhân trên Firebase Storage
  const handleDeleteFile = async (fileItem: FileItem) => {
    if (!confirm(`Bạn có chắc chắn muốn xóa tài liệu "${fileItem.name}" không?`)) return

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
    } catch (error) {
      console.error("Lỗi khi xóa file:", error)
      alert("Không thể xóa tài liệu này.")
    }
  }

  // Đọc dữ liệu thực từ file trên Firebase Storage và gửi tới OpenAI API
  const callOpenAIWithStorageFile = async (file: FileItem, promptText: string): Promise<string> => {
    const apiKey = getActiveOpenAIKey()
    if (!apiKey) {
      return "⚠️ Chưa có OpenAI API Key (sk-...). Hãy nhập API key tạm ở ô phía trên hoặc cấu hình VITE_OPENAI_API_KEY trên Cloudflare Pages để AI phân tích dữ liệu thật."
    }

    let extractedText = ''
    if (!file.isImage) {
      try {
        const resFile = await fetch(file.url)
        if (resFile.ok) {
          const blob = await resFile.blob()
          const rawText = await blob.text()
          // Lọc ký tự điều khiển nhị phân nếu là PDF/EPUB/DOCX để tránh nhiễu
          const cleaned = rawText.replace(/[^\x20-\x7E\u00C0-\u024F\u1E00-\u1EFF\n\r\t]/g, ' ').replace(/\s{3,}/g, ' ').trim()
          extractedText = cleaned.slice(0, 12000)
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
      ? `Hãy phân tích kỹ hình ảnh "${file.name}" trên Firebase Storage và thực hiện yêu cầu: ${promptText}`
      : extractedText
        ? `Tệp: "${file.name}" (URL: ${file.url}). Nội dung trích xuất từ tệp:\n"""\n${extractedText}\n"""\n\nYêu cầu: ${promptText}`
        : `Tệp: "${file.name}" (URL: ${file.url}). Không trích xuất được văn bản thuần trực tiếp từ định dạng này, hãy phân tích dựa trên tên tệp và thông tin tệp: ${promptText}`

    userContent.push({
      type: 'text',
      text: instruction,
    })

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: 'Bạn là trợ lý AI đọc và phân tích tài liệu/hình ảnh của sinhHAI. Trả lời rõ ràng, chính xác bằng tiếng Việt.',
          },
          {
            role: 'user',
            content: userContent,
          },
        ],
      }),
    })

    const data = await response.json()
    if (!response.ok) {
      throw new Error(data?.error?.message || 'Lỗi gọi OpenAI API')
    }

    return data?.choices?.[0]?.message?.content?.trim() || 'Không thể phân tích nội dung tài liệu này.'
  }

  // Bắt đầu phân tích tài liệu thực tế với OpenAI API
  const handleStartAnalysis = async (file: FileItem) => {
    setSelectedFile(file)
    setAnalyzing(true)
    setChatHistory([])

    try {
      const textResult = await callOpenAIWithStorageFile(
        file,
        'Hãy đọc, phân tích chi tiết nội dung/hình ảnh thực của tệp này, tóm tắt các ý chính và gợi ý câu hỏi khai thác thêm.'
      )
      setChatHistory([{ role: 'ai', text: textResult }])
    } catch (error: any) {
      console.error("Lỗi khi gọi OpenAI:", error)
      setChatHistory([{ role: 'ai', text: `⚠️ Đã xảy ra lỗi khi kết nối OpenAI: ${error?.message || 'Vui lòng kiểm tra API key.'}` }])
    } finally {
      setAnalyzing(false)
    }
  }

  // Gửi câu hỏi tùy chỉnh hoặc câu lệnh nhanh (Quick Prompt)
  const sendAIRequest = async (promptText: string) => {
    if (!promptText.trim() || !selectedFile) return

    setChatHistory(prev => [...prev, { role: 'user', text: promptText }])
    setAnalyzing(true)

    try {
      const answer = await callOpenAIWithStorageFile(selectedFile, promptText)
      setChatHistory(prev => [...prev, { role: 'ai', text: answer }])
    } catch (error: any) {
      console.error("Lỗi hỏi đáp AI:", error)
      setChatHistory(prev => [...prev, { role: 'ai', text: `⚠️ Lỗi kết nối OpenAI: ${error?.message || 'Vui lòng thử lại.'}` }])
    } finally {
      setAnalyzing(false)
    }
  }

  const handleSendPrompt = (e: React.FormEvent) => {
    e.preventDefault()
    if (!userPrompt.trim()) return
    const q = userPrompt
    setUserPrompt('')
    sendAIRequest(q)
  }

  return (
    <>
      <Header fixed>
        <Search />
        <div className='ml-auto flex items-center space-x-4'>
          <ThemeSwitch />
          <ProfileDropdown />
        </div>
      </Header>

      <Main className='flex flex-col flex-1 p-6 gap-6'>
        <div className='flex justify-between items-center flex-wrap gap-4'>
          <div>
            <h1 className='text-2xl font-bold tracking-tight'>Thư viện & Kho tài liệu AI</h1>
            <p className='text-muted-foreground text-sm'>Quản lý sách/tài liệu cá nhân dung lượng lớn (tới 1GB) và phân tích chuyên sâu cùng AI.</p>
          </div>

          <div className='flex items-center gap-3 flex-wrap'>
            <div className='flex items-center gap-1.5 bg-background border rounded-md px-2.5 py-1.5 text-xs'>
              <KeyRound className='size-3.5 text-purple-600 shrink-0' />
              <input
                type='password'
                value={tempApiKey}
                onChange={(e) => handleSaveTempKey(e.target.value)}
                placeholder='OpenAI API key tạm (sk-...)'
                className='w-44 bg-transparent focus-visible:outline-hidden'
              />
            </div>
            <span className='text-xs font-medium bg-purple-100 text-purple-700 px-3 py-1.5 rounded-full dark:bg-purple-950 dark:text-purple-300'>
              🚀 Hỗ trợ tệp lớn: Tối đa 1GB
            </span>
            <label className='cursor-pointer bg-[#6d28d9] text-white px-4 py-2 rounded-md font-medium hover:bg-purple-800 transition flex items-center gap-2 shadow-md text-sm'>
              {uploading ? <Loader2 className='size-4 animate-spin' /> : null}
              {uploading ? `Đang tải lên (${progress}%)...` : '+ Tải tài liệu lên'}
              <input type='file' className='hidden' onChange={handleFileUpload} disabled={uploading} accept='.pdf,.doc,.docx,.txt,.epub,.png,.jpg,.jpeg,.webp' />
            </label>
          </div>
        </div>

        {/* Bố cục Grid 12 cột */}
        <div className='grid grid-cols-1 lg:grid-cols-12 gap-6 flex-1 items-start'>

          {/* Cột danh sách file (Chiếm 4 cột) */}
          <div className='lg:col-span-4 bg-card border rounded-lg p-5 shadow-sm flex flex-col h-[680px]'>
            <div className='flex items-center justify-between mb-3 pb-2 border-b'>
              <h2 className='text-base font-semibold flex items-center gap-2'>
                <BookOpen className='size-4 text-purple-600' /> Thư viện của tôi ({files.length})
              </h2>
              <div className='flex items-center bg-muted p-1 rounded-md'>
                <Button
                  size='icon'
                  variant={viewMode === 'grid' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'grid' ? 'bg-[#6d28d9] text-white' : ''}`}
                  onClick={() => setViewMode('grid')}
                  title="Hiển thị dạng Bìa sách"
                >
                  <LayoutGrid size={13} />
                </Button>
                <Button
                  size='icon'
                  variant={viewMode === 'list' ? 'default' : 'ghost'}
                  className={`h-6 w-6 ${viewMode === 'list' ? 'bg-[#6d28d9] text-white' : ''}`}
                  onClick={() => setViewMode('list')}
                  title="Hiển thị dạng Danh sách"
                >
                  <List size={13} />
                </Button>
              </div>
            </div>

            {files.length === 0 ? (
              <div className='flex flex-col items-center justify-center flex-1 text-center text-muted-foreground p-4'>
                <BookOpen className='size-10 text-purple-300 mb-2' />
                <p className='text-xs'>Chưa có tài liệu nào trong thư viện.</p>
              </div>
            ) : (
              <div className='flex-1 overflow-y-auto pr-1'>
                {viewMode === 'grid' ? (
                  <div className='grid grid-cols-2 gap-3'>
                    {files.map((file, index) => (
                      <div
                        key={index}
                        className={`border rounded-xl p-3 flex flex-col justify-between bg-background hover:border-purple-500 transition-all cursor-pointer shadow-xs ${selectedFile?.name === file.name ? 'ring-2 ring-purple-600 bg-purple-50/20' : ''}`}
                        onClick={() => handleStartAnalysis(file)}
                      >
                        <div className='flex flex-col items-center text-center pb-2'>
                          {file.isImage ? (
                            <div className='w-full h-24 rounded-md overflow-hidden bg-muted mb-2 border shadow-inner flex items-center justify-center'>
                              <img src={file.url} alt={file.name} className='w-full h-full object-cover' />
                            </div>
                          ) : (
                            <div className='w-14 h-20 rounded-md bg-gradient-to-br from-purple-700 to-indigo-900 text-white flex flex-col items-center justify-center p-1 shadow-md mb-2 border border-purple-400/30 relative overflow-hidden'>
                              <div className='absolute top-0 right-0 w-3 h-3 bg-white/20 rounded-bl-full'></div>
                              <FileText size={20} className='mb-1 text-purple-200' />
                              <span className='text-[8px] font-bold uppercase tracking-wider text-purple-100 truncate w-full px-1 text-center'>E-Book</span>
                            </div>
                          )}
                          <span className='font-semibold text-xs line-clamp-2 w-full' title={file.name}>{file.name}</span>
                        </div>

                        <div className='flex items-center justify-between pt-2 border-t mt-auto text-[10px] text-muted-foreground'>
                          <span className='truncate max-w-[70%]' title={file.size}>{file.size}</span>
                          <Button
                            size='icon'
                            variant='ghost'
                            className='h-6 w-6 text-destructive hover:bg-destructive/10'
                            onClick={(e) => { e.stopPropagation(); handleDeleteFile(file); }}
                            title="Xóa"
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
                      <div key={index} className='border p-3 rounded-lg flex flex-col gap-2 bg-background hover:bg-accent/40 transition-colors'>
                        <div className='flex items-center gap-2 overflow-hidden'>
                          <FileText className='size-4 text-purple-600 flex-shrink-0' />
                          <span className='font-medium truncate block text-xs'>{file.name}</span>
                        </div>
                        <div className='flex items-center justify-between pt-1 border-t'>
                          <span className='text-[10px] text-muted-foreground'>{file.size}</span>
                          <div className='flex items-center gap-1'>
                            <Button
                              size='sm'
                              variant={selectedFile?.name === file.name ? 'default' : 'outline'}
                              className={`h-7 text-xs px-2.5 ${selectedFile?.name === file.name ? 'bg-[#6d28d9] text-white' : 'text-purple-700 border-purple-200 hover:bg-purple-50'}`}
                              onClick={() => handleStartAnalysis(file)}
                            >
                              <Sparkles className='size-3 mr-1' />
                              {selectedFile?.name === file.name ? 'Đang chọn' : 'Phân tích'}
                            </Button>
                            <a href={file.url} target='_blank' rel='noopener noreferrer'>
                              <Button size='icon' variant='ghost' className='h-7 w-7' title="Xem / Tải">
                                <ExternalLink className='size-3.5 text-muted-foreground' />
                              </Button>
                            </a>
                            <Button
                              size='icon'
                              variant='ghost'
                              className='h-7 w-7 text-destructive hover:bg-destructive/10'
                              title="Xóa"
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
          <div className='lg:col-span-8 bg-card border rounded-lg p-6 shadow-sm flex flex-col h-[680px]'>
            <div className='flex items-center justify-between mb-2'>
              <h2 className='text-lg font-semibold flex items-center gap-2 text-purple-700'>
                <Sparkles className='size-5' /> Trợ lý AI đọc tài liệu chuyên sâu
              </h2>
              {selectedFile && (
                <a href={selectedFile.url} target='_blank' rel='noopener noreferrer'>
                  <Button size='sm' variant='outline' className='h-7 text-xs gap-1 border-purple-200 text-purple-700'>
                    <ExternalLink size={12} /> Mở tài liệu gốc
                  </Button>
                </a>
              )}
            </div>

            {selectedFile ? (
              <p className='text-xs font-medium text-muted-foreground mb-3 truncate'>
                Đang làm việc với: <span className='text-purple-600 font-semibold'>{selectedFile.name}</span>
              </p>
            ) : (
              <p className='text-xs text-muted-foreground mb-3'>Chọn tài liệu ở cột bên trái và bấm <strong className='text-purple-600'>Phân tích</strong> để bắt đầu trò chuyện với AI.</p>
            )}

            {selectedFile && (
              <div className='flex items-center gap-2 overflow-x-auto pb-2 mb-3'>
                <span className='text-[11px] font-semibold text-muted-foreground whitespace-nowrap'>Tiện ích nhanh:</span>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 text-xs bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100 flex-shrink-0'
                  onClick={() => sendAIRequest("Hãy tóm tắt toàn bộ ý chính cốt lõi và các chương quan trọng nhất của tài liệu này.")}
                >
                  <Sparkles size={12} className='mr-1' /> Tóm tắt nhanh
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 text-xs bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100 flex-shrink-0'
                  onClick={() => sendAIRequest("Hãy liệt kê các từ khóa quan trọng và giải thích ý nghĩa của từng từ khóa trong tài liệu.")}
                >
                  <FileSpreadsheet size={12} className='mr-1' /> Trích xuất từ khóa
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-7 text-xs bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100 flex-shrink-0'
                  onClick={() => sendAIRequest("Hãy soạn thảo 5 câu hỏi trắc nghiệm ôn tập kèm đáp án dựa trên nội dung tài liệu này.")}
                >
                  <HelpCircle size={12} className='mr-1' /> Tạo câu hỏi ôn tập
                </Button>
              </div>
            )}

            <div className='flex-1 overflow-y-auto space-y-4 pr-2 mb-4 border rounded-md p-4 bg-background'>
              {!selectedFile && (
                <div className='flex flex-col items-center justify-center h-full text-center text-muted-foreground p-6'>
                  <BookOpen className='size-12 text-purple-300 mb-2' />
                  <p className='text-sm font-medium'>Chưa chọn tài liệu nào từ thư viện.</p>
                  <p className='text-xs text-muted-foreground mt-1'>Hãy chọn dạng hiển thị Bìa sách hoặc Danh sách bên trái để bắt đầu phân tích cùng AI.</p>
                </div>
              )}

              {chatHistory.map((chat, idx) => (
                <div
                  key={idx}
                  className={`p-4 rounded-xl text-sm leading-relaxed whitespace-pre-line shadow-xs ${
                    chat.role === 'user'
                      ? 'bg-purple-600 text-white ml-12 rounded-br-none'
                      : 'bg-purple-50/70 dark:bg-purple-950/40 text-purple-950 dark:text-purple-200 mr-12 rounded-bl-none border border-purple-200/60'
                  }`}
                >
                  {chat.text}
                </div>
              ))}

              {analyzing && (
                <div className='flex items-center gap-2 text-xs text-muted-foreground p-2'>
                  <Loader2 className='size-4 animate-spin text-purple-600' />
                  <span>AI đang đọc tài liệu và phản hồi yêu cầu của bạn...</span>
                </div>
              )}
            </div>

            {selectedFile && (
              <form onSubmit={handleSendPrompt} className='flex gap-2 mt-auto'>
                <input
                  type='text'
                  placeholder='Nhập câu hỏi hoặc yêu cầu AI phân tích sâu hơn về tài liệu này...'
                  value={userPrompt}
                  onChange={(e) => setUserPrompt(e.target.value)}
                  className='flex-1 h-10 px-4 text-sm rounded-md border border-input bg-background focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring'
                />
                <Button type='submit' className='h-10 px-5 bg-[#6d28d9] text-white hover:bg-purple-800 flex-shrink-0 gap-2 font-medium' disabled={analyzing}>
                  <Send size={16} /> Gửi yêu cầu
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
