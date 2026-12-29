import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
} from 'lucide-react'
import { onAuthStateChanged, type User } from 'firebase/auth'
import {
  collection,
  getDocs,
  limit,
  orderBy,
  query,
} from 'firebase/firestore'
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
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

interface AdminOrderRow {
  orderCode: string
  uid: string
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  planId: string
  planName: string
  billingCycle: 'monthly' | 'yearly'
  addonName?: string | null
  planAmountVnd?: number
  addonAmountVnd?: number
  totalAmountVnd: number
  totalStorageGb: number
  totalBandwidthGb: number
  totalCreditsMonthly: number
  paymentMethod?: string
  transferNote?: string
  status: OrderStatus
  createdAt?: { seconds?: number } | string | null
  activatedAt?: string | null
  expiresAt?: string | null
}

function formatDateTime(value: AdminOrderRow['createdAt']): string {
  if (!value) return '—'
  if (typeof value === 'string') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? value : d.toLocaleString('vi-VN')
  }
  if (typeof value === 'object' && typeof value.seconds === 'number') {
    return new Date(value.seconds * 1000).toLocaleString('vi-VN')
  }
  return '—'
}

export function AdminOrdersPage() {
  const navigate = useNavigate()
  const [currentUser, setCurrentUser] = useState<User | null | undefined>(
    undefined
  )
  const [orders, setOrders] = useState<AdminOrderRow[]>([])
  const [loading, setLoading] = useState(true)
  const [searchText, setSearchText] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'done'>(
    'all'
  )
  const [approvingCode, setApprovingCode] = useState<string | null>(null)
  const [exportingDocx, setExportingDocx] = useState(false)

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
        limit(200)
      )
      const snap = await getDocs(q)
      const rows: AdminOrderRow[] = snap.docs.map((d) => ({
        orderCode: d.id,
        ...(d.data() as Omit<AdminOrderRow, 'orderCode'>),
      }))
      setOrders(rows)
    } catch (error: any) {
      console.error('Lỗi tải danh sách đơn:', error)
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
    loadOrders()
  }, [currentUser, isAdmin])

  const filteredOrders = useMemo(() => {
    const kw = searchText.trim().toLowerCase()
    return orders.filter((item) => {
      const isDone = item.status === 'activated' || item.status === 'paid'
      if (statusFilter === 'pending' && isDone) return false
      if (statusFilter === 'done' && !isDone) return false
      if (!kw) return true
      return (
        item.orderCode.toLowerCase().includes(kw) ||
        (item.customerEmail || '').toLowerCase().includes(kw) ||
        (item.customerName || '').toLowerCase().includes(kw) ||
        (item.transferNote || '').toLowerCase().includes(kw)
      )
    })
  }, [orders, searchText, statusFilter])

  const summary = useMemo(() => {
    const totalOrders = filteredOrders.length
    const activatedOrders = filteredOrders.filter(
      (o) => o.status === 'activated' || o.status === 'paid'
    )
    const pendingCount = totalOrders - activatedOrders.length
    const grossRevenue = filteredOrders.reduce(
      (sum, o) => sum + (o.totalAmountVnd || 0),
      0
    )
    const confirmedRevenue = activatedOrders.reduce(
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
      pendingCount,
      grossRevenue,
      confirmedRevenue,
      totalMonths,
    }
  }, [filteredOrders])

  // Gọi endpoint server/Admin SDK để duyệt đơn & ghi subscription (an toàn với Rules khóa client)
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
      await loadOrders()
    } catch (error: any) {
      toast.error(error?.message || 'Không thể duyệt đơn lúc này.')
    } finally {
      setApprovingCode(null)
    }
  }

  const handleExportWord = async () => {
    if (filteredOrders.length === 0) {
      toast.info('Không có dữ liệu đơn hàng để xuất Word.')
      return
    }
    setExportingDocx(true)
    try {
      const headerCells = [
        'Mã đơn',
        'Ngày đăng ký',
        'Khách hàng / Email',
        'Gói & Chu kỳ',
        'Số tiền',
        'Nội dung CK',
        'Trạng thái',
      ].map(
        (text) =>
          new TableCell({
            children: [
              new Paragraph({
                children: [new TextRun({ text, bold: true, size: 18 })],
              }),
            ],
          })
      )

      const dataRows = filteredOrders.map(
        (o) =>
          new TableRow({
            children: [
              o.orderCode,
              formatDateTime(o.createdAt),
              `${o.customerName || '—'} (${o.customerEmail || '—'})`,
              `${o.planName}${o.addonName ? ` + ${o.addonName}` : ''} (${o.billingCycle === 'yearly' ? '12 tháng' : '1 tháng'})`,
              formatVnd(o.totalAmountVnd),
              o.transferNote || '—',
              o.status === 'activated' || o.status === 'paid'
                ? 'Đã kích hoạt'
                : 'Chờ duyệt',
            ].map(
              (val) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: val, size: 17 })],
                    }),
                  ],
                })
            ),
          })
      )

      const docFile = new Document({
        sections: [
          {
            children: [
              new Paragraph({
                text: 'BÁO CÁO KẾ TOÁN & DUYỆT ĐƠN ĐĂNG KÝ SINHHAI',
                heading: HeadingLevel.HEADING_1,
                alignment: AlignmentType.CENTER,
              }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `Ngày xuất: ${new Date().toLocaleString('vi-VN')} | Người lập: ${currentUser?.email || ''}`,
                    size: 20,
                  }),
                ],
              }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `Tổng đơn: ${summary.totalOrders} | Đã kích hoạt: ${summary.activatedCount} | Chờ duyệt: ${summary.pendingCount} | Tổng tháng cấp: ${summary.totalMonths} tháng`,
                    bold: true,
                    size: 20,
                  }),
                ],
              }),
              new Paragraph({
                children: [
                  new TextRun({
                    text: `Doanh thu đã xác nhận: ${formatVnd(summary.confirmedRevenue)} | Tổng giá trị đơn lọc: ${formatVnd(summary.grossRevenue)}`,
                    bold: true,
                    size: 20,
                  }),
                ],
              }),
              new Table({
                width: { size: 100, type: WidthType.PERCENTAGE },
                borders: {
                  top: { style: BorderStyle.SINGLE, size: 1 },
                  bottom: { style: BorderStyle.SINGLE, size: 1 },
                  left: { style: BorderStyle.SINGLE, size: 1 },
                  right: { style: BorderStyle.SINGLE, size: 1 },
                  insideHorizontal: { style: BorderStyle.SINGLE, size: 1 },
                  insideVertical: { style: BorderStyle.SINGLE, size: 1 },
                },
                rows: [new TableRow({ children: headerCells }), ...dataRows],
              }),
            ],
          },
        ],
      })

      const blob = await Packer.toBlob(docFile)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const stamp = new Date().toISOString().slice(0, 10)
      a.href = url
      a.download = `sinhhai-ke-toan-don-hang-${stamp}.docx`
      a.click()
      URL.revokeObjectURL(url)
      toast.success('Đã xuất file Word kế toán.')
    } catch (error: any) {
      toast.error(error?.message || 'Không thể xuất file Word.')
    } finally {
      setExportingDocx(false)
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
            <h1 className='text-2xl font-bold tracking-tight'>
              Duyệt đơn & Sổ kế toán{' '}
              <span className='text-purple-600'>sinhHAI</span>
            </h1>
            <p className='text-sm text-muted-foreground'>
              Đối chiếu biến động từ email MB Bank ({ADMIN_EMAILS[0]}), xét duyệt kích hoạt và xuất báo cáo Word.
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
              onClick={handleExportWord}
              disabled={exportingDocx}
              className='gap-1.5 border-purple-600/40 hover:bg-purple-600 hover:text-white'
            >
              {exportingDocx ? (
                <Loader2 className='size-4 animate-spin' />
              ) : (
                <Download className='size-4' />
              )}
              <span>Lưu file Word (.docx)</span>
            </Button>
          </div>
        </div>

        {/* 4 thẻ thống kê */}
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
              <CardDescription>Đơn chờ duyệt / Đã kích hoạt</CardDescription>
              <CardTitle className='text-xl'>
                {summary.pendingCount} chờ / {summary.activatedCount} đã bật
              </CardTitle>
            </CardHeader>
          </Card>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Tổng số tháng đã cấp</CardDescription>
              <CardTitle className='text-xl'>{summary.totalMonths} tháng</CardTitle>
            </CardHeader>
          </Card>
          <Card className='border-purple-600/25'>
            <CardHeader className='pb-2'>
              <CardDescription>Tổng giá trị đơn (bộ lọc)</CardDescription>
              <CardTitle className='text-xl'>
                {formatVnd(summary.grossRevenue)}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>

        {/* Bộ lọc */}
        <Card className='border-purple-600/25'>
          <CardContent className='flex flex-wrap items-center justify-between gap-3 pt-6'>
            <div className='relative min-w-[240px] flex-1'>
              <Search className='absolute top-2.5 left-3 size-4 text-muted-foreground' />
              <Input
                placeholder='Tìm mã đơn SH..., email, tên, nội dung CK...'
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                className='pl-9'
              />
            </div>
            <div className='flex gap-2'>
              {(['all', 'pending', 'done'] as const).map((tab) => (
                <Button
                  key={tab}
                  size='sm'
                  variant={statusFilter === tab ? 'default' : 'outline'}
                  onClick={() => setStatusFilter(tab)}
                >
                  {tab === 'all'
                    ? 'Tất cả'
                    : tab === 'pending'
                      ? 'Chờ duyệt'
                      : 'Đã kích hoạt'}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>

        {/* Bảng kế toán & xét duyệt */}
        <Card className='border-purple-600/25'>
          <CardHeader>
            <CardTitle className='flex items-center gap-2 text-base'>
              <FileSpreadsheet className='size-4 text-purple-600' />
              <span>Danh sách đơn hàng & thông tin kế toán</span>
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
                    <th className='py-2.5 pr-3'>Khách hàng</th>
                    <th className='py-2.5 pr-3'>Gói & Thời hạn</th>
                    <th className='py-2.5 pr-3'>Tiền / CK</th>
                    <th className='py-2.5 pr-3'>Trạng thái</th>
                    <th className='py-2.5 text-right'>Xét duyệt</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredOrders.map((item) => {
                    const isDone =
                      item.status === 'activated' || item.status === 'paid'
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
                          {item.customerPhone && (
                            <div className='text-xs text-muted-foreground'>
                              {item.customerPhone}
                            </div>
                          )}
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
