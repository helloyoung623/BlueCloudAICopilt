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
    <div className={cn("flex h-[32px] items-stretch overflow-hidden rounded-[8px] bg-[#1e63f5]", className)}>
      <Button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className="h-[32px] flex-1 rounded-none bg-[#1e63f5] px-[12px] py-0 text-[14px] font-normal leading-[22px] tracking-[0.014px] text-white hover:bg-[#4788ff] active:bg-[#0e45cf]"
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
            className="size-[32px] rounded-none bg-[#1e63f5] p-0 text-white hover:bg-[#4788ff] active:bg-[#0e45cf]"
          >
            {icon}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          side="top"
          sideOffset={8}
          className="w-[160px] min-w-[160px] rounded-[12px] border-[#f2f2f2] bg-white p-[8px] shadow-[0_0_12px_rgba(0,0,0,0.08)]"
        >
          {menu}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
