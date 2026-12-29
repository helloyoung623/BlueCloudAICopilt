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
    <div className={cn("flex h-[32px] items-stretch overflow-hidden rounded-[8px] bg-[var(--bc-bg-color-full-default)]", className)}>
      <Button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="h-[32px] flex-1 rounded-none bg-[var(--bc-bg-color-full-default)] px-[12px] py-0 text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
      >
        {children}
      </Button>
      <span aria-hidden="true" className="my-[8px] w-px shrink-0 bg-white/30" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            size="icon"
            disabled={disabled}
            aria-label={menuLabel}
            className="size-[32px] rounded-none bg-[var(--bc-bg-color-full-default)] p-0 text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
          >
            {icon}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="top"
          sideOffset={8}
          className="w-[160px] min-w-[160px] rounded-[12px] border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[8px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
