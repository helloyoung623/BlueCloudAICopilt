import { Button } from "../components/ui/button"
import { DropdownMenuItem } from "../components/ui/dropdown-menu"
import { SplitButton } from "../components/ui/split-button"

export type ApprovalScope = "once" | "conversation"
export function DeletionApprovalCard({
  targetName,
  targetKind = "content",
  description,
  allowConversationScope = true,
  disabled = false,
  onApprove,
  onReject,
}: {
  targetName: string
  targetKind?: "content" | "conversation" | "file"
  description?: string
  allowConversationScope?: boolean
  disabled?: boolean
  onApprove: (scope: ApprovalScope) => void
  onReject: () => void
}) {
  const subject = targetKind === "content" ? `「${targetName}」内容`
    : `${targetKind === "file" ? "文件" : "会话"}「${targetName}」`
  return (
    <section
      aria-labelledby="deletion-approval-title"
      aria-describedby="deletion-approval-description"
      className="flex w-full flex-col overflow-hidden rounded-[16px] bg-[var(--bc-functional-error-low)] px-[4px] pb-[4px] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
      data-testid="deletion-approval-card"
    >
      <header className="flex h-[48px] w-full items-center gap-[8px] bg-[var(--bc-functional-error-low)] px-[16px] py-[12px]">
        <img
          src="/assets/approval-warning.svg"
          alt=""
          aria-hidden="true"
          className="size-[16px] shrink-0"
        />
        <h2
          id="deletion-approval-title"
          className="min-w-0 flex-1 text-[16px] font-medium leading-[24px] tracking-[0.001em] text-[color:var(--bc-functional-error-default)]"
        >
          删除权限
        </h2>
      </header>

      <div className="flex w-full flex-col gap-[4px] rounded-t-[12px] bg-white p-[16px]">
        <p className="m-0 break-words text-[16px] font-medium leading-[24px] tracking-[0.016px] text-[color:var(--bc-content-primary)]">
          允许删除{subject}吗？
        </p>
        <p
          id="deletion-approval-description"
          className="m-0 text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-secondary)]"
        >
          {description ?? "删除后将不可恢复，请谨慎审批；你也可以拒绝"}
        </p>
      </div>

      <div className="flex w-full items-start justify-end gap-[10px] rounded-b-[12px] bg-white pb-[16px] pl-[8px] pr-[16px] pt-[8px]">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={onReject}
          className="h-[32px] min-w-[60px] rounded-[8px] border-[var(--bc-line-gray-default)] bg-white px-[16px] py-0 text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
        >
          拒绝
        </Button>

        {allowConversationScope ? (
          <SplitButton
            className="w-[114px]"
            disabled={disabled}
            onClick={() => onApprove("once")}
            menuLabel="选择删除审批范围"
            icon={<img src="/assets/approval-chevron.svg" alt="" aria-hidden="true" className="size-[8px]" />}
            menu={
              <>
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() => onApprove("once")}
                  className="h-[44px] cursor-pointer rounded-[8px] px-[8px] py-[11px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)] focus:bg-[var(--bc-bg-gray-hover)] focus:text-[color:var(--bc-content-primary)]"
                >
                  允许本次
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() => onApprove("conversation")}
                  className="h-[44px] cursor-pointer rounded-[8px] px-[8px] py-[11px] text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-primary)] focus:bg-[var(--bc-bg-gray-hover)] focus:text-[color:var(--bc-content-primary)]"
                >
                  允许此对话
                </DropdownMenuItem>
              </>
            }
          >
            允许本次
          </SplitButton>
        ) : (
          <Button
            type="button"
            disabled={disabled}
            onClick={() => onApprove("once")}
            className="h-[32px] min-w-[92px] rounded-[8px] bg-[var(--bc-bg-color-full-default)] px-[12px] py-0 text-[14px] font-normal leading-[22px] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
          >
            允许本次
          </Button>
        )}
      </div>
    </section>
  )
}
