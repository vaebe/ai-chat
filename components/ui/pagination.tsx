import type { ComponentProps } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, MoreHorizontalIcon } from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'

function Pagination({ className, ...props }: ComponentProps<'nav'>) {
  return (
    <nav
      aria-label="分页"
      data-slot="pagination"
      className={cn('mx-auto flex w-full justify-center', className)}
      {...props}
    />
  )
}

function PaginationContent({ className, ...props }: ComponentProps<'ul'>) {
  return <ul data-slot="pagination-content" className={cn('flex items-center gap-1', className)} {...props} />
}

function PaginationItem({ className, ...props }: ComponentProps<'li'>) {
  return <li data-slot="pagination-item" className={cn('flex', className)} {...props} />
}

// 弹窗翻页只更新局部内容，用原生按钮保留键盘操作和禁用态，不改变地址栏。
type PaginationLinkProps = ComponentProps<typeof Button> & { isActive?: boolean }

function PaginationLink({ isActive, size = 'icon', ...props }: PaginationLinkProps) {
  return (
    <Button
      type="button"
      variant={isActive ? 'default' : 'ghost'}
      size={size}
      aria-current={isActive ? 'page' : undefined}
      data-slot="pagination-link"
      data-active={isActive}
      {...props}
    />
  )
}

function PaginationPrevious(props: PaginationLinkProps) {
  return (
    <PaginationLink size="default" {...props}>
      <ChevronLeftIcon data-icon="inline-start" />
      上一页
    </PaginationLink>
  )
}

function PaginationNext(props: PaginationLinkProps) {
  return (
    <PaginationLink size="default" {...props}>
      下一页
      <ChevronRightIcon data-icon="inline-end" />
    </PaginationLink>
  )
}

function PaginationEllipsis({ className, ...props }: ComponentProps<'span'>) {
  return (
    <span
      aria-hidden
      data-slot="pagination-ellipsis"
      className={cn('flex size-8 items-center justify-center [&_svg]:size-4', className)}
      {...props}
    >
      <MoreHorizontalIcon />
    </span>
  )
}

export {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationPrevious,
  PaginationNext,
  PaginationEllipsis
}
