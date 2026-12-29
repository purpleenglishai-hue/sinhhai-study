import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Copy,
  CreditCard,
  Loader2,
  QrCode,
  ShieldCheck,
  UserCheck,
} from 'lucide-react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import { doc, serverTimestamp, setDoc } from 'firebase/firestore'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'
import {
  type BillingCycle,
  type PlanId,
  STORAGE_ADDONS,
  SUBSCRIPTION_PLANS,
  formatVnd,
  getAddonTotalVnd,
  getPlanTotalVnd,
} from '../data/plans'

const UNIFIED_BUTTON_CLASS =
  'w-full gap-2 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:border-purple-400/40 dark:hover:border-purple-500 dark:hover:bg-purple-600 dark:hover:text-white'

type PaymentMethod = 'bank_qr' | 'card_wallet'

// Thông tin tài khoản nhận thanh toán thực tế
const BANK_CONFIG = {
  bankCode: '', // Điền mã VietQR chuẩn (vd: 'MB', 'ICB', 'VCB') nếu dùng ảnh VietQR động
  bankName: 'Ngân hàng nhận VietQR / Napas 247',
  accountNumber: '0879058900',
  accountHolder: 'TRAN THIEU LONG',
  // Đặt file QR chụp từ app ngân hàng vào public/images/sinhhai-qr.png
  staticQrImageUrl: '/images/sinhhai-qr.png',
}

function generateOrderCode(): string {
  const randomPart = Math.floor(100000 + Math.random() * 900000)
  return `SH${randomPart}`
}

