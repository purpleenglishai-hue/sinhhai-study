import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  Archive,
  Bell,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import {
  collection,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
} from 'firebase/firestore'
import { getStorage, ref, uploadString } from 'firebase/storage'
import { toast } from 'sonner'
import { auth, db } from '@/firebase'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { formatVnd } from '../data/plans'

const ADMIN_EMAILS = ['thaisinhtran82@gmail.com']

type OrderStatus =
  | 'awaiting_webhook'
  | 'pending_activation'
  | 'paid'
  | 'activated'
  | 'canceled'
  | 'refunded'

type SubscriptionLifecycle = 'new' | 'renewal' | 'cancel'

interface AdminOrderRow {
  orderCode: string
  uid: string
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  planId: string
  planName: string
  billingCycle: 'monthly' | 'yearly'
  lifecycleType?: SubscriptionLifecycle
  addonName?: string | null
  totalAmountVnd: number
  totalStorageGb: number
  totalBandwidthGb: number
  totalCreditsMonthly: number
  paymentMethod?: string
  transferNote?: string
  verifiedByWebhook?: boolean
  status: OrderStatus
  createdAt?: { seconds?: number } | string | null
  activatedAt?: string | null
  canceledAt?: string | null
  expiresAt?: string | null
}

function toDate(value: AdminOrderRow['createdAt']): Date | null {
  if (!value) return null
  if (typeof value === 'string') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000)
  }
  return null
}

