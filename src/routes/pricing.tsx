import { createFileRoute } from '@tanstack/react-router'
import { PricingPage } from '@/features/billing/pricing'

export const Route = createFileRoute('/pricing')({
  component: PricingPage,
})
