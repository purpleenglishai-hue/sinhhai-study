import { createFileRoute } from '@tanstack/react-router'
import { CheckoutPage } from '@/features/billing/checkout'

export const Route = createFileRoute('/checkout')({
  component: CheckoutPage,
})
