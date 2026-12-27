import { useState, useEffect, useCallback, useRef } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { auth } from '@/firebase'
import { type AiModelModeId } from '@/features/billing/data/plans'
import {
  checkAiQuotaForMode,
  consumeAiCredits,
  getUserSubscription,
  type UserSubscription,
} from '@/features/billing/lib/quota'
import {
  analyzeStorageFileViaBackend,
  deleteUserStorageFile,
  exportNoteToStorage,
  formatBytes,
  listUserStorageFiles,
  loadStorageDraftNotes,
  saveStorageDraftNote,
  uploadUserStorageFile,
  type StorageDraftNote,
  type StorageFileItem,
} from '../api/storageApi'

export interface StorageChatMessage {
  id: string
  role: 'ai' | 'user'
  text: string
  modeUsed?: AiModelModeId
  modelUsed?: string
  provider?: 'gemini' | 'openrouter'
  sourceUsed?: 'paid_plan' | 'free_fallback'
}

function isPaidSubscriptionActive(sub: UserSubscription | null): boolean {
  if (!sub) return false
  const anySub = sub as Record<string, unknown>
  const status = String(anySub.status || '').toLowerCase()
  const planId = String(anySub.planId || anySub.tier || '').toLowerCase()
  return (
    (status === 'active' || status === 'trialing' || status === 'paid') &&
    Boolean(planId) &&
    planId !== 'free' &&
    planId !== 'none' &&
    planId !== 'guest'
  )
}

