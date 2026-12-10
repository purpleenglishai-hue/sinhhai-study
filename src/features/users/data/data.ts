import { Shield, UserCheck, Users, GraduationCap } from 'lucide-react'
import { type UserStatus } from './schema'

export const callTypes = new Map<UserStatus, string>([
  ['active', 'bg-teal-100/30 text-teal-900 dark:text-teal-200 border-teal-200'],
  ['inactive', 'bg-neutral-300/40 border-neutral-300'],
  ['invited', 'bg-sky-200/40 text-sky-900 dark:text-sky-100 border-sky-300'],
  [
    'suspended',
    'bg-destructive/10 dark:bg-destructive/50 text-destructive dark:text-primary border-destructive/10',
  ],
])

export const roles = [
  {
    label: 'Học sinh / Sinh viên',
    value: 'cashier',
    icon: GraduationCap,
  },
  {
    label: 'Giảng viên / Giáo viên',
    value: 'manager',
    icon: Users,
  },
  {
    label: 'Quản lý học tập',
    value: 'admin',
    icon: UserCheck,
  },
  {
    label: 'Quản trị viên',
    value: 'superadmin',
    icon: Shield,
  },
] as const
