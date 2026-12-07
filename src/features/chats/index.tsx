import { useState, useEffect, useRef, Fragment } from 'react'
import { format } from 'date-fns'
import {
  ArrowLeft,
  MoreVertical,
  Edit,
  Paperclip,
  Phone,
  PhoneOff,
  PhoneIncoming,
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
  arrayUnion,
  increment,
} from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage'

interface ExtendedChatUser extends ChatUser {
  lastMessageText?: string
  lastSenderId?: string
  lastMessageAt?: Date
  hasUnread?: boolean
}

interface IncomingCallData {
  roomId: string
  callerId: string
  callerName: string
  callerAvatar: string
  mode: 'audio' | 'video'
  offer: RTCSessionDescriptionInit
}

type CallMode = 'audio' | 'video' | null

const STORAGE_SOFT_LIMIT_BYTES = 100 * 1024 * 1024 // 100MB thông báo nâng cấp, vẫn cho dùng tiếp
const STORAGE_PLAN_URL = '/settings'

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
}

const getRealName = (data: any) => {
  const raw = data?.nickname || data?.displayName || data?.fullName || data?.name
  if (raw && typeof raw === 'string' && raw.trim()) return raw.trim()
  if (data?.email && typeof data.email === 'string') return data.email.split('@')[0]
  return 'Thành viên'
}