export function CheckoutPage() {
  const navigate = useNavigate()

  const initialParams = useMemo(() => {
    if (typeof window === 'undefined') {
      return { plan: 'pro' as PlanId, cycle: 'monthly' as BillingCycle, addon: '' }
    }
    const params = new URLSearchParams(window.location.search)
    const rawPlan = params.get('plan')
    const rawCycle = params.get('cycle')
    const rawAddon = params.get('addon') || ''

    const plan: PlanId =
      rawPlan === 'basic' || rawPlan === 'pro' || rawPlan === 'vip'
        ? rawPlan
        : 'pro'
    const cycle: BillingCycle = rawCycle === 'yearly' ? 'yearly' : 'monthly'

    return { plan, cycle, addon: rawAddon }
  }, [])

  const [currentUser, setCurrentUser] = useState<User | null>(null)
  const [cycle, setCycle] = useState<BillingCycle>(initialParams.cycle)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('bank_qr')
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [orderCode] = useState<string>(() => generateOrderCode())
  const [copiedField, setCopiedField] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user)
      if (user) {
        setFullName((prev) => prev || user.displayName || '')
        setEmail((prev) => prev || user.email || '')
      }
    })
    return () => unsubscribe()
  }, [])

  const selectedPlan = useMemo(
    () =>
      SUBSCRIPTION_PLANS.find((p) => p.id === initialParams.plan) ||
      SUBSCRIPTION_PLANS[1],
    [initialParams.plan]
  )

  const selectedAddon = useMemo(
    () => STORAGE_ADDONS.find((a) => a.id === initialParams.addon) || null,
    [initialParams.addon]
  )

  const planTotal = getPlanTotalVnd(selectedPlan, cycle)
  const addonTotal = selectedAddon ? getAddonTotalVnd(selectedAddon, cycle) : 0
  const grandTotal = planTotal + addonTotal

  const totalStorageGb =
    selectedPlan.storageGb + (selectedAddon ? selectedAddon.extraStorageGb : 0)
  const totalCreditsMonthly =
    selectedPlan.aiCreditsMonthly +
    (selectedAddon ? selectedAddon.extraAiCredits : 0)

  const transferNote = `${orderCode} ${selectedPlan.id.toUpperCase()}`

  const qrImageUrl = useMemo(() => {
    if (!BANK_CONFIG.bankCode) {
      return BANK_CONFIG.staticQrImageUrl
    }
    const encodedNote = encodeURIComponent(transferNote)
    const encodedName = encodeURIComponent(BANK_CONFIG.accountHolder)
    return `https://img.vietqr.io/image/${BANK_CONFIG.bankCode}-${BANK_CONFIG.accountNumber}-compact2.png?amount=${grandTotal}&addInfo=${encodedNote}&accountName=${encodedName}`
  }, [grandTotal, transferNote])

  const handleCopy = async (text: string, fieldKey: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedField(fieldKey)
      toast.success('Đã sao chép thông tin thanh toán')
      setTimeout(() => setCopiedField(null), 2000)
    } catch {
      toast.error('Không thể sao chép, vui lòng sao chép thủ công.')
    }
  }

  const handleCreatePendingOrder = async () => {
    if (!currentUser) {
      toast.error('Vui lòng đăng nhập tài khoản sinhHAI trước khi thanh toán.')
      navigate({ to: '/sign-in' as any })
      return
    }

    if (!fullName.trim() || !email.trim()) {
      toast.error('Vui lòng nhập đầy đủ họ tên và email nhận thông báo kích hoạt.')
      return
    }

    setIsSubmitting(true)
    try {
      const orderRef = doc(db, 'orders', orderCode)
      await setDoc(
        orderRef,
        {
          orderCode,
          uid: currentUser.uid,
          customerName: fullName.trim(),
          customerEmail: email.trim(),
          customerPhone: phone.trim(),
          planId: selectedPlan.id,
          planName: selectedPlan.name,
          billingCycle: cycle,
          addonId: selectedAddon?.id || null,
          addonName: selectedAddon?.name || null,
          planAmountVnd: planTotal,
          addonAmountVnd: addonTotal,
          totalAmountVnd: grandTotal,
          totalStorageGb,
          totalBandwidthGb:
            selectedPlan.bandwidthGb +
            (selectedAddon ? selectedAddon.extraBandwidthGb : 0),
          totalCreditsMonthly,
          paymentMethod,
          bankAccount: BANK_CONFIG.accountNumber,
          bankAccountHolder: BANK_CONFIG.accountHolder,
          transferNote,
          // Chỉ webhook/server mới được đổi sang 'paid' / 'activated'
          status: 'awaiting_webhook',
          verifiedByWebhook: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      )

      toast.success('Đã tạo đơn chờ đối soát. Hệ thống sẽ kích hoạt sau khi nhận báo có.')
      navigate({
        to: '/activate' as any,
        search: {
          orderId: orderCode,
        } as any,
      })
    } catch (error: any) {
      console.error('Lỗi tạo đơn thanh toán:', error)
      toast.error(
        error?.message || 'Không thể lưu đơn thanh toán. Vui lòng thử lại.'
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className='min-h-svh bg-background px-4 py-8 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-6xl space-y-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <Button
            type='button'
            variant='outline'
            size='sm'
            onClick={() => navigate({ to: '/pricing' as any })}
            className='gap-1.5 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
          >
            <ArrowLeft className='size-4' />
            <span>Quay lại chọn gói</span>
          </Button>

          <div className='flex items-center gap-2 text-xs text-muted-foreground'>
            <span>1. Chọn gói</span>
            <span>→</span>
            <Badge
              variant='outline'
              className='border-purple-600/50 text-purple-700 dark:text-purple-300'
            >
              2. Thanh toán
            </Badge>
            <span>→</span>
            <span>3. Chờ xác nhận & kích hoạt</span>
          </div>
        </div>

        <div className='space-y-1'>
          <h1 className='text-2xl font-bold tracking-tight sm:text-3xl'>
            Thanh toán gói dịch vụ{' '}
            <span className='text-purple-600 dark:text-purple-400'>sinhHAI</span>
          </h1>
          <p className='text-sm text-muted-foreground'>
            Quét mã QR hoặc chuyển khoản đúng nội dung. Tài khoản chỉ được kích hoạt sau khi hệ thống nhận thông báo thanh toán thành công.
          </p>
        </div>

        <div className='grid gap-6 lg:grid-cols-12'>
          <div className='space-y-6 lg:col-span-7'>
            <Card className='border border-purple-600/30 bg-card dark:border-purple-400/30'>
              <CardHeader>
                <CardTitle className='flex items-center gap-2 text-lg'>
                  <UserCheck className='size-5 text-purple-600' />
                  <span>Thông tin tài khoản kích hoạt</span>
                </CardTitle>
                <CardDescription>
                  Gói cước, dung lượng Firebase Storage và Credit AI sẽ được gắn trực tiếp vào tài khoản này.
                </CardDescription>
              </CardHeader>
              <CardContent className='space-y-4'>
                {!currentUser && (
                  <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-600/35 bg-muted/40 p-3.5 text-sm'>
                    <span className='text-muted-foreground'>
                      Bạn chưa đăng nhập. Hãy đăng nhập để gắn gói cước vào đúng tài khoản.
                    </span>
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      onClick={() => navigate({ to: '/sign-in' as any })}
                      className='border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                    >
                      Đăng nhập ngay
                    </Button>
                  </div>
                )}

                <div className='grid gap-4 sm:grid-cols-2'>
                  <div className='space-y-2'>
                    <Label htmlFor='checkout-name'>Họ và tên</Label>
                    <Input
                      id='checkout-name'
                      placeholder='Nhập họ và tên của bạn'
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                    />
                  </div>
                  <div className='space-y-2'>
                    <Label htmlFor='checkout-phone'>Số điện thoại (Zalo)</Label>
                    <Input
                      id='checkout-phone'
                      placeholder='Ví dụ: 0909xxxxxx'
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                    />
                  </div>
                </div>

                <div className='space-y-2'>
                  <Label htmlFor='checkout-email'>Email tài khoản sinhHAI</Label>
                  <Input
                    id='checkout-email'
                    type='email'
                    placeholder='name@example.com'
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </CardContent>
            </Card>

            <Card className='border border-purple-600/30 bg-card dark:border-purple-400/30'>
              <CardHeader>
                <CardTitle className='flex items-center gap-2 text-lg'>
                  <CreditCard className='size-5 text-purple-600' />
                  <span>Phương thức thanh toán</span>
                </CardTitle>
                <CardDescription>
                  Quét mã QR hoặc chuyển khoản thủ công kèm đúng mã đơn để webhook tự đối soát.
                </CardDescription>
              </CardHeader>
              <CardContent className='space-y-4'>
                <div className='grid gap-3 sm:grid-cols-2'>
                  <Button
                    type='button'
                    variant='outline'
                    onClick={() => setPaymentMethod('bank_qr')}
                    className={cn(
                      'h-auto justify-start gap-2.5 border-purple-600/35 bg-background p-3.5 text-left text-foreground transition-all duration-200',
                      'hover:border-purple-600 hover:bg-purple-600 hover:text-white',
                      paymentMethod === 'bank_qr' &&
                        'border-purple-600 ring-1 ring-purple-600/35'
                    )}
                  >
                    <QrCode className='size-5 shrink-0' />
                    <div>
                      <div className='font-semibold'>Chuyển khoản VietQR</div>
                      <div className='text-xs opacity-80'>
                        Quét mã QR ngân hàng 24/7
                      </div>
                    </div>
                  </Button>

                  <Button
                    type='button'
                    variant='outline'
                    onClick={() => setPaymentMethod('card_wallet')}
                    className={cn(
                      'h-auto justify-start gap-2.5 border-purple-600/35 bg-background p-3.5 text-left text-foreground transition-all duration-200',
                      'hover:border-purple-600 hover:bg-purple-600 hover:text-white',
                      paymentMethod === 'card_wallet' &&
                        'border-purple-600 ring-1 ring-purple-600/35'
                    )}
                  >
                    <Building2 className='size-5 shrink-0' />
                    <div>
                      <div className='font-semibold'>Chuyển khoản thủ công</div>
                      <div className='text-xs opacity-80'>
                        Nhập số tài khoản & nội dung
                      </div>
                    </div>
                  </Button>
                </div>

                <div className='rounded-xl border border-purple-600/30 bg-muted/30 p-4'>
                  <div className='grid items-center gap-4 sm:grid-cols-12'>
                    {paymentMethod === 'bank_qr' && (
                      <div className='flex flex-col items-center justify-center sm:col-span-5'>
                        <div className='overflow-hidden rounded-xl border border-purple-600/30 bg-white p-2'>
                          <img
                            src={qrImageUrl}
                            alt='Mã QR thanh toán sinhHAI'
                            className='h-44 w-44 object-contain'
                          />
                        </div>
                        <span className='mt-2 text-center text-xs text-muted-foreground'>
                          Quét QR và nhập đúng số tiền {formatVnd(grandTotal)}
                        </span>
                      </div>
                    )}

                    <div
                      className={cn(
                        'space-y-3 text-sm',
                        paymentMethod === 'bank_qr'
                          ? 'sm:col-span-7'
                          : 'sm:col-span-12'
                      )}
                    >
                      <div className='flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2'>
                        <div>
                          <div className='text-xs text-muted-foreground'>
                            Chủ tài khoản thụ hưởng
                          </div>
                          <div className='font-semibold'>
                            {BANK_CONFIG.accountHolder}
                          </div>
                        </div>
                      </div>

                      <div className='flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2'>
                        <div>
                          <div className='text-xs text-muted-foreground'>
                            Số tài khoản ({BANK_CONFIG.bankName})
                          </div>
                          <div className='font-mono font-bold'>
                            {BANK_CONFIG.accountNumber}
                          </div>
                        </div>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          onClick={() =>
                            handleCopy(BANK_CONFIG.accountNumber, 'account')
                          }
                          className='gap-1 border-purple-600/35 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                        >
                          {copiedField === 'account' ? (
                            <Check className='size-3.5' />
                          ) : (
                            <Copy className='size-3.5' />
                          )}
                          <span>Sao chép</span>
                        </Button>
                      </div>

                      <div className='flex items-center justify-between gap-2 rounded-lg border bg-background px-3 py-2'>
                        <div>
                          <div className='text-xs text-muted-foreground'>
                            Nội dung chuyển khoản (bắt buộc)
                          </div>
                          <div className='font-mono font-bold text-purple-700 dark:text-purple-300'>
                            {transferNote}
                          </div>
                        </div>
                        <Button
                          type='button'
                          variant='outline'
                          size='sm'
                          onClick={() => handleCopy(transferNote, 'note')}
                          className='gap-1 border-purple-600/35 hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                        >
                          {copiedField === 'note' ? (
                            <Check className='size-3.5' />
                          ) : (
                            <Copy className='size-3.5' />
                          )}
                          <span>Sao chép</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className='lg:col-span-5'>
            <Card className='sticky top-6 border border-purple-600/30 bg-card dark:border-purple-400/30'>
              <CardHeader>
                <div className='flex items-center justify-between gap-2'>
                  <CardTitle className='text-lg'>Tóm tắt đơn hàng</CardTitle>
                  <Badge
                    variant='outline'
                    className='border-purple-600/40 font-mono text-xs'
                  >
                    Mã đơn: {orderCode}
                  </Badge>
                </div>
                <CardDescription>
                  Bạn có thể chuyển đổi nhanh chu kỳ thanh toán bên dưới.
                </CardDescription>
              </CardHeader>

              <CardContent className='space-y-4'>
                <div className='grid grid-cols-2 gap-2'>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    onClick={() => setCycle('monthly')}
                    className={cn(
                      'border-purple-600/35 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white',
                      cycle === 'monthly' &&
                        'border-purple-600 ring-1 ring-purple-600/35'
                    )}
                  >
                    Gói theo tháng
                  </Button>
                  <Button
                    type='button'
                    variant='outline'
                    size='sm'
                    onClick={() => setCycle('yearly')}
                    className={cn(
                      'border-purple-600/35 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white',
                      cycle === 'yearly' &&
                        'border-purple-600 ring-1 ring-purple-600/35'
                    )}
                  >
                    Gói năm (-15%)
                  </Button>
                </div>

                <Separator />

                <div className='space-y-2 text-sm'>
                  <div className='flex items-start justify-between gap-2'>
                    <div>
                      <div className='font-semibold'>{selectedPlan.name}</div>
                      <div className='text-xs text-muted-foreground'>
                        Chu kỳ: {cycle === 'yearly' ? '12 tháng (tiết kiệm 15%)' : '1 tháng'}
                      </div>
                    </div>
                    <div className='font-semibold'>{formatVnd(planTotal)}</div>
                  </div>

                  {selectedAddon && (
                    <div className='flex items-start justify-between gap-2 pt-1'>
                      <div>
                        <div className='font-medium'>{selectedAddon.name}</div>
                        <div className='text-xs text-muted-foreground'>
                          +{selectedAddon.extraStorageGb} GB lưu trữ & +{selectedAddon.extraAiCredits} Credit/tháng
                        </div>
                      </div>
                      <div className='font-semibold'>
                        {formatVnd(addonTotal)}
                      </div>
                    </div>
                  )}
                </div>

                <div className='space-y-1.5 rounded-xl border border-purple-600/25 bg-muted/40 p-3.5 text-xs'>
                  <div className='font-semibold text-foreground'>
                    Quyền lợi sau khi xác nhận thanh toán:
                  </div>
                  <div className='flex justify-between text-muted-foreground'>
                    <span>Hạn mức AI mỗi tháng:</span>
                    <strong className='text-foreground'>
                      {totalCreditsMonthly.toLocaleString('vi-VN')} Credit
                    </strong>
                  </div>
                  <div className='flex justify-between text-muted-foreground'>
                    <span>Dung lượng Kho Firebase Storage:</span>
                    <strong className='text-foreground'>{totalStorageGb} GB</strong>
                  </div>
                  <div className='flex justify-between text-muted-foreground'>
                    <span>Kích thước tệp tải lên tối đa:</span>
                    <strong className='text-foreground'>
                      {selectedPlan.maxFileSize}
                    </strong>
                  </div>
                </div>

                <Separator />

                <div className='flex items-baseline justify-between'>
                  <span className='text-base font-semibold'>Tổng thanh toán</span>
                  <span className='text-2xl font-extrabold text-purple-700 dark:text-purple-300'>
                    {formatVnd(grandTotal)}
                  </span>
                </div>

                <div className='flex items-start gap-2 text-xs text-muted-foreground'>
                  <ShieldCheck className='mt-0.5 size-4 shrink-0 text-purple-600' />
                  <span>
                    Hệ thống tự động kích hoạt khi webhook xác nhận biến động số dư khớp mã đơn và số tiền.
                  </span>
                </div>
              </CardContent>

              <CardFooter className='flex flex-col gap-2.5'>
                <Button
                  type='button'
                  variant='outline'
                  disabled={isSubmitting}
                  onClick={handleCreatePendingOrder}
                  className={UNIFIED_BUTTON_CLASS}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className='size-4 animate-spin' />
                      <span>Đang lưu đơn chờ đối soát...</span>
                    </>
                  ) : (
                    <>
                      <span>Đã chuyển khoản — Chờ xác nhận kích hoạt</span>
                      <ArrowRight className='size-4' />
                    </>
                  )}
                </Button>
              </CardFooter>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
