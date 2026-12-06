import { useState, useEffect, useRef } from 'react'
import { Fragment } from 'react/jsx-runtime'
import { format } from 'date-fns'
import {
  ArrowLeft,
  MoreVertical,
  Edit,
  Paperclip,
  Phone,
  ImagePlus,
  Plus,
  Search as SearchIcon,
  Send,
  Video,
  MessagesSquare,
  Trash2,
  UserCheck,
  ShieldAlert,
} from 'lucide-react'
import { cn, getDisplayNameInitials } from '@/lib/utils'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { ConfigDrawer } from '@/components/config-drawer'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { NewChat } from './components/new-chat'
import { type ChatUser, type Convo } from './data/chat-types'
import { db, auth, storage } from '@/firebase'
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  addDoc,
  serverTimestamp,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  getDocs,
} from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'

const MAX_FILE_SIZE = 5 * 1024 * 1024 // 5MB

// Rút gọn nickname/tên hiển thị, tránh lấy nguyên địa chỉ email dài
function resolveShortName(raw?: string, fallback = 'Thành viên'): string {
  if (!raw) return fallback
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  if (trimmed.includes('@')) {
    return trimmed.split('@')[0]
  }
  return trimmed
}

function getChatRoomId(uidA: string, uidB: string): string {
  return [uidA, uidB].sort().join('_')
}

