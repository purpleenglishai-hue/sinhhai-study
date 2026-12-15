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

const STORAGE_SOFT_LIMIT_BYTES = 300 * 1024 * 1024 // 300MB cảnh báo thuê bao dung lượng, vẫn cho dùng tiếp
const MAX_IMAGES_PER_BATCH = 50
const MAX_VIDEOS_PER_BATCH = 2
const STORAGE_PLAN_URL = '/pricing'

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun3.l.google.com:19302' },
  ],
  iceCandidatePoolSize: 10,
}

const getRealName = (data: any) => {
  const raw =
    data?.nickname || data?.displayName || data?.fullName || data?.name
  if (raw && typeof raw === 'string' && raw.trim()) return raw.trim()
  if (data?.email && typeof data.email === 'string')
    return data.email.split('@')[0]
  return 'Thành viên'
}

const getRealAvatar = (data: any) => {
  return data?.photoURL || data?.profile || data?.avatar || data?.logo || ''
}

export function Chats() {
  const [search, setSearch] = useState('')
  const [selectedUser, setSelectedUser] = useState<ExtendedChatUser | null>(
    null
  )
  const [mobileSelectedUser, setMobileSelectedUser] =
    useState<ExtendedChatUser | null>(null)
  const [createConversationDialogOpened, setCreateConversationDialog] =
    useState(false)
  const [showOptionsMenu, setShowOptionsMenu] = useState(false)

  const [conversations, setConversations] = useState<ExtendedChatUser[]>([])
  const [realtimeMessages, setRealtimeMessages] = useState<Convo[]>([])
  const [inputMessage, setInputMessage] = useState('')
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [uploading, setUploading] = useState(false)
  const [usedStorageBytes, setUsedStorageBytes] = useState<number>(0)
  const [showQuotaModal, setShowQuotaModal] = useState(false)
  const [quotaNoticeText, setQuotaNoticeText] = useState<string>('')

  // Trạng thái gọi thoại / gọi video hai chiều ngay trong khung chat
  const [callMode, setCallMode] = useState<CallMode>(null)
  const [callPeerName, setCallPeerName] = useState<string>('')
  const [callStatus, setCallStatus] = useState<string>('')
  const [callSeconds, setCallSeconds] = useState<number>(0)
  const [micEnabled, setMicEnabled] = useState<boolean>(true)
  const [camEnabled, setCamEnabled] = useState<boolean>(true)
  const [hasRemoteVideo, setHasRemoteVideo] = useState<boolean>(false)
  const [incomingCall, setIncomingCall] = useState<IncomingCallData | null>(
    null
  )

  const imageInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const localVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null)
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null)
  const localStreamRef = useRef<MediaStream | null>(null)
  const remoteStreamRef = useRef<MediaStream | null>(null)
  const peerConnectionRef = useRef<RTCPeerConnection | null>(null)
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([])
  const callDocIdRef = useRef<string | null>(null)
  const callUnsubsRef = useRef<Array<() => void>>([])
  const optionsMenuRef = useRef<HTMLDivElement | null>(null)
  const lastNotifiedCallIdRef = useRef<string | null>(null)
  const ringTimerRef = useRef<number | null>(null)

  const getRoomId = (uidA: string, uidB: string) => [uidA, uidB].sort().join('_')

  const stopRingTone = () => {
    if (ringTimerRef.current) {
      window.clearInterval(ringTimerRef.current)
      ringTimerRef.current = null
    }
  }

  const playIncomingRingTone = () => {
    stopRingTone()
    const triggerBeep = () => {
      try {
        const AudioCtx =
          window.AudioContext || (window as any).webkitAudioContext
        if (!AudioCtx) return
        const ctx = new AudioCtx()
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.type = 'sine'
        osc.frequency.setValueAtTime(740, ctx.currentTime)
        gain.gain.setValueAtTime(0.06, ctx.currentTime)
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35)
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.start()
        osc.stop(ctx.currentTime + 0.35)
        setTimeout(() => ctx.close().catch(() => {}), 450)
      } catch {
        // Bỏ qua nếu trình duyệt chặn audio tự động
      }
    }
    triggerBeep()
    ringTimerRef.current = window.setInterval(triggerBeep, 1800)
  }

  const cleanupCallListeners = () => {
    callUnsubsRef.current.forEach((fn) => fn())
    callUnsubsRef.current = []
  }

  const stopMediaTracks = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => track.stop())
      localStreamRef.current = null
    }
    if (remoteStreamRef.current) {
      remoteStreamRef.current.getTracks().forEach((track) => track.stop())
      remoteStreamRef.current = null
    }
    if (localVideoRef.current) localVideoRef.current.srcObject = null
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = null
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = null
  }

  const attachStreamsToElements = (mode: 'audio' | 'video') => {
    if (localVideoRef.current && localStreamRef.current && mode === 'video') {
      localVideoRef.current.srcObject = localStreamRef.current
      localVideoRef.current.play().catch(() => {})
    }
    if (remoteStreamRef.current) {
      if (remoteVideoRef.current && mode === 'video') {
        remoteVideoRef.current.srcObject = remoteStreamRef.current
        remoteVideoRef.current.play().catch(() => {})
      }
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = remoteStreamRef.current
        remoteAudioRef.current.play().catch(() => {})
      }
    }
  }

  const endCall = async (notifyRemote = true) => {
    stopRingTone()
    cleanupCallListeners()

    const activeRoomId = callDocIdRef.current
    callDocIdRef.current = null

    if (peerConnectionRef.current) {
      peerConnectionRef.current.ontrack = null
      peerConnectionRef.current.onicecandidate = null
      peerConnectionRef.current.close()
      peerConnectionRef.current = null
    }

    pendingCandidatesRef.current = []
    stopMediaTracks()

    setCallMode(null)
    setCallPeerName('')
    setCallStatus('')
    setHasRemoteVideo(false)
    setMicEnabled(true)
    setCamEnabled(true)

    if (notifyRemote && activeRoomId) {
      try {
        await setDoc(
          doc(db, 'calls', activeRoomId),
          { status: 'ended', updatedAt: serverTimestamp() },
          { merge: true }
        )
      } catch {
        // Bỏ qua nếu doc đã xóa
      }
    }
  }

  const rejectIncomingCall = async () => {
    stopRingTone()
    const target = incomingCall
    setIncomingCall(null)
    if (target?.roomId) {
      try {
        await setDoc(
          doc(db, 'calls', target.roomId),
          { status: 'rejected', updatedAt: serverTimestamp() },
          { merge: true }
        )
      } catch {
        // Bỏ qua
      }
    }
  }

  const toggleMic = () => {
    if (!localStreamRef.current) return
    const next = !micEnabled
    localStreamRef.current.getAudioTracks().forEach((track) => {
      track.enabled = next
    })
    setMicEnabled(next)
  }

  const toggleCam = () => {
    if (!localStreamRef.current) return
    const next = !camEnabled
    localStreamRef.current.getVideoTracks().forEach((track) => {
      track.enabled = next
    })
    setCamEnabled(next)
  }

  const flushPendingCandidates = async (pc: RTCPeerConnection) => {
    if (!pc.remoteDescription || pendingCandidatesRef.current.length === 0)
      return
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

  const tunePeerConnectionSmoothness = (pc: RTCPeerConnection) => {
    pc.getSenders().forEach((sender) => {
      if (sender.track?.kind === 'video') {
        const params = sender.getParameters()
        params.degradationPreference = 'maintain-framerate'
        sender.setParameters(params).catch(() => {})
      }
    })
  }

  const getDeviceMediaStream = async (
    mode: 'audio' | 'video'
  ): Promise<MediaStream> => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Trình duyệt không hỗ trợ Camera/Micro.')
    }
    const audioConstraints: MediaTrackConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }
    if (mode === 'video') {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: {
            facingMode: 'user',
            width: { ideal: 960, max: 1280 },
            height: { ideal: 540, max: 720 },
            frameRate: { ideal: 24, max: 30 },
          },
        })
      } catch {
        return await navigator.mediaDevices.getUserMedia({
          audio: audioConstraints,
          video: true,
        })
      }
    }
    return await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false,
    })
  }

  // Đóng menu 3 chấm khi bấm ra ngoài
  useEffect(() => {
    if (!showOptionsMenu) return
    const handleClickOutside = (e: MouseEvent) => {
      if (
        optionsMenuRef.current &&
        !optionsMenuRef.current.contains(e.target as Node)
      ) {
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
        stopRingTone()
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
      stopRingTone()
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

  // Gắn lại stream vào video/audio khi render khung gọi trên mọi thiết bị
  useEffect(() => {
    if (callMode) {
      attachStreamsToElements(callMode)
    }
  }, [callMode, hasRemoteVideo])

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
    const profileMap: Record<
      string,
      { name: string; avatar: string; username: string }
    > = {}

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
        const participants: string[] = Array.isArray(cData.participants)
          ? cData.participants
          : []
        const otherUid = participants.find(
          (id) => id && id !== currentUser.uid
        )
        if (!otherUid) continue

        const hasActivity = Boolean(cData.lastMessage || cData.lastSenderId)
        if (!addedIds.includes(otherUid) && !hasActivity) continue

        if (!convPartnerIds.includes(otherUid)) {
          convPartnerIds.push(otherUid)
        }

        const lastMsgAt: Date | undefined = cData.updatedAt?.toDate
          ? cData.updatedAt.toDate()
          : undefined
        const lastReadByMe: Date | undefined = cData.lastRead?.[currentUser.uid]
          ?.toDate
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

      const targetUids = Array.from(
        new Set([...addedIds, ...convPartnerIds])
      ).filter((id) => id && id !== currentUser.uid)

      await Promise.all(
        targetUids.map((uid) =>
          syncProfile(uid, metaByOtherUid[uid]?.fallbackProfile)
        )
      )

      const uniqueList: ExtendedChatUser[] = targetUids.map((uid) => {
        const prof = profileMap[uid]
        const meta = metaByOtherUid[uid]
        const finalName =
          prof?.name || getRealName(meta?.fallbackProfile) || 'Thành viên'
        const finalAvatar =
          prof?.avatar || getRealAvatar(meta?.fallbackProfile) || ''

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

    const unsubMyUser = onSnapshot(
      doc(db, 'users', currentUser.uid),
      async (mySnap) => {
        const myData = mySnap.exists() ? (mySnap.data() as any) : {}
        setUsedStorageBytes(Number(myData.usedStorageBytes || 0))

        const rawAdded: string[] = Array.isArray(myData.friends)
          ? myData.friends
          : Array.isArray(myData.addedUsers)
            ? myData.addedUsers
            : []

        addedIds = Array.from(
          new Set(
            rawAdded.filter(
              (id) => typeof id === 'string' && id.trim() && id !== currentUser.uid
            )
          )
        )
        await rebuildInboxList()
      }
    )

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

  // Lắng nghe cuộc gọi đến hai chiều + thông báo chuông cho currentUser
  useEffect(() => {
    if (!currentUser?.uid) return

    const qCalls = query(
      collection(db, 'calls'),
      where('calleeId', '==', currentUser.uid),
      where('status', '==', 'calling')
    )

    const unsubIncoming = onSnapshot(qCalls, async (snap) => {
      if (snap.empty) {
        stopRingTone()
        lastNotifiedCallIdRef.current = null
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

      const callModeLabel = cData.mode === 'video' ? 'video' : 'thoại'
      const callerDisplayName = cData.callerName || 'Thành viên'

      setIncomingCall({
        roomId: callDoc.id,
        callerId: cData.callerId,
        callerName: callerDisplayName,
        callerAvatar,
        mode: cData.mode === 'video' ? 'video' : 'audio',
        offer: cData.offer,
      })

      if (lastNotifiedCallIdRef.current !== callDoc.id) {
        lastNotifiedCallIdRef.current = callDoc.id
        playIncomingRingTone()
        try {
          if ('Notification' in window) {
            if (Notification.permission === 'granted') {
              new Notification(`Cuộc gọi ${callModeLabel} đến`, {
                body: `${callerDisplayName} đang gọi ${callModeLabel} cho bạn`,
              })
            } else if (Notification.permission === 'default') {
              Notification.requestPermission().catch(() => {})
            }
          }
        } catch {
          // Bỏ qua nếu thiết bị không hỗ trợ Notification
        }
      }
    })

    return () => {
      stopRingTone()
      unsubIncoming()
    }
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
          sender:
            data.senderId === currentUser.uid
              ? 'You'
              : data.sender || selectedUser.fullName,
          message: data.message,
          timestamp: data.timestamp?.toDate
            ? data.timestamp.toDate()
            : new Date(),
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
            [selectedUser.id]: {
              name: selectedUser.fullName,
              avatar: selectedUser.profile || '',
            },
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

  const recordStorageAfterUpload = async (
    fileBytes: number,
    customNotice?: string
  ) => {
    if (!currentUser?.uid) return
    const nextTotal = usedStorageBytes + fileBytes
    const usedMb = (nextTotal / (1024 * 1024)).toFixed(1)
    const limitMb = Math.round(STORAGE_SOFT_LIMIT_BYTES / (1024 * 1024))
    const isOverLimit = nextTotal > STORAGE_SOFT_LIMIT_BYTES

    setQuotaNoticeText(
      customNotice ||
        (isOverLimit
          ? `Bạn đã sử dụng ${usedMb} MB, vượt mốc miễn phí ${limitMb} MB. Vui lòng đăng ký thuê bao dung lượng lưu trữ để tiếp tục lưu trữ ổn định; hệ thống vẫn cho phép bạn gửi tệp hiện tại.`
          : `Dung lượng đang sử dụng: ${usedMb} MB / ${limitMb} MB miễn phí. Vui lòng đăng ký thuê bao dung lượng lưu trữ để mở rộng không gian; bạn vẫn có thể tiếp tục gửi tệp.`)
    )
    setShowQuotaModal(true)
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
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (files.length === 0 || !selectedUser?.id || !currentUser) return

    const selectedBatch = files.slice(0, MAX_IMAGES_PER_BATCH)
    const batchNotice =
      files.length > MAX_IMAGES_PER_BATCH
        ? `Mỗi lần gửi tối đa ${MAX_IMAGES_PER_BATCH} hình ảnh (đã gửi ${selectedBatch.length} ảnh đầu tiên). Vui lòng đăng ký thuê bao dung lượng lưu trữ để mở rộng; hệ thống vẫn cho phép gửi tiếp.`
        : undefined

    setUploading(true)
    try {
      let totalBatchBytes = 0
      for (const file of selectedBatch) {
        const storageRef = ref(
          storage,
          `chat_images/${currentUser.uid}/${Date.now()}_${file.name}`
        )
        await uploadBytes(storageRef, file)
        const downloadURL = await getDownloadURL(storageRef)
        totalBatchBytes += file.size
        await persistMessage(`[Hình ảnh]: ${downloadURL}`)
      }
      await recordStorageAfterUpload(totalBatchBytes, batchNotice)
    } catch (error) {
      console.error('Lỗi tải lên hình ảnh:', error)
      alert('Không thể tải ảnh lên Storage. Vui lòng kiểm tra quyền truy cập.')
    } finally {
      setUploading(false)
    }
  }

  const handleDocUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (files.length === 0 || !selectedUser?.id || !currentUser) return

    const videoFiles = files.filter((f) => f.type.startsWith('video/'))
    const docFiles = files.filter((f) => !f.type.startsWith('video/'))
    const allowedVideos = videoFiles.slice(0, MAX_VIDEOS_PER_BATCH)
    const selectedBatch = [...docFiles, ...allowedVideos]

    const batchNotice =
      videoFiles.length > MAX_VIDEOS_PER_BATCH
        ? `Mỗi lần gửi tối đa ${MAX_VIDEOS_PER_BATCH} video (đã gửi ${allowedVideos.length} video đầu tiên cùng tài liệu). Vui lòng đăng ký thuê bao dung lượng lưu trữ (mốc 300MB); bạn vẫn có thể tiếp tục gửi.`
        : undefined

    setUploading(true)
    try {
      let totalBatchBytes = 0
      for (const file of selectedBatch) {
        const folder = file.type.startsWith('video/')
          ? 'chat_videos'
          : 'chat_docs'
        const storageRef = ref(
          storage,
          `${folder}/${currentUser.uid}/${Date.now()}_${file.name}`
        )
        await uploadBytes(storageRef, file)
        const downloadURL = await getDownloadURL(storageRef)
        totalBatchBytes += file.size
        await persistMessage(`[Tài liệu]: ${file.name} - ${downloadURL}`)
      }
      await recordStorageAfterUpload(totalBatchBytes, batchNotice)
    } catch (error) {
      console.error('Lỗi tải lên tài liệu:', error)
      alert('Không thể tải tài liệu lên Storage. Vui lòng kiểm tra quyền truy cập.')
    } finally {
      setUploading(false)
    }
  }

  const attachRemoteStream = (
    stream: MediaStream,
    mode: 'audio' | 'video'
  ) => {
    remoteStreamRef.current = stream
    const hasVid =
      mode === 'video' &&
      stream.getVideoTracks().some((t) => t.readyState === 'live')
    setHasRemoteVideo(hasVid || mode === 'video')

    if (mode === 'video' && remoteVideoRef.current) {
      remoteVideoRef.current.srcObject = stream
      remoteVideoRef.current.play().catch(() => {})
    }
    if (remoteAudioRef.current) {
      remoteAudioRef.current.srcObject = stream
      remoteAudioRef.current.play().catch(() => {})
    }
  }

  // Phía gọi khởi tạo cuộc gọi WebRTC + Firestore signaling đồng bộ mọi thiết bị
  const startCall = async (mode: 'audio' | 'video') => {
    if (!selectedUser?.id || !currentUser?.uid) return

    try {
      cleanupCallListeners()
      stopMediaTracks()
      pendingCandidatesRef.current = []
      setHasRemoteVideo(false)

      const stream = await getDeviceMediaStream(mode)
      localStreamRef.current = stream

      setCallMode(mode)
      setCallPeerName(selectedUser.fullName)
      setCallStatus('Đang kết nối thiết bị...')
      setMicEnabled(stream.getAudioTracks().length > 0)
      setCamEnabled(mode === 'video' && stream.getVideoTracks().length > 0)

      setTimeout(() => attachStreamsToElements(mode), 50)

      const pc = new RTCPeerConnection(RTC_CONFIG)
      peerConnectionRef.current = pc
      stream.getTracks().forEach((track) => pc.addTrack(track, stream))
      tunePeerConnectionSmoothness(pc)

      pc.ontrack = (event) => {
        const incomingStream =
          event.streams[0] || new MediaStream([event.track])
        attachRemoteStream(incomingStream, mode)
        setCallStatus('Đã kết nối')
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

      const offer = await pc.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: mode === 'video',
      })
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

      setCallStatus(
        mode === 'video' ? 'Đang gọi video...' : 'Đang gọi thoại...'
      )

      const unsubDoc = onSnapshot(callDocRef, async (snap) => {
        const data = snap.data()
        if (!data) return
        if (data.answer && !pc.currentRemoteDescription) {
          await pc.setRemoteDescription(
            new RTCSessionDescription(data.answer)
          )
          tunePeerConnectionSmoothness(pc)
          await flushPendingCandidates(pc)
          setCallStatus('Đã kết nối')
        }
        if (data.status === 'rejected' || data.status === 'ended') {
          endCall(false)
        }
      })

      const unsubCand = onSnapshot(
        collection(callDocRef, 'candidates'),
        async (snap) => {
          for (const change of snap.docChanges()) {
            if (change.type === 'added') {
              const cData = change.doc.data()
              if (cData.from !== currentUser.uid && cData.candidate) {
                if (pc.remoteDescription) {
                  try {
                    await pc.addIceCandidate(
                      new RTCIceCandidate(cData.candidate)
                    )
                  } catch {
                    // Bỏ qua
                  }
                } else {
                  pendingCandidatesRef.current.push(cData.candidate)
                }
              }
            }
          }
        }
      )

      callUnsubsRef.current = [unsubDoc, unsubCand]
    } catch (err: any) {
      console.error('Lỗi khởi tạo cuộc gọi:', err)
      cleanupCallListeners()
      stopMediaTracks()
      setCallMode(null)
      setCallPeerName('')
      setCallStatus('')
      setHasRemoteVideo(false)
      alert(
        err?.name === 'NotAllowedError'
          ? 'Thiết bị chưa cấp quyền Camera/Micro. Hãy cho phép quyền trong cài đặt trình duyệt rồi thử lại.'
          : 'Không thể truy cập Camera/Micro trên thiết bị này.'
      )
    }
  }

  // Phía nhận nghe máy hai chiều trên mọi thiết bị (iPhone, iPad, Android, Laptop)
  const acceptIncomingCall = async () => {
    if (!incomingCall || !currentUser?.uid) return

    stopRingTone()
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
      setHasRemoteVideo(false)

      const stream = await getDeviceMediaStream(activeCall.mode)
      localStreamRef.current = stream

      setCallMode(activeCall.mode)
      setCallPeerName(activeCall.callerName)
      setCallStatus('Đang kết nối...')
      setMicEnabled(stream.getAudioTracks().length > 0)
      setCamEnabled(
        activeCall.mode === 'video' && stream.getVideoTracks().length > 0
      )

      setTimeout(() => attachStreamsToElements(activeCall.mode), 50)

      const pc = new RTCPeerConnection(RTC_CONFIG)
      peerConnectionRef.current = pc
      stream.getTracks().forEach((track) => pc.addTrack(track, stream))
      tunePeerConnectionSmoothness(pc)

      pc.ontrack = (event) => {
        const incomingStream =
          event.streams[0] || new MediaStream([event.track])
        attachRemoteStream(incomingStream, activeCall.mode)
        setCallStatus('Đã kết nối')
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

      await pc.setRemoteDescription(
        new RTCSessionDescription(activeCall.offer)
      )
      tunePeerConnectionSmoothness(pc)
      await flushPendingCandidates(pc)

      const answer = await pc.createAnswer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: activeCall.mode === 'video',
      })
      await pc.setLocalDescription(answer)

      await setDoc(
        callDocRef,
        {
          answer: { type: answer.type, sdp: answer.sdp },
          status: 'active',
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      )

      setCallStatus('Đã kết nối')

      const unsubDoc = onSnapshot(callDocRef, (snap) => {
        const data = snap.data()
        if (!data) return
        if (data.status === 'ended' || data.status === 'rejected') {
          endCall(false)
        }
      })

      const unsubCand = onSnapshot(
        collection(callDocRef, 'candidates'),
        async (snap) => {
          for (const change of snap.docChanges()) {
            if (change.type === 'added') {
              const cData = change.doc.data()
              if (cData.from !== currentUser.uid && cData.candidate) {
                if (pc.remoteDescription) {
                  try {
                    await pc.addIceCandidate(
                      new RTCIceCandidate(cData.candidate)
                    )
                  } catch {
                    // Bỏ qua
                  }
                } else {
                  pendingCandidatesRef.current.push(cData.candidate)
                }
              }
            }
          }
        }
      )

      callUnsubsRef.current = [unsubDoc, unsubCand]
    } catch (err: any) {
      console.error('Lỗi khi nhận cuộc gọi:', err)
      cleanupCallListeners()
      stopMediaTracks()
      setCallMode(null)
      setCallPeerName('')
      setCallStatus('')
      setHasRemoteVideo(false)
      alert(
        err?.name === 'NotAllowedError'
          ? 'Thiết bị chưa cấp quyền Camera/Micro để nghe máy.'
          : 'Không thể mở Camera/Micro khi nhận cuộc gọi.'
      )
    }
  }

  const handleRemoveFriend = async () => {
    if (!selectedUser?.id || !currentUser?.uid) return
    setShowOptionsMenu(false)
    const targetId = selectedUser.id
    const targetName = selectedUser.fullName

    try {
      await setDoc(
        doc(db, 'users', currentUser.uid),
        {
          friends: arrayRemove(targetId),
          addedUsers: arrayRemove(targetId),
        },
        { merge: true }
      )
      setConversations((prev) => prev.filter((item) => item.id !== targetId))
      if (selectedUser.id === targetId) {
        setSelectedUser(null)
        setMobileSelectedUser(null)
      }
      alert(`Đã xóa ${targetName} khỏi danh sách trò chuyện của bạn.`)
    } catch (error) {
      console.error('Lỗi xóa khỏi danh sách:', error)
      alert('Không thể xóa người này khỏi danh sách.')
    }
  }

  const handleClearHistory = async () => {
    if (!selectedUser?.id || !currentUser?.uid) return
    setShowOptionsMenu(false)
    const chatId = getRoomId(currentUser.uid, selectedUser.id)
    try {
      const msgSnap = await getDocs(
        collection(db, 'conversations', chatId, 'messages')
      )
      await Promise.all(msgSnap.docs.map((d) => deleteDoc(d.ref)))
      await setDoc(
        doc(db, 'conversations', chatId),
        { lastMessage: '', lastSenderId: '' },
        { merge: true }
      )
      setRealtimeMessages([])
      alert('Đã xóa lịch sử trò chuyện.')
    } catch (error) {
      console.error('Lỗi xóa lịch sử:', error)
      alert('Không thể xóa lịch sử lúc này.')
    }
  }

  const handleDeleteAccountData = async () => {
    if (!currentUser?.uid) return
    setShowOptionsMenu(false)
    const ok = window.confirm(
      'Cảnh báo: Thao tác này sẽ xóa toàn bộ danh sách kết nối và dữ liệu hồ sơ trò chuyện của bạn trên hệ thống. Bạn có chắc chắn không?'
    )
    if (!ok) return

    try {
      await deleteDoc(doc(db, 'users', currentUser.uid))
      setConversations([])
      setSelectedUser(null)
      setMobileSelectedUser(null)
      setRealtimeMessages([])
      alert('Đã xóa dữ liệu tài khoản trên hệ thống.')
    } catch (error) {
      console.error('Lỗi xóa dữ liệu tài khoản:', error)
      alert('Không thể xóa dữ liệu tài khoản lúc này.')
    }
  }

  const filteredConversationList = conversations.filter((u) =>
    u.fullName.toLowerCase().includes(search.trim().toLowerCase())
  )

  const renderMessageBody = (rawText: string) => {
    const imgMatch = rawText.match(/^\[Hình ảnh\]:\s*(https?:\/\/\S+)$/)
    if (imgMatch) {
      return (
        <a
          href={imgMatch[1]}
          target='_blank'
          rel='noopener noreferrer'
          className='block'
        >
          <img
            src={imgMatch[1]}
            alt='Hình ảnh đính kèm'
            className='max-h-64 max-w-full rounded-lg border object-contain'
          />
        </a>
      )
    }

    const docMatch = rawText.match(
      /^\[Tài liệu\]:\s*(.+?)\s*-\s*(https?:\/\/\S+)$/
    )
    if (docMatch) {
      return (
        <a
          href={docMatch[2]}
          target='_blank'
          rel='noopener noreferrer'
          className='inline-flex items-center gap-1.5 underline underline-offset-2'
        >
          <Paperclip className='size-3.5 shrink-0' />
          <span className='break-all'>{docMatch[1]}</span>
        </a>
      )
    }

    return <span>{rawText}</span>
  }

  const activePeerName =
    callPeerName || selectedUser?.fullName || 'Thành viên'
  const activePeerAvatar = selectedUser?.profile || ''

  return (
    <Fragment>
      <Header>
        <Search />
        <div className='ms-auto flex items-center space-x-4'>
          <ThemeSwitch />
          <ConfigDrawer />
          <ProfileDropdown />
        </div>
      </Header>

      <Main fixed>
        <audio ref={remoteAudioRef} autoPlay playsInline className='hidden' />

        {/* Chuông / Thông báo cuộc gọi đến hai chiều trên mọi thiết bị */}
        {incomingCall && (
          <div className='fixed inset-x-3 top-16 z-50 mx-auto flex max-w-md items-center justify-between gap-3 rounded-xl border border-purple-600/40 bg-card p-3.5 shadow-xl sm:inset-x-auto sm:right-6 sm:top-20'>
            <div className='flex min-w-0 items-center gap-3'>
              <Avatar className='size-11 shrink-0 border border-purple-500/30'>
                <AvatarImage
                  src={incomingCall.callerAvatar}
                  alt={incomingCall.callerName}
                />
                <AvatarFallback>
                  {getDisplayNameInitials(incomingCall.callerName)}
                </AvatarFallback>
              </Avatar>
              <div className='min-w-0'>
                <p className='flex items-center gap-1.5 text-sm font-semibold text-foreground'>
                  <PhoneIncoming className='size-4 shrink-0 animate-bounce text-purple-600' />
                  <span className='truncate'>{incomingCall.callerName}</span>
                </p>
                <p className='text-xs text-muted-foreground'>
                  Đang gọi {incomingCall.mode === 'video' ? 'video' : 'thoại'}{' '}
                  cho bạn...
                </p>
              </div>
            </div>
            <div className='flex shrink-0 items-center gap-2'>
              <Button
                size='sm'
                onClick={acceptIncomingCall}
                className='h-8 rounded-full bg-purple-600 px-3 text-xs text-white hover:bg-purple-700'
              >
                Nghe máy
              </Button>
              <Button
                size='sm'
                variant='destructive'
                onClick={rejectIncomingCall}
                className='h-8 rounded-full px-3 text-xs'
              >
                Từ chối
              </Button>
            </div>
          </div>
        )}

        {/* Khung gọi thoại / gọi video cân đối, vừa mắt trên mọi thiết bị */}
        {callMode && (
          <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 sm:p-6'>
            <div className='flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-purple-500/30 bg-zinc-950 text-white shadow-2xl'>
              {/* Thanh trạng thái cuộc gọi */}
              <div className='flex items-center justify-between border-b border-white/10 px-4 py-2.5 text-xs sm:px-5 sm:text-sm'>
                <div className='flex min-w-0 items-center gap-2'>
                  <span className='inline-block size-2 shrink-0 rounded-full bg-emerald-400' />
                  <span className='truncate font-semibold'>
                    {activePeerName}
                  </span>
                  <span className='shrink-0 text-white/70'>
                    · {callStatus} ({formatDuration(callSeconds)})
                  </span>
                </div>
                <Button
                  type='button'
                  size='icon'
                  variant='ghost'
                  onClick={() => endCall(true)}
                  className='size-8 rounded-full text-white/80 hover:bg-white/10 hover:text-white'
                  title='Đóng cuộc gọi'
                >
                  <X className='size-4' />
                </Button>
              </div>

              {/* Khu vực hiển thị hình ảnh/âm thanh */}
              <div className='relative flex min-h-[300px] flex-1 items-center justify-center overflow-hidden bg-zinc-900 sm:min-h-[380px] lg:max-h-[62vh]'>
                {callMode === 'video' ? (
                  <>
                    <video
                      ref={remoteVideoRef}
                      autoPlay
                      playsInline
                      className={cn(
                        'max-h-[62vh] w-full object-contain',
                        !hasRemoteVideo && 'hidden'
                      )}
                    />

                    {!hasRemoteVideo && (
                      <div className='flex flex-col items-center gap-2.5 px-4 text-center'>
                        <Avatar className='size-20 border-2 border-purple-400/50'>
                          <AvatarImage
                            src={activePeerAvatar}
                            alt={activePeerName}
                          />
                          <AvatarFallback className='text-lg text-zinc-900'>
                            {getDisplayNameInitials(activePeerName)}
                          </AvatarFallback>
                        </Avatar>
                        <p className='text-sm font-medium text-white/90'>
                          {activePeerName}
                        </p>
                        <p className='text-xs text-white/65'>{callStatus}</p>
                      </div>
                    )}

                    {/* Khung cam của mình nằm gọn góc dưới bên phải, không che mặt */}
                    <div className='absolute right-3 bottom-3 h-24 w-32 overflow-hidden rounded-xl border border-white/25 bg-black shadow-lg sm:right-4 sm:bottom-4 sm:h-28 sm:w-40'>
                      <video
                        ref={localVideoRef}
                        autoPlay
                        playsInline
                        muted
                        className={cn(
                          'h-full w-full -scale-x-100 object-cover',
                          !camEnabled && 'hidden'
                        )}
                      />
                      {!camEnabled && (
                        <div className='flex h-full w-full items-center justify-center text-[11px] text-white/70'>
                          Cam đang tắt
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className='flex flex-col items-center gap-3 px-4 py-8 text-center'>
                    <Avatar className='size-24 border-2 border-purple-400/50'>
                      <AvatarImage
                        src={activePeerAvatar}
                        alt={activePeerName}
                      />
                      <AvatarFallback className='text-xl text-zinc-900'>
                        {getDisplayNameInitials(activePeerName)}
                      </AvatarFallback>
                    </Avatar>
                    <p className='text-lg font-semibold'>{activePeerName}</p>
                    <p className='text-sm text-white/70'>
                      {callStatus} · {formatDuration(callSeconds)}
                    </p>
                  </div>
                )}
              </div>

              {/* Cụm nút điều khiển cuộc gọi */}
              <div className='flex items-center justify-center gap-3 border-t border-white/10 bg-zinc-950 px-4 py-3.5'>
                <Button
                  type='button'
                  size='icon'
                  variant='secondary'
                  onClick={toggleMic}
                  className={cn(
                    'size-11 rounded-full',
                    !micEnabled &&
                      'bg-amber-500 text-white hover:bg-amber-600'
                  )}
                  title={micEnabled ? 'Tắt micro' : 'Bật micro'}
                >
                  {micEnabled ? (
                    <Mic className='size-5' />
                  ) : (
                    <MicOff className='size-5' />
                  )}
                </Button>

                {callMode === 'video' && (
                  <Button
                    type='button'
                    size='icon'
                    variant='secondary'
                    onClick={toggleCam}
                    className={cn(
                      'size-11 rounded-full',
                      !camEnabled &&
                        'bg-amber-500 text-white hover:bg-amber-600'
                    )}
                    title={camEnabled ? 'Tắt camera' : 'Bật camera'}
                  >
                    {camEnabled ? (
                      <Video className='size-5' />
                    ) : (
                      <VideoOff className='size-5' />
                    )}
                  </Button>
                )}

                <Button
                  type='button'
                  size='icon'
                  variant='destructive'
                  onClick={() => endCall(true)}
                  className='size-11 rounded-full'
                  title='Kết thúc cuộc gọi'
                >
                  <PhoneOff className='size-5' />
                </Button>
              </div>
            </div>
          </div>
        )}

        <section className='flex h-full gap-6'>
          {/* Cột danh sách hội thoại */}
          <div
            className={cn(
              'flex w-full flex-col gap-2 sm:w-80 lg:w-96',
              mobileSelectedUser && 'hidden sm:flex'
            )}
          >
            <div className='sticky top-0 z-10 flex flex-col gap-3 rounded-md border border-purple-600/30 bg-background p-3 shadow-xs dark:border-purple-400/30'>
              <div className='flex items-center justify-between'>
                <div className='flex items-center gap-2'>
                  <h1 className='text-2xl font-bold'>Tin nhắn</h1>
                  <MessagesSquare className='size-5 text-purple-600' />
                </div>

                <Button
                  size='icon'
                  variant='outline'
                  onClick={() => setCreateConversationDialog(true)}
                  className='rounded-lg border-purple-600/35 transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  title='Tìm & kết nối thành viên mới'
                >
                  <Edit className='size-4' />
                </Button>
              </div>

              <label className='flex h-10 w-full items-center gap-2 rounded-md border border-input bg-background px-3 focus-within:ring-1 focus-within:ring-ring'>
                <SearchIcon className='size-4 shrink-0 opacity-50' />
                <input
                  type='text'
                  className='w-full bg-transparent text-sm placeholder:text-muted-foreground focus-visible:outline-hidden'
                  placeholder='Tìm kiếm trong danh sách...'
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
            </div>

            <ScrollArea className='-mx-1 h-full p-1'>
              {filteredConversationList.length === 0 ? (
                <div className='flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-purple-600/30 p-6 text-center'>
                  <p className='text-sm text-muted-foreground'>
                    Chưa có cuộc trò chuyện hoặc bạn bè nào. Hãy bấm nút viết
                    tin nhắn để tìm và kết nối thành viên.
                  </p>
                  <Button
                    type='button'
                    onClick={() => setCreateConversationDialog(true)}
                    className='gap-1.5 bg-purple-600 text-white hover:bg-purple-700'
                  >
                    <Plus className='size-4' />
                    <span>Kết nối thành viên</span>
                  </Button>
                </div>
              ) : (
                filteredConversationList.map((chatUsr) => {
                  const isSelected = selectedUser?.id === chatUsr.id
                  const previewText = chatUsr.lastMessageText
                    ? chatUsr.lastMessageText.startsWith('[Hình ảnh]:')
                      ? 'Đã gửi một hình ảnh'
                      : chatUsr.lastMessageText.startsWith('[Tài liệu]:')
                        ? 'Đã gửi một tài liệu'
                        : chatUsr.lastMessageText
                    : 'Bắt đầu trò chuyện'

                  return (
                    <Fragment key={chatUsr.id}>
                      <button
                        type='button'
                        onClick={() => {
                          setSelectedUser(chatUsr)
                          setMobileSelectedUser(chatUsr)
                          setConversations((prev) =>
                            prev.map((c) =>
                              c.id === chatUsr.id
                                ? { ...c, hasUnread: false }
                                : c
                            )
                          )
                          markAsRead(chatUsr.id)
                        }}
                        className={cn(
                          'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2.5 text-start text-sm transition-colors hover:bg-accent/70',
                          isSelected && 'bg-muted'
                        )}
                      >
                        <div className='flex min-w-0 items-center gap-3'>
                          <Avatar className='size-10 shrink-0'>
                            <AvatarImage
                              src={chatUsr.profile}
                              alt={chatUsr.fullName}
                            />
                            <AvatarFallback>
                              {getDisplayNameInitials(chatUsr.fullName)}
                            </AvatarFallback>
                          </Avatar>
                          <div className='min-w-0'>
                            <div className='flex items-center gap-2'>
                              <span
                                className={cn(
                                  'truncate font-medium',
                                  chatUsr.hasUnread &&
                                    'font-bold text-purple-700 dark:text-purple-300'
                                )}
                              >
                                {chatUsr.fullName}
                              </span>
                              {chatUsr.hasUnread && (
                                <span className='inline-block size-2 shrink-0 rounded-full bg-purple-600' />
                              )}
                            </div>
                            <p
                              className={cn(
                                'truncate text-xs',
                                chatUsr.hasUnread
                                  ? 'font-semibold text-foreground'
                                  : 'text-muted-foreground'
                              )}
                            >
                              {previewText}
                            </p>
                          </div>
                        </div>

                        {chatUsr.lastMessageAt && (
                          <span className='shrink-0 text-[11px] text-muted-foreground'>
                            {format(chatUsr.lastMessageAt, 'HH:mm')}
                          </span>
                        )}
                      </button>
                      <Separator className='my-1' />
                    </Fragment>
                  )
                })
              )}
            </ScrollArea>
          </div>

          {/* Khung nội dung tin nhắn chính */}
          {selectedUser ? (
            <div
              className={cn(
                'flex flex-1 flex-col rounded-xl border border-purple-600/30 bg-card shadow-xs dark:border-purple-400/30',
                mobileSelectedUser ? 'flex' : 'hidden sm:flex'
              )}
            >
              {/* Header hội thoại + nút gọi thoại / gọi video */}
              <div className='flex items-center justify-between border-b px-4 py-3'>
                <div className='flex min-w-0 items-center gap-3'>
                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    className='sm:hidden'
                    onClick={() => setMobileSelectedUser(null)}
                  >
                    <ArrowLeft className='size-4' />
                  </Button>
                  <Avatar className='size-10 shrink-0'>
                    <AvatarImage
                      src={selectedUser.profile}
                      alt={selectedUser.fullName}
                    />
                    <AvatarFallback>
                      {getDisplayNameInitials(selectedUser.fullName)}
                    </AvatarFallback>
                  </Avatar>
                  <div className='min-w-0'>
                    <p className='truncate text-sm font-semibold'>
                      {selectedUser.fullName}
                    </p>
                    <p className='text-xs text-muted-foreground'>
                      {selectedUser.title || 'Trực tuyến'}
                    </p>
                  </div>
                </div>

                <div className='relative flex items-center gap-1.5'>
                  <Button
                    type='button'
                    size='icon'
                    variant='outline'
                    onClick={() => startCall('audio')}
                    className='rounded-full border-purple-600/35 transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                    title='Gọi thoại'
                  >
                    <Phone className='size-4' />
                  </Button>
                  <Button
                    type='button'
                    size='icon'
                    variant='outline'
                    onClick={() => startCall('video')}
                    className='rounded-full border-purple-600/35 transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                    title='Gọi video'
                  >
                    <Video className='size-4' />
                  </Button>

                  <Button
                    type='button'
                    size='icon'
                    variant='ghost'
                    onClick={() => setShowOptionsMenu((prev) => !prev)}
                    className='rounded-full'
                    title='Tùy chọn'
                  >
                    <MoreVertical className='size-4' />
                  </Button>

                  {showOptionsMenu && (
                    <div
                      ref={optionsMenuRef}
                      className='absolute top-11 right-0 z-30 w-56 rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg'
                    >
                      <button
                        type='button'
                        onClick={handleRemoveFriend}
                        className='flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent'
                      >
                        <UserMinus className='size-4 text-amber-600' />
                        <span>Xóa khỏi danh sách trò chuyện</span>
                      </button>
                      <button
                        type='button'
                        onClick={handleClearHistory}
                        className='flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent'
                      >
                        <Trash2 className='size-4 text-rose-600' />
                        <span>Xóa lịch sử tin nhắn</span>
                      </button>
                      <Separator className='my-1' />
                      <button
                        type='button'
                        onClick={handleDeleteAccountData}
                        className='flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs text-destructive hover:bg-destructive/10'
                      >
                        <UserCheck className='size-4' />
                        <span>Xóa dữ liệu hồ sơ chat</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Danh sách tin nhắn */}
              <div className='flex-1 space-y-3 overflow-y-auto p-4'>
                {realtimeMessages.length === 0 ? (
                  <div className='flex h-full items-center justify-center text-center text-sm text-muted-foreground'>
                    Chưa có tin nhắn nào. Hãy gửi lời chào hoặc gọi trực tiếp
                    cho {selectedUser.fullName}.
                  </div>
                ) : (
                  realtimeMessages.map((msg, idx) => {
                    const isMine = msg.sender === 'You'
                    return (
                      <div
                        key={idx}
                        className={cn(
                          'flex flex-col gap-1',
                          isMine ? 'items-end' : 'items-start'
                        )}
                      >
                        <div
                          className={cn(
                            'max-w-[82%] rounded-2xl px-3.5 py-2 text-sm break-words shadow-2xs sm:max-w-[70%]',
                            isMine
                              ? 'rounded-br-none bg-purple-600 text-white'
                              : 'rounded-bl-none border border-purple-600/20 bg-muted text-foreground'
                          )}
                        >
                          {renderMessageBody(msg.message)}
                        </div>
                        <span className='px-1 text-[10px] text-muted-foreground'>
                          {msg.timestamp
                            ? format(new Date(msg.timestamp), 'HH:mm')
                            : ''}
                        </span>
                      </div>
                    )
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Thanh nhập tin nhắn + đính kèm ảnh / tài liệu */}
              <form
                onSubmit={handleSendMessage}
                className='flex items-center gap-2 border-t p-3'
              >
                <input
                  ref={imageInputRef}
                  type='file'
                  accept='image/*'
                  multiple
                  className='hidden'
                  onChange={handleImageUpload}
                />
                <input
                  ref={docInputRef}
                  type='file'
                  accept='.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,video/*'
                  multiple
                  className='hidden'
                  onChange={handleDocUpload}
                />

                <Button
                  type='button'
                  size='icon'
                  variant='outline'
                  disabled={uploading}
                  onClick={() => imageInputRef.current?.click()}
                  className='shrink-0 rounded-lg border-purple-600/35 transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  title='Gửi hình ảnh'
                >
                  <ImagePlus className='size-4' />
                </Button>

                <Button
                  type='button'
                  size='icon'
                  variant='outline'
                  disabled={uploading}
                  onClick={() => docInputRef.current?.click()}
                  className='shrink-0 rounded-lg border-purple-600/35 transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                  title='Gửi tài liệu hoặc video'
                >
                  <Paperclip className='size-4' />
                </Button>

                <input
                  type='text'
                  value={inputMessage}
                  onChange={(e) => setInputMessage(e.target.value)}
                  placeholder={
                    uploading ? 'Đang tải tệp lên...' : 'Nhập tin nhắn...'
                  }
                  disabled={uploading}
                  className='h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3.5 text-sm focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden'
                />

                <Button
                  type='submit'
                  variant='outline'
                  disabled={uploading || !inputMessage.trim()}
                  className='h-10 shrink-0 gap-1.5 border-purple-600/40 bg-background px-4 text-sm font-medium text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                >
                  <Send className='size-4' />
                  <span className='hidden sm:inline'>Gửi</span>
                </Button>
              </form>
            </div>
          ) : (
            <div className='hidden flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-purple-600/30 bg-card p-6 text-center shadow-xs dark:border-purple-400/30 sm:flex'>
              <MessagesSquare className='size-12 text-purple-500/70' />
              <h2 className='text-lg font-semibold'>
                Chọn một cuộc trò chuyện
              </h2>
              <p className='max-w-sm text-sm text-muted-foreground'>
                Chọn thành viên ở danh sách bên trái để nhắn tin, gửi ảnh/tài
                liệu hoặc gọi thoại / gọi video trực tiếp.
              </p>
            </div>
          )}
        </section>

        {/* Modal cảnh báo thuê bao dung lượng lưu trữ */}
        {showQuotaModal && (
          <div className='fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4'>
            <div className='w-full max-w-md space-y-4 rounded-xl border border-purple-600/30 bg-card p-5 shadow-xl'>
              <h3 className='text-base font-semibold text-purple-700 dark:text-purple-300'>
                Thông báo dung lượng lưu trữ
              </h3>
              <p className='text-sm leading-relaxed text-muted-foreground'>
                {quotaNoticeText}
              </p>
              <div className='flex justify-end gap-2'>
                <Button
                  type='button'
                  variant='outline'
                  onClick={() => setShowQuotaModal(false)}
                >
                  Tiếp tục dùng
                </Button>
                <Button
                  type='button'
                  className='bg-purple-600 text-white hover:bg-purple-700'
                  onClick={() => {
                    setShowQuotaModal(false)
                    window.location.href = STORAGE_PLAN_URL
                  }}
                >
                  Thuê bao dung lượng
                </Button>
              </div>
            </div>
          </div>
        )}

        <NewChat
          users={conversations}
          open={createConversationDialogOpened}
          onOpenChange={setCreateConversationDialog}
          onSelectNewChat={(chatData) => {
            setSelectedUser(chatData)
            setMobileSelectedUser(chatData)
          }}
        />
      </Main>
    </Fragment>
  )
}
