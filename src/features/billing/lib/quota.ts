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
  status?: 'active' | 'expired' | string
  activatedAt?: string
  expiresAt?: string
}

export interface QuotaCheckResult {
  allowed: boolean
  reason?: string
  mode: AiModelModeId
  requiredCredits: number
  subscription: UserSubscription | null
  remainingCredits: number
  storageQuotaGb: number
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
        reason:
          'Gói dịch vụ của bạn đã hết hạn. Vui lòng gia hạn để tiếp tục sử dụng.',
        mode,
        requiredCredits,
        subscription: sub,
        remainingCredits: 0,
        storageQuotaGb: Number(sub.storageQuotaGb || 0),
      }
    }
  }

  const planKey = (sub.planId as PlanId) || 'basic'
  if (!modeConfig.allowedPlans.includes(planKey)) {
    return {
      allowed: false,
      reason: `Chế độ "${modeConfig.name}" áp dụng cho Gói Nâng Cao và Gói VIP Full. Hãy chuyển sang chế độ Cân bằng hoặc Tiết kiệm, hoặc nâng cấp gói.`,
      mode,
      requiredCredits,
      subscription: sub,
      remainingCredits: Number(
        sub.aiCreditsRemaining ?? sub.aiCreditsMonthly ?? 0
      ),
      storageQuotaGb: Number(sub.storageQuotaGb || 0),
    }
  }

  const remaining = Number(sub.aiCreditsRemaining ?? sub.aiCreditsMonthly ?? 0)
  if (remaining < requiredCredits) {
    return {
      allowed: false,
      reason: `Credit AI còn lại không đủ (${remaining.toLocaleString('vi-VN')} Credit, cần ${requiredCredits} Credit cho chế độ ${modeConfig.name}). Bạn có thể chọn chế độ Tiết kiệm hơn hoặc thêm gói Kho + AI Phân tích.`,
      mode,
      requiredCredits,
      subscription: sub,
      remainingCredits: remaining,
      storageQuotaGb: Number(sub.storageQuotaGb || 0),
    }
  }

  return {
    allowed: true,
    mode,
    requiredCredits,
    subscription: sub,
    remainingCredits: remaining,
    storageQuotaGb: Number(sub.storageQuotaGb || 0),
  }
}

export async function consumeAiCredits(
  uid: string,
  creditsUsed: number
): Promise<void> {
  if (!uid || creditsUsed <= 0) return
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
