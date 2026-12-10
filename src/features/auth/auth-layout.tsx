import { ArrowLeft } from 'lucide-react'
import { Logo } from '@/assets/logo'

type AuthLayoutProps = {
  children: React.ReactNode
}

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className='relative container grid min-h-svh max-w-none items-center justify-center px-4'>
      <div className='absolute top-4 left-4 sm:top-6 sm:left-6'>
        <a
          href='/'
          className='inline-flex items-center gap-1.5 rounded-lg border bg-background px-3 py-1.5 text-sm font-medium text-muted-foreground shadow-xs transition-colors hover:bg-accent hover:text-foreground'
        >
          <ArrowLeft className='size-4' />
          <span>Về trang chủ</span>
        </a>
      </div>

      <div className='mx-auto flex w-full flex-col justify-center space-y-2 py-12 sm:p-8'>
        <a
          href='/'
          className='mb-4 flex items-center justify-center gap-2 transition-opacity hover:opacity-85'
        >
          <Logo />
          <h1 className='text-xl font-bold tracking-tight'>sinhHAI</h1>
        </a>
        {children}
      </div>
    </div>
  )
}
