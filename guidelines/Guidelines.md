# 设计与交互规范

具体组件的尺寸、颜色、交互规则。改 UI 前先读对应小节；新增稳定的设计规则时追加到这里。

## Operation menus

Use `src/app/components/operation-menu.tsx` for operation-menu positioning.

* Primary menus align with the trigger's bottom-left corner and open above the
  trigger when there is not enough room below.
* Secondary menus use `submenu` and try right, left, above, then below, in that
  order. Horizontal placement has a 4px gap from the parent menu and aligns with
  the triggering row's top edge. Vertical placement has a 4px gap from the row.
* Keep menus within the viewport with 8px edge padding and scrolling when needed.
  Hover-triggered submenus must stay open while the pointer crosses the gap.

## Navigation typography

Primary sidebar navigation uses the same `"PingFang SC", sans-serif` font family,
14px font size, and 22px line height in both states. Selection changes weight
from 400 to 500 and preserves the existing selected background; do not switch
font-file aliases or increase the size.

## Demo mode

The app's top-edge demo-mode control persists its selection in localStorage.
Components under `DemoModeProvider` can read `isDemoMode` with `useDemoMode`
from `src/app/demo-mode.tsx`. Demo and real data are stored separately.
Exiting demo mode requires the existing model password; a valid access token
persists across refreshes. Demo requests use a separate, restricted token and
only Zhipu; real requests prefer DeepSeek and fall back to Zhipu. Weather,
search, and market tools use real sources in both modes. Demo seed data remains
separate, and unsupported external actions must not be presented as real.
The control appears over the centered 400px-wide, 60px-high top region and
fully hides on pointer exit. Mode changes flip the page over a gray backdrop;
respect the reduced-motion preference.

## Library prototype

The library uses in-memory example files, not backend storage. Format filters
are multi-select; time filters are exclusive. Clicking an active recent-period
option clears it. Custom ranges apply immediately after choosing both endpoints.
Reopening the filter shows the range as `yyyy.M.d ~ yyyy.M.d` with a checkmark;
hover or keyboard focus replaces the checkmark with edit and clear actions.
Clearing the range preserves format filters. Do not add filter chips.
Filter options keep the same font family, 14px size, and 22px line height in
both states; selection changes only weight from 400 to 500. Do not swap the
Regular/Medium font-file aliases because their glyph metrics differ.

The centered content is capped at 960px. Source, update time, and size columns
are each 168px; filename takes the remainder. Based on the list container width,
hide size below 824px, update time below 656px, and source below 488px; restore
in reverse order at the same thresholds. Keep the filename single-line with an
ellipsis and a full-name tooltip. Row actions overlay the rightmost visible
column rather than reserving another column. Use explicit library typography,
including in portals, so global button weights do not override the design.

Date pickers use 288px month panels: show two or one beside the filter when
space permits, otherwise use an inline back-navigation view. Below a 600px
viewport, use a single-month bottom sheet. Closing an unfinished selection
discards its draft and preserves the previously applied range.

## Send button

Home, conversations, and project tasks share `ChatInput` with the same unshadowed
container and borderless add/PPT controls. Keep source selection inside the add
menu, not as a separate toolbar button. The add menu is two levels, 240px wide in
both panels: 添加文件 (hover/focus opens the file-source submenu: 上传本地文件,
从产物中添加, 从项目资料中添加 when a project exists, then a separator and
OneDrive / Outlook / SharePoint), 专家, 技能, 连接器 when connectors are available,
then a separator and 来源. Keep the hovered or expanded row at `#f2f2f2`; opening
another submenu replaces the current one, and moving into the submenu across the
4px gap must not close it. 专家, 技能, and 来源 are placeholder toasts until those
features exist.

Conversation layout uses the main content width, not the browser width, for its
560px breakpoint. Minimum main width is 320px; centered conversation width is
capped at 900px. Outer gutters are 24px above 560px and 16px otherwise; message
inner padding is 16px above 560px and zero otherwise. User messages are capped
at 85% of the conversation width and AI messages at 768px. Reserve at least
32px between toolbar actions and send; move overflowing PPT settings into More.
The input grows with text up to 328px, then scrolls. Input text and placeholder use
16px font size with 22px line height. Inline skill/expert/connector tokens (colored
icon + name) have a 4px left gap within a line. Omit the gap at the start of
every visual line, including after a manual newline or an automatic wrap.
Insert a space after each token to prevent accidental deletion. The first
Backspace removes the space. The next Backspace removes the whole token.

The home project picker shows a non-interactive "暂无项目" row when empty, followed
by the separator and Create Project. Show "不选择项目" only when a valid project is
selected, and mark that project's row with the check icon. Picker rows are 44px;
the menu scrolls above 480px.

Project instruction/member dialogs are 720px wide, constrained to the viewport
with 16px margins. Instruction drafts have a 1000-character limit and are saved
only on confirmation. Member selection currently uses explicit example data;
roles are frontend metadata, not authorization. Both dialogs save to the
project's in-memory state; cancel and dismissal discard drafts.

In project tasks, the project breadcrumb is an interactive button that uses the
same project-detail navigation handler as the sidebar. Preserve the task history
when returning to the project.

## Task header actions

Active conversations show the 24px Artifacts (`2e4bf.svg`, tooltip "产物") and
More (`bbe3b.svg`) buttons at the header's right edge with an 8px gap. The More
menu uses the shared `TaskOperationsMenu`, so its pin, rename, move-to-project,
and delete actions stay identical to the sidebar task menu. Header menus and the
Artifacts panel align their right edge with the trigger.

The Artifacts panel is 256px wide with 12px padding and a 2px trigger gap. It
lists files produced by AI messages (`Message.artifacts`) in 56px rows; hovering
a row reveals Locate and Download. Locate closes the panel, scrolls to the
message's file card, and briefly highlights it. With no files, show the 200px
empty illustration and "暂无文件". Except for research reports (below), artifact data
and downloads are local mocks.

Research reports are the one real file type: the server renders docx / pdf / md,
the bytes are stored in the browser's IndexedDB, and both the card and the panel
download hand the real file to the browser. Keep the existing card and panel
layout — no new UI — and never show a card for a file the browser failed to save.

AI file cards are 50px tall in a three-column grid above 560px and one column
otherwise. Small tooltips use the dark `#181818` bubble and the
`453fe.svg` arrow.

The active send button is 30px with the centered 16px white arrow asset
`public/assets/051ee.svg`. Its default, hover, and pressed backgrounds are
`#1e63f5`, `#4788ff`, and `#0e45cf`. Do not recolor the disabled arrow with CSS
filters to create the active icon.

The pause button is 30px with a centered 12px blue (`#1e63f5`) square and 2px
corner radius. Default and hover backgrounds are `#ebf4ff`; the pressed
background is `#99c3ff`.

## Toast

Status notifications go through the single-toast wrapper in `src/app/toast.ts`
(`import { toast } from "<relative>/toast"`), never `sonner` directly. Every
call shares one id so a new status replaces the currently visible toast instead
of stacking two; `Toaster` also sets `visibleToasts={1}` as a fallback. A
handler that finds several problems at once merges them into one message
(joined with `；`) instead of calling `toast.error` in a loop.
