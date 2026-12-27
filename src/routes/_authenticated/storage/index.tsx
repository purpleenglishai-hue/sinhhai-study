import { createFileRoute } from '@tanstack/react-router'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'
import { ProfileDropdown } from '@/components/profile-dropdown'
import { Search } from '@/components/search'
import { ThemeSwitch } from '@/components/theme-switch'
import { Button } from '@/components/ui/button'
import { HardDrive } from 'lucide-react'
import { useStorageWorkspace } from '@/features/storage/hooks/useStorageWorkspace'

export const Route = createFileRoute('/_authenticated/storage/')({
  component: StoragePage,
})

function StoragePage() {
  const vm = useStorageWorkspace()

  return (
    <>
      <Header fixed>
        <Search />
        <div className="ml-auto flex items-center space-x-2 sm:space-x-4">
          <ThemeSwitch />
          <ProfileDropdown />
        </div>
      </Header>

      <Main className="flex min-w-0 flex-1 flex-col gap-6 p-4 sm:p-6">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h1 className="text-xl font-bold tracking-tight sm:text-2xl">
              Thư viện & Kho tài liệu AI
            </h1>
            <p className="text-xs text-muted-foreground sm:text-sm">
              Kho lưu trữ {vm.storageQuotaGb} GB · Đồng bộ credit toàn trang & lưu bản sửa
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => vm.navigate({ to: '/pricing' as never })}
          >
            <HardDrive className="mr-2 size-4" />
            Nâng Cấp Dung Lượng
          </Button>
        </div>

        {/* Gắn 3 component UI thuần: FileLibraryPanel, AiAnalyzerPanel, ResultEditorDialog */}
      </Main>
    </>
  )
}
