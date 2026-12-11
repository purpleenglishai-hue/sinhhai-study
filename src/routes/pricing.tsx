import { createFileRoute } from '@tanstack/react-router'
import { PricingPage } from '@/features/billing'

export const Route = createFileRoute('/pricing')({
  component: PricingPage,
})
