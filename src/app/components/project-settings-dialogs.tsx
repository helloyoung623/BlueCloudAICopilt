import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "./ui/dialog";
import { OperationMenu } from "./operation-menu";
import { AvatarInitialText } from "./avatar-initial-text";
import { useLocale } from "../i18n";

export type ProjectMember = {
  id: string;
  name: string;
  color: string;
  role: "管理员" | "使用者";
};

const EXAMPLE_MEMBERS: ProjectMember[] = [
  { id: "example-1", name: "吴那", color: "#1e63f5", role: "使用者" },
  { id: "example-2", name: "钱桂英", color: "#00bfc4", role: "使用者" },
  { id: "example-3", name: "赵玉芝", color: "#00c853", role: "使用者" },
  { id: "example-4", name: "李冠英", color: "#ff2442", role: "使用者" },
  { id: "example-5", name: "赵轩海", color: "#ffcc00", role: "使用者" },
  { id: "example-6", name: "吴金根", color: "#9254ff", role: "使用者" },
];

function SettingsDialog({ title, closeIcon, rounded, onClose, onSave, disabled = false, children }: {
  title: string;
  closeIcon: string;
  rounded: string;
  onClose: () => void;
  onSave: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { t, locale } = useLocale();
  const closeLabel = locale === "en" ? `Close ${t(title)} dialog` : `关闭${t(title)}弹窗`;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} className={`flex max-h-[calc(100dvh-32px)] w-[720px] max-w-[calc(100%-32px)] flex-col gap-[var(--bc-space-none)] overflow-hidden border-0 bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-none)] shadow-[0_0_12px_rgba(0,0,0,0.08)] sm:max-w-[calc(100%-32px)] ${rounded} [&>button]:hidden`}>
        <div className="relative shrink-0 px-[var(--bc-space-s6)] py-[var(--bc-space-s4)]">
          <DialogTitle className="text-[length:var(--bc-font-size-default-s3)] font-medium leading-[var(--bc-line-height-default-h3)] tracking-[0.016px] text-[color:var(--bc-content-primary)]">{t(title)}</DialogTitle>
          <DialogClose asChild>
            <button type="button" aria-label={closeLabel} className="absolute right-[24px] top-[16px] flex size-[24px] items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]">
              <img src={closeIcon} alt="" />
            </button>
          </DialogClose>
        </div>
        {children}
        <div className="flex shrink-0 items-center justify-end gap-[var(--bc-space-s6)] p-[var(--bc-space-s6)]">
          <DialogClose asChild>
            <button type="button" className="rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)] hover:bg-[var(--bc-bg-gray-hover)]">{t("取消")}</button>
          </DialogClose>
          <button type="button" disabled={disabled} onClick={onSave} className="rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-color-full-default)] px-[var(--bc-space-s4)] py-[calc((32px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-fixed-white-primary)] hover:bg-[var(--bc-bg-color-full-hover)] active:bg-[var(--bc-bg-color-full-pressed)] disabled:bg-[var(--bc-bg-color-full-disabled)] disabled:text-[color:var(--bc-content-fixed-white-secondary)]">{t("确定")}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ProjectInstructionDialog({ instruction, onClose, onSave }: {
  instruction: string;
  onClose: () => void;
  onSave: (instruction: string) => void;
}) {
  const { t } = useLocale();
  const [draft, setDraft] = useState(instruction);
  return (
    <SettingsDialog title="指令" closeIcon="/assets/f802d.svg" rounded="rounded-[var(--bc-radius-r4)]" onClose={onClose} onSave={() => onSave(draft.trim())} disabled={draft.trim() === instruction.trim()}>
      <div className="min-h-0 px-[var(--bc-space-s6)]" style={{ height: 466 }}>
        <div className="relative flex h-full flex-col overflow-hidden rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-default)] focus-within:border-[var(--bc-line-color-default)]">
          <textarea aria-label={t("项目指令")} maxLength={1000} value={draft} onChange={event => setDraft(event.target.value)} placeholder={t("为项目内所有会话设定共同遵守的规则")} className="block min-h-0 w-full flex-1 resize-none overflow-y-auto bg-white p-[var(--bc-space-s3)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]" />
          <div className="relative h-[32px] shrink-0">
            <span aria-live="polite" className="absolute bottom-[4px] right-[20px] text-[length:var(--bc-font-size-default-s1)] leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-tertiary)]">{draft.length}/1000</span>
            <img src="/assets/166cb.svg" alt="" className="pointer-events-none absolute bottom-[4px] right-[4px]" />
          </div>
        </div>
      </div>
    </SettingsDialog>
  );
}

export function ProjectMemberTag({ member }: { member: Pick<ProjectMember, "name" | "color"> }) {
  return (
    <span className="inline-flex h-[24px] max-w-full items-center gap-[var(--bc-space-s1)] rounded-[var(--bc-radius-r5)] bg-[var(--bc-bg-gray-default)] pl-[2px] pr-[var(--bc-space-s2)] text-[length:var(--bc-font-size-default-s1)] font-normal leading-[var(--bc-line-height-default-h1)] tracking-[0.012px] text-[color:var(--bc-content-secondary)]">
      <span className="flex size-[20px] shrink-0 items-center justify-center rounded-[var(--bc-radius-full)] text-white" style={{ backgroundColor: member.color }}><AvatarInitialText name={member.name} /></span>
      <span className="truncate">{member.name}</span>
    </span>
  );
}

export function ProjectMembersDialog({ members, onClose, onSave }: {
  members: ProjectMember[];
  onClose: () => void;
  onSave: (members: ProjectMember[]) => void;
}) {
  const { t, locale } = useLocale();
  const [draft, setDraft] = useState(members);
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [roleMenu, setRoleMenu] = useState<{ id: string; anchor: HTMLButtonElement } | null>(null);
  const roleMenuRef = useRef<HTMLDivElement>(null);
  const matches = EXAMPLE_MEMBERS.filter(member => member.name.includes(search.trim()));

  useEffect(() => {
    if (!roleMenu) return;
    const close = (event: MouseEvent) => {
      if (!roleMenu.anchor.contains(event.target as Node) && !roleMenuRef.current?.contains(event.target as Node)) setRoleMenu(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [roleMenu]);

  return (
    <SettingsDialog title="选择成员" closeIcon="/assets/db1cc.svg" rounded="rounded-[var(--bc-radius-r3)]" onClose={onClose} onSave={() => onSave(draft)}>
      <div className="min-h-0 overflow-y-auto px-[var(--bc-space-s6)]">
        <div className="flex h-[312px] overflow-hidden rounded-[var(--bc-radius-r3)] border border-[var(--bc-line-gray-light)] max-[560px]:h-auto max-[560px]:min-h-[312px] max-[560px]:flex-col">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="shrink-0 border-b border-black/5 px-[var(--bc-space-s4)] py-[var(--bc-space-s2)]">
              <label className="flex h-[32px] items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] bg-[var(--bc-bg-gray-default)] pl-[var(--bc-space-s2)] pr-[var(--bc-space-s4)]">
                <img src={searchFocused ? "/assets/search-dialog-search.svg" : "/assets/search-dialog-search-default.svg"} alt="" className="size-[16px] shrink-0" />
                <input
                  autoFocus
                  aria-label={t("搜索成员")}
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => setSearchFocused(false)}
                  placeholder={t("搜索")}
                  className="min-w-0 flex-1 bg-transparent text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] tracking-[0.014px] text-[color:var(--bc-content-primary)] outline-none placeholder:text-[color:var(--bc-content-quaternary)]"
                />
                {search && (
                  <button type="button" aria-label={t("清空搜索")} onMouseDown={event => event.preventDefault()} onClick={() => setSearch("")} className="flex size-[16px] shrink-0 cursor-pointer items-center justify-center">
                    <img src="/assets/f802d.svg" alt="" className="size-[12px]" />
                  </button>
                )}
              </label>
            </div>
            <div className="min-h-0 max-h-[264px] overflow-y-auto px-[var(--bc-space-s2)]">
              {matches.map(member => {
                const selected = draft.some(item => item.id === member.id);
                return (
                  <button key={member.id} type="button" aria-label={locale === "en" ? `${t("选择")} ${member.name}` : `${t("选择")}${member.name}`} aria-pressed={selected} onClick={() => setDraft(current => selected ? current.filter(item => item.id !== member.id) : [...current, { ...member, role: "使用者" }])} className="flex h-[44px] w-full items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[10px] hover:bg-[var(--bc-bg-gray-hover)]">
                    <ProjectMemberTag member={member} />
                    {selected && <img src="/assets/ecd73.svg" alt="" />}
                  </button>
                );
              })}
              {matches.length === 0 && <p role="status" className="px-[var(--bc-space-s2)] py-[10px] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-tertiary)]">{t("暂无匹配成员")}</p>}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col border-l border-[var(--bc-line-gray-light)] px-[var(--bc-space-s4)] max-[560px]:border-l-0 max-[560px]:border-t">
            <p aria-live="polite" className="shrink-0 pb-[var(--bc-space-s4)] pt-[var(--bc-space-s4)] text-[length:var(--bc-font-size-default-s2)] leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-secondary)]">{locale === "en" ? `${t("已选")}: ${draft.length}` : `已选：${draft.length}个`}</p>
            <div className="flex min-h-0 max-h-[264px] flex-col gap-[var(--bc-space-s4)] overflow-y-auto pb-[var(--bc-space-s2)]">
              {draft.map(member => (
                <div key={member.id} className="flex min-h-[28px] items-center gap-[var(--bc-space-s4)]">
                  <div className="min-w-0 flex-1"><ProjectMemberTag member={member} /></div>
                  <div className="flex shrink-0 items-center gap-[var(--bc-space-s3)]">
                    <button type="button" aria-label={locale === "en" ? `${member.name} ${t("角色")}: ${t(member.role)}` : `${member.name}${t("角色")}：${t(member.role)}`} aria-haspopup="menu" aria-expanded={roleMenu?.id === member.id} onClick={event => setRoleMenu(roleMenu?.id === member.id ? null : { id: member.id, anchor: event.currentTarget })} className="flex items-center gap-[var(--bc-space-s2)] rounded-[var(--bc-radius-r2)] px-[var(--bc-space-s1)] py-[calc((28px_-_var(--bc-line-height-default-h2))_/_2)] text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
                      {t(member.role)}<img src="/assets/27bf2.svg" alt="" />
                    </button>
                    <button type="button" aria-label={locale === "en" ? `${t("移除")} ${member.name}` : `${t("移除")}${member.name}`} onClick={() => { setDraft(current => current.filter(item => item.id !== member.id)); setRoleMenu(null); }} className="flex size-[24px] items-center justify-center rounded-[var(--bc-radius-r2)] hover:bg-[var(--bc-bg-gray-hover)]"><img src="/assets/6bde7.svg" alt="" /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      {roleMenu && (
        <OperationMenu ref={roleMenuRef} role="menu" anchor={roleMenu.anchor} className="w-[168px] rounded-[var(--bc-radius-r4)] border border-[var(--bc-line-gray-light)] bg-[var(--bc-bg-gray-container)] p-[var(--bc-space-s2)] shadow-[0_0_12px_rgba(0,0,0,0.08)]">
          {(["管理员", "使用者"] as const).map(role => (
            <button key={role} type="button" role="menuitemradio" aria-checked={draft.find(member => member.id === roleMenu.id)?.role === role} onClick={() => { setDraft(current => current.map(member => member.id === roleMenu.id ? { ...member, role } : member)); setRoleMenu(null); }} className="flex w-full items-center justify-between rounded-[var(--bc-radius-r3)] px-[var(--bc-space-s2)] py-[calc((44px_-_var(--bc-line-height-default-h2))_/_2)] text-left text-[length:var(--bc-font-size-default-s2)] font-normal leading-[var(--bc-line-height-default-h2)] text-[color:var(--bc-content-primary)] hover:bg-[var(--bc-bg-gray-hover)]">
              {t(role)}
              {draft.find(member => member.id === roleMenu.id)?.role === role && <img src="/assets/ecd73.svg" alt="" />}
            </button>
          ))}
        </OperationMenu>
      )}
    </SettingsDialog>
  );
}