export function Chats() {
  const [search, setSearch] = useState('')
  const [selectedUser, setSelectedUser] = useState<ChatUser | null>(null)
  const [mobileSelectedUser, setMobileSelectedUser] = useState<ChatUser | null>(null)
  const [createConversationDialogOpened, setCreateConversationDialog] = useState(false)
  const [showOptionsMenu, setShowOptionsMenu] = useState(false)

  const [friends, setFriends] = useState<ChatUser[]>([])
  const [unreadMap, setUnreadMap] = useState<Record<string, boolean>>({})
  const [realtimeMessages, setRealtimeMessages] = useState<Convo[]>([])
  const [inputMessage, setInputMessage] = useState('')
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)

  const imageInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [realtimeMessages])

  useEffect(() => {
    const unsubscribeAuth = auth.onAuthStateChanged((user) => {
      setCurrentUser(user)
      if (!user) {
        setFriends([])
        setSelectedUser(null)
        setMobileSelectedUser(null)
      }
    })
    return () => unsubscribeAuth()
  }, [])

  // Chỉ lấy những user đã có kết nối / hội thoại với currentUser (không quét toàn bộ auth/users chưa add)
  useEffect(() => {
    if (!currentUser?.uid) {
      setFriends([])
      return
    }

    const q = query(collection(db, 'conversations'), orderBy('updatedAt', 'desc'))

    const unsubscribe = onSnapshot(q, async (snapshot) => {
      const list: ChatUser[] = []
      const nextUnread: Record<string, boolean> = {}

      for (const docSnap of snapshot.docs) {
        const data = docSnap.data() as any
        const participants: string[] = Array.isArray(data.participants) ? data.participants : []

        // Chỉ giữ phòng có currentUser tham gia hoặc do currentUser tạo
        const isMember =
          participants.includes(currentUser.uid) ||
          data.createdBy === currentUser.uid ||
          docSnap.id.includes(currentUser.uid)

        if (!isMember) continue

        const otherId =
          participants.find((id) => id !== currentUser.uid) ||
          data.targetUserId ||
          docSnap.id.replace(`${currentUser.uid}_`, '').replace(`_${currentUser.uid}`, '')

        if (!otherId || otherId === currentUser.uid) continue

        // Lấy nickname và avatar của người đối diện nếu có document trong users/{otherId}
        let nickname = resolveShortName(data.fullName || data.nickname || data.name, 'Bạn bè')
        let avatarUrl = data.profile || data.photoURL || data.avatar || ''

        try {
          const otherProfileSnap = await getDoc(doc(db, 'users', otherId))
          if (otherProfileSnap.exists()) {
            const uData = otherProfileSnap.data() as any
            nickname = resolveShortName(
              uData.nickname || uData.displayName || uData.fullName || uData.name,
              nickname
            )
            avatarUrl = uData.photoURL || uData.profile || uData.avatar || avatarUrl
          }
        } catch {
          // Giữ thông tin từ conversation nếu bị giới hạn đọc profile
        }

        const lastSenderId = data.lastSenderId || ''
        const lastUpdated = data.updatedAt?.toMillis ? data.updatedAt.toMillis() : 0
        const seenAt = data.seenBy?.[currentUser.uid]?.toMillis
          ? data.seenBy[currentUser.uid].toMillis()
          : 0

        if (lastSenderId && lastSenderId !== currentUser.uid && lastUpdated > seenAt && selectedUser?.id !== otherId) {
          nextUnread[otherId] = true
        }

        list.push({
          id: otherId,
          fullName: nickname,
          username: nickname.toLowerCase().replace(/\s+/g, '_'),
          title: data.lastMessage || 'Đang hoạt động',
          profile: avatarUrl,
          messages: [],
        })
      }

      setFriends(list)
      setUnreadMap(nextUnread)
    })

    return () => unsubscribe()
  }, [currentUser?.uid, selectedUser?.id])

  // Đánh dấu đã đọc tin nhắn khi mở khung chat của người đó
  const handleSelectFriend = async (friend: ChatUser) => {
    setSelectedUser(friend)
    setMobileSelectedUser(friend)
    setShowOptionsMenu(false)

    if (!currentUser?.uid) return
    setUnreadMap((prev) => ({ ...prev, [friend.id]: false }))

    const roomId = getChatRoomId(currentUser.uid, friend.id)
    const convoRef = doc(db, 'conversations', roomId)
    try {
      const snap = await getDoc(convoRef)
      if (snap.exists()) {
        await updateDoc(convoRef, {
          [`seenBy.${currentUser.uid}`]: serverTimestamp(),
        })
      }
    } catch {
      // Bỏ qua nếu chưa có phòng
    }
  }

  // Lắng nghe tin nhắn real-time theo phòng chat chung
  useEffect(() => {
    if (!selectedUser?.id || !currentUser?.uid) {
      setRealtimeMessages([])
      return
    }

    const roomId = getChatRoomId(currentUser.uid, selectedUser.id)
    const q = query(
      collection(db, 'conversations', roomId, 'messages'),
      orderBy('timestamp', 'asc')
    )

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgs: Convo[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data()
        return {
          sender: data.senderId === currentUser.uid ? 'You' : data.sender || selectedUser.fullName,
          message: data.message,
          timestamp: data.timestamp?.toDate ? data.timestamp.toDate() : new Date(),
        }
      })
      setRealtimeMessages(msgs)
    })

    return () => unsubscribe()
  }, [selectedUser?.id, currentUser?.uid])

  // Helper ghi tin nhắn (text / ảnh / tài liệu) vào Firestore
  const pushMessageToRoom = async (messageContent: string, previewText: string) => {
    if (!selectedUser?.id || !currentUser?.uid) return

    const myNickname = resolveShortName(
      currentUser.displayName || currentUser.email,
      'Sinh Trần'
    )
    const roomId = getChatRoomId(currentUser.uid, selectedUser.id)
    const convoRef = doc(db, 'conversations', roomId)
    const docSnap = await getDoc(convoRef)

    if (!docSnap.exists()) {
      await setDoc(convoRef, {
        participants: [currentUser.uid, selectedUser.id],
        createdBy: currentUser.uid,
        targetUserId: selectedUser.id,
        fullName: selectedUser.fullName,
        profile: selectedUser.profile || '',
        lastMessage: previewText,
        lastSenderId: currentUser.uid,
        seenBy: { [currentUser.uid]: serverTimestamp() },
        updatedAt: serverTimestamp(),
      })
    } else {
      await updateDoc(convoRef, {
        lastMessage: previewText,
        lastSenderId: currentUser.uid,
        seenBy: { [currentUser.uid]: serverTimestamp() },
        updatedAt: serverTimestamp(),
      })
    }

    await addDoc(collection(db, 'conversations', roomId, 'messages'), {
      senderId: currentUser.uid,
      sender: myNickname,
      message: messageContent,
      timestamp: serverTimestamp(),
    })
  }

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inputMessage.trim() || !selectedUser?.id || !currentUser?.uid) return

    const text = inputMessage.trim()
    setInputMessage('')

    try {
      await pushMessageToRoom(text, text)
    } catch (error) {
      console.error('Lỗi gửi tin nhắn:', error)
    }
  }

  const handleFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'image' | 'doc'
  ) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !selectedUser?.id || !currentUser?.uid) return

    if (file.size > MAX_FILE_SIZE) {
      alert(
        'File vượt quá dung lượng giới hạn 5MB. Vui lòng nâng cấp thêm không gian lưu trữ để gửi tệp lớn hơn.'
      )
      return
    }

    try {
      const folder = kind === 'image' ? 'chat_images' : 'chat_docs'
      const storageRef = ref(storage, `${folder}/${currentUser.uid}/${Date.now()}_${file.name}`)
      await uploadBytes(storageRef, file)
      const downloadURL = await getDownloadURL(storageRef)

      if (kind === 'image') {
        await pushMessageToRoom(`[Hình ảnh]: ${downloadURL}`, 'Đã gửi một hình ảnh')
      } else {
        await pushMessageToRoom(
          `[Tài liệu]: ${file.name} - ${downloadURL}`,
          `Tài liệu: ${file.name}`
        )
      }
    } catch (error) {
      console.error('Lỗi tải file lên Storage:', error)
      alert('Không thể tải file lên Storage. Vui lòng kiểm tra quyền truy cập Storage.')
    }
  }

  // Xóa lịch sử tin nhắn thật trong phòng chat
  const handleClearChatHistory = async () => {
    if (!selectedUser?.id || !currentUser?.uid) return
    if (!confirm(`Xóa toàn bộ tin nhắn với ${selectedUser.fullName}?`)) return

    try {
      const roomId = getChatRoomId(currentUser.uid, selectedUser.id)
      const msgsSnap = await getDocs(collection(db, 'conversations', roomId, 'messages'))
      await Promise.all(msgsSnap.docs.map((d) => deleteDoc(d.ref)))
      await updateDoc(doc(db, 'conversations', roomId), {
        lastMessage: 'Đã xóa lịch sử trò chuyện',
        updatedAt: serverTimestamp(),
      })
      setRealtimeMessages([])
    } catch (error) {
      console.error('Lỗi xóa lịch sử chat:', error)
    } finally {
      setShowOptionsMenu(false)
    }
  }

  // Gọi thoại hoặc gọi video thực tế qua phòng gọi trực tuyến
  const handleStartCall = (mode: 'audio' | 'video') => {
    if (!selectedUser?.id || !currentUser?.uid) return
    const roomId = getChatRoomId(currentUser.uid, selectedUser.id)
    const callUrl =
      mode === 'video'
        ? `https://meet.jit.si/SinhHAI_Video_${roomId}`
        : `https://meet.jit.si/SinhHAI_Call_${roomId}#config.startWithVideoMuted=true`
    window.open(callUrl, '_blank', 'noopener,noreferrer')
  }

  const filteredFriends = friends.filter(({ fullName }) =>
    fullName?.toLowerCase().includes(search.trim().toLowerCase())
  )

  const groupedMessages = realtimeMessages.reduce((acc: Record<string, Convo[]>, obj) => {
    try {
      const key = format(new Date(obj.timestamp), 'd MMM, yyyy')
      if (!acc[key]) acc[key] = []
      acc[key].push(obj)
    } catch {
      // Bỏ qua lỗi định dạng thời gian
    }
    return acc
  }, {})

  return (
    <>
      <Header>
        <Search className='me-auto' />
        <ThemeSwitch />
        <ConfigDrawer />
        <ProfileDropdown />
      </Header>

      <Main fixed>
        <section className='flex h-full gap-6'>
          {/* Danh sách bạn bè / hội thoại đã kết nối */}
          <div className='flex w-full flex-col gap-2 sm:w-56 lg:w-72 2xl:w-80'>
            <div className='sticky top-0 z-10 -mx-4 bg-background px-4 pb-3 shadow-md sm:static sm:z-auto sm:mx-0 sm:p-0 sm:shadow-none'>
              <div className='flex items-center justify-between py-2'>
                <div className='flex items-center gap-2'>
                  <h1 className='text-2xl font-bold'>Inbox</h1>
                  <MessagesSquare size={20} />
                </div>

                <Button
                  size='icon'
                  variant='ghost'
                  onClick={() => setCreateConversationDialog(true)}
                  className='rounded-lg'
                  title='Tạo cuộc trò chuyện mới'
                >
                  <Edit size={24} className='stroke-muted-foreground' />
                </Button>
              </div>

              <label
                className={cn(
                  'focus-within:ring-1 focus-within:ring-ring focus-within:outline-hidden',
                  'flex h-10 w-full items-center space-x-0 rounded-md border border-border ps-2'
                )}
              >
                <SearchIcon size={15} className='me-2 stroke-slate-500' />
                <span className='sr-only'>Search</span>
                <input
                  type='text'
                  className='w-full flex-1 bg-inherit text-sm focus-visible:outline-hidden'
                  placeholder='Tìm bạn bè...'
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>

            <ScrollArea className='-mx-3 h-full overflow-scroll p-3'>
              {filteredFriends.length > 0 ? (
                filteredFriends.map((friend) => {
                  const hasUnread = Boolean(unreadMap[friend.id])

                  return (
                    <Fragment key={friend.id}>
                      <button
                        type='button'
                        className={cn(
                          'group hover:bg-accent hover:text-accent-foreground relative',
                          'flex w-full rounded-md px-2 py-2 text-start text-sm',
                          selectedUser?.id === friend.id && 'sm:bg-muted'
                        )}
                        onClick={() => handleSelectFriend(friend)}
                      >
                        <div className='relative flex w-full items-center gap-2.5'>
                          <div className='relative shrink-0'>
                            <Avatar className='border border-purple-200'>
                              <AvatarImage src={friend.profile} alt={friend.fullName} />
                              <AvatarFallback className='bg-purple-100 text-xs font-semibold text-purple-700'>
                                {getDisplayNameInitials(friend.fullName) || 'SH'}
                              </AvatarFallback>
                            </Avatar>
                            {hasUnread && (
                              <span
                                aria-label='Tin nhắn mới'
                                className='absolute -top-0.5 -right-0.5 size-3 rounded-full bg-red-500 ring-2 ring-background'
                              />
                            )}
                          </div>

                          <div className='flex-1 overflow-hidden'>
                            <span
                              className={cn(
                                'block truncate text-sm',
                                hasUnread ? 'font-bold text-foreground' : 'font-medium'
                              )}
                            >
                              {friend.fullName}
                            </span>
                            <span className='line-clamp-1 text-ellipsis text-xs text-muted-foreground group-hover:text-accent-foreground/90'>
                              {friend.title || 'Đang hoạt động'}
                            </span>
                          </div>
                        </div>
                      </button>
                      <Separator className='my-1' />
                    </Fragment>
                  )
                })
              ) : (
                <p className='py-6 text-center text-xs text-muted-foreground'>
                  Chưa có bạn bè nào trong danh sách. Bấm biểu tượng viết để thêm hội thoại.
                </p>
              )}
            </ScrollArea>
          </div>

          {/* Khung trò chuyện chính */}
          {selectedUser ? (
            <div
              className={cn(
                'absolute inset-0 start-full z-50 hidden w-full flex-1 flex-col border bg-background shadow-xs sm:static sm:z-auto sm:flex sm:rounded-md',
                mobileSelectedUser && 'inset-s-0 flex'
              )}
            >
              {/* Header hội thoại */}
              <div className='relative mb-1 flex flex-none justify-between bg-card p-4 shadow-lg sm:rounded-t-md'>
                <div className='flex items-center gap-3'>
                  <Button
                    size='icon'
                    variant='ghost'
                    className='-ms-2 h-full sm:hidden'
                    onClick={() => setMobileSelectedUser(null)}
                  >
                    <ArrowLeft className='rtl:rotate-180' />
                  </Button>
                  <div className='flex items-center gap-2 lg:gap-4'>
                    <Avatar className='size-9 border border-purple-200 lg:size-11'>
                      <AvatarImage src={selectedUser.profile} alt={selectedUser.fullName} />
                      <AvatarFallback className='bg-purple-100 font-bold text-purple-700'>
                        {getDisplayNameInitials(selectedUser.fullName) || 'SH'}
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <span className='block text-sm font-medium lg:text-base'>
                        {selectedUser.fullName}
                      </span>
                      <span className='line-clamp-1 block max-w-32 text-xs text-nowrap text-ellipsis text-muted-foreground lg:max-w-none lg:text-sm'>
                        {selectedUser.title || 'Online'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Gọi Video, Gọi Thoại & Cài đặt */}
                <div className='relative -me-1 flex items-center gap-1 lg:gap-2'>
                  <Button
                    size='icon'
                    variant='ghost'
                    className='hidden size-8 rounded-full sm:inline-flex lg:size-10'
                    onClick={() => handleStartCall('video')}
                    title='Gọi Video call'
                  >
                    <Video size={22} className='stroke-muted-foreground' />
                  </Button>

                  <Button
                    size='icon'
                    variant='ghost'
                    className='hidden size-8 rounded-full sm:inline-flex lg:size-10'
                    onClick={() => handleStartCall('audio')}
                    title='Gọi thoại'
                  >
                    <Phone size={22} className='stroke-muted-foreground' />
                  </Button>

                  <Button
                    size='icon'
                    variant='ghost'
                    className='h-10 rounded-md sm:h-8 sm:w-4 lg:h-10 lg:w-6'
                    onClick={() => setShowOptionsMenu((prev) => !prev)}
                    title='Cài đặt hội thoại'
                  >
                    <MoreVertical className='stroke-muted-foreground sm:size-5' />
                  </Button>

                  {showOptionsMenu && (
                    <div className='absolute top-12 right-0 z-50 w-52 rounded-md border bg-popover p-1 text-popover-foreground shadow-md'>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent'
                        onClick={() => {
                          alert(`Nickname: ${selectedUser.fullName}`)
                          setShowOptionsMenu(false)
                        }}
                      >
                        <UserCheck size={16} /> Thông tin bạn bè
                      </button>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-destructive hover:bg-accent'
                        onClick={handleClearChatHistory}
                      >
                        <Trash2 size={16} /> Xóa lịch sử chat
                      </button>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-amber-600 hover:bg-accent'
                        onClick={() => {
                          alert(`Đã chặn ${selectedUser.fullName}`)
                          setShowOptionsMenu(false)
                        }}
                      >
                        <ShieldAlert size={16} /> Chặn người dùng
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Nội dung tin nhắn trôi xuống dưới */}
              <div className='flex flex-1 flex-col gap-2 rounded-md px-4 pt-0 pb-4'>
                <div className='flex size-full flex-1'>
                  <div className='chat-text-container relative -me-4 flex flex-1 flex-col overflow-y-hidden'>
                    <div className='chat-flex flex h-40 w-full grow flex-col justify-start gap-4 overflow-y-auto py-2 pe-4 pb-4'>
                      {Object.keys(groupedMessages).map((dateKey) => (
                        <Fragment key={dateKey}>
                          <div className='my-2 text-center text-xs text-muted-foreground'>
                            {dateKey}
                          </div>
                          {groupedMessages[dateKey].map((msg, index) => {
                            const isMine = msg.sender === 'You'
                            return (
                              <div
                                key={`${msg.sender}-${index}`}
                                className={cn(
                                  'chat-box max-w-72 px-3 py-2 wrap-break-word shadow-md',
                                  isMine
                                    ? 'self-end rounded-[16px_16px_0_16px] bg-[#6d28d9] text-white'
                                    : 'self-start rounded-[16px_16px_16px_0] bg-blue-100 text-slate-900 dark:bg-sky-900 dark:text-sky-100'
                                )}
                              >
                                {msg.message.startsWith('[Hình ảnh]:') ? (
                                  <a
                                    href={msg.message.replace('[Hình ảnh]: ', '')}
                                    target='_blank'
                                    rel='noreferrer'
                                  >
                                    <img
                                      src={msg.message.replace('[Hình ảnh]: ', '')}
                                      alt='Hình ảnh đính kèm'
                                      className='mt-1 max-h-44 rounded-md object-cover'
                                    />
                                  </a>
                                ) : msg.message.startsWith('[Tài liệu]:') ? (
                                  <a
                                    href={msg.message.split(' - ')[1]}
                                    target='_blank'
                                    rel='noreferrer'
                                    className='block text-xs font-semibold underline'
                                  >
                                    {msg.message.split(' - ')[0]}
                                  </a>
                                ) : (
                                  <span>{msg.message}</span>
                                )}
                                <span
                                  className={cn(
                                    'mt-1 block text-xs font-light italic',
                                    isMine
                                      ? 'text-end text-white/80'
                                      : 'text-slate-500 dark:text-sky-300'
                                  )}
                                >
                                  {msg.timestamp ? format(new Date(msg.timestamp), 'h:mm a') : ''}
                                </span>
                              </div>
                            )
                          })}
                        </Fragment>
                      ))}
                      <div ref={messagesEndRef} />
                    </div>
                  </div>
                </div>

                {/* Ô nhập tin nhắn & đính kèm */}
                <form onSubmit={handleSendMessage} className='flex w-full flex-none gap-2'>
                  <input
                    type='file'
                    ref={imageInputRef}
                    className='hidden'
                    accept='image/*'
                    onChange={(e) => handleFileUpload(e, 'image')}
                  />
                  <input
                    type='file'
                    ref={docInputRef}
                    className='hidden'
                    accept='.pdf,.doc,.docx,.txt,.zip'
                    onChange={(e) => handleFileUpload(e, 'doc')}
                  />

                  <div className='flex flex-1 items-center gap-2 rounded-md border border-input bg-card px-2 py-1 focus-within:ring-1 focus-within:ring-ring focus-within:outline-hidden lg:gap-4'>
                    <div className='space-x-1'>
                      <Button
                        size='icon'
                        type='button'
                        variant='ghost'
                        className='h-8 rounded-md'
                        onClick={() => imageInputRef.current?.click()}
                        title='Đính kèm ảnh'
                      >
                        <Plus size={20} className='stroke-muted-foreground' />
                      </Button>

                      <Button
                        size='icon'
                        type='button'
                        variant='ghost'
                        className='hidden h-8 rounded-md lg:inline-flex'
                        onClick={() => imageInputRef.current?.click()}
                        title='Gửi ảnh'
                      >
                        <ImagePlus size={20} className='stroke-muted-foreground' />
                      </Button>

                      <Button
                        size='icon'
                        type='button'
                        variant='ghost'
                        className='hidden h-8 rounded-md lg:inline-flex'
                        onClick={() => docInputRef.current?.click()}
                        title='Gửi tài liệu'
                      >
                        <Paperclip size={20} className='stroke-muted-foreground' />
                      </Button>
                    </div>

                    <label className='flex-1'>
                      <span className='sr-only'>Chat Text Box</span>
                      <input
                        type='text'
                        placeholder='Type your messages...'
                        value={inputMessage}
                        onChange={(e) => setInputMessage(e.target.value)}
                        className='h-8 w-full bg-inherit focus-visible:outline-hidden'
                      />
                    </label>

                    <Button
                      type='submit'
                      variant='ghost'
                      size='icon'
                      className='hidden text-[#6d28d9] sm:inline-flex'
                    >
                      <Send size={20} />
                    </Button>
                  </div>

                  <Button type='submit' className='h-full bg-[#6d28d9] text-white sm:hidden'>
                    <Send size={18} /> Send
                  </Button>
                </form>
              </div>
            </div>
          ) : (
            <div
              className={cn(
                'absolute inset-0 start-full z-50 hidden w-full flex-1 flex-col justify-center rounded-md border bg-card shadow-xs sm:static sm:z-auto sm:flex'
              )}
            >
              <div className='flex flex-col items-center space-y-6'>
                <div className='flex size-16 items-center justify-center rounded-full border-2 border-purple-300 bg-purple-50 text-[#6d28d9]'>
                  <MessagesSquare className='size-8' />
                </div>
                <div className='space-y-2 text-center'>
                  <h1 className='text-xl font-semibold'>Your messages</h1>
                  <p className='text-sm text-muted-foreground'>
                    Chọn một người bạn hoặc bắt đầu cuộc trò chuyện mới.
                  </p>
                </div>
                <Button
                  className='bg-[#6d28d9] text-white hover:bg-purple-800'
                  onClick={() => setCreateConversationDialog(true)}
                >
                  Send message
                </Button>
              </div>
            </div>
          )}
        </section>

        <NewChat
          users={friends}
          open={createConversationDialogOpened}
          onOpenChange={setCreateConversationDialog}
          onSelectNewChat={(chatData) => handleSelectFriend(chatData)}
        />
      </Main>
    </>
  )
}
