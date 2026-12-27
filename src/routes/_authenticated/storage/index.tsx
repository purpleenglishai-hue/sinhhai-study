import { useState, useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import {
  HardDrive,
  Upload,
  Trash2,
  Send,
  Loader2,
  FileText,
  Image as ImageIcon,
  Film,
  LayoutGrid,
  List,
  RotateCcw,
  ExternalLink,
  Pencil,
  Save,
  Copy,
  Check,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { useStorageWorkspace } from '@/features/storage/hooks/useStorageWorkspace'
import type { AiModelModeId } from '@/features/billing/data/plans'

export const Route = createFileRoute('/_authenticated/storage/')({
  component: StoragePage,
})

const MODE_LABELS: Array<{ id: AiModelModeId; label: string }> = [
  { id: 'economy', label: 'Nhanh' },
  { id: 'balanced', label: 'Cân bằng' },
  { id: 'deep', label: 'Chuyên sâu' },
]

function StoragePage() {
  const vm = useStorageWorkspace()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [prompt, setPrompt] = useState('')
  const [draftText, setDraftText] = useState('')
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const handleOpenEditor = (msg: (typeof vm.messages)[number]) => {
    vm.openEditorForMessage(msg)
    setDraftText(msg.text)
  }

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!prompt.trim() || !vm.selectedFile || vm.analyzing) return
    const q = prompt.trim()
    setPrompt('')
    await vm.runAnalyze(vm.selectedFile, q, true, false)
  }

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      toast.success('Đã sao chép nội dung')
      setTimeout(() => setCopiedId(null), 1500)
    } catch {
      toast.error('Không thể sao chép')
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
              Kho lưu trữ {vm.storageQuotaGb} GB · Gemini API Paid · Đồng bộ credit & lưu bản sửa
            </p>
          </div>

          <div className='flex flex-wrap items-center gap-2'>
            <input
              ref={fileInputRef}
              type='file'
              className='hidden'
              onChange={vm.handleUpload}
            />
            <Button
              type='button'
              variant='outline'
              onClick={() => vm.navigate({ to: '/pricing' as never })}
              className='border-purple-600/40 text-purple-700 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:text-purple-300'
            >
              <HardDrive className='mr-1.5 size-4' />
              Nâng Cấp Dung Lượng
            </Button>
            <Button
              type='button'
              disabled={vm.uploading}
              onClick={() => fileInputRef.current?.click()}
              className='bg-purple-600 text-white hover:bg-purple-700'
            >
              {vm.uploading ? (
                <Loader2 className='mr-1.5 size-4 animate-spin' />
              ) : (
                <Upload className='mr-1.5 size-4' />
              )}
              {vm.uploading ? `Đang tải ${vm.progress}%` : '+ Tải tài liệu lên'}
            </Button>
          </div>
        </div>

        {vm.quotaNotice && (
          <div className='flex flex-wrap items-center justify-between gap-3 rounded-lg border border-purple-500/40 bg-purple-600/10 p-3 text-sm'>
            <span>{vm.quotaNotice.message}</span>
            {vm.quotaNotice.suggestAddon && (
              <Button
                size='sm'
                className='bg-purple-600 text-white hover:bg-purple-700'
                onClick={() => vm.navigate({ to: '/pricing' as never })}
              >
                Mở gói cước
              </Button>
            )}
          </div>
        )}

        <div className='grid min-h-[560px] grid-cols-1 gap-6 lg:grid-cols-12'>
          <section className='flex flex-col rounded-xl border bg-card p-4 lg:col-span-5'>
            <div className='mb-3 flex items-center justify-between'>
              <h2 className='text-sm font-semibold'>
                Thư viện của tôi ({vm.files.length})
              </h2>
              <div className='flex items-center gap-1'>
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  className={`size-8 ${
                    vm.viewMode === 'grid'
                      ? 'bg-purple-600 text-white hover:bg-purple-700 hover:text-white'
                      : 'text-purple-700 hover:bg-purple-600/10'
                  }`}
                  onClick={() => vm.setViewMode('grid')}
                >
                  <LayoutGrid className='size-4' />
                </Button>
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  className={`size-8 ${
                    vm.viewMode === 'list'
                      ? 'bg-purple-600 text-white hover:bg-purple-700 hover:text-white'
                      : 'text-purple-700 hover:bg-purple-600/10'
                  }`}
                  onClick={() => vm.setViewMode('list')}
                >
                  <List className='size-4' />
                </Button>
              </div>
            </div>

            {vm.files.length === 0 ? (
              <div className='flex flex-1 items-center justify-center rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground'>
                Chưa có tài liệu nào. Bấm &ldquo;+ Tải tài liệu lên&rdquo; để bắt đầu.
              </div>
            ) : (
              <div
                className={
                  vm.viewMode === 'grid'
                    ? 'grid grid-cols-2 gap-3 sm:grid-cols-3'
                    : 'flex flex-col gap-2'
                }
              >
                {vm.files.map((file) => {
                  const active = vm.selectedFile?.fullPath === file.fullPath
                  return (
                    <div
                      key={file.fullPath}
                      onClick={() => vm.handleSelectFile(file)}
                      className={`group cursor-pointer rounded-lg border p-2.5 transition ${
                        active
                          ? 'border-purple-600 bg-purple-600/10 ring-1 ring-purple-600'
                          : 'hover:border-purple-500/40 hover:bg-purple-600/5'
                      }`}
                    >
                      <div className='mb-2 flex h-24 items-center justify-center overflow-hidden rounded bg-muted'>
                        {file.isImage ? (
                          <img
                            src={file.url}
                            alt={file.name}
                            className='h-full w-full object-cover'
                          />
                        ) : file.isAudioOrVideo ? (
                          <Film className='size-8 text-purple-600' />
                        ) : (
                          <FileText className='size-8 text-purple-600' />
                        )}
                      </div>
                      <div className='flex items-start justify-between gap-1'>
                        <div className='min-w-0'>
                          <p className='truncate text-xs font-medium' title={file.name}>
                            {file.name}
                          </p>
                          <p className='text-[11px] text-muted-foreground'>{file.size}</p>
                        </div>
                        <button
                          type='button'
                          aria-label='Xóa tệp'
                          className='rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive'
                          onClick={(e) => {
                            e.stopPropagation()
                            vm.handleDeleteFile(file)
                          }}
                        >
                          <Trash2 className='size-3.5' />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          <section className='flex flex-col rounded-xl border bg-card p-4 lg:col-span-7'>
            <div className='mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3'>
              <div className='flex flex-wrap items-center gap-1.5'>
                <span className='mr-1 text-xs text-muted-foreground'>Chế độ AI:</span>
                {MODE_LABELS.map((m) => {
                  const isSelected = vm.mode === m.id
                  return (
                    <Button
                      key={m.id}
                      type='button'
                      size='sm'
                      variant='outline'
                      onClick={() => vm.setMode(m.id)}
                      className={
                        isSelected
                          ? 'border-purple-600 bg-purple-600 text-white hover:bg-purple-700 hover:text-white'
                          : 'border-purple-600/35 text-purple-700 hover:border-purple-600 hover:bg-purple-600/10 dark:text-purple-300'
                      }
                    >
                      {m.label}
                    </Button>
                  )
                })}
              </div>

              {vm.selectedFile && (
                <div className='flex items-center gap-2'>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    disabled={vm.analyzing}
                    onClick={() =>
                      vm.runAnalyze(
                        vm.selectedFile!,
                        'Phân tích lại toàn bộ tài liệu chi tiết hơn.',
                        false,
                        true
                      )
                    }
                    className='border-purple-600/40 text-purple-700 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:text-purple-300'
                  >
                    <RotateCcw className='mr-1 size-3.5' />
                    Làm mới cache
                  </Button>
                  <a
                    href={vm.selectedFile.url}
                    target='_blank'
                    rel='noreferrer'
                    className='inline-flex h-8 items-center gap-1 rounded-md border border-purple-600/40 px-2.5 text-xs text-purple-700 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:text-purple-300'
                  >
                    <ExternalLink className='size-3.5' />
                    Mở gốc
                  </a>
                </div>
              )}
            </div>

            <div className='flex-1 space-y-3 overflow-y-auto pr-1'>
              {!vm.selectedFile ? (
                <div className='flex h-72 items-center justify-center text-sm text-muted-foreground'>
                  Chọn một tài liệu bên trái để bắt đầu phân tích.
                </div>
              ) : (
                <>
                  {vm.messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`rounded-lg border p-3 text-sm whitespace-pre-wrap ${
                        msg.role === 'user'
                          ? 'ml-8 border-purple-600/30 bg-purple-600/10'
                          : 'mr-4 bg-muted/40'
                      }`}
                    >
                      {msg.role === 'ai' && (msg.modelUsed || msg.provider) && (
                        <div className='mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground'>
                          <span>
                            {msg.provider?.toUpperCase()} · {msg.modelUsed}
                          </span>
                          <div className='flex items-center gap-1'>
                            <button
                              type='button'
                              className='inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-purple-700 hover:bg-purple-600/10 dark:text-purple-300'
                              onClick={() => handleCopy(msg.id, msg.text)}
                            >
                              {copiedId === msg.id ? (
                                <Check className='size-3' />
                              ) : (
                                <Copy className='size-3' />
                              )}
                              Copy
                            </button>
                            <button
                              type='button'
                              className='inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-purple-700 hover:bg-purple-600/10 dark:text-purple-300'
                              onClick={() => handleOpenEditor(msg)}
                            >
                              <Pencil className='size-3' />
                              Sửa & Lưu
                            </button>
                          </div>
                        </div>
                      )}
                      <div>{msg.text}</div>
                    </div>
                  ))}

                  {vm.analyzing && (
                    <div className='flex items-center gap-2 text-sm text-purple-700 dark:text-purple-300'>
                      <Loader2 className='size-4 animate-spin' />
                      Đang phân tích tài liệu qua Gemini API...
                    </div>
                  )}
                </>
              )}
            </div>

            <form onSubmit={handleSend} className='mt-3 flex gap-2 border-t pt-3'>
              <input
                type='text'
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                disabled={!vm.selectedFile || vm.analyzing}
                placeholder='Nhập câu hỏi hoặc yêu cầu xử lý tệp này...'
                className='h-10 flex-1 rounded-md border bg-background px-3 text-sm outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/30'
              />
              <Button
                type='submit'
                disabled={!vm.selectedFile || vm.analyzing || !prompt.trim()}
                className='bg-purple-600 text-white hover:bg-purple-700'
              >
                <Send className='mr-1.5 size-4' />
                Gửi
              </Button>
            </form>
          </section>
        </div>

        {vm.editingNote && (
          <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4'>
            <div className='flex w-full max-w-2xl flex-col gap-3 rounded-xl border bg-background p-4 shadow-xl'>
              <div className='flex items-center justify-between'>
                <h3 className='text-sm font-semibold'>
                  Chỉnh sửa kết quả AI — {vm.editingNote.fileName}
                </h3>
                <button
                  type='button'
                  onClick={() => vm.setEditingNote(null)}
                  className='rounded p-1 hover:bg-muted'
                >
                  <X className='size-4' />
                </button>
              </div>
              <textarea
                rows={12}
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                className='w-full rounded-md border bg-background p-3 text-sm outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/30'
              />
              <div className='flex flex-wrap justify-end gap-2'>
                <Button
                  type='button'
                  variant='outline'
                  onClick={() => vm.saveEditedDraft(draftText)}
                  className='border-purple-600/40 text-purple-700 hover:bg-purple-600/10 dark:text-purple-300'
                >
                  <Save className='mr-1.5 size-4' />
                  Lưu nháp (Firestore)
                </Button>
                <Button
                  type='button'
                  onClick={() => vm.saveEditedAsStorageFile(draftText)}
                  className='bg-purple-600 text-white hover:bg-purple-700'
                >
                  <ImageIcon className='mr-1.5 size-4' />
                  Xuất bản file mới vào Kho
                </Button>
              </div>
            </div>
          </div>
        )}
      </Main>
    </>
  )
}
