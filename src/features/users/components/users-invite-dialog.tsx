import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { MailPlus, Send } from 'lucide-react'
import { showSubmittedData } from '@/lib/show-submitted-data'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,import { useState } from 'react'
import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { Loader2, MailPlus, Send } from 'lucide-react'
import { toast } from 'sonner'
import {
  addDoc,
  collection,
  getDocs,
  query,
  serverTimestamp,
  where,
} from 'firebase/firestore'
import { auth, db } from '@/firebase'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SelectDropdown } from '@/components/select-dropdown'
import { roles } from '../data/data'

const formSchema = z.object({
  email: z.email({
    error: (iss) =>
      iss.input === ''
        ? 'Vui lòng nhập email để gửi lời mời.'
        : 'Địa chỉ email không hợp lệ.',
  }),
  role: z.string().min(1, 'Vui lòng chọn vai trò.'),
  desc: z.string().optional(),
})

type UserInviteForm = z.infer<typeof formSchema>

type UserInviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
}

export function UsersInviteDialog({
  open,
  onOpenChange,
  onSuccess,
}: UserInviteDialogProps) {
  const [submitting, setSubmitting] = useState(false)

  const form = useForm<UserInviteForm>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: '', role: '', desc: '' },
  })

  const onSubmit = async (values: UserInviteForm) => {
    const cleanEmail = values.email.trim().toLowerCase()
    setSubmitting(true)

    try {
      // 1. Kiểm tra xem email này đã tồn tại trong danh sách thành viên chưa
      const existingSnap = await getDocs(
        query(collection(db, 'users'), where('email', '==', cleanEmail))
      )
      if (!existingSnap.empty) {
        toast.error('Email này đã có trong danh sách thành viên hoặc đã được mời.')
        setSubmitting(false)
        return
      }

      const username = cleanEmail.split('@')[0]
      const currentUser = auth.currentUser

      // 2. Lưu thành viên được mời vào collection 'users' với trạng thái 'invited'
      await addDoc(collection(db, 'users'), {
        firstName: username,
        lastName: '',
        fullName: username,
        username,
        email: cleanEmail,
        phoneNumber: '',
        status: 'invited',
        role: values.role,
        description: values.desc?.trim() || '',
        invitedBy: currentUser?.uid || null,
        invitedByEmail: currentUser?.email || null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })

      // 3. Ghi nhận bản ghi lời mời vào collection 'invitations' (để đối chiếu khi người được mời đăng nhập)
      await addDoc(collection(db, 'invitations'), {
        email: cleanEmail,
        role: values.role,
        description: values.desc?.trim() || '',
        status: 'pending',
        invitedBy: currentUser?.uid || null,
        invitedByEmail: currentUser?.email || null,
        createdAt: serverTimestamp(),
      })

      toast.success(`Đã gửi lời mời thành công tới ${cleanEmail}`)
      form.reset()
      onOpenChange(false)
      onSuccess?.()
    } catch (error: any) {
      console.error('Lỗi khi gửi lời mời:', error)
      toast.error(
        error?.message || 'Không thể gửi lời mời. Vui lòng kiểm tra quyền Firestore.'
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(state) => {
        if (!submitting) {
          form.reset()
          onOpenChange(state)
        }
      }}
    >
      <DialogContent className='sm:max-w-md'>
        <DialogHeader className='text-start'>
          <DialogTitle className='flex items-center gap-2'>
            <MailPlus className='size-5' /> Mời thành viên
          </DialogTitle>
          <DialogDescription>
            Mời thành viên mới tham gia nhóm học tập bằng cách gửi lời mời qua
            email. Chọn vai trò để phân quyền truy cập tương ứng.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id='user-invite-form'
            onSubmit={form.handleSubmit(onSubmit)}
            className='space-y-4'
          >
            <FormField
              control={form.control}
              name='email'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input
                      type='email'
                      placeholder='Ví dụ: nguyenvana@gmail.com'
                      disabled={submitting}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='role'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Vai trò</FormLabel>
                  <SelectDropdown
                    defaultValue={field.value}
                    onValueChange={field.onChange}
                    placeholder='Chọn vai trò'
                    items={roles.map(({ label, value }) => ({
                      label,
                      value,
                    }))}
                  />
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='desc'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Ghi chú (không bắt buộc)</FormLabel>
                  <FormControl>
                    <Textarea
                      className='resize-none'
                      placeholder='Thêm lời nhắn cá nhân vào lời mời (không bắt buộc)'
                      disabled={submitting}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </form>
        </Form>
        <DialogFooter className='gap-y-2'>
          <DialogClose asChild>
            <Button variant='outline' disabled={submitting}>
              Hủy
            </Button>
          </DialogClose>
          <Button type='submit' form='user-invite-form' disabled={submitting}>
            {submitting ? (
              <>
                <Loader2 className='me-1 size-4 animate-spin' /> Đang gửi...
              </>
            ) : (
              <>
                Gửi lời mời <Send className='ms-1 size-4' />
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { SelectDropdown } from '@/components/select-dropdown'
import { roles } from '../data/data'

const formSchema = z.object({
  email: z.email({
    error: (iss) =>
      iss.input === ''
        ? 'Vui lòng nhập email để gửi lời mời.'
        : 'Địa chỉ email không hợp lệ.',
  }),
  role: z.string().min(1, 'Vui lòng chọn vai trò.'),
  desc: z.string().optional(),
})

type UserInviteForm = z.infer<typeof formSchema>

type UserInviteDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function UsersInviteDialog({
  open,
  onOpenChange,
}: UserInviteDialogProps) {
  const form = useForm<UserInviteForm>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: '', role: '', desc: '' },
  })

  const onSubmit = (values: UserInviteForm) => {
    form.reset()
    showSubmittedData(values)
    onOpenChange(false)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(state) => {
        form.reset()
        onOpenChange(state)
      }}
    >
      <DialogContent className='sm:max-w-md'>
        <DialogHeader className='text-start'>
          <DialogTitle className='flex items-center gap-2'>
            <MailPlus className='size-5' /> Mời thành viên
          </DialogTitle>
          <DialogDescription>
            Mời thành viên mới tham gia nhóm học tập bằng cách gửi lời mời qua
            email. Chọn vai trò để phân quyền truy cập tương ứng.
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            id='user-invite-form'
            onSubmit={form.handleSubmit(onSubmit)}
            className='space-y-4'
          >
            <FormField
              control={form.control}
              name='email'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Email</FormLabel>
                  <FormControl>
                    <Input
                      type='email'
                      placeholder='Ví dụ: nguyenvana@gmail.com'
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='role'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Vai trò</FormLabel>
                  <SelectDropdown
                    defaultValue={field.value}
                    onValueChange={field.onChange}
                    placeholder='Chọn vai trò'
                    items={roles.map(({ label, value }) => ({
                      label,
                      value,
                    }))}
                  />
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name='desc'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Ghi chú (không bắt buộc)</FormLabel>
                  <FormControl>
                    <Textarea
                      className='resize-none'
                      placeholder='Thêm lời nhắn cá nhân vào lời mời (không bắt buộc)'
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </form>
        </Form>
        <DialogFooter className='gap-y-2'>
          <DialogClose asChild>
            <Button variant='outline'>Hủy</Button>
          </DialogClose>
          <Button type='submit' form='user-invite-form'>
            Gửi lời mời <Send className='ms-1 size-4' />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