function formatDateTime(value: AdminOrderRow['createdAt']): string {
  const d = toDate(value)
  return d ? d.toLocaleString('vi-VN') : '—'
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function AdminOrdersPage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<User | null | undefined>(
    undefined
  )
  const [orders, setOrders] = useState<AdminOrderRow[]>([])
  const [loading, setLoading] = useState(true)
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'pending' | 'done' | 'canceled'
  >('all')
  const [periodFilter, setPeriodFilter] = useState<string>('all') // 'all' hoặc 'YYYY-MM'
  const [approvingCode, setApprovingCode] = useState<string | null>(null)
  const [exportingDoc, setExportingDoc] = useState(false)
  const [archivingStorage, setArchivingStorage] = useState(false)
  const knownOrderCodesRef = useRef<Set<string>>(new Set())
  const isFirstSnapshotRef = useRef(true)

  const isAdmin = useMemo(() => {
    const email = (currentUser?.email || '').toLowerCase()
    return Boolean(email && ADMIN_EMAILS.includes(email))
  }, [currentUser?.email])

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => setCurrentUser(user))
    return () => unsub()
  }, [])

  const loadOrders = async () => {
    setLoading(true)
    try {
      const q = query(
        collection(db, 'orders'),
        orderBy('createdAt', 'desc'),
        limit(300)
      )
      const snap = await getDocs(q)
      const rows: AdminOrderRow[] = snap.docs.map((d) => ({
        orderCode: d.id,
        ...(d.data() as Omit<AdminOrderRow, 'orderCode'>),
      }))
      setOrders(rows)
      knownOrderCodesRef.current = new Set(rows.map((r) => r.orderCode))
    } catch (error: any) {
      toast.error(
        error?.message ||
          'Không thể tải danh sách đơn hàng (kiểm tra quyền đọc Firestore).'
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (currentUser === undefined) return
    if (!isAdmin) {
      setLoading(false)
      return
    }

    setLoading(true)
    isFirstSnapshotRef.current = true
    const q = query(
      collection(db, 'orders'),
      orderBy('createdAt', 'desc'),
      limit(300)
    )

    const unsubscribe = onSnapshot(
      q,
      (snap) => {
        const rows: AdminOrderRow[] = snap.docs.map((d) => ({
          orderCode: d.id,
          ...(d.data() as Omit<AdminOrderRow, 'orderCode'>),
        }))

        if (!isFirstSnapshotRef.current) {
          rows.forEach((row) => {
            if (!knownOrderCodesRef.current.has(row.orderCode)) {
              toast.info(
                `Đơn đăng ký mới: ${row.orderCode} (${row.customerEmail || row.customerName || 'Khách'}) — ${formatVnd(row.totalAmountVnd)}`
              )
            }
          })
        } else {
          isFirstSnapshotRef.current = false
        }

        knownOrderCodesRef.current = new Set(rows.map((r) => r.orderCode))
        setOrders(rows)
        setLoading(false)
      },
      (error) => {
        toast.error(
          error?.message ||
            'Không thể theo dõi đơn hàng real-time (kiểm tra quyền đọc Firestore).'
        )
        setLoading(false)
      }
    )

    return () => unsubscribe()
  }, [currentUser, isAdmin])

  const availablePeriods = useMemo(() => {
    const set = new Set<string>()
    orders.forEach((o) => {
      const d = toDate(o.createdAt)
      if (d) {
        const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        set.add(ym)
      }
    })
    return Array.from(set).sort().reverse()
  }, [orders])

  const filteredOrders = useMemo(() => {
    const kw = searchText.trim().toLowerCase()
    return orders.filter((item) => {
      const isDone = item.status === 'activated' || item.status === 'paid'
      const isCanceled =
        item.status === 'canceled' || item.status === 'refunded'

      if (statusFilter === 'pending' && (isDone || isCanceled)) return false
      if (statusFilter === 'done' && !isDone) return false
      if (statusFilter === 'canceled' && !isCanceled) return false

      if (periodFilter !== 'all') {
        const d = toDate(item.createdAt)
        const ym = d
          ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
          : ''
        if (ym !== periodFilter) return false
      }

      if (!kw) return true
      return (
        item.orderCode.toLowerCase().includes(kw) ||
        (item.uid || '').toLowerCase().includes(kw) ||
        (item.customerEmail || '').toLowerCase().includes(kw) ||
        (item.customerName || '').toLowerCase().includes(kw) ||
        (item.transferNote || '').toLowerCase().includes(kw)
      )
    })
  }, [orders, searchText, statusFilter, periodFilter])

  // Thống kê thực từ dữ liệu đơn hàng (không giả lập)
  const summary = useMemo(() => {
    const totalOrders = filteredOrders.length
    const activatedOrders = filteredOrders.filter(
      (o) => o.status === 'activated' || o.status === 'paid'
    )
    const canceledOrders = filteredOrders.filter(
      (o) => o.status === 'canceled' || o.status === 'refunded'
    )
    const pendingCount =
      totalOrders - activatedOrders.length - canceledOrders.length

    // Phân loại đăng ký mới vs tái đăng ký theo lịch sử UID trong toàn bộ orders
    const uidOrderCount = new Map<string, number>()
    orders.forEach((o) => {
      if (o.status === 'activated' || o.status === 'paid') {
        uidOrderCount.set(o.uid, (uidOrderCount.get(o.uid) || 0) + 1)
      }
    })

    let newRegistrations = 0
    let renewals = 0
    let monthlySubs = 0
    let yearlySubs = 0

    activatedOrders.forEach((o) => {
      if (o.billingCycle === 'yearly') yearlySubs += 1
      else monthlySubs += 1

      if (o.lifecycleType === 'renewal') {
        renewals += 1
      } else if (o.lifecycleType === 'new') {
        newRegistrations += 1
      } else {
        const count = uidOrderCount.get(o.uid) || 1
        if (count > 1) renewals += 1
        else newRegistrations += 1
      }
    })

    const confirmedRevenue = activatedOrders.reduce(
      (sum, o) => sum + (o.totalAmountVnd || 0),
      0
    )
    const grossRevenue = filteredOrders.reduce(
      (sum, o) => sum + (o.totalAmountVnd || 0),
      0
    )
    const totalMonths = activatedOrders.reduce(
      (sum, o) => sum + (o.billingCycle === 'yearly' ? 12 : 1),
      0
    )

    return {
      totalOrders,
      activatedCount: activatedOrders.length,
      canceledCount: canceledOrders.length,
      pendingCount,
      newRegistrations,
      renewals,
      monthlySubs,
      yearlySubs,
      confirmedRevenue,
      grossRevenue,
      totalMonths,
    }
  }, [filteredOrders, orders])

  const handleApproveOrder = async (order: AdminOrderRow) => {
    if (!currentUser) return
    setApprovingCode(order.orderCode)
    try {
      const idToken = await currentUser.getIdToken()
      const res = await fetch('/api/admin/approve-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          orderCode: order.orderCode,
          uid: order.uid,
          billingCycle: order.billingCycle,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(data?.error || 'Backend duyệt đơn chưa được cấu hình.')
      }
      toast.success(`Đã duyệt và kích hoạt đơn ${order.orderCode}`)
    } catch (error: any) {
      toast.error(error?.message || 'Không thể duyệt đơn lúc này.')
    } finally {
      setApprovingCode(null)
    }
  }

  // Lưu snapshot kỳ kế toán lên Firebase Storage để giảm truy vấn & lưu trữ dài hạn
  const handleArchiveToStorage = async () => {
    if (!isAdmin || filteredOrders.length === 0) {
      toast.info('Không có dữ liệu để lưu kho.')
      return
    }
    setArchivingStorage(true)
    try {
      const storage = getStorage()
      const periodKey =
        periodFilter === 'all'
          ? new Date().toISOString().slice(0, 7)
          : periodFilter
      const payload = {
        archivedAt: new Date().toISOString(),
        archivedBy: currentUser?.email || '',
        period: periodKey,
        summary,
        orders: filteredOrders,
      }
      const storageRef = ref(
        storage,
        `admin-ledger-archives/${periodKey}/ledger-${Date.now()}.json`
      )
      await uploadString(storageRef, JSON.stringify(payload, null, 2), 'raw', {
        contentType: 'application/json;charset=utf-8',
      })
      toast.success(`Đã lưu sổ kế toán kỳ ${periodKey} lên Firebase Storage.`)
    } catch (error: any) {
      toast.error(
        error?.message ||
          'Không thể lưu lên Firebase Storage (kiểm tra Storage Rules cho Admin).'
      )
    } finally {
      setArchivingStorage(false)
    }
  }

  const handleExportWord = () => {
    if (filteredOrders.length === 0) {
      toast.info('Không có dữ liệu đơn hàng để xuất Word.')
      return
    }
    setExportingDoc(true)
    try {
      const rowsHtml = filteredOrders
        .map((o) => {
          const isDone = o.status === 'activated' || o.status === 'paid'
          const isCanceled =
            o.status === 'canceled' || o.status === 'refunded'
          const months = o.billingCycle === 'yearly' ? '12 tháng' : '1 tháng'
          const statusLabel = isDone
            ? 'Đã kích hoạt'
            : isCanceled
              ? 'Đã hủy/Hoàn'
              : 'Chờ duyệt'
          return `
            <tr>
              <td>${escapeHtml(o.orderCode)}</td>
              <td>${escapeHtml(formatDateTime(o.createdAt))}</td>
              <td>${escapeHtml(o.customerName || '—')}<br/>${escapeHtml(o.customerEmail || '—')}<br/>UID: ${escapeHtml(o.uid || '—')}</td>
              <td>${escapeHtml(o.planName)}${o.addonName ? ` + ${escapeHtml(o.addonName)}` : ''} (${months})</td>
              <td style="text-align:right;font-weight:bold;">${escapeHtml(formatVnd(o.totalAmountVnd))}</td>
              <td>${escapeHtml(o.transferNote || '—')}</td>
              <td>${statusLabel}</td>
            </tr>`
        })
        .join('')

      const htmlDoc = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="utf-8" />
  <title>Báo cáo kế toán đơn hàng sinhHAI</title>
  <style>
    body { font-family: Arial, sans-serif; font-size: 11pt; color: #111; }
    h1 { text-align: center; font-size: 15pt; color: #5b21b6; margin-bottom: 6px; }
    .meta { font-size: 10pt; margin-bottom: 12px; line-height: 1.5; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; }
    th, td { border: 1px solid #333; padding: 6px 8px; vertical-align: top; font-size: 9.5pt; }
    th { background-color: #f3e8ff; text-align: left; }
  </style>
</head>
<body>
  <h1>BÁO CÁO KẾ TOÁN &amp; QUẢN TRỊ ĐĂNG KÝ SINHHAI</h1>
  <div class="meta">
    <div><strong>Ngày xuất:</strong> ${escapeHtml(new Date().toLocaleString('vi-VN'))} | <strong>Người lập:</strong> ${escapeHtml(currentUser?.email || '')}</div>
    <div><strong>Đăng ký mới:</strong> ${summary.newRegistrations} | <strong>Tái đăng ký:</strong> ${summary.renewals} | <strong>Hủy/Hoàn:</strong> ${summary.canceledCount} | <strong>Theo tháng/năm:</strong> ${summary.monthlySubs}/${summary.yearlySubs}</div>
    <div><strong>Doanh thu đã xác nhận:</strong> ${escapeHtml(formatVnd(summary.confirmedRevenue))} | <strong>Tổng giá trị đơn lọc:</strong> ${escapeHtml(formatVnd(summary.grossRevenue))}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Mã đơn</th>
        <th>Ngày đăng ký</th>
        <th>Tài khoản (Tên / Email / UID)</th>
        <th>Gói &amp; Chu kỳ</th>
        <th>Số tiền</th>
        <th>Nội dung CK</th>
        <th>Trạng thái</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`

      const blob = new Blob(['\ufeff', htmlDoc], {
        type: 'application/msword;charset=utf-8',
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const stamp = new Date().toISOString().slice(0, 10)
      a.href = url
      a.download = `sinhhai-ke-toan-don-hang-${stamp}.doc`
      a.click()
      URL.revokeObjectURL(url)
      toast.success('Đã xuất file Word kế toán (.doc).')
    } catch (error: any) {
      toast.error(error?.message || 'Không thể xuất file Word.')
    } finally {
      setExportingDoc(false)
    }
  }

  if (currentUser === undefined) {
    return (
      <div className='flex min-h-svh items-center justify-center text-sm text-muted-foreground'>
        <Loader2 className='mr-2 size-4 animate-spin' /> Đang kiểm tra phiên đăng nhập...
      </div>
    )
  }

  if (!isAdmin) {
    return (
      <div className='mx-auto flex min-h-svh max-w-lg items-center px-4'>
        <Card className='w-full border-purple-600/30'>
          <CardHeader>
            <CardTitle className='flex items-center gap-2'>
              <ShieldCheck className='size-5 text-purple-600' />
              <span>Khu vực quản trị nội bộ sinhHAI</span>
            </CardTitle>
            <CardDescription>
              Chỉ tài khoản quản trị được phép xem thống kê kế toán và duyệt kích hoạt đơn hàng.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant='outline'
              onClick={() => navigate({ to: '/sign-in' as any })}
            >
              Đăng nhập tài khoản quản trị
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className='min-h-svh bg-background px-4 py-8 sm:px-6 lg:px-8'>
      <div className='mx-auto max-w-7xl space-y-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div>
            <h1 className='flex items-center gap-2 text-2xl font-bold tracking-tight'>
              <span>
                Duyệt đơn &amp; Sổ kế toán{' '}
                <span className='text-purple-600'>sinhHAI</span>
              </span>
              {summary.pendingCount > 0 && (
                <Badge className='gap-1 bg-purple-600 text-white'>
                  <Bell className='size-3' />
                  {summary.pendingCount} đơn chờ
                </Badge>
              )}
            </h1>
            <p className='text-sm text-muted-foreground'>
              Đối chiếu biến động từ email MB Bank ({ADMIN_EMAILS[0]}), quản trị vòng đời gói và lưu trữ kỳ dài hạn.
            </p>
          </div>
          <div className='flex flex-wrap gap-2'>
            <Button
              variant='outline'
              size='sm'
              onClick={loadOrders}
              disabled={loading}
              className='gap-1.5'
            >
              <RefreshCw className='size-4' />
              <span>Tải lại</span>
            </Button>
            <Button
              variant='outline'
              size='sm'
              onClick={handleArchiveToStorage}
              disabled={archivingStorage}
              className='gap-1.5 border-purple-600/40 hover:bg-purple-600 hover:text-white'
            >
              {archivingStorage ? (
                <Loader2 className='size-4 animate-spin' />
              ) : (
                <Archive className='size-4' />
              )}
              <span>Lưu sổ kỳ lên Storage</span>
            </Button>
            <Button
              variant='outline'
              size='sm'
              onClick={handleExportWord}
              disabled={exportingDoc}
              className='gap-1.5 border-purple-600/40 hover:bg-purple-600 hover:text-white'
            >
              {exportingDoc ? (
                <Loader2 className='size-4 animate-spin' />
              ) : (
                <Download className='size-4' />
              )}
              <span>Lưu file Word (.doc)</span>
            </Button>
          </div>
        </div>

        {/* Thống kê doanh thu & vòng đời thuê bao */}
        <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Doanh thu đã xác nhận</CardDescription>
              <CardTitle className='text-xl text-purple-700'>
                {formatVnd(summary.confirmedRevenue)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Đăng ký mới / Tái đăng ký</CardDescription>
              <CardTitle className='text-xl'>
                {summary.newRegistrations} mới / {summary.renewals} gia hạn
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Hủy đăng ký / Chờ duyệt</CardDescription>
              <CardTitle className='text-xl'>
                {summary.canceledCount} hủy / {summary.pendingCount} chờ
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Gói tháng / Gói năm</CardDescription>
              <CardTitle className='text-xl'>
                {summary.monthlySubs} tháng / {summary.yearlySubs} năm
              </CardTitle>
            </CardHeader>
          </Card>
        </div>

        {/* Bộ lọc kỳ + trạng thái + tìm kiếm */}
        <Card className='border-purple-600/25'>
          <CardContent className='flex flex-wrap items-center justify-between gap-3 pt-6'>
            <div className='relative min-w-[240px] flex-1'>
              <Search className='absolute top-2.5 left-3 size-4 text-muted-foreground' />
              <Input
                placeholder='Tìm mã đơn SH..., UID, email, tên, nội dung CK...'
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                className='pl-9'
              />
            </div>

            <select
              value={periodFilter}
              onChange={(e) => setPeriodFilter(e.target.value)}
              className='h-9 rounded-md border bg-background px-3 text-sm'
              aria-label='Lọc theo tháng/năm'
            >
              <option value='all'>Tất cả kỳ (Tháng/Năm)</option>
              {availablePeriods.map((ym) => (
                <option key={ym} value={ym}>
                  Kỳ {ym}
                </option>
              ))}
            </select>

            <div className='flex flex-wrap gap-2'>
              {(
                [
                  ['all', 'Tất cả'],
                  ['pending', 'Chờ duyệt'],
                  ['done', 'Đã kích hoạt'],
                  ['canceled', 'Đã hủy/Hoàn'],
                ] as const
              ).map(([tab, label]) => (
                <Button
                  key={tab}
                  size='sm'
                  variant={statusFilter === tab ? 'default' : 'outline'}
                  onClick={() => setStatusFilter(tab)}
                >
                  {label}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Bảng kế toán & thông tin tài khoản */}
        <Card className='border-purple-600/25'>
          <CardHeader>
            <CardTitle className='flex items-center gap-2 text-base'>
              <FileSpreadsheet className='size-4 text-purple-600' />
              <span>Danh sách đơn hàng, thông tin tài khoản &amp; vòng đời</span>
            </CardTitle>
          </CardHeader>
          <CardContent className='overflow-x-auto'>
            {loading ? (
              <div className='flex items-center justify-center py-10 text-sm text-muted-foreground'>
                <Loader2 className='mr-2 size-4 animate-spin' /> Đang tải đơn hàng...
              </div>
            ) : filteredOrders.length === 0 ? (
              <div className='py-10 text-center text-sm text-muted-foreground'>
                Chưa có đơn hàng phù hợp bộ lọc.
              </div>
            ) : (
              <table className='w-full border-collapse text-left text-sm'>
                <thead>
                  <tr className='border-b text-xs text-muted-foreground'>
                    <th className='py-2.5 pr-3'>Mã đơn / Ngày</th>
                    <th className='py-2.5 pr-3'>Tài khoản (UID / Email)</th>
                    <th className='py-2.5 pr-3'>Gói &amp; Thời hạn</th>
                    <th className='py-2.5 pr-3'>Tiền / CK</th>
                    <th className='py-2.5 pr-3'>Trạng thái</th>
                    <th className='py-2.5 text-right'>Xét duyệt</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map((item) => {
                    const isDone =
                      item.status === 'activated' || item.status === 'paid'
                    const isCanceled =
                      item.status === 'canceled' || item.status === 'refunded'
                    const months = item.billingCycle === 'yearly' ? 12 : 1
                    return (
                      <tr key={item.orderCode} className='border-b align-top'>
                        <td className='py-3 pr-3'>
                          <div className='font-mono font-semibold'>
                            {item.orderCode}
                          </div>
                          <div className='text-xs text-muted-foreground'>
                            {formatDateTime(item.createdAt)}
                          </div>
                        </td>
                        <td className='py-3 pr-3'>
                          <div className='font-medium'>
                            {item.customerName || '—'}
                          </div>
                          <div className='text-xs text-muted-foreground'>
                            {item.customerEmail || '—'}
                          </div>
                          <div className='font-mono text-[11px] text-muted-foreground'>
                            UID: {item.uid || '—'}
                          </div>
                        </td>
                        <td className='py-3 pr-3'>
                          <div className='font-medium'>{item.planName}</div>
                          {item.addonName && (
                            <div className='text-xs text-purple-700'>
                              + {item.addonName}
                            </div>
                          )}
                          <div className='text-xs text-muted-foreground'>
                            {months} tháng · {item.totalCreditsMonthly.toLocaleString('vi-VN')} cr · {item.totalStorageGb} GB
                          </div>
                        </td>
                        <td className='py-3 pr-3'>
                          <div className='font-semibold text-purple-700'>
                            {formatVnd(item.totalAmountVnd)}
                          </div>
                          <div className='font-mono text-xs text-muted-foreground'>
                            {item.transferNote || '—'}
                          </div>
                        </td>
                        <td className='py-3 pr-3'>
                          {isDone ? (
                            <Badge className='gap-1 bg-purple-600 text-white'>
                              <CheckCircle2 className='size-3' /> Đã kích hoạt
                            </Badge>
                          ) : isCanceled ? (
                            <Badge variant='destructive' className='gap-1'>
                              <XCircle className='size-3' /> Đã hủy/Hoàn
                            </Badge>
                          ) : (
                            <Badge variant='outline' className='gap-1'>
                              <Clock className='size-3' /> Chờ duyệt
                            </Badge>
                          )}
                        </td>
                        <td className='py-3 text-right'>
                          {isDone ? (
                            <span className='text-xs text-muted-foreground'>
                              {item.activatedAt
                                ? formatDateTime(item.activatedAt)
                                : 'Hoàn tất'}
                            </span>
                          ) : isCanceled ? (
                            <span className='text-xs text-muted-foreground'>
                              Đã đóng kỳ
                            </span>
                          ) : (
                            <Button
                              size='sm'
                              variant='outline'
                              disabled={approvingCode === item.orderCode}
                              onClick={() => handleApproveOrder(item)}
                              className='border-purple-600/40 hover:bg-purple-600 hover:text-white'
                            >
                              {approvingCode === item.orderCode ? (
                                <Loader2 className='size-3.5 animate-spin' />
                              ) : (
                                'Duyệt & Kích hoạt'
                              )}
                            </Button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
