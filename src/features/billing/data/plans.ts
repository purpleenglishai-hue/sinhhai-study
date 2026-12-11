export type BillingCycle = 'monthly' | 'yearly'
export type PlanId = 'basic' | 'pro' | 'vip'

export interface SubscriptionPlan {
  id: PlanId
  name: string
  subtitle: string
  badge?: string
  highlighted?: boolean
  monthlyPrice: number
  yearlyMonthlyPrice: number // Giá quy đổi/tháng khi thanh toán theo năm (-15%)
  storageGb: number
  maxFileSize: string
  bandwidthGb: number
  aiCreditsMonthly: number
  apiModeLabel: string
  highlights: string[]
}

export interface StorageAddon {
  id: string
  name: string
  extraStorageGb: number
  extraBandwidthGb: number
  extraAiCredits: number
  monthlyPrice: number
  note: string
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'basic',
    name: 'Gói Cơ Bản',
    subtitle: 'Dành cho phụ huynh & người học bắt đầu dùng AI hỗ trợ học tập hằng ngày',
    monthlyPrice: 499000,
    yearlyMonthlyPrice: 424000, // Tiết kiệm 15% khi đóng theo năm
    storageGb: 15,
    maxFileSize: '50 MB / tệp',
    bandwidthGb: 40,
    aiCreditsMonthly: 1500,
    apiModeLabel: 'API Router tiêu chuẩn + quota model nâng cao',
    highlights: [
      '1.500 Credit AI/tháng qua API Router (reset đầu kỳ)',
      '15 GB kho lưu trữ Firebase Storage (tối đa 50 MB/tệp)',
      'Trợ lý AI đọc, tóm tắt & giải đáp tài liệu học tập',
      'Nhắn tin, gọi thoại/video & gửi tài liệu nhanh chóng',
    ],
  },
  {
    id: 'pro',
    name: 'Gói Nâng Cao',
    subtitle: 'Phù hợp người đi làm, gia sư & học viên cần phân tích tài liệu sâu mỗi ngày',
    badge: 'Phổ biến nhất',
    highlighted: true,
    monthlyPrice: 999000,
    yearlyMonthlyPrice: 849000,
    storageGb: 50,
    maxFileSize: '250 MB / tệp',
    bandwidthGb: 120,
    aiCreditsMonthly: 3500,
    apiModeLabel: 'API Router thương mại + ưu tiên model trung & cao cấp',
    highlights: [
      '3.500 Credit AI/tháng qua API Router (reset đầu kỳ)',
      '50 GB kho lưu trữ ưu tiên (tối đa 250 MB/tệp)',
      'AI phân tích tài liệu chuyên sâu, trích xuất & tạo câu hỏi ôn tập',
      'Gửi nhiều ảnh/video & tài liệu trong hộp chat + mở khóa tính năng mới',
    ],
  },
  {
    id: 'vip',
    name: 'Gói VIP Full',
    subtitle: 'Trọn bộ sức mạnh AI, lưu trữ dung lượng lớn & ưu tiên cao nhất toàn hệ sinh thái',
    badge: 'Full tính năng & ưu tiên',
    monthlyPrice: 1499000,
    yearlyMonthlyPrice: 1274000,
    storageGb: 150,
    maxFileSize: '1 GB / tệp',
    bandwidthGb: 300,
    aiCreditsMonthly: 6000,
    apiModeLabel: 'Model cao cấp nhất + hạn mức lớn + tính năng mới sớm nhất',
    highlights: [
      '6.000 Credit AI/tháng với các model cao cấp nhất',
      '150 GB kho lưu trữ ưu tiên (hỗ trợ tệp lớn tới 1 GB)',
      'AI phân tích chuyên sâu toàn bộ hệ sinh thái & kho tài liệu',
      'Mở khóa toàn bộ tính năng mới cập nhật & hỗ trợ ưu tiên',
    ],
  },
]

export const STORAGE_ADDONS: StorageAddon[] = [
  {
    id: 'addon-20gb',
    name: 'Thuê bao Kho + AI Phân tích +20 GB',
    extraStorageGb: 20,
    extraBandwidthGb: 50,
    extraAiCredits: 800,
    monthlyPrice: 149000,
    note: 'Cộng thêm 20 GB lưu trữ Firebase Storage & 800 Credit AI phân tích tài liệu/tháng.',
  },
  {
    id: 'addon-50gb',
    name: 'Thuê bao Kho + AI Phân tích +50 GB',
    extraStorageGb: 50,
    extraBandwidthGb: 120,
    extraAiCredits: 1800,
    monthlyPrice: 299000,
    note: 'Cộng thêm 50 GB lưu trữ ưu tiên & 1.800 Credit AI phân tích chuyên sâu/tháng.',
  },
]

export function getPlanTotalVnd(plan: SubscriptionPlan, cycle: BillingCycle): number {
  return cycle === 'yearly' ? plan.yearlyMonthlyPrice * 12 : plan.monthlyPrice
}

export function getAddonTotalVnd(addon: StorageAddon, cycle: BillingCycle): number {
  return cycle === 'yearly' ? addon.monthlyPrice * 12 : addon.monthlyPrice
}

export function formatVnd(amount: number): string {
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(amount))}đ`
}
