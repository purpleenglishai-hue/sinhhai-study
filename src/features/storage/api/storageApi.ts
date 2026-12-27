import { auth, db, storage } from '@/firebase'
import {
  ref,
  uploadBytesResumable,
  uploadBytes,
  getDownloadURL,
  getMetadata,
  listAll,
  deleteObject,
} from 'firebase/storage'
import {
  collection,
  doc,
  setDoc,
  getDocs,
  query,
  where,
  limit,
  serverTimestamp,
} from 'firebase/firestore'
import type { AiModelModeId } from '@/features/billing/data/plans'

export interface StorageFileItem {
  name: string
  url: string
  size: string
  sizeBytes?: number
  mimeType?: string
  fullPath: string
  isImage: boolean
  isAudioOrVideo: boolean
  ext: string
}

export interface StorageDraftNote {
  id: string
  userId: string
  filePath: string
  fileName: string
  content: string
  modeUsed: AiModelModeId
  modelUsed: string
  provider: 'gemini' | 'openrouter'
  updatedAt: number
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.jfif', '.gif'])
const MEDIA_EXTS = new Set(['.mp3', '.wav', '.m4a', '.ogg', '.mp4', '.mov', '.webm'])

export function getFileExt(name: string): string {
  const idx = name.lastIndexOf('.')
  return idx >= 0 ? name.slice(idx).toLowerCase() : ''
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / Math.pow(1024, i)).toFixed(i >= 2 ? 2 : 0)} ${units[i]}`
}

function toAsciiIdempotencyKey(raw: string): string {
  const asciiOnly = raw.replace(/[^\x20-\x7E]/g, '').trim()
  if (asciiOnly.length > 0) return asciiOnly.slice(0, 128)
  return `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
}

function sanitizeStorageFileName(name: string): string {
  return name.replace(/[\\/]/g, '_').trim() || 'file'
}

export async function listUserStorageFiles(
  uid: string,
  quotaGbLabel: number
): Promise<StorageFileItem[]> {
  const listRef = ref(storage, `documents/${uid}/`)
  const res = await listAll(listRef)
  return Promise.all(
    res.items.map(async (itemRef) => {
      const [url, meta] = await Promise.all([
        getDownloadURL(itemRef),
        getMetadata(itemRef).catch(() => null),
      ])
      const originalName = itemRef.name.includes('_')
        ? itemRef.name.substring(itemRef.name.indexOf('_') + 1)
        : itemRef.name
      const ext = getFileExt(originalName)
      const sizeBytes = meta?.size ? Number(meta.size) : undefined
      return {
        name: originalName,
        url,
        size: sizeBytes ? formatBytes(sizeBytes) : `Hạn mức ${quotaGbLabel} GB`,
        sizeBytes,
        mimeType: meta?.contentType || undefined,
        fullPath: itemRef.fullPath,
        isImage: IMAGE_EXTS.has(ext),
        isAudioOrVideo: MEDIA_EXTS.has(ext),
        ext,
      }
    })
  )
}

export function uploadUserStorageFile(
  uid: string,
  file: File,
  onProgress: (pct: number) => void
): Promise<void> {
  const safeName = sanitizeStorageFileName(file.name)
  const storageRef = ref(storage, `documents/${uid}/${Date.now()}_${safeName}`)
  const task = uploadBytesResumable(storageRef, file, {
    contentType: file.type || undefined,
  })
  return new Promise((resolve, reject) => {
    task.on(
      'state_changed',
      (snap) => {
        const total = snap.totalBytes || file.size || 1
        onProgress(Math.round((snap.bytesTransferred / total) * 100))
      },
      (err) => reject(err),
      () => resolve()
    )
  })
}

export async function deleteUserStorageFile(fullPath: string): Promise<void> {
  await deleteObject(ref(storage, fullPath))
}

export async function analyzeStorageFileViaBackend(params: {
  idempotencyKey: string
  mode: AiModelModeId
  prompt: string
  forceRefresh?: boolean
  history?: Array<{ role: 'user' | 'assistant'; content: string }>
  file?: StorageFileItem
}): Promise<{ text: string; provider: 'gemini' | 'openrouter'; modelUsed: string }> {
  const user = auth.currentUser
  if (!user) throw new Error('Vui lòng đăng nhập lại.')
  const idToken = await user.getIdToken()
  const safeKey = toAsciiIdempotencyKey(params.idempotencyKey)

  let res: Response
  try {
    res = await fetch('/api/storage/analyze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        'X-Idempotency-Key': safeKey,
      },
      body: JSON.stringify({
        idempotencyKey: safeKey,
        mode: params.mode,
        prompt: params.prompt,
        forceRefresh: params.forceRefresh,
        history: params.history,
        file: params.file
          ? {
              name: params.file.name,
              fullPath: params.file.fullPath,
              url: params.file.url,
              ext: params.file.ext,
              sizeBytes: params.file.sizeBytes,
              mimeType: params.file.mimeType,
            }
          : undefined,
      }),
    })
  } catch {
    throw new Error('Không thể kết nối máy chủ phân tích, vui lòng thử lại.')
  }

  const rawText = await res.text()
  let data: Record<string, unknown> = {}
  try {
    data = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {}
  } catch {
    throw new Error(
      res.status === 502 || res.status === 504
        ? 'Máy chủ phân tích đang bận, vui lòng thử lại.'
        : 'Dịch vụ phân tích tạm gián đoạn, vui lòng thử lại.'
    )
  }

  if (!res.ok) {
    const serverMsg = String(data?.error || '').trim()
    if (!serverMsg || serverMsg.includes('<') || serverMsg.length > 180) {
      throw new Error('Không thể xử lý tài liệu lúc này, vui lòng thử lại.')
    }
    throw new Error(serverMsg)
  }

  return data as { text: string; provider: 'gemini' | 'openrouter'; modelUsed: string }
}

export async function saveStorageDraftNote(note: StorageDraftNote): Promise<void> {
  await setDoc(
    doc(db, 'users', note.userId, 'storage_notes', note.id),
    { ...note, serverUpdatedAt: serverTimestamp() },
    { merge: true }
  )
}

export async function loadStorageDraftNotes(
  uid: string,
  filePath: string
): Promise<StorageDraftNote[]> {
  const colRef = collection(db, 'users', uid, 'storage_notes')
  const q = query(colRef, where('filePath', '==', filePath), limit(40))
  const snap = await getDocs(q)
  return snap.docs
    .map((d) => d.data() as StorageDraftNote)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    .slice(0, 20)
}

export async function exportNoteToStorage(
  uid: string,
  sourceFileName: string,
  content: string,
  suffix = 'da-sua-AI'
): Promise<string> {
  const baseName = sourceFileName.replace(/\.[^/.]+$/, '')
  const fileName = `${sanitizeStorageFileName(baseName)}-${suffix}.md`
  const storageRef = ref(storage, `documents/${uid}/${Date.now()}_${fileName}`)
  await uploadBytes(storageRef, new Blob([content], { type: 'text/markdown;charset=utf-8' }))
  return fileName
}
