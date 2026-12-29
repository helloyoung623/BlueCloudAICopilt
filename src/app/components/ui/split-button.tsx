import type { ReactNode } from "react"

import { Button } from "./button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "./dropdown-menu"
import { cn } from "./utils"

export function SplitButton({
  children,
  menu,
  menuLabel,
  icon,
  className,
  disabled,
  onClick,
}: {
  children: ReactNode
  menu: ReactNode
  menuLabel: string
  icon: ReactNode
  className?: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <div className={cn("flex h-[32px] items-stretch overflow-hidden rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)]", className)}>
      <Button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="h-[32px] flex-1 rounded-[var(--bc-radius-none)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s3)] py-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
      >
        {children}
      </Button>
      <span aria-hidden="true" className="my-[var(--bc-space-s2)] w-px shrink-0 bg-white/30" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            disabled={disabled}
            aria-label={menuLabel}
            className="size-[32px] rounded-[var(--bc-radius-none)] bg-[var(--bc-bg-color-full-default)] p-[var(--bc-space-none)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
          >
            {icon}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="top"
          sideOffset={8}
          className="w-[160px] min-w-[160px] rounded-[var(--bc-radius-r4)] border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
