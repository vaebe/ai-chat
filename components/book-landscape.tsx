const ridges = [
  {
    opacity: 0.4,
    path: 'M98 276L119 242 132 236 146 221 155 220 178 202 183 204 189 195 219 226 233 232 260 247 267 246 275 241 301 253 350 271 388 264 430 268 495 308'
  },
  {
    opacity: 0.74,
    path: 'M128 273L169 266 180 257 194 252 224 224 237 218 254 207 268 210 288 194 301 179 305 181 323 166 331 167 343 150 350 154 357 146 370 164 374 176 381 183 385 182 399 191 415 216 431 220 448 239 475 249 501 258'
  },
  {
    opacity: 0.57,
    path: 'M180 300L206 281 222 272 233 256 251 253 267 235 280 224 283 225 298 216 310 224 318 222 344 243 366 250 390 266 398 264 416 272 474 306'
  },
  {
    opacity: 0.88,
    path: 'M253 319L287 302 299 288 327 274 345 258 356 248 373 242 388 223 398 222 421 201 429 207 442 203 465 225 489 233 514 265 510 319'
  },
  {
    opacity: 0.78,
    path: 'M80 313L112 256 153 243 179 247 195 242 211 250 241 261 260 281 274 287 299 303 320 316 360 323'
  }
]

function Mountains() {
  return (
    <g>
      {ridges.map(({ path, opacity }, index) => (
        <g key={path} opacity={opacity} strokeWidth="1.45">
          <path d={`${path}L350 362 288 370Z`} fill="var(--background)" stroke="none" />
          <path d={`${path}L350 362 288 370Z`} fill="url(#ridge-gold)" stroke="none" />
          <path id={`ridge-${index}`} d={path} />
          {Array.from({ length: 10 }, (_, i) => (
            <use
              key={i}
              href={`#ridge-${index}`}
              x={(index % 2 ? 1 : -1) * (1 + i * 1.5)}
              y={3 + i * 3.6}
              opacity={(0.44 - (i / 9) * 0.42).toFixed(2)}
              strokeWidth=".75"
            />
          ))}
        </g>
      ))}
      <path
        d="M357 146l-5 31-12 11-11 25-8 1-14 10M346 192l-14 38m-35-13-24 43-22 9M421 202l-5 15-11 10-9 18-17 9-15 16M190 197l-6 15-17 16-2 11"
        opacity=".68"
      />
    </g>
  )
}

function BookPages({ side }: { side: -1 | 1 }) {
  const right = side > 0
  const mirror = right ? undefined : 'translate(600 0) scale(-1 1)'

  // 每一页从书脊向外展开，越靠近封底越平缓。
  function leaf(t: number) {
    const bend = t * t * (3 - 2 * t)
    const points = [
      300 + side * (35 + 50 * bend),
      (right ? 235 : 256) + 136 * bend,
      300 + side * (106 + 95 * t),
      (right ? 320 : 307) + 78 * bend,
      300 + side * (194 + 69 * t),
      right ? 196 + 155 * t : 220 + 133 * t
    ]
    return `M300 ${(359 + 62 * t).toFixed(2)} C${points.map((n) => n.toFixed(2)).join(' ')}`
  }

  return (
    <g>
      <g transform={mirror}>
        <path
          d="M300 421C356 387 508 405 574 357L557 345C465 375 379 356 300 407Z"
          fill="currentColor"
          fillOpacity=".13"
          strokeWidth="1.8"
        />
        <path d="M300 424C347 397 511 407 576 361" strokeWidth="1.1" />
        <path d="M300 419C327 360 465 400 572 347C498 275 418 314 300 359Z" fill="var(--card)" stroke="none" />
      </g>
      <path
        d={leaf(0) + (right ? 'L563 351C500 386 371 391 300 421Z' : 'L37 353C100 386 229 391 300 421Z')}
        fill="var(--background)"
        stroke="none"
      />
      {Array.from({ length: 27 }, (_, i) => (
        <path
          key={i}
          d={leaf(1 - (1 - i / 26) ** 1.4)}
          opacity={i % 5 === 0 ? 0.89 : (0.45 + 0.16 * Math.sin(i * 0.8)).toFixed(2)}
          strokeWidth={i === 0 ? 1.95 : i % 5 === 0 ? 1.38 : 0.87}
        />
      ))}
      <path
        transform={mirror}
        opacity=".75"
        d="M300 407C344 365 427 398 543 337M300 413C360 372 460 400 560 344"
        strokeWidth="1.2"
      />
    </g>
  )
}