const getRealAvatar = (data: any) => {
  return data?.photoURL || data?.profile || data?.avatar || data?.logo || ''
}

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
  const [showQuotaModal, setShowQuotaModal] = useState(false)

  // Trạng thái gọi thoại / gọi video hai chiều ngay trong khung chat
  const [callMode, setCallMode] = useState<CallMode>(null)
  const [callStatus, setCallStatus] = useState<string>('')
  const [callSeconds, setCallSeconds] = useState<number>(0)
  const [micEnabled, setMicEnabled] = useState<boolean>(true)
  const [camEnabled, setCamEnabled] = useState<boolean>(true)
  const [incomingCall, setIncomingCall] = useState<IncomingCallData | null>(null)

  const imageInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null)
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([])
  const callDocIdRef = useRef<string | null>(null)
  const callUnsubsRef = useRef<Array<() => void>>([])
  const optionsMenuRef = useRef<HTMLDivElement | null>(null)

  const getRoomId = (uidA: string, uidB: string) => [uidA, uidB].sort().join('_')

  const cleanupCallListeners = () => {
    callUnsubsRef.current.forEach((fn) => fn())
    callUnsubsRef.current = []
  }

  const stopMediaTracks = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop())
      localStreamRef.current = null
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = null
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null
  }

  const flushPendingCandidates = async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription || pendingCandidatesRef.current.length === 0) return
    const queue = [...pendingCandidatesRef.current]
    pendingCandidatesRef.current = []
    for (const cand of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand))
      } catch {
        // Bỏ qua candidate không tương thích
      }
    }
  }

  const getDeviceMediaStream = async (mode: 'audio' | 'video'): Promise<MediaStream> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ Camera/Micro.')
    }
    if (mode === 'video') {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: { facingMode: 'user' },
        })
      } catch {
        // Dự phòng nếu thiết bị chỉ bật được video hoặc chỉ bật được audio
        return await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: true,
        })
      }
    }
    return await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    })
  }

  // Đóng menu 3 chấm khi bấm ra ngoài
  useEffect(() => {
    if (!showOptionsMenu) return
    const handleClickOutside = (e: MouseEvent) => {
      if (optionsMenuRef.current && !optionsMenuRef.current.contains(e.target as Node)) {
        setShowOptionsMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [showOptionsMenu])

  // Đồng bộ hồ sơ người dùng thật lên Firestore khi đăng nhập và dọn dẹp khi đăng xuất
  useEffect(() => {
    const unsub = auth.onAuthStateChanged(async (user) => {
      setCurrentUser(user)
      if (!user) {
        setConversations([])
        setSelectedUser(null)
        setMobileSelectedUser(null)
        setIncomingCall(null)
        cleanupCallListeners()
        stopMediaTracks()
        return
      }

      try {
        const name = getRealName(user)
        const avatar = getRealAvatar(user)
        await setDoc(
          doc(db, 'users', user.uid),
          {
            uid: user.uid,
            email: user.email || '',
            displayName: name,
            fullName: name,
            photoURL: avatar,
            profile: avatar,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        )
      } catch {
        // Bỏ qua nếu chưa có quyền ghi sớm
      }
    })

    return () => {
      unsub()
      cleanupCallListeners()
      stopMediaTracks()
    }
  }, [])

  // Tự động cuộn xuống tin nhắn mới nhất
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [realtimeMessages])

  // Đồng hồ đếm giờ cuộc gọi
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

  // Lắng nghe realtime danh sách bạn bè/đã thêm + các cuộc trò chuyện 2 chiều có tham gia của currentUser
  useEffect(() => {
    if (!currentUser?.uid) return

    let addedIds: string[] = []
    let convDocsCache: Array<{ id: string; data: any }> = []
    const profileMap: Record<string, { name: string; avatar: string; username: string }> = {}

    const syncProfile = async (uid: string, fallbackData?: any) => {
      if (profileMap[uid]) return profileMap[uid]
      try {
        const snap = await getDoc(doc(db, 'users', uid))
        if (snap.exists()) {
          const uData = snap.data() as any
          const name = getRealName(uData)
          profileMap[uid] = {
            name,
            avatar: getRealAvatar(uData),
            username: uData.username || name,
          }
          return profileMap[uid]
        }
      } catch {
        // Bỏ qua lỗi đọc user
      }
      const name = getRealName(fallbackData)
      profileMap[uid] = {
        name,
        avatar: getRealAvatar(fallbackData),
        username: fallbackData?.username || name,
      }
      return profileMap[uid]
    }

    const rebuildInboxList = async () => {
      const convPartnerIds: string[] = []
      const metaByOtherUid: Record<
        string,
        {
          lastMessageText?: string
          lastSenderId?: string
          lastMessageAt?: Date
          hasUnread?: boolean
          fallbackProfile?: any
        }
      > = {}

      for (const cDoc of convDocsCache) {
        const cData = cDoc.data
        const participants: string[] = Array.isArray(cData.participants) ? cData.participants : []
        const otherUid = participants.find((id) => id && id !== currentUser.uid)
        if (!otherUid) continue

        // Chỉ đưa vào danh sách nếu nằm trong danh sách đã thêm hoặc đã có tin nhắn/tương tác 2 chiều
        const hasActivity = Boolean(cData.lastMessage || cData.lastSenderId)
        if (!addedIds.includes(otherUid) && !hasActivity) continue

        if (!convPartnerIds.includes(otherUid)) {
          convPartnerIds.push(otherUid)
        }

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
          fallbackProfile: cData.participantProfiles?.[otherUid] || {
            name: cData.otherName || cData.fullName,
            avatar: cData.otherAvatar || cData.profile,
          },
        }
      }

      const targetUids = Array.from(new Set([...addedIds, ...convPartnerIds])).filter(
        (id) => id && id !== currentUser.uid
      )

      await Promise.all(
        targetUids.map((uid) => syncProfile(uid, metaByOtherUid[uid]?.fallbackProfile))
      )

      const uniqueList: ExtendedChatUser[] = targetUids.map((uid) => {
        const prof = profileMap[uid]
        const meta = metaByOtherUid[uid]
        const finalName = prof?.name || getRealName(meta?.fallbackProfile) || 'Thành viên'
        const finalAvatar = prof?.avatar || getRealAvatar(meta?.fallbackProfile) || ''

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
    }

    const unsubMyUser = onSnapshot(doc(db, 'users', currentUser.uid), async (mySnap) => {
      const myData = mySnap.exists() ? (mySnap.data() as any) : {}
      setUsedStorageBytes(Number(myData.usedStorageBytes || 0))

      const rawAdded: string[] = Array.isArray(myData.friends)
        ? myData.friends
        : Array.isArray(myData.addedUsers)
          ? myData.addedUsers
          : []

      addedIds = Array.from(
        new Set(rawAdded.filter((id) => typeof id === 'string' && id.trim() && id !== currentUser.uid))
      )
      await rebuildInboxList()
    })

    const qConvs = query(
      collection(db, 'conversations'),
      where('participants', 'array-contains', currentUser.uid)
    )

    const unsubConvs = onSnapshot(qConvs, async (snap) => {
      convDocsCache = snap.docs.map((d) => ({ id: d.id, data: d.data() }))
      await rebuildInboxList()
    })

    return () => {
      unsubMyUser()
      unsubConvs()
    }
  }, [currentUser?.uid, selectedUser?.id])

  // Lắng nghe cuộc gọi đến hai chiều dành cho currentUser
  useEffect(() => {
    if (!currentUser?.uid) return

    const qCalls = query(
      collection(db, 'calls'),
      where('calleeId', '==', currentUser.uid),
      where('status', '==', 'calling')
    )

    const unsubIncoming = onSnapshot(qCalls, async (snap) => {
      if (snap.empty) {
        setIncomingCall(null)
        return
      }
      const callDoc = snap.docs[0]
      const cData = callDoc.data() as any
      if (!cData.offer) return

      let callerAvatar = ''
      try {
        const uSnap = await getDoc(doc(db, 'users', cData.callerId))
        if (uSnap.exists()) callerAvatar = getRealAvatar(uSnap.data())
      } catch {
        // Bỏ qua
      }

      setIncomingCall({
        roomId: callDoc.id,
        callerId: cData.callerId,
        callerName: cData.callerName || 'Thành viên',
        callerAvatar,
        mode: cData.mode === 'video' ? 'video' : 'audio',
        offer: cData.offer,
      })
    })

    return () => unsubIncoming()
  }, [currentUser?.uid])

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
    const myName = getRealName(currentUser)
    const myAvatar = getRealAvatar(currentUser)
    const chatId = getRoomId(currentUser.uid, selectedUser.id)
    const convoRef = doc(db, 'conversations', chatId)

    await setDoc(
      doc(db, 'users', currentUser.uid),
      { friends: arrayUnion(selectedUser.id) },
      { merge: true }
    )

    const docSnap = await getDoc(convoRef)
    if (!docSnap.exists()) {
      await setDoc(
        convoRef,
        {
          participants: [currentUser.uid, selectedUser.id],
          participantProfiles: {
            [currentUser.uid]: { name: myName, avatar: myAvatar },
            [selectedUser.id]: { name: selectedUser.fullName, avatar: selectedUser.profile || '' },
          },
          otherName: selectedUser.fullName,
          otherAvatar: selectedUser.profile || '',
          createdAt: serverTimestamp(),
        },
        { merge: true }
      )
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

  // Cộng dung lượng sau khi upload thành công bằng increment; vượt 100MB mở modal nâng cấp nhưng vẫn cho gửi
  const recordStorageAfterUpload = async (fileBytes: number) => {
    if (!currentUser?.uid) return
    const nextTotal = usedStorageBytes + fileBytes
    if (nextTotal > STORAGE_SOFT_LIMIT_BYTES) {
      setShowQuotaModal(true)
    }
    try {
      await setDoc(
        doc(db, 'users', currentUser.uid),
        { usedStorageBytes: increment(fileBytes) },
        { merge: true }
      )
    } catch {
      // Bỏ qua lỗi ghi quota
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
      const storageRef = ref(storage, `chat_images/${currentUser.uid}/${Date.now()}_${file.name}`)
      await uploadBytes(storageRef, file)
      const downloadURL = await getDownloadURL(storageRef)
      await recordStorageAfterUpload(file.size)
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
      const storageRef = ref(storage, `chat_docs/${currentUser.uid}/${Date.now()}_${file.name}`)
      await uploadBytes(storageRef, file)
      const downloadURL = await getDownloadURL(storageRef)
      await recordStorageAfterUpload(file.size)
      await persistMessage(`[Tài liệu]: ${file.name} - ${downloadURL}`)
    } catch (error) {
      console.error('Lỗi tải lên tài liệu:', error)
      alert('Không thể tải tài liệu lên Storage. Vui lòng kiểm tra quyền truy cập.')
    } finally {
      setUploading(false)
    }
  }

  const attachRemoteStream = (stream: MediaStream, mode: 'audio' | 'video') => {
    if (mode === 'video' && remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = stream
      remoteVideoRef.current.play().catch(() => {})
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = stream
      remoteAudioRef.current.play().catch(() => {})
    }
  }

  // Gắn lại stream vào video element khi chuyển sang toàn màn hình video call
  useEffect(() => {
    if (callMode === 'video' && localStreamRef.current && localVideoRef.current) {
      localVideoRef.current.srcObject = localStreamRef.current
      localVideoRef.current.play().catch(() => {})
    }
  }, [callMode])

  // Phía gọi khởi tạo cuộc gọi WebRTC + Firestore signaling (hỗ trợ mọi thiết bị có camera/micro)
  const startCall = async (mode: 'audio' | 'video') => {
    if (!selectedUser?.id || !currentUser?.uid) return

    try {
      cleanupCallListeners()
      stopMediaTracks()
      pendingCandidatesRef.current = []

      const stream = await getDeviceMediaStream(mode)
      localStreamRef.current = stream

      setCallMode(mode)
      setCallStatus('Đang kết nối thiết bị...')
      setMicEnabled(stream.getAudioTracks().length > 0)
      setCamEnabled(mode === 'video' && stream.getVideoTracks().length > 0)

      setTimeout(() => {
        if (localVideoRef.current && mode === 'video') {
          localVideoRef.current.srcObject = stream
          localVideoRef.current.play().catch(() => {})
        }
      }, 0)

      const pc = new RTCPeerConnection(RTC_CONFIG)
      peerConnectionRef.current = pc
      stream.getTracks().forEach((track) => pc.addTrack(track, stream))

      pc.ontrack = (event) => {
        if (event.streams[0]) {
          attachRemoteStream(event.streams[0], mode)
          setCallStatus('Đã kết nối')
        }
      }

      const callRoomId = getRoomId(currentUser.uid, selectedUser.id)
      callDocIdRef.current = callRoomId
      const callDocRef = doc(db, 'calls', callRoomId)

      const oldCands = await getDocs(collection(callDocRef, 'candidates'))
      await Promise.all(oldCands.docs.map((d) => deleteDoc(d.ref)))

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
        callerName: getRealName(currentUser),
        calleeId: selectedUser.id,
        mode,
        status: 'calling',
        offer: { type: offer.type, sdp: offer.sdp },
        answer: null,
        updatedAt: serverTimestamp(),
      })

      setCallStatus(mode === 'video' ? 'Đang gọi video...' : 'Đang gọi thoại...')

      const unsubDoc = onSnapshot(callDocRef, async (snap) => {
        const data = snap.data()
        if (!data) return
        if (data.answer && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.answer))
          await flushPendingCandidates(pc)
          setCallStatus('Đã kết nối')
        }
        if (data.status === 'rejected' || data.status === 'ended') {
          endCall(false)
        }
      })

      const unsubCand = onSnapshot(collection(callDocRef, 'candidates'), async (snap) => {
        for (const change of snap.docChanges()) {
          if (change.type === 'added') {
            const cData = change.doc.data()
            if (cData.from !== currentUser.uid && cData.candidate) {
              if (pc.remoteDescription) {
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(cData.candidate))
                } catch {
                  // Bỏ qua
                }
              } else {
                pendingCandidatesRef.current.push(cData.candidate)
              }
            }
          }
        }
      })

      callUnsubsRef.current = [unsubDoc, unsubCand]
    } catch (err: any) {
      console.error('Lỗi khởi tạo cuộc gọi:', err)
      cleanupCallListeners()
      stopMediaTracks()
      setCallMode(null)
      setCallStatus('')
      alert(
        err?.name === 'NotAllowedError'
          ? 'Thiết bị chưa cấp quyền Camera/Micro. Hãy cho phép quyền trong cài đặt trình duyệt rồi thử lại.'
          : 'Không thể truy cập Camera/Micro trên thiết bị này.'
      )
    }
  }

  // Phía nhận nghe máy ngay trong khung chat (hỗ trợ iPad, iPhone, Android, Laptop)
  const acceptIncomingCall = async () => {
    if (!incomingCall || !currentUser?.uid) return

    const activeCall = incomingCall
    setIncomingCall(null)

    const callerUser: ExtendedChatUser = {
      id: activeCall.callerId,
      fullName: activeCall.callerName,
      username: activeCall.callerName,
      title: 'Đang gọi',
      profile: activeCall.callerAvatar,
      messages: [],
    }
    setSelectedUser(callerUser)
    setMobileSelectedUser(callerUser)

    try {
      cleanupCallListeners()
      stopMediaTracks()
      pendingCandidatesRef.current = []

      const stream = await getDeviceMediaStream(activeCall.mode)
      localStreamRef.current = stream

      setCallMode(activeCall.mode)
      setCallStatus('Đang kết nối...')
      setMicEnabled(stream.getAudioTracks().length > 0)
      setCamEnabled(activeCall.mode === 'video' && stream.getVideoTracks().length > 0)

      setTimeout(() => {
        if (localVideoRef.current && activeCall.mode === 'video') {
          localVideoRef.current.srcObject = stream
          localVideoRef.current.play().catch(() => {})
        }
      }, 0)

      const pc = new RTCPeerConnection(RTC_CONFIG)
      peerConnectionRef.current = pc
      stream.getTracks().forEach((track) => pc.addTrack(track, stream))

      pc.ontrack = (event) => {
        if (event.streams[0]) {
          attachRemoteStream(event.streams[0], activeCall.mode)
          setCallStatus('Đã kết nối')
        }
      }

      callDocIdRef.current = activeCall.roomId
      const callDocRef = doc(db, 'calls', activeCall.roomId)

      pc.onicecandidate = async (event) => {
        if (event.candidate) {
          await addDoc(collection(callDocRef, 'candidates'), {
            from: currentUser.uid,
            candidate: event.candidate.toJSON(),
          })
        }
      }

      await pc.setRemoteDescription(new RTCSessionDescription(activeCall.offer))
      const answer = await pc.createAnswer()
      await pc.setLocalDescription(answer)
      await flushPendingCandidates(pc)

      await updateDoc(callDocRef, {
        status: 'connected',
        answer: { type: answer.type, sdp: answer.sdp },
        updatedAt: serverTimestamp(),
      })

      setCallStatus('Đã kết nối')

      const unsubDoc = onSnapshot(callDocRef, (snap) => {
        const data = snap.data()
        if (data?.status === 'ended') {
          endCall(false)
        }
      })

      const unsubCand = onSnapshot(collection(callDocRef, 'candidates'), async (snap) => {
        for (const change of snap.docChanges()) {
          if (change.type === 'added') {
            const cData = change.doc.data()
            if (cData.from !== currentUser.uid && cData.candidate) {
              if (pc.remoteDescription) {
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(cData.candidate))
                } catch {
                  // Bỏ qua
                }
              } else {
                pendingCandidatesRef.current.push(cData.candidate)
              }
            }
          }
        }
      })

      callUnsubsRef.current = [unsubDoc, unsubCand]
    } catch (err: any) {
      console.error('Lỗi nhận cuộc gọi:', err)
      cleanupCallListeners()
      stopMediaTracks()
      setCallMode(null)
      setCallStatus('')
      alert(
        err?.name === 'NotAllowedError'
          ? 'Thiết bị chưa cấp quyền Camera/Micro để nghe máy. Vui lòng bật quyền Camera/Micro cho trình duyệt.'
          : 'Không thể mở Camera/Micro trên thiết bị nhận.'
      )
    }
  }

  const rejectIncomingCall = async () => {
    if (!incomingCall) return
    const roomId = incomingCall.roomId
    setIncomingCall(null)
    try {
      await updateDoc(doc(db, 'calls', roomId), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      })
    } catch {
      // Bỏ qua
    }
  }

  const endCall = async (updateFirestore = true) => {
    cleanupCallListeners()
    stopMediaTracks()
    pendingCandidatesRef.current = []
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

  // Xóa tài khoản khỏi danh sách của người dùng hiện tại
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
          {/* Danh sách tài khoản đã thêm & đã tương tác */}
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
                  'flex h-10 w-full items-center space-x-0 rounded-md border border-border ps-2 pe-1'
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
                {search && (
                  <button
                    type='button'
                    onClick={() => setSearch('')}
                    className='rounded p-1 text-muted-foreground hover:text-foreground'
                    title='Xóa từ khóa tìm kiếm'
                    aria-label='Xóa từ khóa tìm kiếm'
                  >
                    <X size={14} />
                  </button>
                )}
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
                  Chưa có tài khoản nào trong danh sách.
                </p>
              )}
            </ScrollArea>
          </div>

          {/* Khung chat chính */}
          {selectedUser ? (
            <div
              className={cn(
                'absolute inset-0 start-full z-50 hidden w-full flex-1 flex-col border bg-background shadow-xs sm:static sm:z-auto sm:flex sm:rounded-md',
                mobileSelectedUser && 'inset-s-0 flex'
              )}
            >
              <div className='mb-1 flex flex-none justify-between bg-card p-4 shadow-lg sm:rounded-t-md'>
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

                <div ref={optionsMenuRef} className='-me-1 flex items-center gap-1 lg:gap-2 relative'>
                  <Button
                    size='icon'
                    variant='ghost'
                    className='inline-flex size-8 rounded-full lg:size-10'
                    onClick={() => startCall('video')}
                    title='Gọi video'
                  >
                    <Video size={20} className='stroke-muted-foreground lg:size-[22px]' />
                  </Button>

                  <Button
                    size='icon'
                    variant='ghost'
                    className='inline-flex size-8 rounded-full lg:size-10'
                    onClick={() => startCall('audio')}
                    title='Gọi thoại'
                  >
                    <Phone size={20} className='stroke-muted-foreground lg:size-[22px]' />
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
                    </div>
                  )}
                </div>
              </div>

              {/* Thông báo cuộc gọi đến hai chiều ngay trong khung chat */}
              {incomingCall && !callMode && (
                <div className='mx-4 mt-2 flex items-center justify-between rounded-lg border border-purple-400 bg-purple-950 p-3 text-white shadow-md'>
                  <div className='flex items-center gap-2.5'>
                    <PhoneIncoming size={18} className='animate-bounce text-purple-300' />
                    <span className='text-sm font-medium'>
                      {incomingCall.callerName} đang gọi {incomingCall.mode === 'video' ? 'video' : 'thoại'}...
                    </span>
                  </div>
                  <div className='flex items-center gap-2'>
                    <Button
                      size='sm'
                      onClick={acceptIncomingCall}
                      className='bg-emerald-600 hover:bg-emerald-700 text-white'
                    >
                      Nghe máy
                    </Button>
                    <Button size='sm' variant='destructive' onClick={rejectIncomingCall}>
                      Từ chối
                    </Button>
                  </div>
                </div>
              )}

              {/* Giao diện gọi thoại */}
              {callMode === 'audio' && (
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

                  <audio ref={remoteAudioRef} autoPlay playsInline className='hidden' />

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
                    Chọn một tài khoản trong danh sách để bắt đầu nhắn tin.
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

        {/* Màn hình gọi video toàn màn hình: cam đối phương full màn hình, cam mình nhỏ 1 góc */}
        {callMode === 'video' && (
          <div className='fixed inset-0 z-50 flex h-dvh w-screen flex-col justify-between bg-slate-950 text-white'>
            <audio ref={remoteAudioRef} autoPlay playsInline className='hidden' />

            {/* Camera đối phương / người gọi toàn màn hình */}
            <video
              ref={remoteVideoRef}
              autoPlay
              playsInline
              className='h-full w-full object-cover'
            />

            {/* Thanh trạng thái trên cùng */}
            <div className='pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/70 to-transparent p-4'>
              <div className='flex items-center gap-2.5'>
                <span className='size-2.5 rounded-full bg-red-500 animate-pulse' />
                <span className='text-sm font-semibold sm:text-base'>
                  {selectedUser?.fullName || 'Cuộc gọi video'} — {callStatus} ({formatDuration(callSeconds)})
                </span>
              </div>
            </div>

            {/* Camera của mình thu nhỏ nằm 1 góc */}
            <div className='absolute right-4 bottom-24 h-36 w-24 overflow-hidden rounded-xl border-2 border-purple-400 bg-slate-900 shadow-2xl sm:bottom-24 sm:h-40 sm:w-28'>
              <video
                ref={localVideoRef}
                autoPlay
                playsInline
                muted
                className='h-full w-full object-cover'
              />
            </div>

            {/* Cụm nút điều khiển cuộc gọi ở đáy màn hình */}
            <div className='absolute inset-x-0 bottom-0 flex items-center justify-center gap-4 bg-gradient-to-t from-black/80 to-transparent p-5'>
              <Button
                size='icon'
                variant='secondary'
                className='size-12 rounded-full'
                onClick={toggleMic}
                title={micEnabled ? 'Tắt mic' : 'Bật mic'}
              >
                {micEnabled ? <Mic size={20} /> : <MicOff size={20} className='text-red-500' />}
              </Button>

              <Button
                size='icon'
                variant='secondary'
                className='size-12 rounded-full'
                onClick={toggleCam}
                title={camEnabled ? 'Tắt camera' : 'Bật camera'}
              >
                {camEnabled ? (
                  <Video size={20} />
                ) : (
                  <VideoOff size={20} className='text-red-500' />
                )}
              </Button>

              <Button
                size='icon'
                variant='destructive'
                className='size-12 rounded-full'
                onClick={() => endCall(true)}
                title='Kết thúc cuộc gọi'
              >
                <PhoneOff size={20} />
              </Button>
            </div>
          </div>
        )}

        {/* Dialog thông báo vượt 100MB nhưng vẫn cho tiếp tục tải lên */}
        {showQuotaModal && (
          <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4'>
            <div className='w-full max-w-md rounded-lg border bg-card p-5 text-card-foreground shadow-lg'>
              <h2 className='text-base font-semibold'>Đã vượt hạn mức lưu trữ 100MB</h2>
              <p className='mt-2 text-sm text-muted-foreground'>
                Tài khoản đã sử dụng vượt hạn mức miễn phí 100MB. Bạn có thể nâng cấp thêm không gian lưu trữ hoặc tiếp tục gửi tệp hiện tại.
              </p>
              <div className='mt-4 flex justify-end gap-2'>
                <Button variant='outline' onClick={() => setShowQuotaModal(false)}>
                  Tiếp tục dùng
                </Button>
                <Button
                  className='bg-[#6d28d9] text-white hover:bg-purple-800'
                  onClick={() => {
                    setShowQuotaModal(false)
                    window.location.href = STORAGE_PLAN_URL
                  }}
                >
                  Nâng cấp dung lượng
                </Button>
              </div>
            </div>
          </div>
        )}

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
