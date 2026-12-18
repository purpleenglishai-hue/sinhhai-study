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

export type QuotaAccessSource =
  | 'paid_plan'
  | 'free_fallback'
  | 'guest_free'
  | 'none'

export type UserTierStatus =
  | 'guest'
  | 'authenticated_free'
  | 'paid_active'
  | 'paid_expired'

export type QuotaFeatureType = 'basic_chat' | 'image_gen' | 'storage_ai'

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
  status?: 'active' | 'expired' | 'paid' | 'trialing' | string
  activatedAt?: string
  expiresAt?: string
}

export interface QuotaCheckResult {
  allowed: boolean
  tier: UserTierStatus
  source: QuotaAccessSource
  shouldSuggestAddon: boolean
  shouldShowUpgradePopup: boolean
  shouldPromptLogin?: boolean
  upgradeUrl: string
  reason?: string
  mode: AiModelModeId
  requiredCredits: number
  subscription: UserSubscription | null
  remainingCredits: number
  storageQuotaGb: number
}

const GUEST_UPGRADE_POPUP_EVERY = 3
const AUTH_FREE_UPGRADE_POPUP_EVERY = 5
const PAID_EXHAUSTED_POPUP_EVERY = 5
const GUEST_STORAGE_KEY = 'sinhhai_guest_quota_v1'
const PRICING_ROUTE = '/pricing'

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function getGuestUsedToday(): number {
  if (typeof window === 'undefined') return 0
  try {
    const raw = window.localStorage.getItem(GUEST_STORAGE_KEY)
    if (!raw) return 0
    const parsed = JSON.parse(raw)
    if (parsed?.dateKey === getTodayKey()) {
      return Number(parsed?.usedToday || 0)
    }
    return 0
  } catch {
    return 0
  }
}

function incrementGuestUsedToday(): void {
  if (typeof window === 'undefined') return
  try {
    const nextUsed = getGuestUsedToday() + 1
    window.localStorage.setItem(
      GUEST_STORAGE_KEY,
      JSON.stringify({
        dateKey: getTodayKey(),
        usedToday: nextUsed,
      })
    )
  } catch {
    // Bỏ qua nếu trình duyệt chặn localStorage
  }
}

function getPremiumFeatureLabel(feature: QuotaFeatureType): string {
  if (feature === 'image_gen') return 'Tạo hình ảnh AI'
  if (feature === 'storage_ai') return 'Kho tài liệu & Phân tích tệp AI'
  return 'Tính năng nâng cao'
}

function normalizePlanKey(sub: UserSubscription): PlanId | null {
  const raw = String(sub.planId || sub.planName || '').toLowerCase()
  if (!raw || raw === 'free' || raw === 'none' || raw === 'guest') return null
  if (raw.includes('vip')) return 'vip'
  if (raw.includes('pro') || raw.includes('nâng cao') || raw.includes('nang cao')) {
    return 'pro'
  }
  if (raw.includes('basic') || raw.includes('cơ bản') || raw.includes('co ban')) {
    return 'basic'
  }
  return 'basic'
}

function isSubscriptionActiveStatus(sub: UserSubscription): boolean {
  const status = String(sub.status || 'active').toLowerCase()
  if (status === 'expired' || status === 'cancelled' || status === 'canceled') {
    return false
  }
  if (sub.expiresAt) {
    const expTime = new Date(sub.expiresAt).getTime()
    if (!Number.isNaN(expTime) && Date.now() > expTime) {
      return false
    }
  }
  return status === 'active' || status === 'paid' || status === 'trialing'
}

export async function getUserSubscription(
  uid?: string | null
): Promise<UserSubscription | null> {
  if (!uid) return null
  const snap = await getDoc(doc(db, 'users', uid))
  if (!snap.exists()) return null
  return (snap.data()?.subscription as UserSubscription) || null
}