export function BookLandscape({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 600 464"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <defs>
        <linearGradient id="ridge-gold" x2="0" y2="1">
          <stop stopColor="var(--gold)" stopOpacity=".24" />
          <stop offset=".98" stopColor="var(--champagne)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="sky-gold" x2="0" y2="1">
          <stop stopColor="var(--champagne)" stopOpacity=".19" />
          <stop offset=".9" stopColor="var(--champagne)" stopOpacity=".015" />
        </linearGradient>
        <linearGradient id="sun-gold" x2="0" y2="1">
          <stop stopColor="var(--champagne)" stopOpacity=".86" />
          <stop offset="1" stopColor="var(--gold)" stopOpacity=".3" />
        </linearGradient>
        <path id="book-bird" fill="currentColor" stroke="none" d="M-22-8Q-10-9 0-1Q9-13 26-12Q10-8 1 4Q-6-3-22-8Z" />
      </defs>
      <circle cx="301" cy="206" r="174" fill="url(#sky-gold)" strokeWidth=".98" opacity=".93" />
      <path
        d="M123 200 A178 178 0 0 1 278 29 M325 29 A178 178 0 0 1 471 151"
        stroke="var(--champagne)"
        strokeWidth="1.3"
      />
      <circle cx="301" cy="32" r="3.4" fill="var(--champagne)" />
      <circle cx="301" cy="32" r="7.4" strokeWidth=".7" />
      <path
        d="M63 177h103q8 0 8-4t-8-4h-24q-6 0-6-4t6-4h71m-117 8h28m62 8h23M41 184h72m332-50h50q8 0 8-5t-8-5h-66m41-7h57m-93 17h-28m49 7h100M405 276h121m-25-5h58"
        strokeWidth=".83"
        opacity=".68"
      />
      <circle cx="267" cy="152" r="44" stroke="none" fill="url(#sun-gold)" opacity=".9" />
      <path d="M210 159h55m-32 7h62m-85 9h34m-2 7h69" stroke="var(--background)" strokeWidth="2.4" opacity=".85" />
      <Mountains />
      <g fill="var(--background)" stroke="none" opacity=".9">
        <path d="M156 265Q235 248 293 279Q355 307 443 261Q393 347 303 378Z" />
        <path d="M210 240Q332 254 411 229Q337 259 210 240Z" />
      </g>
      <path
        d="M164 281q49-18 101 2t97-2q47-21 88-22M192 284q37-11 78 6t99-4M242 293q69 32 144-8M263 316h74m-50 7h34m-24 6h22M26 298h73M45 291h77m339-16h112m-72 7h38"
        opacity=".72"
        strokeWidth=".89"
      />
      <use href="#book-bird" transform="translate(353 103) rotate(-13) scale(.79)" />
      <use href="#book-bird" transform="translate(389 80) rotate(10) scale(.52)" />
      <use href="#book-bird" transform="translate(408 111) rotate(12) scale(.36)" />
      <BookPages side={-1} />
      <BookPages side={1} />
      <path d="M300 360v62" strokeWidth="1.3" />
      <path d="M287 419q13 15 26 0" strokeWidth="1.6" />
      <path d="M135 422h119m93 0h110m-28 6h-34m-208 0h20" strokeWidth=".86" opacity=".72" />
    </svg>
  )
}
