'use client'

import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Input } from '@/components/ui/input'
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious
} from '@/components/ui/pagination'
import { pageNumbers } from './page-numbers'

export function PageControls({
  page,
  pages,
  go,
  label
}: {
  page: number
  pages: number
  go: (page: number) => void
  label: string
}) {
  if (pages <= 1) return null
  // 按总页数预留等宽位置，翻到三、四位数时页码不会挤在一起。
  const pageWidth = pages >= 1000 ? 'w-12' : pages >= 100 ? 'w-11' : 'w-9'
  return (
    <Pagination aria-label={label} className="shrink-0 flex-wrap items-center gap-x-5 gap-y-2 tabular-nums">
      <PaginationContent>
        <PaginationItem>
          <PaginationPrevious disabled={page <= 1} onClick={() => go(page - 1)} />
        </PaginationItem>
        {pageNumbers(page, pages).map((n, i) => (
          <PaginationItem key={n ?? 'gap-' + i}>
            {n === null ? (
              <PaginationEllipsis className={pageWidth} />
            ) : (
              <PaginationLink
                isActive={page === n}
                className={pageWidth}
                aria-label={`第 ${n} 页`}
                onClick={() => go(n)}
              >
                {n}
              </PaginationLink>
            )}
          </PaginationItem>
        ))}
        <PaginationItem>
          <PaginationNext disabled={page >= pages} onClick={() => go(page + 1)} />
        </PaginationItem>
      </PaginationContent>
      {pages > 7 && (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const target = Number(new FormData(event.currentTarget).get('page'))
            if (Number.isInteger(target) && target >= 1 && target <= pages) go(target)
          }}
        >
          <ButtonGroup aria-label="跳转到指定页">
            <Input
              key={page}
              type="number"
              name="page"
              aria-label={label}
              required
              min={1}
              max={pages}
              defaultValue={page}
              onFocus={(event) => event.currentTarget.select()}
              className="w-14 px-1.5 text-center [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
            />
            <Button type="submit" variant="outline">
              跳转
            </Button>
          </ButtonGroup>
        </form>
      )}
    </Pagination>
  )
}
