import {
  doc,
  getDoc,
  increment,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore'
import { db } from '@/firebase'
import {
  type AiModelModeId,
  type PlanId,
  getAiModeConfig,
  getCreditsForMode,
} from '../data/plans'

export type QuotaAccessSource = 'paid_plan' | 'free_fallback' | 'none'

export interface UserSubscription {
  planId?: PlanId | string
  planName?: string
  billingCycle?: 'monthly' | 'yearly'
  addonId?: string | null
  addonName?: string | null
  storageQuotaGb?: number
  bandwidthQuotaGb?: number
  aiCreditsMonthly?: number
  aiCreditsRemaining?: number
  freeFallbackUsedToday?: number
  freeFallbackDateKey?: string
  status?: 'active' | 'expired' | string
  activatedAt?: string
  expiresAt?: string
}

export interface QuotaCheckResult {
  allowed: boolean
  source: QuotaAccessSource
  shouldSuggestAddon: boolean
  reason?: string
  mode: AiModelModeId
  requiredCredits: number
  subscription: UserSubscription | null
  remainingCredits: number
  storageQuotaGb: number
}

const DAILY_FREE_FALLBACK_LIMIT = 20

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

export async function getUserSubscription(
  uid: string
): Promise<UserSubscription | null> {
  if (!uid) return null
  const snap = await getDoc(doc(db, 'users', uid))
  if (!snap.exists()) return null
  return (snap.data()?.subscription as UserSubscription) || null
}

export async function checkAiQuotaForMode(
  uid: string,
  mode: AiModelModeId = 'balanced',
  extraWeight = 1
): Promise<QuotaCheckResult> {
  const sub = await getUserSubscription(uid)
  const modeConfig = getAiModeConfig(mode)
  const requiredCredits = getCreditsForMode(mode, extraWeight)

  if (!sub || !sub.planName) {
    return {
      allowed: false,
      source: 'none',
      shouldSuggestAddon: false,
      reason:
        'Tài khoản chưa kích hoạt gói dịch vụ. Vui lòng chọn gói tại trang Bảng giá.',
      mode,
      requiredCredits,
      subscription: null,
      remainingCredits: 0,
      storageQuotaGb: 0,
    }
  }

  if (sub.expiresAt) {
    const expTime = new Date(sub.expiresAt).getTime()
    if (!Number.isNaN(expTime) && Date.now() > expTime) {
      return {
        allowed: false,
        source: 'none',
        shouldSuggestAddon: true,
        reason:
          'Gói dịch vụ của bạn đã hết hạn. Vui lòng gia hạn hoặc đăng ký gói bổ sung để tiếp tục dùng gói chính.',
        mode,
        requiredCredits,
        subscription: sub,
        remainingCredits: 0,
        storageQuotaGb: Number(sub.storageQuotaGb || 0),
      }
    }
  }

  const planKey = (sub.planId as PlanId) || 'basic'
  const remaining = Number(sub.aiCreditsRemaining ?? sub.aiCreditsMonthly ?? 0)
  const storageQuotaGb = Number(sub.storageQuotaGb || 0)

  // Nếu còn đủ Credit gói chính thì kiểm tra quyền chế độ và cho dùng gói chính
  if (remaining >= requiredCredits) {
    if (!modeConfig.allowedPlans.includes(planKey)) {
      return {
        allowed: false,
        source: 'paid_plan',
        shouldSuggestAddon: true,
        reason: `Chế độ "${modeConfig.name}" áp dụng cho Gói Nâng Cao và Gói VIP Full. Hãy chuyển sang chế độ Cân bằng hoặc Tiết kiệm, hoặc nâng cấp gói.`,
        mode,
        requiredCredits,
        subscription: sub,
        remainingCredits: remaining,
        storageQuotaGb,
      }
    }

    return {
      allowed: true,
      source: 'paid_plan',
      shouldSuggestAddon: false,
      mode,
      requiredCredits,
      subscription: sub,
      remainingCredits: remaining,
      storageQuotaGb,
    }
  }

  // Hết Credit gói chính nhưng gói vẫn còn hạn -> tự chuyển sang luồng miễn phí cơ bản
  const todayKey = getTodayKey()
  const usedToday =
    sub.freeFallbackDateKey === todayKey
      ? Number(sub.freeFallbackUsedToday || 0)
      : 0

  if (usedToday < DAILY_FREE_FALLBACK_LIMIT) {
    return {
      allowed: true,
      source: 'free_fallback',
      shouldSuggestAddon: true,
      reason: `Bạn đã dùng hết Credit gói chính trong kỳ này nên đang chuyển sang chế độ miễn phí cơ bản (không pro, còn ${DAILY_FREE_FALLBACK_LIMIT - usedToday} lượt hôm nay). Bạn có thể đăng ký thêm gói bổ sung để dùng lại đầy đủ quyền lợi gói chính.`,
      mode: 'economy',
      requiredCredits: 0,
      subscription: sub,
      remainingCredits: Math.max(0, remaining),
      storageQuotaGb,
    }
  }

  return {
    allowed: false,
    source: 'none',
    shouldSuggestAddon: true,
    reason:
      'Bạn đã dùng hết Credit gói chính và hết lượt miễn phí dự phòng hôm nay. Vui lòng đăng ký gói bổ sung để mở rộng hạn mức ngay.',
    mode: 'economy',
    requiredCredits,
    subscription: sub,
    remainingCredits: Math.max(0, remaining),
    storageQuotaGb,
  }
}

export async function consumeAiCredits(
  uid: string,
  creditsUsed: number,
  source: QuotaAccessSource = 'paid_plan'
): Promise<void> {
  if (!uid) return

  if (source === 'free_fallback') {
    const todayKey = getTodayKey()
    const currentSub = await getUserSubscription(uid)
    const prevCount =
      currentSub?.freeFallbackDateKey === todayKey
        ? Number(currentSub?.freeFallbackUsedToday || 0)
        : 0

    await setDoc(
      doc(db, 'users', uid),
      {
        subscription: {
          freeFallbackDateKey: todayKey,
          freeFallbackUsedToday: prevCount + 1,
          updatedAt: serverTimestamp(),
        },
      },
      { merge: true }
    )
    return
  }

  if (creditsUsed <= 0) return

  await setDoc(
    doc(db, 'users', uid),
    {
      subscription: {
        aiCreditsRemaining: increment(-Math.abs(creditsUsed)),
        updatedAt: serverTimestamp(),
      },
    },
    { merge: true }
  )
}
