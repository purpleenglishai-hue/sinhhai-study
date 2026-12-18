export type BillingCycle = 'monthly' | 'yearly'
export type PlanId = 'basic' | 'pro' | 'vip'
export type AiModelModeId = 'economy' | 'balanced' | 'deep'

export interface AiModelModeConfig {
  id: AiModelModeId
  name: string
  badge: string
  description: string
  openRouterModelHint: string
  baseCredits: number
  allowedPlans: PlanId[]
}

export interface SubscriptionPlan {
  id: PlanId
  name: string
  subtitle: string
  badge?: string
  monthlyPrice: number
  yearlyMonthlyPrice: number
  storageGb: number
  bandwidthGb: number
  maxFileSize: string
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

export const AI_MODEL_MODES: AiModelModeConfig[] = [
  {
    id: 'economy',
    name: 'Tiết kiệm (Nhanh)',
    badge: 'Ít hao Credit',
    description:
      'Phản hồi nhanh, phù hợp hỏi đáp hằng ngày, dịch thuật, tóm tắt ngắn và giữ Credit dùng được lâu.',
    openRouterModelHint: 'fast-low-cost',
    baseCredits: 5,
    allowedPlans: ['basic', 'pro', 'vip'],
  },
  {
    id: 'balanced',
    name: 'Cân bằng',
    badge: 'Vừa đủ',
    description:
      'Cân bằng tốt giữa tốc độ và chất lượng trả lời cho đọc tài liệu, soạn bài và giải đáp học tập.',
    openRouterModelHint: 'balanced-mid',
    baseCredits: 15,
    allowedPlans: ['basic', 'pro', 'vip'],
  },
  {
    id: 'deep',
    name: 'Chuyên sâu',
    badge: 'Suy luận mạnh',
    description:
      'Ưu tiên model mạnh và phân tích sâu cho tài liệu dài, nhiều file hoặc bài toán phức tạp.',
    openRouterModelHint: 'deep-reasoning',
    baseCredits: 40,
    allowedPlans: ['basic', 'pro', 'vip'],
  },
]

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  {
    id: 'basic',
    name: 'Gói Cơ Bản',
    subtitle:
      'Dành cho phụ huynh & người học bắt đầu dùng AI hỗ trợ học tập hằng ngày',
    monthlyPrice: 499000,
    yearlyMonthlyPrice: Math.round(499000 * 0.85),
    storageGb: 15,
    bandwidthGb: 40,
    maxFileSize: '50 MB / tệp',
    aiCreditsMonthly: 1500,
    apiModeLabel: 'OpenRouter tiêu chuẩn · Đủ 3 chế độ Nhanh, Cân bằng & Chuyên sâu',
    highlights: [
      '1.500 Credit AI/tháng qua OpenRouter (reset đầu kỳ)',
      '15 GB kho lưu trữ Firebase Storage (tối đa 50 MB/tệp)',
      'Trợ lý AI đọc, tóm tắt & giải đáp tài liệu học tập',
      'Nhắn tin, gọi thoại/video & gửi tài liệu nhanh chóng',
    ],
  },
  {
    id: 'pro',
    name: 'Gói Nâng Cao',
    subtitle:
      'Phù hợp người đi làm, gia sư & học viên cần phân tích tài liệu sâu mỗi ngày',
    badge: 'Phổ biến nhất',
    monthlyPrice: 999000,
    yearlyMonthlyPrice: Math.round(999000 * 0.85),
    storageGb: 50,
    bandwidthGb: 120,
    maxFileSize: '250 MB / tệp',
    aiCreditsMonthly: 3500,
    apiModeLabel:
      'OpenRouter thương mại · Mở đủ chế độ Tiết kiệm, Cân bằng & Chuyên sâu',
    highlights: [
      '3.500 Credit AI/tháng qua OpenRouter (reset đầu kỳ)',
      '50 GB kho lưu trữ ưu tiên (tối đa 250 MB/tệp)',
      'AI phân tích tài liệu chuyên sâu, trích xuất & tạo câu hỏi ôn tập',
      'Gửi nhiều ảnh/video & tài liệu trong hộp chat + mở khóa tính năng mới',
    ],
  },
  {
    id: 'vip',
    name: 'Gói VIP Full',
    subtitle:
      'Trọn bộ sức mạnh AI, lưu trữ dung lượng lớn & ưu tiên cao nhất toàn hệ sinh thái',
    badge: 'Full tính năng & ưu tiên',
    monthlyPrice: 1499000,
    yearlyMonthlyPrice: Math.round(1499000 * 0.85),
    storageGb: 150,
    bandwidthGb: 300,
    maxFileSize: '1 GB / tệp',
    aiCreditsMonthly: 6000,
    apiModeLabel:
      'OpenRouter cao cấp nhất · Hạn mức lớn & ưu tiên chế độ Chuyên sâu',
    highlights: [
      '6.000 Credit AI/tháng với toàn bộ chế độ model qua OpenRouter',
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
    extraBandwidthGb: 60,
    extraAiCredits: 800,
    monthlyPrice: 149000,
    note: 'Cộng thêm 20 GB lưu trữ Firebase Storage & 800 Credit AI phân tích tài liệu/tháng.',
  },
  {
    id: 'addon-50gb',
    name: 'Thuê bao Kho + AI Phân tích +50 GB',
    extraStorageGb: 50,
    extraBandwidthGb: 150,
    extraAiCredits: 1800,
    monthlyPrice: 299000,
    note: 'Cộng thêm 50 GB lưu trữ ưu tiên & 1.800 Credit AI phân tích chuyên sâu/tháng.',
  },
]

export function formatVnd(amount: number): string {
  return `${amount.toLocaleString('vi-VN')}đ`
}

export function getPlanTotalVnd(
  plan: SubscriptionPlan,
  cycle: BillingCycle
): number {
  if (cycle === 'yearly') {
    return plan.yearlyMonthlyPrice * 12
  }
  return plan.monthlyPrice
}

export function getAddonTotalVnd(
  addon: StorageAddon,
  cycle: BillingCycle
): number {
  const effectiveMonthly =
    cycle === 'yearly' ? Math.round(addon.monthlyPrice * 0.85) : addon.monthlyPrice
  return cycle === 'yearly' ? effectiveMonthly * 12 : effectiveMonthly
}

export function getAiModeConfig(mode: AiModelModeId): AiModelModeConfig {
  return (
    AI_MODEL_MODES.find((item) => item.id === mode) || AI_MODEL_MODES[1]
  )
}

export function getCreditsForMode(
  mode: AiModelModeId,
  extraWeight = 1
): number {
  const config = getAiModeConfig(mode)
  return Math.max(1, Math.round(config.baseCredits * extraWeight))
}
