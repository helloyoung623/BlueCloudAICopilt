"use client";

import * as React from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { CheckIcon } from "lucide-react";

import { cn } from "./utils";

function Checkbox({
  className,
  appearance = "default",
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root> & { appearance?: "default" | "icon" }) {
  if (appearance === "icon") {
    return (
      <CheckboxPrimitive.Root
        data-slot="checkbox"
        className={cn("group flex size-4 shrink-0 items-center justify-center rounded-[var(--bc-radius-r2)] outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50", className)}
        {...props}
      >
        <img src="/assets/checkbox-unchecked.svg" alt="" className="size-4 group-data-[state=checked]:hidden" />
        <img src="/assets/checkbox-checked.svg" alt="" className="hidden size-4 group-data-[state=checked]:block" />
      </CheckboxPrimitive.Root>
    );
  }
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer border bg-input-background dark:bg-input/30 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground dark:data-[state=checked]:bg-primary data-[state=checked]:border-primary focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive size-4 shrink-0 rounded-[var(--bc-radius-r2)] border shadow-xs transition-shadow outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="flex items-center justify-center text-current transition-none"
      >
        <CheckIcon className="size-3.5" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
