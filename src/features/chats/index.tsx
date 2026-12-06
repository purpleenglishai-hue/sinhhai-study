import { useState, useEffect, useRef, Fragment } from 'react'
import { format } from 'date-fns'
import {
  ArrowLeft,
  MoreVertical,
  Edit,
  Paperclip,
  Phone,
  PhoneOff,
  ImagePlus,
  Plus,
  Search as SearchIcon,
  Send,
  Video,
  VideoOff,
  Mic,
  MicOff,
  MessagesSquare,
  Trash2,
  UserCheck,
  ShieldAlert,
  UserMinus,
  X,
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
  where,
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
  arrayRemove,
} from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'

interface ExtendedChatUser extends ChatUser {
  lastMessageText?: string
  lastSenderId?: string
  lastMessageAt?: Date
  hasUnread?: boolean
}

type CallMode = 'audio' | 'video' | null

const STORAGE_SOFT_LIMIT_BYTES = 100 * 1024 * 1024 // 100MB thông báo nâng cấp, vẫn cho dùng tiếp

export function Chats() {
  const [search, setSearch] = useState('')
  const [selectedUser, setSelectedUser] = useState<ExtendedChatUser | null>(null)
  const [mobileSelectedUser, setMobileSelectedUser] = useState<ExtendedChatUser | null>(null)
  const [createConversationDialogOpened, setCreateConversationDialog] = useState(false)
  const [showOptionsMenu, setShowOptionsMenu] = useState(false)

  const [conversations, setConversations] = useState<ExtendedChatUser[]>([])
  const [realtimeMessages, setRealtimeMessages] = useState<Convo[]>([])
  const [inputMessage, setInputMessage] = useState('')
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [uploading, setUploading] = useState(false)
  const [usedStorageBytes, setUsedStorageBytes] = useState<number>(0)

  // Trạng thái gọi thoại / gọi video (chỉ bật khi người dùng bấm nút gọi)
  const [callMode, setCallMode] = useState<CallMode>(null)
  const [callStatus, setCallStatus] = useState<string>('')
  const [callSeconds, setCallSeconds] = useState<number>(0)
  const [micEnabled, setMicEnabled] = useState<boolean>(true)
  const [camEnabled, setCamEnabled] = useState<boolean>(true)

  const imageInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null)
  const callDocIdRef = useRef<string | null>(null)

  const getRoomId = (uidA: string, uidB: string) => [uidA, uidB].sort().join('_')

  const getDisplayName = (data: any) => {
    const raw = data?.nickname || data?.displayName || data?.fullName || data?.name
    if (raw && typeof raw === 'string' && raw.trim()) return raw.trim()
    if (data?.email && typeof data.email === 'string') return data.email.split('@')[0]
    return 'Người dùng'
  }

  const getRealAvatar = (data: any) => {
    return data?.photoURL || data?.profile || data?.avatar || data?.logo || ''
  }

  const stopMediaTracks = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        track.stop()
      })
      localStreamRef.current = null
    }
    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null
    }
    if (remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = null
    }
  }

  // Lắng nghe auth thực tế
  useEffect(() => {
    const unsub = auth.onAuthStateChanged((user) => {
      setCurrentUser(user)
      if (!user) {
        setConversations([])
        setSelectedUser(null)
        setMobileSelectedUser(null)
        stopMediaTracks()
      }
    })
    return () => {
      unsub()
      stopMediaTracks()
    }
  }, [])

  // Tự động cuộn xuống tin nhắn mới nhất
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [realtimeMessages])

  // Đồng hồ đếm giờ khi đang gọi
  useEffect(() => {
    if (!callMode) {
      setCallSeconds(0)
      return
    }
    const timer = setInterval(() => {
      setCallSeconds((prev) => prev + 1)
    }, 1000)
    return () => clearInterval(timer)
  }, [callMode])

  const formatDuration = (sec: number) => {
    const mins = Math.floor(sec / 60)
    const rem = sec % 60
    return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
  }

  // Chỉ lấy các tài khoản đã được thêm (friends / addedUsers) và khử trùng tuyệt đối theo UID
  useEffect(() => {
    if (!currentUser?.uid) return

    const myUserRef = doc(db, 'users', currentUser.uid)

    const unsubMyUser = onSnapshot(myUserRef, async (mySnap) => {
      const myData = mySnap.exists() ? (mySnap.data() as any) : {}
      setUsedStorageBytes(Number(myData.usedStorageBytes || 0))

      const rawAdded: string[] = Array.isArray(myData.friends)
        ? myData.friends
        : Array.isArray(myData.addedUsers)
          ? myData.addedUsers
          : []

      // Lọc bỏ trùng lặp và loại bỏ chính mình
      const addedIds = Array.from(
        new Set(rawAdded.filter((id) => typeof id === 'string' && id.trim() && id !== currentUser.uid))
      )

      if (addedIds.length === 0) {
        setConversations([])
        return
      }

      const profileMap: Record<string, { name: string; avatar: string; username: string }> = {}
      await Promise.all(
        addedIds.map(async (uid) => {
          try {
            const uSnap = await getDoc(doc(db, 'users', uid))
            if (uSnap.exists()) {
              const uData = uSnap.data() as any
              const name = getDisplayName(uData)
              profileMap[uid] = {
                name,
                avatar: getRealAvatar(uData),
                username: uData.username || name,
              }
            } else {
              profileMap[uid] = {
                name: 'Thành viên',
                avatar: '',
                username: uid,
              }
            }
          } catch {
            profileMap[uid] = {
              name: 'Thành viên',
              avatar: '',
              username: uid,
            }
          }
        })
      )

      const convQuery = query(
        collection(db, 'conversations'),
        where('participants', 'array-contains', currentUser.uid)
      )
      const convSnap = await getDocs(convQuery)

      const metaByOtherUid: Record<
        string,
        {
          lastMessageText?: string
          lastSenderId?: string
          lastMessageAt?: Date
          hasUnread?: boolean
          fallbackName?: string
          fallbackAvatar?: string
        }
      > = {}

      convSnap.forEach((cDoc) => {
        const cData = cDoc.data() as any
        const participants: string[] = Array.isArray(cData.participants) ? cData.participants : []
        const otherUid = participants.find((id) => id !== currentUser.uid)
        if (!otherUid || !addedIds.includes(otherUid)) return

        const lastMsgAt: Date | undefined = cData.updatedAt?.toDate ? cData.updatedAt.toDate() : undefined
        const lastReadByMe: Date | undefined = cData.lastRead?.[currentUser.uid]?.toDate
          ? cData.lastRead[currentUser.uid].toDate()
          : undefined

        const isViewing = selectedUser?.id === otherUid
        const hasUnread =
          !isViewing &&
          Boolean(cData.lastSenderId && cData.lastSenderId !== currentUser.uid) &&
          (!lastReadByMe || (lastMsgAt && lastMsgAt > lastReadByMe))

        metaByOtherUid[otherUid] = {
          lastMessageText: cData.lastMessage || '',
          lastSenderId: cData.lastSenderId || '',
          lastMessageAt: lastMsgAt,
          hasUnread,
          fallbackName: cData.otherName || cData.fullName,
          fallbackAvatar: cData.otherAvatar || cData.profile,
        }
      })

      const uniqueList: ExtendedChatUser[] = addedIds.map((uid) => {
        const prof = profileMap[uid]
        const meta = metaByOtherUid[uid]
        const finalName = prof?.name || meta?.fallbackName || 'Thành viên'
        const finalAvatar = prof?.avatar || meta?.fallbackAvatar || ''

        return {
          id: uid,
          fullName: finalName,
          username: prof?.username || finalName,
          title: 'Trực tuyến',
          profile: finalAvatar,
          messages: [],
          lastMessageText: meta?.lastMessageText || '',
          lastSenderId: meta?.lastSenderId || '',
          lastMessageAt: meta?.lastMessageAt,
          hasUnread: Boolean(meta?.hasUnread),
        }
      })

      uniqueList.sort((a, b) => {
        const tA = a.lastMessageAt ? a.lastMessageAt.getTime() : 0
        const tB = b.lastMessageAt ? b.lastMessageAt.getTime() : 0
        return tB - tA
      })

      setConversations(uniqueList)
    })

    return () => unsubMyUser()
  }, [currentUser?.uid, selectedUser?.id])

  const markAsRead = async (targetUid: string) => {
    if (!currentUser?.uid || !targetUid) return
    const chatId = getRoomId(currentUser.uid, targetUid)
    try {
      await setDoc(
        doc(db, 'conversations', chatId),
        {
          lastRead: {
            [currentUser.uid]: serverTimestamp(),
          },
        },
        { merge: true }
      )
    } catch {
      // Bỏ qua nếu chưa có doc
    }
  }

  // Lắng nghe tin nhắn real-time theo phòng chat chung
  useEffect(() => {
    if (!selectedUser?.id || !currentUser?.uid) {
      setRealtimeMessages([])
      return
    }

    const chatId = getRoomId(currentUser.uid, selectedUser.id)
    markAsRead(selectedUser.id)

    const q = query(
      collection(db, 'conversations', chatId, 'messages'),
      orderBy('timestamp', 'asc')
    )

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const msgs = snapshot.docs.map((docSnap) => {
        const data = docSnap.data()
        return {
          sender: data.senderId === currentUser.uid ? 'You' : (data.sender || selectedUser.fullName),
          message: data.message,
          timestamp: data.timestamp?.toDate ? data.timestamp.toDate() : new Date(),
        } as Convo
      })
      setRealtimeMessages(msgs)
    })

    return () => unsubscribe()
  }, [selectedUser?.id, currentUser?.uid])

  const persistMessage = async (messageText: string) => {
    if (!selectedUser?.id || !currentUser?.uid) return
    const myName = getDisplayName(currentUser)
    const chatId = getRoomId(currentUser.uid, selectedUser.id)
    const convoRef = doc(db, 'conversations', chatId)

    const docSnap = await getDoc(convoRef)
    if (!docSnap.exists()) {
      await setDoc(convoRef, {
        participants: [currentUser.uid, selectedUser.id],
        otherName: selectedUser.fullName,
        otherAvatar: selectedUser.profile || '',
        createdAt: serverTimestamp(),
      })
    }

    await addDoc(collection(db, 'conversations', chatId, 'messages'), {
      senderId: currentUser.uid,
      sender: myName,
      message: messageText,
      timestamp: serverTimestamp(),
    })

    await updateDoc(convoRef, {
      lastMessage: messageText,
      lastSenderId: currentUser.uid,
      updatedAt: serverTimestamp(),
      [`lastRead.${currentUser.uid}`]: serverTimestamp(),
    })
  }

  // Kiểm tra hạn mức 100MB: thông báo nâng cấp nhưng vẫn cho phép tải lên
  const handleStorageQuotaCheckAndRecord = async (fileBytes: number) => {
    if (!currentUser?.uid) return
    const nextTotal = usedStorageBytes + fileBytes
    if (nextTotal > STORAGE_SOFT_LIMIT_BYTES) {
      alert(
        'Bạn đã vượt hạn mức lưu trữ 100MB miễn phí. Vui lòng nâng cấp/đăng ký gói dung lượng mở rộng để lưu trữ lâu dài. Hệ thống vẫn cho phép bạn tải tệp này lên ngay bây giờ.'
      )
    }
    try {
      await setDoc(
        doc(db, 'users', currentUser.uid),
        { usedStorageBytes: nextTotal },
        { merge: true }
      )
      setUsedStorageBytes(nextTotal)
    } catch {
      // Bỏ qua lỗi ghi quota phụ
    }
  }

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!inputMessage.trim() || !selectedUser?.id || !currentUser) return

    const textToSend = inputMessage.trim()
    setInputMessage('')

    try {
      await persistMessage(textToSend)
    } catch (error) {
      console.error('Lỗi gửi tin nhắn:', error)
    }
  }

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !selectedUser?.id || !currentUser) return

    setUploading(true)
    try {
      await handleStorageQuotaCheckAndRecord(file.size)
      const storageRef = ref(storage, `chat_images/${currentUser.uid}/${Date.now()}_${file.name}`)
      await uploadBytes(storageRef, file)
      const downloadURL = await getDownloadURL(storageRef)
      await persistMessage(`[Hình ảnh]: ${downloadURL}`)
    } catch (error) {
      console.error('Lỗi tải lên hình ảnh:', error)
      alert('Không thể tải ảnh lên Storage. Vui lòng kiểm tra quyền truy cập.')
    } finally {
      setUploading(false)
    }
  }

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !selectedUser?.id || !currentUser) return

    setUploading(true)
    try {
      await handleStorageQuotaCheckAndRecord(file.size)
      const storageRef = ref(storage, `chat_docs/${currentUser.uid}/${Date.now()}_${file.name}`)
      await uploadBytes(storageRef, file)
      const downloadURL = await getDownloadURL(storageRef)
      await persistMessage(`[Tài liệu]: ${file.name} - ${downloadURL}`)
    } catch (error) {
      console.error('Lỗi tải lên tài liệu:', error)
      alert('Không thể tải tài liệu lên Storage. Vui lòng kiểm tra quyền truy cập.')
    } finally {
      setUploading(false)
    }
  }

  // Bắt đầu gọi thoại hoặc gọi video ngay trong khung chat (chỉ chạy khi bấm nút gọi)
  const startCall = async (mode: 'audio' | 'video') => {
    if (!selectedUser?.id || !currentUser?.uid) return

    try {
      stopMediaTracks()
      setCallMode(mode)
      setCallStatus('Đang kết nối thiết bị...')
      setMicEnabled(true)
      setCamEnabled(mode === 'video')

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: mode === 'video',
      })
      localStreamRef.current = stream
      if (localVideoRef.current && mode === 'video') {
        localVideoRef.current.srcObject = stream
      }

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      })
      peerConnectionRef.current = pc

      stream.getTracks().forEach((track) => pc.addTrack(track, stream))

      pc.ontrack = (event) => {
        if (remoteVideoRef.current && event.streams[0]) {
          remoteVideoRef.current.srcObject = event.streams[0]
        }
      }

      const callRoomId = getRoomId(currentUser.uid, selectedUser.id)
      callDocIdRef.current = callRoomId
      const callDocRef = doc(db, 'calls', callRoomId)

      pc.onicecandidate = async (event) => {
        if (event.candidate) {
          await addDoc(collection(callDocRef, 'candidates'), {
            from: currentUser.uid,
            candidate: event.candidate.toJSON(),
          })
        }
      }

      const offer = await pc.createOffer()
      await pc.setLocalDescription(offer)

      await setDoc(callDocRef, {
        callerId: currentUser.uid,
        callerName: getDisplayName(currentUser),
        calleeId: selectedUser.id,
        mode,
        status: 'calling',
        offer: { type: offer.type, sdp: offer.sdp },
        updatedAt: serverTimestamp(),
      })

      setCallStatus(mode === 'video' ? 'Đang gọi video...' : 'Đang gọi thoại...')

      onSnapshot(callDocRef, async (snap) => {
        const data = snap.data()
        if (!data) return
        if (data.answer && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.answer))
          setCallStatus('Đã kết nối')
        }
        if (data.status === 'ended') {
          endCall(false)
        }
      })

      onSnapshot(collection(callDocRef, 'candidates'), (snap) => {
        snap.docChanges().forEach(async (change) => {
          if (change.type === 'added') {
            const cData = change.doc.data()
            if (cData.from !== currentUser.uid && cData.candidate) {
              await pc.addIceCandidate(new RTCIceCandidate(cData.candidate))
            }
          }
        })
      })
    } catch (err) {
      console.error('Lỗi khởi tạo cuộc gọi:', err)
      setCallStatus('Không thể truy cập Micro/Camera')
      setTimeout(() => endCall(false), 1500)
    }
  }

  const endCall = async (updateFirestore = true) => {
    stopMediaTracks()
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close()
      peerConnectionRef.current = null
    }
    if (updateFirestore && callDocIdRef.current) {
      try {
        await updateDoc(doc(db, 'calls', callDocIdRef.current), {
          status: 'ended',
          updatedAt: serverTimestamp(),
        })
      } catch {
        // Bỏ qua nếu doc không tồn tại
      }
    }
    callDocIdRef.current = null
    setCallMode(null)
    setCallStatus('')
  }

  const toggleMic = () => {
    if (!localStreamRef.current) return
    const next = !micEnabled
    localStreamRef.current.getAudioTracks().forEach((t) => (t.enabled = next))
    setMicEnabled(next)
  }

  const toggleCam = () => {
    if (!localStreamRef.current) return
    const next = !camEnabled
    localStreamRef.current.getVideoTracks().forEach((t) => (t.enabled = next))
    setCamEnabled(next)
  }

  // Xóa tài khoản khỏi danh sách đã thêm
  const handleRemoveUserFromList = async (targetUid: string) => {
    if (!currentUser?.uid || !targetUid) return
    try {
      await setDoc(
        doc(db, 'users', currentUser.uid),
        {
          friends: arrayRemove(targetUid),
          addedUsers: arrayRemove(targetUid),
        },
        { merge: true }
      )
      setConversations((prev) => prev.filter((u) => u.id !== targetUid))
      if (selectedUser?.id === targetUid) {
        setSelectedUser(null)
        setMobileSelectedUser(null)
      }
    } catch (err) {
      console.error('Lỗi xóa tài khoản khỏi danh sách:', err)
    }
  }

  const handleClearHistory = async () => {
    if (!selectedUser?.id || !currentUser?.uid) return
    const chatId = getRoomId(currentUser.uid, selectedUser.id)
    try {
      const snap = await getDocs(collection(db, 'conversations', chatId, 'messages'))
      await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)))
      await updateDoc(doc(db, 'conversations', chatId), {
        lastMessage: '',
        updatedAt: serverTimestamp(),
      })
      setRealtimeMessages([])
    } catch (err) {
      console.error('Lỗi xóa lịch sử:', err)
    } finally {
      setShowOptionsMenu(false)
    }
  }

  const filteredChatList = conversations.filter(({ fullName }) =>
    fullName?.toLowerCase().includes(search.trim().toLowerCase())
  )

  const groupedMessages = realtimeMessages.reduce((acc: Record<string, Convo[]>, obj) => {
    try {
      const key = format(new Date(obj.timestamp), 'd MMM, yyyy')
      if (!acc[key]) acc[key] = []
      acc[key].push(obj)
    } catch {
      // Bỏ qua lỗi định dạng ngày
    }
    return acc
  }, {})

  const users = conversations.map(({ messages, ...user }) => user)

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
          {/* Danh sách tài khoản đã thêm */}
          <div className='flex w-full flex-col gap-2 sm:w-56 lg:w-72 2xl:w-80'>
            <div className='sticky top-0 z-10 -mx-4 bg-background px-4 pb-3 shadow-md sm:static sm:z-auto sm:mx-0 sm:p-0 sm:shadow-none'>
              <div className='flex items-center justify-between py-2'>
                <div className='flex gap-2'>
                  <h1 className='text-2xl font-bold'>Inbox</h1>
                  <MessagesSquare size={20} />
                </div>

                <Button
                  size='icon'
                  variant='ghost'
                  onClick={() => setCreateConversationDialog(true)}
                  className='rounded-lg'
                  title='Thêm / mở cuộc trò chuyện'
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
                  placeholder='Search chat...'
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>

            <ScrollArea className='-mx-3 h-full overflow-scroll p-3'>
              {filteredChatList.length > 0 ? (
                filteredChatList.map((chatUsr) => {
                  const { id, profile, username, fullName, lastMessageText, hasUnread } = chatUsr
                  const previewText = lastMessageText || chatUsr.title || 'Trực tuyến'

                  return (
                    <Fragment key={id}>
                      <div
                        className={cn(
                          'group hover:bg-accent hover:text-accent-foreground relative',
                          'flex w-full items-center justify-between rounded-md px-2 py-2 text-start text-sm',
                          selectedUser?.id === id && 'sm:bg-muted'
                        )}
                      >
                        <button
                          type='button'
                          className='flex min-w-0 flex-1 items-center gap-2.5 text-start'
                          onClick={() => {
                            const clearedUser = { ...chatUsr, hasUnread: false }
                            setSelectedUser(clearedUser)
                            setMobileSelectedUser(clearedUser)
                            markAsRead(id)
                          }}
                        >
                          <div className='relative shrink-0'>
                            <Avatar className='border border-purple-200'>
                              <AvatarImage src={profile} alt={username || fullName} />
                              <AvatarFallback className='bg-purple-100 text-purple-700 font-semibold'>
                                {getDisplayNameInitials(fullName) || 'U'}
                              </AvatarFallback>
                            </Avatar>
                            {hasUnread && (
                              <span className='absolute -top-0.5 -right-0.5 size-3 rounded-full bg-red-500 ring-2 ring-background' />
                            )}
                          </div>

                          <div className='min-w-0 flex-1 overflow-hidden'>
                            <span className={cn('block truncate', hasUnread ? 'font-bold' : 'font-medium')}>
                              {fullName}
                            </span>
                            <span className='line-clamp-1 block truncate text-xs text-muted-foreground group-hover:text-accent-foreground/90'>
                              {previewText}
                            </span>
                          </div>
                        </button>

                        <Button
                          type='button'
                          size='icon'
                          variant='ghost'
                          className='size-7 shrink-0 opacity-70 hover:opacity-100 hover:text-destructive'
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRemoveUserFromList(id)
                          }}
                          title='Xóa tài khoản khỏi danh sách'
                        >
                          <UserMinus size={15} />
                        </Button>
                      </div>
                      <Separator className='my-1' />
                    </Fragment>
                  )
                })
              ) : (
                <p className='py-4 text-center text-xs text-muted-foreground'>
                  Chưa có tài khoản nào được thêm.
                </p>
              )}
            </ScrollArea>
          </div>

          {/* Khung chat chính */}
          {selectedUser ? (
            <div
              className={cn(
                'absolute inset-0 start-full z-50 hidden w-full flex-1 flex-col border bg-background shadow-xs sm:static sm:z-auto sm:flex sm:rounded-md relative',
                mobileSelectedUser && 'inset-s-0 flex'
              )}
            >
              <div className='mb-1 flex flex-none justify-between bg-card p-4 shadow-lg sm:rounded-t-md relative'>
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
                    <Avatar className='size-9 lg:size-11 border border-purple-200'>
                      <AvatarImage src={selectedUser.profile} alt={selectedUser.username} />
                      <AvatarFallback className='bg-purple-100 text-purple-700 font-bold'>
                        {getDisplayNameInitials(selectedUser.fullName) || 'U'}
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <span className='block text-sm font-medium lg:text-base'>
                        {selectedUser.fullName}
                      </span>
                      <span className='line-clamp-1 block max-w-32 text-xs text-muted-foreground lg:max-w-none lg:text-sm'>
                        {selectedUser.title || 'Trực tuyến'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className='-me-1 flex items-center gap-1 lg:gap-2 relative'>
                  <Button
                    size='icon'
                    variant='ghost'
                    className='hidden size-8 rounded-full sm:inline-flex lg:size-10'
                    onClick={() => startCall('video')}
                    title='Gọi video trong khung chat'
                  >
                    <Video size={22} className='stroke-muted-foreground' />
                  </Button>

                  <Button
                    size='icon'
                    variant='ghost'
                    className='hidden size-8 rounded-full sm:inline-flex lg:size-10'
                    onClick={() => startCall('audio')}
                    title='Gọi thoại trong khung chat'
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
                    <div className='absolute right-0 top-12 z-50 w-56 rounded-md border bg-popover p-1 text-popover-foreground shadow-md'>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent'
                        onClick={() => {
                          alert(`Tài khoản: ${selectedUser.fullName}`)
                          setShowOptionsMenu(false)
                        }}
                      >
                        <UserCheck size={16} /> Thông tin người dùng
                      </button>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent'
                        onClick={() => {
                          handleRemoveUserFromList(selectedUser.id)
                          setShowOptionsMenu(false)
                        }}
                      >
                        <UserMinus size={16} /> Xóa khỏi danh sách
                      </button>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-destructive hover:bg-accent'
                        onClick={handleClearHistory}
                      >
                        <Trash2 size={16} /> Xóa lịch sử trò chuyện
                      </button>
                      <button
                        type='button'
                        className='flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm text-amber-600 hover:bg-accent'
                        onClick={() => {
                          handleRemoveUserFromList(selectedUser.id)
                          setShowOptionsMenu(false)
                        }}
                      >
                        <ShieldAlert size={16} /> Chặn và xóa tài khoản
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Giao diện gọi thoại / gọi video ngay bên trong khung chat */}
              {callMode && (
                <div className='mx-4 mt-2 flex flex-col gap-3 rounded-lg border border-purple-300 bg-slate-950 p-4 text-white shadow-md'>
                  <div className='flex items-center justify-between'>
                    <div className='flex items-center gap-2'>
                      <span className='size-2.5 rounded-full bg-red-500 animate-pulse' />
                      <span className='text-sm font-semibold'>
                        {selectedUser.fullName} — {callStatus} ({formatDuration(callSeconds)})
                      </span>
                    </div>
                    <Button
                      size='icon'
                      variant='ghost'
                      className='size-7 text-white hover:bg-white/10'
                      onClick={() => endCall(true)}
                    >
                      <X size={16} />
                    </Button>
                  </div>

                  {callMode === 'video' && (
                    <div className='grid grid-cols-2 gap-3'>
                      <video
                        ref={remoteVideoRef}
                        autoPlay
                        playsInline
                        className='h-44 w-full rounded-md bg-slate-900 object-cover'
                      />
                      <video
                        ref={localVideoRef}
                        autoPlay
                        playsInline
                        muted
                        className='h-44 w-full rounded-md bg-slate-800 object-cover'
                      />
                    </div>
                  )}

                  <div className='flex items-center justify-center gap-3 pt-1'>
                    <Button
                      size='icon'
                      variant='secondary'
                      className='rounded-full'
                      onClick={toggleMic}
                      title={micEnabled ? 'Tắt mic' : 'Bật mic'}
                    >
                      {micEnabled ? <Mic size={18} /> : <MicOff size={18} className='text-red-500' />}
                    </Button>

                    {callMode === 'video' && (
                      <Button
                        size='icon'
                        variant='secondary'
                        className='rounded-full'
                        onClick={toggleCam}
                        title={camEnabled ? 'Tắt camera' : 'Bật camera'}
                      >
                        {camEnabled ? (
                          <Video size={18} />
                        ) : (
                          <VideoOff size={18} className='text-red-500' />
                        )}
                      </Button>
                    )}

                    <Button
                      size='icon'
                      variant='destructive'
                      className='rounded-full'
                      onClick={() => endCall(true)}
                      title='Kết thúc cuộc gọi'
                    >
                      <PhoneOff size={18} />
                    </Button>
                  </div>
                </div>
              )}

              {/* Vùng hiển thị tin nhắn (tin nhắn mới trôi xuống dưới) */}
              <div className='flex flex-1 flex-col gap-2 rounded-md px-4 pt-0 pb-4'>
                <div className='flex size-full flex-1'>
                  <div className='chat-text-container relative -me-4 flex flex-1 flex-col overflow-y-hidden'>
                    <div className='chat-flex flex h-40 w-full grow flex-col justify-start gap-4 overflow-y-auto py-2 pe-4 pb-4'>
                      {Object.keys(groupedMessages).map((dateKey) => (
                        <Fragment key={dateKey}>
                          <div className='my-2 text-center text-xs text-muted-foreground'>
                            {dateKey}
                          </div>
                          {groupedMessages[dateKey].map((msg, index) => (
                            <div
                              key={`${msg.sender}-${msg.timestamp}-${index}`}
                              className={cn(
                                'chat-box max-w-72 px-3 py-2 wrap-break-word shadow-md',
                                msg.sender === 'You'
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
                                    alt='Uploaded'
                                    className='mt-1 max-h-40 rounded-md object-cover'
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
                                  msg.sender === 'You'
                                    ? 'text-end text-white/80'
                                    : 'text-slate-500 dark:text-sky-300'
                                )}
                              >
                                {msg.timestamp ? format(new Date(msg.timestamp), 'h:mm a') : ''}
                              </span>
                            </div>
                          ))}
                        </Fragment>
                      ))}
                      <div ref={messagesEndRef} />
                    </div>
                  </div>
                </div>

                {/* Form nhập tin nhắn & gửi ảnh/tài liệu */}
                <form onSubmit={handleSendMessage} className='flex w-full flex-none gap-2'>
                  <input
                    type='file'
                    ref={imageInputRef}
                    className='hidden'
                    accept='image/*'
                    onChange={handleImageUpload}
                  />
                  <input
                    type='file'
                    ref={docInputRef}
                    className='hidden'
                    accept='.pdf,.doc,.docx,.txt,.zip'
                    onChange={handleDocUpload}
                  />

                  <div className='flex flex-1 items-center gap-2 rounded-md border border-input bg-card px-2 py-1 focus-within:ring-1 focus-within:ring-ring focus-within:outline-hidden lg:gap-4'>
                    <div className='space-x-1'>
                      <Button
                        size='icon'
                        type='button'
                        variant='ghost'
                        disabled={uploading}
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
                        disabled={uploading}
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
                        disabled={uploading}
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
                        placeholder={uploading ? 'Đang tải tệp lên...' : 'Type your messages...'}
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
                    Chọn một tài khoản đã thêm để bắt đầu nhắn tin.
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
          users={users}
          open={createConversationDialogOpened}
          onOpenChange={setCreateConversationDialog}
          onSelectNewChat={(chatData) => {
            setSelectedUser(chatData)
            setMobileSelectedUser(chatData)
          }}
        />
      </Main>
    </>
  )
}
