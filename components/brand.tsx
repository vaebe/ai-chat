import { cn } from '@/lib/utils'

export function Brand({ className, compact }: { className?: string; compact?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-[.34em] font-display text-3xl leading-none font-semibold tracking-[.01em] whitespace-nowrap',
        className
      )}
    >
      <span aria-hidden className="relative grid size-[1.08em] place-items-center rounded-[19%_11%_15%_10%] bg-primary">
        <span className="absolute inset-[.08em] rounded-[13%_8%_13%_7%] border border-primary-foreground/85" />
        <svg className="size-[96%] fill-primary-foreground" viewBox="0 0 256 256">
          <path d="M111.522 50.184Q142.026 50.184 142.026 82.656L142.026 211.806L107.586 211.806L107.586 158.424L82.74 158.424L82.74 211.806L48.3 211.806L48.3 82.656Q48.3 50.184 78.804 50.184L111.522 50.184ZM82.74 131.856L107.586 131.856L107.586 78.474Q107.586 76.506 106.233 75.03Q104.88 73.554 102.912 73.554L87.414 73.554Q85.446 73.554 84.093 75.03Q82.74 76.506 82.74 78.474L82.74 131.856Z" />
          <path d="M170.72 112.272Q170.72 108.408 170.972 106.476Q171.224 104.544 172.568 102.024Q174.92 97.488 185.672 97.488Q197.432 97.488 199.616 103.704Q200.456 106.56 200.456 112.44L200.456 205.848Q200.456 209.88 200.204 211.728Q199.952 213.576 198.608 216.096Q196.256 220.632 185.504 220.632Q173.744 220.632 171.728 214.248Q170.72 211.56 170.72 205.68L170.72 112.272Z" />
        </svg>
      </span>
      <span className={compact ? 'sr-only' : undefined}>AI Chat</span>
    </span>
  )
}

export function BookMark({ className }: { className?: string }) {
  const leaf = (
    <path
      fill="var(--background)"
      d="M80 68C67 62 39 69 18 55L34 51C44 40 60 34 80 56ZM80 62C58 43 44 61 22 51M80 65C59 53 49 65 24 55M80 59C60 37 42 51 33 51"
    />
  )
  return (
    <svg
      aria-hidden
      className={className}
      viewBox="0 0 160 74"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M51 47A29 29 0 1 1 109 47" strokeWidth=".85" opacity=".82" />
      <circle cx="80" cy="19" r="5.4" stroke="none" fill="var(--primary)" />
      <path d="M14 49h17m92-8h21m-20 4h29M25 39h17M7 45h27" opacity=".46" strokeWidth=".78" />
      <path d="M37 51q14-9 23-10t16-7l6-4 6 5 4-2q12 13 32 17M57 47l12-6 5 3q7-2 14-9M85 43l11-3 9 6" />
      {leaf}
      <g transform="translate(160 0) scale(-1 1)">{leaf}</g>
    </svg>
  )
}
