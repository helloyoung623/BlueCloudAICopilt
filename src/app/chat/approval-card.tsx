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
      className="flex w-full flex-col overflow-hidden rounded-[var(--bc-radius-r5)] bg-[var(--bc-functional-error-low)] px-[var(--bc-space-s1)] pb-[var(--bc-space-s1)] shadow-[0_0_12px_rgba(24,24,24,0.08)]"
      data-testid="deletion-approval-card"
    >
      <header className="flex h-[48px] w-full items-center gap-[var(--bc-space-s2)] bg-[var(--bc-functional-error-low)] px-[var(--bc-space-s4)] py-[var(--bc-space-s3)]">
        <img
          src="/assets/approval-warning.svg"
          alt=""
          aria-hidden="true"
          className="size-[16px] shrink-0"
        />
        <h2
          id="deletion-approval-title"
          className="min-w-0 flex-1 text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.001em] text-[color:var(--bc-functional-error-default)]"
        >
          删除权限
        </h2>
      </header>

      <div className="flex w-full flex-col gap-[var(--bc-space-s1)] rounded-t-[var(--bc-radius-r4)] bg-white p-[var(--bc-space-s4)]">
        <p className="m-[var(--bc-space-none)] break-words text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">
          允许删除{subject}吗？
        </p>
        <p
          id="deletion-approval-description"
          className="m-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-secondary)]"
        >
          {description ?? "删除后将不可恢复，请谨慎审批；你也可以拒绝"}
        </p>
      </div>

      <div className="flex w-full items-start justify-end gap-[var(--bc-space-s3)] rounded-b-[var(--bc-radius-r4)] bg-white pb-[var(--bc-space-s4)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)] pt-[var(--bc-space-s2)]">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          onClick={onReject}
          className="h-[32px] min-w-[60px] rounded-[var(--bc-radius-r3)] border-[var(--bc-line-gray-default)] bg-white px-[var(--bc-space-s4)] py-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]"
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
                  className="h-[44px] cursor-pointer rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] focus:bg-[var(--bc-bg-gray-hover)] focus:text-[color:var(--bc-content-primary)]"
                >
                  允许本次
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={disabled}
                  onSelect={() => onApprove("conversation")}
                  className="h-[44px] cursor-pointer rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] focus:bg-[var(--bc-bg-gray-hover)] focus:text-[color:var(--bc-content-primary)]"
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
            className="h-[32px] min-w-[92px] rounded-[var(--bc-radius-r3)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s3)] py-[var(--bc-space-none)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)]"
          >
            允许本次
          </Button>
        )}
      </div>
    </section>
  )
}