export async function checkAiQuotaForMode(
  uid: string | null | undefined,
  mode: AiModelModeId = 'balanced',
  extraWeight = 1,
  feature: QuotaFeatureType = 'basic_chat'
): Promise<QuotaCheckResult> {
  const modeConfig = getAiModeConfig(mode)
  const requiredCredits = getCreditsForMode(mode, extraWeight)
  const todayKey = getTodayKey()
  const isPremiumOnlyFeature =
    feature === 'image_gen' || feature === 'storage_ai'

  // 1. KHÁCH LẠ CHƯA ĐĂNG NHẬP
  if (!uid) {
    if (isPremiumOnlyFeature) {
      return {
        allowed: false,
        tier: 'guest',
        source: 'none',
        shouldSuggestAddon: true,
        shouldShowUpgradePopup: true,
        shouldPromptLogin: true,
        upgradeUrl: PRICING_ROUTE,
        reason: `${getPremiumFeatureLabel(feature)} chỉ dành cho tài khoản đã đăng ký gói dịch vụ. Vui lòng đăng nhập và nâng cấp gói tại trang Bảng giá.`,
        mode: 'economy',
        requiredCredits,
        subscription: null,
        remainingCredits: 0,
        storageQuotaGb: 0,
      }
    }

    const usedGuest = getGuestUsedToday()
    const nextTurn = usedGuest + 1
    const showPopup =
      nextTurn >= GUEST_UPGRADE_POPUP_EVERY &&
      nextTurn % GUEST_UPGRADE_POPUP_EVERY === 0

    return {
      allowed: true,
      tier: 'guest',
      source: 'guest_free',
      shouldSuggestAddon: showPopup,
      shouldShowUpgradePopup: showPopup,
      shouldPromptLogin: true,
      upgradeUrl: PRICING_ROUTE,
      reason: showPopup
        ? 'Bạn đang trải nghiệm bản miễn phí cơ bản. Nâng cấp gói để mở khóa Tạo hình AI, Kho tài liệu và các model thông minh hơn!'
        : undefined,
      mode: 'economy',
      requiredCredits: 0,
      subscription: null,
      remainingCredits: 0,
      storageQuotaGb: 0,
    }
  }

  const sub = await getUserSubscription(uid)
  const planKey = sub ? normalizePlanKey(sub) : null

  // 2. ĐÃ ĐĂNG NHẬP NHƯNG CHƯA CÓ GÓI TRẢ PHÍ
  if (!sub || !planKey) {
    if (isPremiumOnlyFeature) {
      return {
        allowed: false,
        tier: 'authenticated_free',
        source: 'none',
        shouldSuggestAddon: true,
        shouldShowUpgradePopup: true,
        upgradeUrl: PRICING_ROUTE,
        reason: `${getPremiumFeatureLabel(feature)} chỉ áp dụng cho thành viên đã đăng ký gói. Hãy chọn gói tại trang Bảng giá để mở khóa 3 chế độ AI.`,
        mode: 'economy',
        requiredCredits,
        subscription: null,
        remainingCredits: 0,
        storageQuotaGb: 0,
      }
    }

    const usedFree =
      sub?.freeFallbackDateKey === todayKey
        ? Number(sub?.freeFallbackUsedToday || 0)
        : 0
    const nextTurn = usedFree + 1
    const showPopup =
      nextTurn >= AUTH_FREE_UPGRADE_POPUP_EVERY &&
      nextTurn % AUTH_FREE_UPGRADE_POPUP_EVERY === 0

    return {
      allowed: true,
      tier: 'authenticated_free',
      source: 'free_fallback',
      shouldSuggestAddon: showPopup,
      shouldShowUpgradePopup: showPopup,
      upgradeUrl: PRICING_ROUTE,
      reason: showPopup
        ? 'Bạn đang dùng chế độ miễn phí cơ bản. Nâng cấp gói để mở khóa Tạo hình AI, Kho lưu trữ tài liệu và đủ 3 chế độ AI!'
        : undefined,
      mode: 'economy',
      requiredCredits: 0,
      subscription: null,
      remainingCredits: 0,
      storageQuotaGb: 0,
    }
  }

  // 3. ĐÃ ĐĂNG KÝ GÓI -> KIỂM TRA TRẠNG THÁI & HẠN SỬ DỤNG
  if (!isSubscriptionActiveStatus(sub)) {
    if (isPremiumOnlyFeature) {
      return {
        allowed: false,
        tier: 'paid_expired',
        source: 'none',
        shouldSuggestAddon: true,
        shouldShowUpgradePopup: true,
        upgradeUrl: PRICING_ROUTE,
        reason: `Gói dịch vụ của bạn đã hết hạn nên tạm khóa ${getPremiumFeatureLabel(feature)}. Vui lòng gia hạn tại trang Bảng giá.`,
        mode,
        requiredCredits,
        subscription: sub,
        remainingCredits: 0,
        storageQuotaGb: Number(sub.storageQuotaGb || 0),
      }
    }

    const usedToday =
      sub.freeFallbackDateKey === todayKey
        ? Number(sub.freeFallbackUsedToday || 0)
        : 0
    const nextTurn = usedToday + 1
    const showPopup =
      nextTurn >= AUTH_FREE_UPGRADE_POPUP_EVERY &&
      nextTurn % AUTH_FREE_UPGRADE_POPUP_EVERY === 0

    return {
      allowed: true,
      tier: 'paid_expired',
      source: 'free_fallback',
      shouldSuggestAddon: true,
      shouldShowUpgradePopup: showPopup,
      upgradeUrl: PRICING_ROUTE,
      reason: showPopup
        ? 'Gói dịch vụ của bạn đã hết hạn. Bạn vẫn có thể dùng bản miễn phí cơ bản hoặc gia hạn tại trang Bảng giá.'
        : undefined,
      mode: 'economy',
      requiredCredits: 0,
      subscription: sub,
      remainingCredits: 0,
      storageQuotaGb: Number(sub.storageQuotaGb || 0),
    }
  }

  const remaining = Number(sub.aiCreditsRemaining ?? sub.aiCreditsMonthly ?? 0)
  const storageQuotaGb = Number(sub.storageQuotaGb || 0)

  // Gói đang hoạt động và còn đủ Credit -> mở đủ 3 chế độ (Nhanh / Cân bằng / Chuyên sâu)
  if (remaining >= requiredCredits) {
    if (!modeConfig.allowedPlans.includes(planKey)) {
      return {
        allowed: false,
        tier: 'paid_active',
        source: 'paid_plan',
        shouldSuggestAddon: true,
        shouldShowUpgradePopup: true,
        upgradeUrl: PRICING_ROUTE,
        reason: `Chế độ "${modeConfig.name}" chưa được bật cho gói hiện tại.`,
        mode,
        requiredCredits,
        subscription: sub,
        remainingCredits: remaining,
        storageQuotaGb,
      }
    }

    return {
      allowed: true,
      tier: 'paid_active',
      source: 'paid_plan',
      shouldSuggestAddon: false,
      shouldShowUpgradePopup: false,
      upgradeUrl: PRICING_ROUTE,
      mode,
      requiredCredits,
      subscription: sub,
      remainingCredits: remaining,
      storageQuotaGb,
    }
  }

  // Hết Credit gói chính nhưng gói còn hạn
  if (isPremiumOnlyFeature) {
    return {
      allowed: false,
      tier: 'paid_active',
      source: 'none',
      shouldSuggestAddon: true,
      shouldShowUpgradePopup: true,
      upgradeUrl: PRICING_ROUTE,
      reason: `Bạn đã dùng hết Credit gói chính để chạy ${getPremiumFeatureLabel(feature)}. Vui lòng đăng ký gói bổ sung tại trang Bảng giá để dùng tiếp.`,
      mode,
      requiredCredits,
      subscription: sub,
      remainingCredits: Math.max(0, remaining),
      storageQuotaGb,
    }
  }

  const usedToday =
    sub.freeFallbackDateKey === todayKey
      ? Number(sub.freeFallbackUsedToday || 0)
      : 0
  const nextTurn = usedToday + 1
  const showPopup =
    nextTurn >= PAID_EXHAUSTED_POPUP_EVERY &&
    nextTurn % PAID_EXHAUSTED_POPUP_EVERY === 0

  return {
    allowed: true,
    tier: 'paid_active',
    source: 'free_fallback',
    shouldSuggestAddon: true,
    shouldShowUpgradePopup: showPopup,
    upgradeUrl: PRICING_ROUTE,
    reason: showPopup
      ? 'Bạn đã dùng hết Credit gói chính trong kỳ này và đang chạy chế độ miễn phí cơ bản. Đăng ký gói bổ sung để mở lại đầy đủ Credit!'
      : undefined,
    mode: 'economy',
    requiredCredits: 0,
    subscription: sub,
    remainingCredits: Math.max(0, remaining),
    storageQuotaGb,
  }
}

export async function consumeAiCredits(
  uid: string | null | undefined,
  creditsUsed: number,
  source: QuotaAccessSource = 'paid_plan'
): Promise<void> {
  if (source === 'guest_free' || !uid) {
    incrementGuestUsedToday()
    return
  }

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