export function useStorageWorkspace() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState(auth.currentUser)
  const [subscription, setSubscription] = useState<UserSubscription | null>(null)
  const [files, setFiles] = useState<StorageFileItem[]>([])
  const [selectedFile, setSelectedFile] = useState<StorageFileItem | null>(null)
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid')
  const [mode, setMode] = useState<AiModelModeId>('balanced')
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [analyzing, setAnalyzing] = useState(false)
  const [messages, setMessages] = useState<StorageChatMessage[]>([])
  const [draftNotes, setDraftNotes] = useState<StorageDraftNote[]>([])
  const [editingNote, setEditingNote] = useState<StorageDraftNote | null>(null)
  const [quotaNotice, setQuotaNotice] = useState<{ message: string; suggestAddon: boolean } | null>(null)

  const inFlightKeyRef = useRef<string | null>(null)

  const hasPaidPlan = isPaidSubscriptionActive(subscription)
  const storageQuotaGb = subscription?.storageQuotaGb ? Number(subscription.storageQuotaGb) : 1
  const maxUploadBytes = Math.max(1, storageQuotaGb) * 1024 * 1024 * 1024

  const refreshFiles = useCallback(async (uid: string, gb: number) => {
    const list = await listUserStorageFiles(uid, gb)
    setFiles(list)
  }, [])

  useEffect(() => {
    const unsub = auth.onAuthStateChanged(async (user) => {
      setCurrentUser(user)
      if (!user) {
        setSubscription(null)
        setFiles([])
        setSelectedFile(null)
        return
      }
      const sub = await getUserSubscription(user.uid)
      setSubscription(sub)
      const gb = sub?.storageQuotaGb ? Number(sub.storageQuotaGb) : 1
      await refreshFiles(user.uid, gb)
    })
    return () => unsub()
  }, [refreshFiles])

  const handleSelectFile = async (file: StorageFileItem) => {
    setSelectedFile(file)
    setMessages([])
    if (currentUser?.uid) {
      const notes = await loadStorageDraftNotes(currentUser.uid, file.fullPath).catch(() => [])
      setDraftNotes(notes)
    }
    await runAnalyze(
      file,
      'Tóm tắt cấu trúc, ý chính, số liệu quan trọng và đầu việc có thật trong tài liệu.',
      false,
      false
    )
  }

  const runAnalyze = async (
    file: StorageFileItem,
    promptText: string,
    appendUserMsg: boolean,
    forceRefresh = false
  ) => {
    if (!currentUser?.uid || analyzing) return
    if (!hasPaidPlan) {
      setQuotaNotice({
        message: 'Tính năng AI kho dữ liệu chỉ mở cho tài khoản gói trả phí.',
        suggestAddon: true,
      })
      toast.error('Vui lòng đăng ký gói cước để mở khóa AI.')
      return
    }

    if (appendUserMsg) {
      setMessages((prev) => [...prev, { id: `${Date.now()}-u`, role: 'user', text: promptText }])
    }

    setAnalyzing(true)
    const idempotencyKey = `${currentUser.uid}:${file.fullPath}:${file.sizeBytes || 0}:${mode}:${Date.now()}`
    inFlightKeyRef.current = idempotencyKey

    try {
      const quota = await checkAiQuotaForMode(currentUser.uid, mode, 1, 'storage_ai')
      if (!quota.allowed) {
        setQuotaNotice({
          message: quota.reason || 'Hết credit/hạn mức kỳ này.',
          suggestAddon: quota.shouldSuggestAddon ?? true,
        })
        return
      }

      const effectiveMode: AiModelModeId = quota.source === 'free_fallback' ? 'economy' : mode
      const history = messages.slice(-6).map((m) => ({
        role: m.role === 'ai' ? ('assistant' as const) : ('user' as const),
        content: m.text,
      }))

      const res = await analyzeStorageFileViaBackend({
        idempotencyKey,
        mode: effectiveMode,
        prompt: promptText,
        forceRefresh,
        history,
        file,
      })

      // Commit trừ credit đồng bộ toàn trang chỉ sau khi backend trả 200 OK
      await consumeAiCredits(currentUser.uid, quota.requiredCredits, quota.source)
      setSubscription(await getUserSubscription(currentUser.uid))
      setQuotaNotice(null)

      const aiMsg: StorageChatMessage = {
        id: `${Date.now()}-ai`,
        role: 'ai',
        text: res.text,
        modeUsed: effectiveMode,
        modelUsed: res.modelUsed,
        provider: res.provider,
        sourceUsed: quota.source === 'free_fallback' ? 'free_fallback' : 'paid_plan',
      }
      setMessages((prev) => [...prev, aiMsg])

      // Tự lưu 1 bản nháp vào bộ nhớ Firestore để user có thể sửa lại bất cứ lúc nào
      const note: StorageDraftNote = {
        id: aiMsg.id,
        userId: currentUser.uid,
        filePath: file.fullPath,
        fileName: file.name,
        content: res.text,
        modeUsed: effectiveMode,
        modelUsed: res.modelUsed,
        provider: res.provider,
        updatedAt: Date.now(),
      }
      await saveStorageDraftNote(note)
      setDraftNotes((prev) => [note, ...prev])
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Lỗi phân tích'
      setMessages((prev) => [...prev, { id: `${Date.now()}-err`, role: 'ai', text: `⚠️ ${msg}` }])
    } finally {
      inFlightKeyRef.current = null
      setAnalyzing(false)
    }
  }

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !currentUser?.uid) return
    if (file.size > maxUploadBytes) {
      toast.error(`Tệp (${formatBytes(file.size)}) vượt hạn mức ${storageQuotaGb} GB.`)
      return
    }
    setUploading(true)
    try {
      await uploadUserStorageFile(currentUser.uid, file, setProgress)
      toast.success(`Đã tải lên "${file.name}"`)
      await refreshFiles(currentUser.uid, storageQuotaGb)
    } finally {
      setUploading(false)
      setProgress(0)
    }
  }

  const handleDeleteFile = async (file: StorageFileItem) => {
    if (!currentUser?.uid) return
    await deleteUserStorageFile(file.fullPath)
    if (selectedFile?.fullPath === file.fullPath) {
      setSelectedFile(null)
      setMessages([])
      setDraftNotes([])
    }
    toast.success('Đã xóa tệp')
    await refreshFiles(currentUser.uid, storageQuotaGb)
  }

  const openEditorForMessage = (msg: StorageChatMessage) => {
    if (!currentUser?.uid || !selectedFile) return
    setEditingNote({
      id: msg.id,
      userId: currentUser.uid,
      filePath: selectedFile.fullPath,
      fileName: selectedFile.name,
      content: msg.text,
      modeUsed: msg.modeUsed || mode,
      modelUsed: msg.modelUsed || 'gemini-2.5-flash',
      provider: msg.provider || 'gemini',
      updatedAt: Date.now(),
    })
  }

  const saveEditedDraft = async (updatedContent: string) => {
    if (!editingNote || !currentUser?.uid) return
    const next: StorageDraftNote = { ...editingNote, content: updatedContent, updatedAt: Date.now() }
    await saveStorageDraftNote(next)
    setMessages((prev) => prev.map((m) => (m.id === next.id ? { ...m, text: next.content } : m)))
    setDraftNotes((prev) => [next, ...prev.filter((n) => n.id !== next.id)])
    setEditingNote(null)
    toast.success('Đã lưu bản sửa vào bộ nhớ')
  }

  const saveEditedAsStorageFile = async (updatedContent: string) => {
    if (!editingNote || !currentUser?.uid) return
    await saveEditedDraft(updatedContent)
    const savedName = await exportNoteToStorage(currentUser.uid, editingNote.fileName, updatedContent)
    await refreshFiles(currentUser.uid, storageQuotaGb)
    toast.success(`Đã xuất bản "${savedName}" vào Kho tài liệu`)
  }

  return {
    navigate,
    storageQuotaGb,
    hasPaidPlan,
    files,
    selectedFile,
    viewMode,
    setViewMode,
    mode,
    setMode,
    uploading,
    progress,
    analyzing,
    messages,
    draftNotes,
    editingNote,
    setEditingNote,
    quotaNotice,
    handleUpload,
    handleDeleteFile,
    handleSelectFile,
    runAnalyze,
    openEditorForMessage,
    saveEditedDraft,
    saveEditedAsStorageFile,
  }
}
