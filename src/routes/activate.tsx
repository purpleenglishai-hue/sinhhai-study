import { createFileRoute } from '@tanstack/react-router'
import { ActivatePage } from '@/features/billing/activate'

export const Route = createFileRoute('/activate')({
  component: ActivatePage,
})
