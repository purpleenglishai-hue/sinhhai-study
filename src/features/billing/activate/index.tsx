import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { doc, getDoc, onSnapshot } from 'firebase/firestore'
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

type OrderStatus =
  | 'awaiting_webhook'
  | 'pending_activation'
  | 'paid'
  | 'activated'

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
  verifiedByWebhook?: boolean
  expiresAt?: string
  status: OrderStatus
}

export function ActivatePage() {
  const navigate = useNavigate()

  const orderId = useMemo(() => {
    if (typeof window === 'undefined') return ''
    const params = new URLSearchParams(window.location.search)
    return (params.get('orderId') || '').trim()
  }, [])

  const [, setCurrentUser] = useState<User | null | undefined>(undefined)
  const [order, setOrder] = useState<OrderRecord | null>(null)
  const [loadingOrder, setLoadingOrder] = useState(true)
  const [isChecking, setIsChecking] = useState(false)

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user)
    })
    return () => unsubscribe()
  }, [])

  useEffect(() => {
    if (!orderId) {
      setLoadingOrder(false)
      return
    }

    setLoadingOrder(true)
    const orderRef = doc(db, 'orders', orderId)

    const unsubscribe = onSnapshot(
      orderRef,
      (snap) => {
        if (snap.exists()) {
          setOrder(snap.data() as OrderRecord)
        } else {
          setOrder(null)
        }
        setLoadingOrder(false)
      },
      (error) => {
        console.error('Lỗi lắng nghe trạng thái đơn hàng:', error)
        setLoadingOrder(false)
      }
    )

    return () => unsubscribe()
  }, [orderId])

  const isActivated =
    order?.status === 'activated' || order?.status === 'paid'

  const expiresDateText = useMemo(() => {
    if (!order?.expiresAt) return ''
    const parsed = new Date(order.expiresAt)
    return Number.isNaN(parsed.getTime())
      ? ''
      : parsed.toLocaleDateString('vi-VN')
  }, [order?.expiresAt])

  const handleManualRefresh = async () => {
    if (!orderId) return
    setIsChecking(true)
    try {
      const snap = await getDoc(doc(db, 'orders', orderId))
      if (snap.exists()) {
        const data = snap.data() as OrderRecord
        setOrder(data)
        if (data.status === 'activated' || data.status === 'paid') {
          toast.success('Hệ thống đã xác nhận thanh toán và kích hoạt gói!')
        } else {
          toast.info('Đơn hàng vẫn đang chờ thông báo đẩy từ ngân hàng.')
        }
      } else {
        toast.error('Không tìm thấy đơn hàng.')
      }
    } catch (error: any) {
      toast.error(error?.message || 'Không thể kiểm tra trạng thái lúc này.')
    } finally {
      setIsChecking(false)
    }
  }

  return (
    <div className='min-h-svh bg-background px-4 py-8 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-4xl space-y-6'>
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

        <Card className='border border-purple-600/30 bg-card dark:border-purple-400/30'>
          <CardHeader className='space-y-2'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <CardTitle className='flex items-center gap-2 text-2xl font-bold'>
                {isActivated ? (
                  <CheckCircle2 className='size-6 text-purple-600' />
                ) : (
                  <Clock className='size-6 text-purple-600' />
                )}
                <span>
                  {isActivated
                    ? 'Gói dịch vụ đã được kích hoạt'
                    : 'Đang chờ xác nhận thanh toán tự động'}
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
              {isActivated
                ? 'Webhook đã xác nhận thanh toán. Quyền lợi AI, Firebase Storage và hạn mức sử dụng đã sẵn sàng.'
                : 'Hệ thống đang lắng nghe thông báo đẩy giao dịch khớp mã đơn và số tiền. Vui lòng không tự kích hoạt thủ công ở trình duyệt.'}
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
                  Chưa tìm thấy mã đơn hàng để theo dõi
                </div>
                <p className='text-muted-foreground'>
                  Vui lòng chọn gói tại bảng giá và tạo đơn tại trang thanh toán.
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
                    {order.transferNote && (
                      <div className='text-xs font-mono text-muted-foreground'>
                        Nội dung: {order.transferNote}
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
                      {isActivated ? 'Đã kích hoạt' : 'Chờ webhook'}
                    </div>
                  </div>
                </div>

                {isActivated && expiresDateText && (
                  <div className='rounded-xl border border-purple-600/30 bg-muted/40 p-3.5 text-xs text-muted-foreground'>
                    Gói dịch vụ có hiệu lực đến ngày{' '}
                    <strong className='text-foreground'>{expiresDateText}</strong>.
                  </div>
                )}
              </>
            )}

            <Separator />

            <div className='flex items-start gap-2 text-xs text-muted-foreground'>
              <ShieldCheck className='mt-0.5 size-4 shrink-0 text-purple-600' />
              <span>
                Nếu bạn đã chuyển khoản đúng nội dung nhưng sau vài phút chưa đổi trạng thái, hãy giữ mã đơn hàng để đối soát.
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

            {order && !isActivated && (
              <Button
                type='button'
                variant='outline'
                disabled={isChecking}
                onClick={handleManualRefresh}
                className={UNIFIED_BUTTON_CLASS}
              >
                {isChecking ? (
                  <>
                    <Loader2 className='size-4 animate-spin' />
                    <span>Đang kiểm tra...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw className='size-4' />
                    <span>Kiểm tra lại trạng thái</span>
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
