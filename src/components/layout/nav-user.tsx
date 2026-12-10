import { useState, useEffect } from 'react'
import { Link } from '@tanstack/react-router'
import {
  BadgeCheck,
  Bell,
  ChevronsUpDown,
  CreditCard,
  LogIn,
  LogOut,
  Sparkles,
  UserPlus,
} from 'lucide-react'
import { auth } from '@/firebase'
import { onAuthStateChanged, type User } from 'firebase/auth'
import useDialogState from '@/hooks/use-dialog-state'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { SignOutDialog } from '@/components/sign-out-dialog'

/**
 * Đường dẫn chuẩn bị cho luồng:
 * 1. Chọn gói đăng ký: /pricing
 * 2. Thanh toán: /checkout
 * 3. Kích hoạt: /activate
 */
export const PLAN_FLOW_ROUTES = {
  pricing: '/pricing',
  account: '/settings/account',
  billing: '/settings',
  notifications: '/settings/notifications',
} as const

export function NavUser() {
  const { isMobile } = useSidebar()
  const [open, setOpen] = useDialogState()

  // undefined = đang kiểm tra phiên, null = chưa đăng nhập, User = đã đăng nhập
  const [currentUser, setCurrentUser] = useState<User | null | undefined>(
    undefined
  )

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setCurrentUser(user)
    })
    return () => unsubscribe()
  }, [])

  // Đang kiểm tra trạng thái auth ban đầu
  if (currentUser === undefined) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <div className='h-12 w-full animate-pulse rounded-lg bg-sidebar-accent/40' />
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }

  // Chưa đăng nhập: hiển thị nút Đăng nhập / Đăng ký, không dùng tài khoản giả lập
  if (!currentUser) {
    return (
      <SidebarMenu>
        <SidebarMenuItem className='flex flex-col gap-1.5 px-1 py-1'>
          <Button asChild size='sm' className='w-full justify-start gap-2'>
            <Link to='/sign-in'>
              <LogIn className='size-4 shrink-0' />
              <span className='truncate'>Đăng nhập</span>
            </Link>
          </Button>
          <Button
            asChild
            variant='outline'
            size='sm'
            className='w-full justify-start gap-2'
          >
            <Link to='/sign-up'>
              <UserPlus className='size-4 shrink-0' />
              <span className='truncate'>Đăng ký</span>
            </Link>
          </Button>
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }

  const userData = {
    name:
      currentUser.displayName ||
      currentUser.email?.split('@')[0] ||
      'Thành viên sinhHAI',
    email: currentUser.email || '',
    avatar: currentUser.photoURL || '/avatars/avatar.png',
  }

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size='lg'
                className='data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground'
              >
                <Avatar className='h-8 w-8 shrink-0 rounded-lg'>
                  <AvatarImage src={userData.avatar} alt={userData.name} />
                  <AvatarFallback className='rounded-lg'>
                    {userData.name.slice(0, 2).toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <div className='grid min-w-0 flex-1 text-start text-sm leading-tight'>
                  <span className='truncate font-semibold'>{userData.name}</span>
                  <span className='truncate text-xs text-muted-foreground'>
                    {userData.email}
                  </span>
                </div>
                <ChevronsUpDown className='ms-auto size-4 shrink-0' />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className='w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg'
              side={isMobile ? 'bottom' : 'right'}
              align='end'
              sideOffset={4}
            >
              <DropdownMenuLabel className='p-0 font-normal'>
                <div className='flex items-center gap-2 px-1 py-1.5 text-start text-sm'>
                  <Avatar className='h-8 w-8 shrink-0 rounded-lg'>
                    <AvatarImage src={userData.avatar} alt={userData.name} />
                    <AvatarFallback className='rounded-lg'>
                      {userData.name.slice(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className='grid min-w-0 flex-1 text-start text-sm leading-tight'>
                    <span className='truncate font-semibold'>
                      {userData.name}
                    </span>
                    <span className='truncate text-xs text-muted-foreground'>
                      {userData.email}
                    </span>
                  </div>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                  <Link to={PLAN_FLOW_ROUTES.pricing as any}>
                    <Sparkles className='text-purple-600 dark:text-purple-400' />
                    <span>Nâng cấp gói Pro</span>
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                  <Link to={PLAN_FLOW_ROUTES.account as any}>
                    <BadgeCheck />
                    <span>Tài khoản</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={PLAN_FLOW_ROUTES.billing as any}>
                    <CreditCard />
                    <span>Gói cước & Hóa đơn</span>
                  </Link>
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <Link to={PLAN_FLOW_ROUTES.notifications as any}>
                    <Bell />
                    <span>Thông báo</span>
                  </Link>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant='destructive'
                onClick={() => setOpen(true)}
              >
                <LogOut />
                <span>Đăng xuất</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <SignOutDialog open={!!open} onOpenChange={setOpen} />
    </>
  )
}
