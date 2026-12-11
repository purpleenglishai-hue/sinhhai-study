import { useState, useEffect } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  User,
  Mail,
  CreditCard,
  Calendar,
  CheckCircle2,
  Award,
  BookOpen,
  Users,
  CheckSquare,
  Sparkles,
  ArrowRight,
} from 'lucide-react'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { ConfigDrawer } from '@/components/config-drawer'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { getDisplayNameInitials } from '@/lib/utils'

// Import Firebase thực tế
import { auth, db } from '@/firebase'
import { doc, getDoc, collection, getDocs, query, where } from 'firebase/firestore'

function formatExpiryDate(rawExpiry?: string): string {
  if (!rawExpiry) return 'Chưa có thời hạn'
  const parsed = new Date(rawExpiry)
  if (Number.isNaN(parsed.getTime())) return rawExpiry
  return parsed.toLocaleDateString('vi-VN')
}

export function Settings() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<any>(auth.currentUser)
  const [userData, setUserData] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  // Trạng thái thống kê thực tế lấy hoàn toàn từ hạ tầng
  const [stats, setStats] = useState({
    storageCount: 0,
    friendsCount: 0,
    completedTasks: 0,
  })

  useEffect(() => {
    const unsubscribe = auth.onAuthStateChanged(async (user) => {
      setCurrentUser(user)
      if (user) {
        try {
          // 1. Lấy thông tin user từ collection 'users'
          const userDocRef = doc(db, 'users', user.uid)
          const userDocSnap = await getDoc(userDocRef)
          if (userDocSnap.exists()) {
            setUserData(userDocSnap.data())
          }

          // 2. Lấy số lượng bạn bè thực tế (tổng số user khác trên hệ thống)
          const usersSnapshot = await getDocs(collection(db, 'users'))
          const realFriendsCount = Math.max(usersSnapshot.size - 1, 0)

          // 3. Lấy số lượng tài liệu thực tế từ collection 'files' của user
          let realStorageCount = 0
          try {
            const filesQuery = query(
              collection(db, 'files'),
              where('userId', '==', user.uid)
            )
            const filesSnap = await getDocs(filesQuery)
            realStorageCount = filesSnap.size
          } catch {
            realStorageCount = userDocSnap.data()?.filesCount || 0
          }

          // 4. Lấy số nhiệm vụ đã hoàn thành thực tế
          let realTasksCount = 0
          try {
            const tasksQuery = query(
              collection(db, 'tasks'),
              where('userId', '==', user.uid),
              where('status', '==', 'completed')
            )
            const tasksSnap = await getDocs(tasksQuery)
            realTasksCount = tasksSnap.size
          } catch {
            realTasksCount = userDocSnap.data()?.completedTasksCount || 0
          }

          setStats({
            storageCount: realStorageCount,
            friendsCount: realFriendsCount,
            completedTasks: realTasksCount,
          })
        } catch (error) {
          console.error('Lỗi đồng bộ dữ liệu người dùng:', error)
        }
      }
      setLoading(false)
    })
    return () => unsubscribe()
  }, [])

  const displayName =
    userData?.fullName ||
    currentUser?.displayName ||
    currentUser?.email?.split('@')[0] ||
    'Thành viên sinhHAI'
  const email = currentUser?.email || userData?.email || 'Chưa cập nhật email'
  const avatarUrl =
    userData?.profile || userData?.photoURL || currentUser?.photoURL || ''
  const roleTitle =
    email === 'purpleenglishai@gmail.com'
      ? 'Quản trị viên Hệ thống'
      : 'Thành viên Học tập'

  const sub = userData?.subscription
  const hasActiveSubscription = Boolean(sub?.planName)
  const subscriptionPlan = sub?.planName
    ? sub.addonName
      ? `${sub.planName} + ${sub.addonName}`
      : sub.planName
    : 'Chưa nâng cấp gói'
  const subscriptionStatus = hasActiveSubscription
    ? 'Đang hoạt động'
    : 'Chưa kích hoạt'
  const expiryDate = hasActiveSubscription
    ? formatExpiryDate(sub?.expiresAt)
    : 'Chưa có hạn dùng'

  const aiCreditsMonthly = Number(sub?.aiCreditsMonthly || 0)
  const aiCreditsRemaining = Number(
    sub?.aiCreditsRemaining ?? sub?.aiCreditsMonthly ?? 0
  )
  const storageQuotaGb = Number(sub?.storageQuotaGb || 0)

  return (
    <>
      <Header>
        <Search className='me-auto' />
        <ThemeSwitch />
        <ConfigDrawer />
        <ProfileDropdown />
      </Header>

      <Main className='h-full overflow-y-auto pb-16'>
        <div className='mx-auto max-w-4xl space-y-6'>
          <div className='space-y-1 pt-2'>
            <h1 className='flex items-center gap-2 text-2xl font-bold tracking-tight text-purple-700 dark:text-purple-300 md:text-3xl'>
              <User className='size-8 text-purple-600' /> Tài khoản của tôi
            </h1>
            <p className='text-sm text-muted-foreground'>
              Hồ sơ học tập, kho tài liệu cá nhân và trạng thái gói cước trên nền
              tảng sinhhai.com.
            </p>
          </div>

          <Separator className='my-4' />

          {loading ? (
            <div className='flex items-center justify-center py-20 text-muted-foreground'>
              Đang đồng bộ dữ liệu tài khoản từ hạ tầng...
            </div>
          ) : (
            <div className='grid gap-6 pb-12 md:grid-cols-3'>
              {/* Cột trái: Thẻ đại diện cá nhân */}
              <div className='flex h-fit flex-col items-center space-y-4 rounded-xl border border-purple-600/30 bg-card p-6 text-center shadow-xs dark:border-purple-400/30'>
                <Avatar className='size-24 border-4 border-purple-200 shadow-md'>
                  <AvatarImage src={avatarUrl} alt={displayName} />
                  <AvatarFallback className='bg-purple-100 text-2xl font-bold text-purple-700'>
                    {getDisplayNameInitials(displayName) || 'SH'}
                  </AvatarFallback>
                </Avatar>

                <div className='space-y-1'>
                  <h2 className='text-lg font-semibold'>{displayName}</h2>
                  <p className='text-xs text-muted-foreground'>{email}</p>
                </div>

                <div className='inline-flex items-center gap-1.5 rounded-full border border-purple-200 bg-purple-50 px-3 py-1 text-xs font-medium text-purple-700'>
                  <Award size={14} /> {roleTitle}
                </div>
              </div>

              {/* Cột phải: Thông tin hồ sơ, Thống kê & Gói cước */}
              <div className='space-y-6 md:col-span-2'>
                <div className='grid grid-cols-3 gap-4'>
                  <div className='space-y-1 rounded-xl border border-purple-600/30 bg-card p-4 text-center shadow-xs dark:border-purple-400/30'>
                    <div className='flex justify-center text-purple-600'>
                      <BookOpen size={20} />
                    </div>
                    <span className='block text-2xl font-bold'>
                      {stats.storageCount}
                    </span>
                    <span className='block text-xs text-muted-foreground'>
                      Tài liệu trong Kho
                    </span>
                  </div>
                  <div className='space-y-1 rounded-xl border border-purple-600/30 bg-card p-4 text-center shadow-xs dark:border-purple-400/30'>
                    <div className='flex justify-center text-purple-600'>
                      <Users size={20} />
                    </div>
                    <span className='block text-2xl font-bold'>
                      {stats.friendsCount}
                    </span>
                    <span className='block text-xs text-muted-foreground'>
                      Bạn bè kết nối
                    </span>
                  </div>
                  <div className='space-y-1 rounded-xl border border-purple-600/30 bg-card p-4 text-center shadow-xs dark:border-purple-400/30'>
                    <div className='flex justify-center text-purple-600'>
                      <CheckSquare size={20} />
                    </div>
                    <span className='block text-2xl font-bold'>
                      {stats.completedTasks}
                    </span>
                    <span className='block text-xs text-muted-foreground'>
                      Nhiệm vụ hoàn thành
                    </span>
                  </div>
                </div>

                <div className='space-y-4 rounded-xl border border-purple-600/30 bg-card p-6 shadow-xs dark:border-purple-400/30'>
                  <h3 className='flex items-center gap-2 text-base font-semibold text-purple-700 dark:text-purple-300'>
                    <User size={18} /> Thông tin Cá nhân
                  </h3>
                  <Separator />
                  <div className='grid grid-cols-1 gap-4 text-sm sm:grid-cols-2'>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Họ và tên
                      </span>
                      <span className='font-medium'>{displayName}</span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Email đăng nhập
                      </span>
                      <span className='flex items-center gap-1 font-medium'>
                        <Mail size={14} className='text-slate-400' /> {email}
                      </span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Không gian học tập
                      </span>
                      <span className='font-medium text-purple-600'>
                        sinhHAI Workspace
                      </span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Trạng thái kết nối
                      </span>
                      <span className='font-medium text-emerald-600'>
                        Đang trực tuyến (Online)
                      </span>
                    </div>
                  </div>
                </div>

                {/* Gói cước & Đăng ký đồng bộ từ Firestore */}
                <div className='space-y-4 rounded-xl border border-purple-600/30 bg-card p-6 shadow-xs dark:border-purple-400/30'>
                  <div className='flex flex-wrap items-center justify-between gap-2'>
                    <h3 className='flex items-center gap-2 text-base font-semibold text-purple-700 dark:text-purple-300'>
                      <CreditCard size={18} /> Gói cước & Bản quyền
                    </h3>
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      onClick={() => navigate({ to: '/pricing' as any })}
                      className='gap-1.5 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                    >
                      <Sparkles className='size-3.5' />
                      <span>{hasActiveSubscription ? 'Đổi / Mở rộng gói' : 'Chọn gói dịch vụ'}</span>
                      <ArrowRight className='size-3.5' />
                    </Button>
                  </div>
                  <Separator />
                  <div className='grid grid-cols-1 gap-4 text-sm sm:grid-cols-2'>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Gói dịch vụ hiện tại
                      </span>
                      <span className='mt-0.5 flex items-center gap-1 font-semibold text-purple-700 dark:text-purple-300'>
                        <CheckCircle2 size={16} /> {subscriptionPlan}
                      </span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Trạng thái kích hoạt
                      </span>
                      <span
                        className={`mt-0.5 inline-block rounded px-2 py-0.5 text-xs font-semibold ${
                          hasActiveSubscription
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {subscriptionStatus}
                      </span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Thời hạn sử dụng
                      </span>
                      <span className='mt-0.5 flex items-center gap-1 font-medium'>
                        <Calendar size={14} className='text-slate-400' />{' '}
                        {expiryDate}
                      </span>
                    </div>
                    <div>
                      <span className='block text-xs text-muted-foreground'>
                        Hạn mức AI & Kho lưu trữ
                      </span>
                      <span className='mt-0.5 block font-medium text-foreground'>
                        {hasActiveSubscription
                          ? `${aiCreditsRemaining.toLocaleString('vi-VN')}/${aiCreditsMonthly.toLocaleString('vi-VN')} Credit AI · ${storageQuotaGb} GB Storage`
                          : 'Chưa có hạn mức gói trả phí'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </Main>
    </>
  )
}
