import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { signOut } from 'firebase/auth'
import { toast } from 'sonner'
import { auth as firebaseAuth } from '@/firebase'
import { useAuthStore } from '@/stores/auth-store'
import { ConfirmDialog } from '@/components/confirm-dialog'

interface SignOutDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function SignOutDialog({ open, onOpenChange }: SignOutDialogProps) {
  const [isSigningOut, setIsSigningOut] = useState(false)
  const navigate = useNavigate()
  const { auth } = useAuthStore()

  const handleSignOut = async () => {
    setIsSigningOut(true)
    try {
      await signOut(firebaseAuth)
      auth.reset()
      onOpenChange(false)
      toast.success('Đã đăng xuất khỏi tài khoản.')
      navigate({ to: '/sign-in', replace: true })
    } catch (error: any) {
      console.error('Lỗi khi đăng xuất:', error)
      toast.error(error?.message || 'Không thể đăng xuất, vui lòng thử lại.')
    } finally {
      setIsSigningOut(false)
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(state) => {
        if (!isSigningOut) onOpenChange(state)
      }}
      title='Đăng xuất'
      desc='Bạn có chắc chắn muốn đăng xuất khỏi tài khoản hiện tại không?'
      confirmText={isSigningOut ? 'Đang đăng xuất...' : 'Đăng xuất'}
      destructive
      handleConfirm={handleSignOut}
      className='sm:max-w-sm'
    />
  )
}
