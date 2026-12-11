import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  Loader2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore'
import { toast } from 'sonner'
import { auth, db } from '@/firebase'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { formatVnd } from '../data/plans'

const UNIFIED_BUTTON_CLASS =
  'gap-2 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:border-purple-400/40 dark:hover:border-purple-500 dark:hover:bg-purple-600 dark:hover:text-white'

interface OrderRecord {
  orderCode: string
  uid: string
  customerName?: string
  customerEmail?: string
  planId: string
  planName: string
  billingCycle: 'monthly' | 'yearly'
  addonId?: string | null
  addonName?: string | null
  totalAmountVnd: number
  totalStorageGb: number
  totalBandwidthGb: number
  totalCreditsMonthly: number
  paymentMethod?: string
  transferNote?: string
  status: 'pending_activation' | 'activated'
}

export function ActivatePage() {
  const navigate = useNavigate()

  const orderId = useMemo(() => {
    if (typeof window === 'undefined') return ''
    const params = new URLSearchParams(window.location.search)
    return (params.get('orderId') || '').trim()
  }, [])

  const [currentUser, setCurrentUser] = useState<User | null | undefined>(
    undefined
  )
  const [order, setOrder] = useState<OrderRecord | null>(null)
  const [loadingOrder, setLoadingOrder] = useState(true)
  const [isActivating, setIsActivating] = useState(false)
  const [activatedSuccess, setActivatedSuccess] = useState(false)
  const [expiresDateText, setExpiresDateText] = useState<string>('')

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user)
    })
    return () => unsubscribe()
  }, [])

  useEffect(() => {
    let cancelled = false

    async function fetchOrder() {
      if (!orderId) {
        setLoadingOrder(false)
        return
      }
      setLoadingOrder(true)
      try {
        const orderSnap = await getDoc(doc(db, 'orders', orderId))
        if (!cancelled && orderSnap.exists()) {
          const data = orderSnap.data() as OrderRecord
          setOrder(data)
          if (data.status === 'activated') {
            setActivatedSuccess(true)
          }
        }
      } catch (error) {
        console.error('Lỗi tải đơn hàng:', error)
      } finally {
        if (!cancelled) setLoadingOrder(false)
      }
    }

    fetchOrder()
    return () => {
      cancelled = true
    }
  }, [orderId])

  const handleActivatePlan = useCallback(async () => {
    if (!order) {
      toast.error('Không tìm thấy thông tin đơn hàng để kích hoạt.')
      return
    }

    const activeUid = currentUser?.uid || order.uid
    if (!activeUid) {
      toast.error('Vui lòng đăng nhập tài khoản để kích hoạt gói.')
      navigate({ to: '/sign-in' as any })
      return
    }

    setIsActivating(true)
    try {
      const now = new Date()
      const durationDays = order.billingCycle === 'yearly' ? 365 : 30
      const expiresAtDate = new Date(
        now.getTime() + durationDays * 24 * 60 * 60 * 1000
      )
      const formattedExpire = expiresAtDate.toLocaleDateString('vi-VN')

      // 1. Cập nhật trạng thái đơn hàng
      await updateDoc(doc(db, 'orders', order.orderCode), {
        status: 'activated',
        activatedAt: serverTimestamp(),
        expiresAt: expiresAtDate.toISOString(),
      })

      // 2. Cập nhật gói cước & hạn mức vào hồ sơ người dùng trên Firestore
      await setDoc(
        doc(db, 'users', activeUid),
        {
          subscription: {
            planId: order.planId,
            planName: order.planName,
            billingCycle: order.billingCycle,
            addonId: order.addonId || null,
            addonName: order.addonName || null,
            storageQuotaGb: order.totalStorageGb,
            bandwidthQuotaGb: order.totalBandwidthGb,
            aiCreditsMonthly: order.totalCreditsMonthly,
            aiCreditsRemaining: order.totalCreditsMonthly,
            lastOrderCode: order.orderCode,
            status: 'active',
            activatedAt: now.toISOString(),
            expiresAt: expiresAtDate.toISOString(),
            updatedAt: serverTimestamp(),
          },
        },
        { merge: true }
      )

      setOrder((prev) => (prev ? { ...prev, status: 'activated' } : prev))
      setExpiresDateText(formattedExpire)
      setActivatedSuccess(true)
      toast.success(`Đã kích hoạt thành công ${order.planName}!`)
    } catch (error: any) {
      console.error('Lỗi kích hoạt gói:', error)
      toast.error(
        error?.message || 'Không thể kích hoạt gói lúc này. Vui lòng thử lại.'
      )
    } finally {
      setIsActivating(false)
    }
  }, [currentUser?.uid, navigate, order])

  return (
    <div className='min-h-svh bg-background px-4 py-8 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-4xl space-y-6'>
        {/* Thanh điều hướng */}
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => navigate({ to: '/pricing' as any })}
            className={UNIFIED_BUTTON_CLASS}
          >
            <ArrowLeft className='size-4' />
            <span>Bảng giá gói cước</span>
          </Button>

          <div className='flex items-center gap-2 text-xs text-muted-foreground'>
            <span>1. Chọn gói</span>
            <span>→</span>
            <span>2. Thanh toán</span>
            <span>→</span>
            <Badge
              variant='outline'
              className='border-purple-600/50 text-purple-700 dark:text-purple-300'
            >
              3. Kích hoạt
            </Badge>
          </div>
        </div>

        {/* Nội dung chính */}
        <Card className='border border-purple-600/30 bg-card dark:border-purple-400/30'>
          <CardHeader className='space-y-2'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <CardTitle className='flex items-center gap-2 text-2xl font-bold'>
                {activatedSuccess ? (
                  <CheckCircle2 className='size-6 text-purple-600' />
                ) : (
                  <Sparkles className='size-6 text-purple-600' />
                )}
                <span>
                  {activatedSuccess
                    ? 'Kích hoạt gói dịch vụ thành công'
                    : 'Kích hoạt gói dịch vụ sinhHAI'}
                </span>
              </CardTitle>
              {orderId && (
                <Badge
                  variant='outline'
                  className='border-purple-600/40 font-mono text-xs'
                >
                  Mã đơn: {orderId}
                </Badge>
              )}
            </div>
            <CardDescription>
              {activatedSuccess
                ? 'Quyền lợi AI, dung lượng Kho lưu trữ Firebase Storage và hạn mức sử dụng đã được cập nhật vào tài khoản của bạn.'
                : 'Xác nhận hoàn tất thanh toán để kích hoạt gói cước và mở khóa quyền lợi trên toàn bộ hệ sinh thái sinhHAI.'}
            </CardDescription>
          </CardHeader>

          <CardContent className='space-y-5'>
            {loadingOrder ? (
              <div className='flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground'>
                <Loader2 className='size-5 animate-spin text-purple-600' />
                <span>Đang kiểm tra thông tin đơn hàng...</span>
              </div>
            ) : !order ? (
              <div className='space-y-3 rounded-xl border border-purple-600/25 bg-muted/30 p-5 text-sm'>
                <div className='font-semibold'>
                  Chưa tìm thấy mã đơn hàng để kích hoạt
                </div>
                <p className='text-muted-foreground'>
                  Vui lòng chọn gói tại trang bảng giá và hoàn tất bước thanh toán để nhận mã đơn hàng kích hoạt.
                </p>
              </div>
            ) : (
              <>
                <div className='grid gap-4 rounded-xl border border-purple-600/25 bg-muted/30 p-4 sm:grid-cols-2'>
                  <div className='space-y-1 text-sm'>
                    <div className='text-xs text-muted-foreground'>Gói đăng ký</div>
                    <div className='text-base font-bold'>{order.planName}</div>
                    {order.addonName && (
                      <div className='text-xs text-purple-700 dark:text-purple-300'>
                        + {order.addonName}
                      </div>
                    )}
                  </div>

                  <div className='space-y-1 text-sm sm:text-right'>
                    <div className='text-xs text-muted-foreground'>Giá trị đơn hàng</div>
                    <div className='text-base font-bold text-purple-700 dark:text-purple-300'>
                      {formatVnd(order.totalAmountVnd)}
                    </div>
                    <div className='text-xs text-muted-foreground'>
                      Chu kỳ: {order.billingCycle === 'yearly' ? '12 tháng' : '1 tháng'}
                    </div>
                  </div>
                </div>

                <div className='grid gap-3 sm:grid-cols-3'>
                  <div className='rounded-xl border border-purple-600/25 bg-background p-3.5'>
                    <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                      <Sparkles className='size-3.5 text-purple-600' />
                      <span>Quota AI mỗi tháng</span>
                    </div>
                    <div className='mt-1 text-lg font-bold'>
                      {order.totalCreditsMonthly.toLocaleString('vi-VN')} Credit
                    </div>
                  </div>

                  <div className='rounded-xl border border-purple-600/25 bg-background p-3.5'>
                    <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                      <Database className='size-3.5 text-purple-600' />
                      <span>Kho Firebase Storage</span>
                    </div>
                    <div className='mt-1 text-lg font-bold'>
                      {order.totalStorageGb} GB
                    </div>
                  </div>

                  <div className='rounded-xl border border-purple-600/25 bg-background p-3.5'>
                    <div className='flex items-center gap-1.5 text-xs text-muted-foreground'>
                      <ShieldCheck className='size-3.5 text-purple-600' />
                      <span>Trạng thái gói</span>
                    </div>
                    <div className='mt-1 text-lg font-bold text-purple-700 dark:text-purple-300'>
                      {activatedSuccess ? 'Đã kích hoạt' : 'Chờ kích hoạt'}
                    </div>
                  </div>
                </div>

                {activatedSuccess && expiresDateText && (
                  <div className='rounded-xl border border-purple-600/30 bg-muted/40 p-3.5 text-xs text-muted-foreground'>
                    Gói dịch vụ có hiệu lực đến ngày{' '}
                    <strong className='text-foreground'>{expiresDateText}</strong>.
                    Hạn mức quota được làm mới theo chu kỳ tháng; phần quota chưa sử dụng hết cuối tháng sẽ kết thúc cùng kỳ.
                  </div>
                )}
              </>
            )}

            <Separator />

            <div className='flex items-start gap-2 text-xs text-muted-foreground'>
              <ShieldCheck className='mt-0.5 size-4 shrink-0 text-purple-600' />
              <span>
                Nếu bạn chuyển khoản chưa khớp nội dung hoặc cần hỗ trợ đối soát, hãy giữ lại mã đơn hàng để được hỗ trợ nhanh nhất.
              </span>
            </div>
          </CardContent>

          <CardFooter className='flex flex-wrap items-center justify-between gap-3'>
            <Button
              type='button'
              variant='outline'
              onClick={() => navigate({ to: '/' as any })}
              className={UNIFIED_BUTTON_CLASS}
            >
              <span>Vào không gian học tập</span>
              <ArrowRight className='size-4' />
            </Button>

            {order && !activatedSuccess && (
              <Button
                type='button'
                variant='outline'
                disabled={isActivating}
                onClick={handleActivatePlan}
                className={UNIFIED_BUTTON_CLASS}
              >
                {isActivating ? (
                  <>
                    <Loader2 className='size-4 animate-spin' />
                    <span>Đang kích hoạt gói...</span>
                  </>
                ) : (
                  <>
                    <span>Xác nhận & Kích hoạt gói ngay</span>
                    <CheckCircle2 className='size-4' />
                  </>
                )}
              </Button>
            )}
          </CardFooter>
        </Card>
      </div>
    </div>
  )
}
