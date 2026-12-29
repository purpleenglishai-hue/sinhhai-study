import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { onAuthStateChanged, type User } from 'firebase/auth'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { auth } from '@/firebase'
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
import { cn } from '@/lib/utils'
import {
  type BillingCycle,
  type PlanId,
  STORAGE_ADDONS,
  SUBSCRIPTION_PLANS,
  formatVnd,
  getAddonTotalVnd,
  getPlanTotalVnd,
} from './data/plans'

const ADMIN_EMAILS = ['thaisinhtran82@gmail.com']

const UNIFIED_BUTTON_CLASS =
  'w-full gap-2 border-purple-600/40 bg-background text-foreground transition-all duration-200 hover:border-purple-600 hover:bg-purple-600 hover:text-white dark:border-purple-400/40 dark:hover:border-purple-500 dark:hover:bg-purple-600 dark:hover:text-white'

export function PricingPage() {
  const navigate = useNavigate()
  const [cycle, setCycle] = useState<BillingCycle>('monthly')
  const [selectedPlanId, setSelectedPlanId] = useState<PlanId>('pro')
  const [selectedAddonId, setSelectedAddonId] = useState<string>('none')
  const [currentUser, setCurrentUser] = useState<User | null>(null)

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user)
    })
    return () => unsubscribe()
  }, [])

  const isAdmin =
    Boolean(currentUser?.email) &&
    ADMIN_EMAILS.includes((currentUser?.email || '').toLowerCase())

  const handleSelectPlan = (planId: PlanId) => {
    setSelectedPlanId(planId)
    navigate({
      to: '/checkout' as any,
      search: {
        plan: planId,
        cycle,
        addon: selectedAddonId !== 'none' ? selectedAddonId : undefined,
      } as any,
    })
  }

  return (
    <div className='min-h-svh bg-background px-4 py-8 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-6xl space-y-8'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <Button
            variant='outline'
            size='sm'
            onClick={() => navigate({ to: '/' as any })}
            className={cn(
              'w-auto gap-1.5 border-purple-600/35 bg-background text-foreground transition-all duration-200',
              'hover:border-purple-600 hover:bg-purple-600 hover:text-white'
            )}
          >
            <ArrowLeft className='size-4' />
            <span>Về trang chủ sinhHAI</span>
          </Button>

          <div className='flex flex-wrap items-center gap-2'>
            {isAdmin && (
              <Button
                type='button'
                variant='outline'
                size='sm'
                onClick={() => navigate({ to: '/admin/orders' as any })}
                className={cn(
                  'w-auto gap-1.5 border-purple-600/40 bg-background text-foreground transition-all duration-200',
                  'hover:border-purple-600 hover:bg-purple-600 hover:text-white'
                )}
              >
                <ShieldCheck className='size-4 text-purple-600' />
                <span>Quản trị đơn hàng</span>
              </Button>
            )}

            <Badge variant='secondary' className='gap-1.5 px-3 py-1 text-xs'>
              <ShieldCheck className='size-3.5 text-purple-600' />
              <span>Áp dụng cho toàn bộ hệ sinh thái sinhHAI</span>
            </Badge>
          </div>
        </div>

        <div className='mx-auto max-w-2xl space-y-3 text-center'>
          <div className='inline-flex items-center gap-1.5 rounded-full border bg-card px-3.5 py-1 text-xs font-medium text-purple-700 dark:text-purple-300'>
            <Sparkles className='size-3.5' />
            <span>Bảng giá gói học tập & làm việc AI</span>
          </div>
          <h1 className='text-2xl font-bold tracking-tight sm:text-4xl'>
            Chọn gói phù hợp cho việc học & làm việc cùng{' '}
            <span className='text-purple-600 dark:text-purple-400'>sinhHAI</span>
          </h1>
          <p className='text-sm text-muted-foreground sm:text-base'>
            Tích hợp Trợ lý AI, Kho tài liệu phân tích chuyên sâu, Nhắn tin & Gọi.
            Cuối kỳ reset quota về hạn mức mới — phần dư thuộc về hệ thống.
          </p>

          <div className='pt-2'>
            <div className='inline-flex items-center rounded-xl border bg-muted/50 p-1'>
              <button
                type='button'
                onClick={() => setCycle('monthly')}
                className={cn(
                  'rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200',
                  cycle === 'monthly'
                    ? 'border border-purple-600/40 bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-purple-600/10 hover:text-purple-700 dark:hover:text-purple-300'
                )}
              >
                Thanh toán theo tháng
              </button>
              <button
                type='button'
                onClick={() => setCycle('yearly')}
                className={cn(
                  'inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-all duration-200',
                  cycle === 'yearly'
                    ? 'border border-purple-600/40 bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-purple-600/10 hover:text-purple-700 dark:hover:text-purple-300'
                )}
              >
                <span>Thanh toán theo năm</span>
                <span className='rounded-md bg-purple-600/15 px-1.5 py-0.5 text-xs font-semibold text-purple-700 dark:text-purple-300'>
                  Tiết kiệm 15%
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* 3 khung gói cước lớn đồng bộ viền & nút */}
        <div className='grid gap-6 lg:grid-cols-3'>
          {SUBSCRIPTION_PLANS.map((plan) => {
            const displayPrice =
              cycle === 'yearly' ? plan.yearlyMonthlyPrice : plan.monthlyPrice
            const totalBilling = getPlanTotalVnd(plan, cycle)
            const isSelected = selectedPlanId === plan.id

            return (
              <Card
                key={plan.id}
                className={cn(
                  'flex flex-col justify-between border-purple-600/30 bg-card transition-all duration-200',
                  'hover:border-purple-600 hover:shadow-md dark:border-purple-400/30 dark:hover:border-purple-400',
                  isSelected && 'ring-1 ring-purple-600/25'
                )}
              >
                <div>
                  <CardHeader className='space-y-2 pb-4'>
                    <div className='flex items-center justify-between gap-2'>
                      <CardTitle className='text-xl font-bold'>
                        {plan.name}
                      </CardTitle>
                      {plan.badge && (
                        <Badge
                          variant='outline'
                          className='border-purple-600/40 text-purple-700 dark:text-purple-300'
                        >
                          {plan.badge}
                        </Badge>
                      )}
                    </div>
                    <CardDescription className='min-h-10 text-sm'>
                      {plan.subtitle}
                    </CardDescription>

                    <div className='pt-2'>
                      <div className='flex items-baseline gap-1'>
                        <span className='text-3xl font-extrabold tracking-tight'>
                          {formatVnd(displayPrice)}
                        </span>
                        <span className='text-sm text-muted-foreground'>
                          / tháng
                        </span>
                      </div>
                      <p className='mt-1 text-xs text-muted-foreground'>
                        {cycle === 'yearly'
                          ? `Tổng thanh toán 1 năm: ${formatVnd(totalBilling)} (đã giảm 15%)`
                          : `Hóa đơn theo tháng: ${formatVnd(totalBilling)}`}
                      </p>
                    </div>
                  </CardHeader>

                  <CardContent className='space-y-4'>
                    <div className='space-y-1 rounded-lg border border-border bg-muted/40 p-3 text-xs'>
                      <div className='font-semibold text-foreground'>
                        {plan.apiModeLabel}
                      </div>
                      <div className='text-muted-foreground'>
                        Lưu trữ:{' '}
                        <strong className='text-foreground'>
                          {plan.storageGb} GB
                        </strong>{' '}
                        · Tối đa{' '}
                        <strong className='text-foreground'>
                          {plan.maxFileSize}
                        </strong>{' '}
                        · Băng thông{' '}
                        <strong className='text-foreground'>
                          {plan.bandwidthGb} GB/tháng
                        </strong>
                      </div>
                    </div>

                    <ul className='space-y-2.5 text-sm'>
                      {plan.highlights.map((item) => (
                        <li key={item} className='flex items-start gap-2.5'>
                          <Check className='mt-0.5 size-4 shrink-0 text-purple-600 dark:text-purple-400' />
                          <span className='text-muted-foreground'>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </div>

                <CardFooter className='pt-4'>
                  <Button
                    type='button'
                    variant='outline'
                    className={UNIFIED_BUTTON_CLASS}
                    onClick={() => handleSelectPlan(plan.id)}
                  >
                    <span>Chọn {plan.name}</span>
                    <ArrowRight className='size-4' />
                  </Button>
                </CardFooter>
              </Card>
            )
          })}
        </div>

        {/* Khối 3 khung nhỏ đồng bộ khung & nút hover tím */}
        <Card className='border border-purple-600/30 bg-card dark:border-purple-400/30'>
          <CardHeader>
            <CardTitle className='flex items-center gap-2 text-lg'>
              <Database className='size-5 text-purple-600' />
              <span>
                Tùy chọn thuê bao mở rộng Kho lưu trữ & AI Phân tích (tùy chọn)
              </span>
            </CardTitle>
            <CardDescription>
              Cần lưu nhiều tài liệu, bài giảng hoặc chạy AI phân tích file lớn
              hơn? Chọn thêm gói bổ sung bên dưới trước khi sang trang thanh
              toán.
            </CardDescription>
          </CardHeader>
          <CardContent className='grid gap-4 md:grid-cols-3'>
            <div
              className={cn(
                'flex flex-col justify-between rounded-xl border border-purple-600/30 bg-background p-4 transition-all duration-200',
                'hover:border-purple-600 hover:shadow-xs dark:border-purple-400/30 dark:hover:border-purple-400',
                selectedAddonId === 'none' &&
                  'border-purple-600 ring-1 ring-purple-600/30'
              )}
            >
              <div className='space-y-1'>
                <div className='font-semibold'>Không thêm gói lưu trữ</div>
                <p className='text-xs text-muted-foreground'>
                  Dùng nguyên dung lượng & quota có sẵn của gói chính đã chọn.
                </p>
              </div>
              <div className='mt-4 space-y-3'>
                <div className='text-sm font-bold text-foreground'>0đ</div>
                <Button
                  type='button'
                  variant='outline'
                  size='sm'
                  className={UNIFIED_BUTTON_CLASS}
                  onClick={() => setSelectedAddonId('none')}
                >
                  <span>
                    {selectedAddonId === 'none' ? 'Đang chọn mặc định' : 'Chọn mức này'}
                  </span>
                </Button>
              </div>
            </div>

            {STORAGE_ADDONS.map((addon) => {
              const active = selectedAddonId === addon.id
              const addonPrice =
                cycle === 'yearly'
                  ? Math.round(addon.monthlyPrice * 0.85)
                  : addon.monthlyPrice

              return (
                <div
                  key={addon.id}
                  className={cn(
                    'flex flex-col justify-between rounded-xl border border-purple-600/30 bg-background p-4 transition-all duration-200',
                    'hover:border-purple-600 hover:shadow-xs dark:border-purple-400/30 dark:hover:border-purple-400',
                    active && 'border-purple-600 ring-1 ring-purple-600/30'
                  )}
                >
                  <div className='space-y-1'>
                    <div className='font-semibold'>{addon.name}</div>
                    <p className='text-xs text-muted-foreground'>{addon.note}</p>
                  </div>
                  <div className='mt-4 space-y-3'>
                    <div className='flex items-baseline justify-between'>
                      <span className='text-sm font-bold text-foreground'>
                        +{formatVnd(addonPrice)} / tháng
                      </span>
                      <span className='text-xs text-muted-foreground'>
                        ({formatVnd(getAddonTotalVnd(addon, cycle))} / kỳ)
                      </span>
                    </div>
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      className={UNIFIED_BUTTON_CLASS}
                      onClick={() => setSelectedAddonId(addon.id)}
                    >
                      <span>{active ? 'Đã chọn gói này' : 'Thêm gói này'}</span>
                    </Button>
                  </div>
                </div>
              )
            })}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
