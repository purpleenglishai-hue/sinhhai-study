import { useState, useEffect } from 'react'
import { Check, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { getDisplayNameInitials } from '@/lib/utils'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { db, auth } from '@/firebase'
import {
  collection,
  getDocs,
  serverTimestamp,
  doc,
  getDoc,
  setDoc,
  arrayUnion,
} from 'firebase/firestore'

type NewChatProps = {
  users?: any[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelectNewChat?: (chatData: any) => void
}

const getRealUserName = (u: any) => {
  const raw = u?.nickname || u?.displayName || u?.fullName || u?.name
  if (raw && typeof raw === 'string' && raw.trim()) return raw.trim()
  if (u?.email && typeof u.email === 'string') return u.email.split('@')[0]
  return 'Thành viên'
}

const getRealUserAvatar = (u: any) => {
  return u?.photoURL || u?.profile || u?.avatar || u?.logo || ''
}

export function NewChat({ open, onOpenChange, onSelectNewChat }: NewChatProps) {
  const [allUsers, setAllUsers] = useState<any[]>([])
  const [selectedUser, setSelectedUser] = useState<any | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const currentUser = auth.currentUser

  useEffect(() => {
    if (!open) {
      setSelectedUser(null)
      setSearchQuery('')
      return
    }
    if (!currentUser?.uid) return

    const syncAndFetchUsers = async () => {
      try {
        const myName = getRealUserName(currentUser)
        const myAvatar = getRealUserAvatar(currentUser)

        const userRef = doc(db, 'users', currentUser.uid)
        const userSnap = await getDoc(userRef)

        if (!userSnap.exists()) {
          await setDoc(
            userRef,
            {
              uid: currentUser.uid,
              email: currentUser.email || '',
              displayName: myName,
              fullName: myName,
              photoURL: myAvatar,
              profile: myAvatar,
              createdAt: serverTimestamp(),
            },
            { merge: true }
          )
        } else {
          const existing = userSnap.data() as any
          const patch: Record<string, any> = {}
          if (!existing.photoURL && !existing.profile && myAvatar) {
            patch.photoURL = myAvatar
            patch.profile = myAvatar
          }
          if (!existing.fullName && !existing.displayName && myName) {
            patch.fullName = myName
            patch.displayName = myName
          }
          if (Object.keys(patch).length > 0) {
            await setDoc(userRef, patch, { merge: true })
          }
        }

        const querySnapshot = await getDocs(collection(db, 'users'))
        const seenUids = new Set<string>()
        const list: any[] = []

        querySnapshot.docs.forEach((docSnap) => {
          const rawData = docSnap.data() as any
          const uid = String(rawData.uid || docSnap.id || '').trim()
          if (!uid || uid === currentUser.uid || seenUids.has(uid)) return

          // Bỏ qua các bản ghi trống tên lẫn email/username
          const hasIdentity = Boolean(
            rawData.nickname || rawData.displayName || rawData.fullName || rawData.name || rawData.email
          )
          if (!hasIdentity) return

          seenUids.add(uid)
          const realName = getRealUserName(rawData)
          const realAvatar = getRealUserAvatar(rawData)

          list.push({
            ...rawData,
            id: uid,
            uid,
            fullName: realName,
            username: rawData.username || realName,
            profile: realAvatar,
          })
        })

        setAllUsers(list)
      } catch (error) {
        console.error('Lỗi tải danh sách người dùng:', error)
      }
    }

    syncAndFetchUsers()
  }, [open, currentUser])

  const filteredUsers = allUsers.filter((user) => {
    const qLower = searchQuery.trim().toLowerCase()
    if (!qLower) return true
    return (
      user.fullName?.toLowerCase().includes(qLower) ||
      user.username?.toLowerCase().includes(qLower) ||
      user.email?.toLowerCase().includes(qLower)
    )
  })

  const handleOpenChange = (newOpen: boolean) => {
    onOpenChange(newOpen)
    if (!newOpen) {
      setSelectedUser(null)
      setSearchQuery('')
    }
  }

  const handleStartChat = async () => {
    if (!selectedUser || !currentUser?.uid || submitting) return

    setSubmitting(true)
    try {
      const targetUid: string = String(selectedUser.uid || selectedUser.id)
      const targetName = getRealUserName(selectedUser)
      const targetAvatar = getRealUserAvatar(selectedUser)
      const myName = getRealUserName(currentUser)
      const myAvatar = getRealUserAvatar(currentUser)

      // 1. Lưu targetUid vào danh sách bạn bè/đã thêm của người dùng hiện tại
      await setDoc(
        doc(db, 'users', currentUser.uid),
        {
          friends: arrayUnion(targetUid),
          addedUsers: arrayUnion(targetUid),
        },
        { merge: true }
      )

      // 2. Dùng ID phòng cố định theo cặp UID để hai chiều nhắn tin/gọi khớp nhau trên mọi thiết bị
      const chatId = [currentUser.uid, targetUid].sort().join('_')
      const convoRef = doc(db, 'conversations', chatId)
      const convoSnap = await getDoc(convoRef)

      if (!convoSnap.exists()) {
        await setDoc(
          convoRef,
          {
            participants: [currentUser.uid, targetUid],
            participantProfiles: {
              [currentUser.uid]: { name: myName, avatar: myAvatar },
              [targetUid]: { name: targetName, avatar: targetAvatar },
            },
            otherName: targetName,
            otherAvatar: targetAvatar,
            fullName: targetName,
            profile: targetAvatar,
            title: 'Trực tuyến',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        )
      } else {
        await setDoc(
          convoRef,
          {
            participants: [currentUser.uid, targetUid],
            [`participantProfiles.${currentUser.uid}`]: { name: myName, avatar: myAvatar },
            [`participantProfiles.${targetUid}`]: { name: targetName, avatar: targetAvatar },
          },
          { merge: true }
        )
      }

      onOpenChange(false)
      if (onSelectNewChat) {
        onSelectNewChat({
          id: targetUid,
          uid: targetUid,
          fullName: targetName,
          username: selectedUser.username || targetName,
          profile: targetAvatar,
          title: 'Trực tuyến',
          messages: [],
        })
      }

      setSelectedUser(null)
      setSearchQuery('')
    } catch (error) {
      console.error('Lỗi thêm người dùng và mở phòng chat:', error)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className='sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>New message</DialogTitle>
        </DialogHeader>
        <div className='flex flex-col gap-4'>
          <div className='flex flex-wrap items-center gap-2'>
            <span className='text-sm text-muted-foreground'>To:</span>
            {selectedUser && (
              <Badge variant={'default' as any} className='flex items-center gap-1'>
                {getRealUserName(selectedUser)}
                <button
                  type='button'
                  onClick={() => setSelectedUser(null)}
                  aria-label='Bỏ chọn người dùng'
                >
                  <X className='h-3 w-3 text-muted-foreground hover:text-foreground' />
                </button>
              </Badge>
            )}
          </div>

          <div className='flex flex-col gap-2'>
            <div className='relative flex items-center'>
              <Input
                placeholder='Search people by name...'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className='pe-8 text-foreground'
              />
              {searchQuery && (
                <button
                  type='button'
                  onClick={() => setSearchQuery('')}
                  className='absolute right-2 rounded p-1 text-muted-foreground hover:text-foreground'
                  title='Xóa từ khóa tìm kiếm'
                  aria-label='Xóa từ khóa tìm kiếm'
                >
                  <X className='h-4 w-4' />
                </button>
              )}
            </div>

            <div className='max-h-60 overflow-y-auto space-y-1 rounded-lg border p-2'>
              {filteredUsers.length > 0 ? (
                filteredUsers.map((user) => {
                  const displayName = getRealUserName(user)
                  const avatarSrc = getRealUserAvatar(user)

                  return (
                    <div
                      key={user.id}
                      onClick={() => setSelectedUser(user)}
                      className={`flex items-center justify-between gap-2 p-2 rounded-md cursor-pointer transition-colors ${
                        selectedUser?.id === user.id
                          ? 'bg-accent text-accent-foreground'
                          : 'hover:bg-muted'
                      }`}
                    >
                      <div className='flex items-center gap-2.5 min-w-0'>
                        <Avatar className='h-8 w-8 shrink-0'>
                          <AvatarImage src={avatarSrc} alt={displayName} />
                          <AvatarFallback>{getDisplayNameInitials(displayName)}</AvatarFallback>
                        </Avatar>
                        <span className='truncate text-sm font-medium'>{displayName}</span>
                      </div>

                      {selectedUser?.id === user.id && <Check className='h-4 w-4 shrink-0' />}
                    </div>
                  )
                })
              ) : (
                <p className='py-4 text-center text-sm text-muted-foreground'>No people found.</p>
              )}
            </div>
          </div>

          <Button
            variant={'default'}
            onClick={handleStartChat}
            disabled={!selectedUser || submitting}
          >
            {submitting ? 'Adding...' : 'Chat'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
