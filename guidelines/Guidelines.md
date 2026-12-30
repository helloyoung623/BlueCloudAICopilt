# 设计与交互规范

具体组件的尺寸、颜色、交互规则。改 UI 前先读对应小节；新增稳定的设计规则时追加到这里。

## Dimensions and typography tokens

Use existing Figma Radius, Space and Typography variables with exact dimensions. The migration must preserve layout, responsive breakpoints and actual rendering.

| Collection | CSS variable pattern | Values in px |
| --- | --- | --- |
| Radius | `--bc-radius-{none,2,4,6,8,12,16,20,24,full}` | 0, 2, 4, 6, 8, 12, 16, 20, 24, 999999 |
| Space | `--bc-space-{none,4,8,12,16,20,24,32,48,64}` | 0, 4, 8, 12, 16, 20, 24, 32, 48, 64 |
| Default / Font Size | `--bc-font-size-default-s{1–7}` | 12, 14, 16, 20, 24, 32, 46 |
| Default / Line Height | `--bc-line-height-default-{h1,h2,h3,h4,h5,h6,t7}` | 20, 22, 24, 28, 32, 42, 56 |
| Number / Font Size | `--bc-font-size-number-s{1–7}` | 12, 14, 16, 18, 20, 24, 32 |
| Number / Line Height | `--bc-line-height-number-h{1–7}` | 20, 22, 24, 26, 28, 32, 42 |

Radius and Space names match actual pixel values from Figma (e.g. `radius-8`, `space-8` → `--bc-radius-8`, `--bc-space-8`). Names are values, not ordinal positions; new values never renumber existing tokens. The 6px radius is available for new design decisions; existing components retain their original values.

Nested concentric corners may use a component-local derived value: outer radius = inner effective radius + uniform inset (e.g. 6px + 8px = 14px). Do not add derived values to the global primitive scale or force them onto the nearest token. A capsule uses its effective radius (half its shorter dimension), not the full-token sentinel.

Standard dropdown/operation menu option rows have zero inter-row gap (space-none); group separators, panel padding and card grids retain their own specified spacing.

Use the matching family for the actual font. Default and Number are independent. Retain intentional dimensional exceptions without an equal Figma primitive; do not round or change layouts. Width, height, breakpoints, icon geometry, author content and generated Workbench content are outside this migration. AI reply HTML typography and rich-text presentation follow the [separate HTML specification](https://www.figma.com/design/lozdW8OTkgL8sM546gweEm/AI-Chat-Component?node-id=2759-15863), not the shared UI typography scale. Body at chat-area width >= 560px is 16px/26px; below 560px it is 14px/24px, including sent user messages, while input text retains its own standard. Preserve the intentional 10px AI-generated-content disclaimer.

## Neutral color semantic tokens

Source of truth: [Component / Color variables](https://www.figma.com/design/y21zbbghAbCSIgAX9OkYdi/Component?node-id=14328-811&view=variables). The neutral primitive palette remains solid. The semantic background and dynamic content colors below reference **Neutral Color/Gray15**, which is #181818 in Light and #FAFAFA in Dark, at the specified alpha. The Container remains the solid Neutral Color/base (#FFFFFF / #101010).

### Gray background

| Figma semantic variable | CSS custom property | Light alpha | Dark alpha |
| --- | --- | ---: | ---: |
| Background/Gray/Default | `--bc-bg-gray-default` | 4% | 9% |
| Background/Gray/Hover | `--bc-bg-gray-hover` | 6% | 12% |
| Background/Gray/Selected | `--bc-bg-gray-selected` | 5% | 10% |
| Background/Gray/Pressed | `--bc-bg-gray-pressed` | 15% | 25% |
| Background/Gray/Disable | `--bc-bg-gray-disabled` | 4% | 9% |
| Background/Gray/Container | `--bc-bg-gray-container` | solid #FFFFFF | solid #101010 |
| Background/Gray/Spotlight | `--bc-bg-gray-spotlight` | solid #181818 | solid #FAFAFA |

Hover low and Disable Special have been retired. Use Hover and Disable instead. Use Selected for a persistent current or selected item (such as sidebar navigation); it is intentionally only one percentage point stronger than Default and is not the temporary Hover or Pressed state. Apply the alpha to the **background color**, never to the whole element (which would fade its contents). A hoverable card and its nested action may both use Hover: the child's alpha blends against the card's existing surface, producing visible nested feedback rather than replacing it with the same solid gray. On an opaque base these new colors are intentionally close to, not necessarily identical to, the prior neutral colors. For an opaque mask, sticky header, or overlapping action, compose Container as the solid bottom fill and Default or Hover above it; do not invent a second semantic gray or make the mask translucent. The CSS opaque helpers are derived from the same token, not separate design colors.

### Dynamic neutral content (text and monochrome icons)

| Figma semantic variable | CSS custom property | Light alpha | Dark alpha |
| --- | --- | ---: | ---: |
| Content Dynamic/black to White/Primary | `--bc-content-primary` | 88% | 92% |
| Content Dynamic/black to White/Secondary | `--bc-content-secondary` | 60% | 55% |
| Content Dynamic/black to White/Tertiary | `--bc-content-tertiary` | 38% | 36% |
| Content Dynamic/black to White/Quaternary | `--bc-content-quaternary` | 26% | 22% |

Use the content token matching the semantic hierarchy for text or monochrome icons; apply alpha to the paint, not the element. For example, a title or main message uses Primary, secondary information uses Secondary, less prominent metadata uses Tertiary or Quaternary according to the design. Fixed white content on colored surfaces keeps its original visual value: `--bc-content-fixed-white-primary` 98%, Secondary 55%, Tertiary 36%, Quaternary 22% in both modes. Do not remap intentional fixed white or black to a dynamic neutral token. Preserve brand and functional colors, borders, shadows, illustrations, charts, and other distinct roles. Do not replace every matching hex value indiscriminately: select tokens by the property's role and the actual design. Do not change layout, typography, icon geometry, interaction behavior, or unrelated components.

New and migrated components must use the shared CSS variables for these roles rather than hardcoded neutral colors or duplicate hover variants. Validate both themes, including nested hover, disabled controls and text readability; where existing components use an ambiguous color, confirm its intended role before migration. Brand Full remains unchanged. Low Full is specified separately below.

## Brand background / Low Full semantic tokens

Source: [Component / Color variables](https://www.figma.com/design/y21zbbghAbCSIgAX9OkYdi/Component?node-id=14328-811&view=variables). Low Full directly references the current theme’s **P6** with independent alpha on the semantic variable. Do not introduce an intermediate P6 Alpha group or duplicate per-component tokens. Blue is the current product brand; other Figma themes retain their own P6 RGB values (Cyan, Green, Red). The web implementation uses the current brand RGB in `--bc-brand-p6-rgb`; changing the brand source should propagate through all Low Full states.

| Figma semantic variable | CSS custom property | Light alpha | Dark alpha |
| --- | --- | ---: | ---: |
| Background/Color/Low Full/Default | `--bc-bg-color-low-default` | 8% | 20% |
| Background/Color/Low Full/Hover | `--bc-bg-color-low-hover` | 12% | 28% |
| Background/Color/Low Full/Selected | `--bc-bg-color-low-selected` | 10% | 24% |
| Background/Color/Low Full/Pressed | `--bc-bg-color-low-pressed` | 25% | 40% |
| Background/Color/Low Full/Disable | `--bc-bg-color-low-disabled` | 8% | 20% |

Low Full/Hover low is retired; use Hover. Default is a low-emphasis brand surface; Hover is momentary, Selected is a persistent selection, and Pressed is the active pointer state. Disable retains the existing disabled semantics. Apply alpha only to the background paint, never to the whole control. Layer nested interaction backgrounds without painting the same background twice; for truly overlapping, masking or sticky surfaces, use an opaque Container bottom fill plus the appropriate Low Full color above it. Preserve existing borders, focus rings, data visualization, identity/illustration palettes, functional non-brand states, and **Background/Color/Full (solid brand buttons including their disabled fills)**. Migrate by semantic role, not by global replacement of hex values. Do not alter geometry, typography, or behavior.


## Solid brand, line and interaction color tokens

The Figma Background/Color/Full states remain solid and resolve the current brand P6, P5, P7 and P3 respectively. Use these existing semantic roles for high-emphasis buttons; do not use Low Full for a solid primary action.

| Semantic token | CSS variable | Light (Blue) | Dark (Blue) |
| --- | --- | --- | --- |
| Background/Color/Full/Default | `--bc-bg-color-full-default` | #1E63F5 | #1B59DB |
| Background/Color/Full/Hover | `--bc-bg-color-full-hover` | #4788FF | #417BE8 |
| Background/Color/Full/Pressed | `--bc-bg-color-full-pressed` | #0E45CF | #6CA0F5 |
| Background/Color/Full/Disable | `--bc-bg-color-full-disabled` | #99C3FF | #03268F |
| Line/Gray/Light | `--bc-line-gray-light` | #F2F2F2 | #242424 |
| Line/Gray/Default | `--bc-line-gray-default` | #E6E6E6 | #383838 |
| Line/Gray/Dark | `--bc-line-gray-dark` | #C5C5C5 | #4B4B4B |
| Line/Color/Default | `--bc-line-color-default` | P6 | P6 |
| Content Dynamic/Color/Default | `--bc-content-color-default` | P6 | P6 |

Functional/Error, Functional/Success and Functional/Warming use Default and Low with the existing values (#FC5926 / #FFEEE9, #38E38A / #EBFCF3, #F3C63D / #FEF9EC respectively), unchanged in both modes. CSS uses `--bc-functional-{error,success,warning}-{default,low}`. Functional/Link/Default and Hover use `--bc-functional-link-default` (#1C61F1) and `--bc-functional-link-hover` (#4981F4). Background/Mask/Mask is `--bc-bg-mask`, black at 50% in both modes. Use the semantic color instead of whole-control opacity or a hard-coded hex when the intent matches.

Email preview surfaces use Container and Line/Gray/Light; mail subject is 20px/28px, metadata 14px/22px, body 16px/26px, body H1–H6 heading typography and spacing reuse the independent AI reply HTML specification, and attachment labels remain 14px/22px and metadata 12px/20px. The isolated email renderers receive resolved Content, Background and Line tokens from the host, never duplicated fixed default colors. Preserve body structure, safe HTML sandbox and attachment behavior.

Use Gray/Default for the application’s file preview canvas and drag destination surfaces, including uploads to an existing task; do not paint a second fill on top of a highlighted destination. Gray/Hover is for neutral interactive hover. Use Line rather than Background for separators and outlines. Do not interpret a fixed chart, document paper, illustration, or author-defined palette as a UI state.

## Color Base / fixed palette semantic tokens

Eight palette hues remain fixed independently of the current brand theme. `Color Base/<Hue>/Base` is the original solid color; `Soft` and `Light` directly alias that hue's Base with independently editable alpha. Do not introduce an intermediate Alpha collection. The CSS variables use the pattern `--bc-color-base-<hue>-base`, `--bc-color-base-<hue>-soft`, and `--bc-color-base-<hue>-light` (`hue`: blue, cyan, green, red, yellow, violet, orange, gray). These are distinct from the dynamic brand Low Full states.

| Hue | Light Base | Dark Base |
| --- | --- | --- |
| Blue | #1E63F5 | #1B59DB |
| Cyan | #13C2C2 | #12B5B5 |
| Green | #22C55E | #22C55E |
| Red | #F5222D | #E63540 |
| Yellow | #FADB14 | #FAA51E |
| Violet | #8B5CF6 | #8B5CF6 |
| Orange | #F97316 | #F97316 |
| Gray | #5E5E5E | #C5C5C5 |

| Semantic | Light alpha | Dark alpha |
| --- | ---: | ---: |
| Base | 100% | 100% |
| Soft | 8% | 20% |
| Light | 25% | 40% |

Use Soft for the corresponding fixed-hue identity background (e.g. skill/expert icon plates, inline token highlight, palette avatars) and Light for the stronger low-emphasis fixed-hue surface when explicitly used in a design. Do not assign the brand Low Full token to a fixed-hue palette: changing the brand must not recolor all seven independent skill colors. Keep logo art, icon paths, geometry, persisted palette metadata and contrast-specific foregrounds unchanged; move an embedded icon plate to the semantic CSS paint when necessary. Do not treat arbitrary chart, risk/status, focus-ring, custom avatar colors or Full disabled fills as Color Base simply because their hex resembles a palette hue.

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
from 400 to 500 and uses `var(--bc-bg-gray-selected)` for the existing selected background; do not switch
font-file aliases or increase the size.

## Demo mode

The demo mode's original example files (the 30 entries in the demo library,
plus the two mail entries appended after confirmation) carry real, parseable
bytes of their own format. The file list, file names, file ids, order, source
tasks, and locate anchors stay exactly as they are: only the placeholder
content behind each entry changes, never the entry itself. A demo library row
and the artifact card in its source task are the same artifact id, so both
read one single set of bytes - never one file per entry point. Sizes shown in
the library and on the artifact card are the real byte counts, never invented
megabytes. The historical size text of a demo file is kept in the seed list
only for the legacy-upgrade comparison, so old stored data still counts as
untouched and can be upgraded safely; a user who changed a size still counts
as changed, and stored data is never rewritten behind the user's back. Demo
file bytes are fetched on demand when a preview actually opens, live only in
demo-mode browser storage, and are never written to a signed-in account's file
store or to Supabase; the mode is re-checked immediately before writing so a
late demo request cannot land in another account. The demo seed keeps its
long-standing invariant: persisted demo conversations never contain
user-uploaded attachments.

First visits show the login page. The bottom-right menu opens on hover or tap.
Demo opens directly. Google sign-in requires the existing six-character password
followed by Google authorization through Supabase. The Microsoft button shows
“该登录方式在开发中”. To change modes, log out and choose again.
Demo and real data are stored separately. A valid access token persists across
refreshes. Demo requests use a separate, restricted token and
only Zhipu; real requests prefer DeepSeek and fall back to Zhipu. Weather,
search, and market tools use real sources in both modes. Demo seed data remains
separate, and unsupported external actions must not be presented as real.
The sidebar usage indicator is a demonstration: it starts at 100% on page load,
decreases by 10 percentage points per submitted question, and blocks further
questions at 0%. Its needle and arc reflect the remaining percentage: the arc is
gray above 30%, yellow above 10% through 30%, red above 0% through 10%, and at 0% an empty gray arc with a centered
exclamation mark (Figma 11237:71809). The 20px gauge is centered in a 32px
circular container. The quota icon is hover-only and not clickable (a plain
`[role="meter"]` element, not a button). Hover opens a panel whose bottom-left corner aligns with the
gauge's top-left corner when space permits. It shows remaining and used
percentages, a matching progress bar, and a mocked reset date of tomorrow.
Demo usage still resets on page refresh; the displayed date does not control it.
The usage-center button is a placeholder
toast. In real mode the panel shows the existing fixed 90% example; it is not
connected to actual usage. The old profile-menu entry is absent. The panel keeps
an 8px gap from the gauge and 12px vertical / 15px horizontal padding.
When demo usage reaches 0% (or the plan-expired preview `?usage=expired` is
active), a centered banner replaces the composer and suggested questions
entirely — no textarea, send button, suggested questions, or project picker is
shown: 800px max width, 8px 12px padding,
`linear-gradient(90deg, #fef9ec 0%, #fff 100%)` fill,
`0 0 12px rgba(24,24,24,0.08)` shadow, 16px radius for quota-exhausted and 12px
for plan-expired, a 16px icon + 8px gap + 14px/22px medium title, and a
12px/20px muted description indented 24px from the banner edge.
The control appears over the centered 400px-wide, 60px-high top region and
fully hides on pointer exit. Mode changes flip the page over a gray backdrop;
respect the reduced-motion preference.

The demo library entries carry their own real bytes: they live in
`public/assets/demo-files/` and are produced by `scripts/generate-demo-files.mjs`.
Every entry keeps its original name, file id, order, source task, and locate
anchor — only the bytes behind it change, and the file must be a real,
parseable file of that same format, never a renamed extension, a fabricated
card, or a screenshot standing in for a preview. The generator output must be
reproducible: ZIP directory entries and the docx core properties carry a fixed
timestamp, so regenerating never produces a diff. The bytes load on demand: the
first paint must not download any of them, and bytes are fetched only when a
preview actually opens. They are demo-mode only and stay in demo-mode memory;
they are never written to a Google account, Supabase, or the production
private library, so demo and real accounts never share data, and the mode is
re-checked right before writing so a late demo request cannot land in another
account. The entries reuse the existing preview path (the file-content store
plus a report-sourced artifact) instead of new preview branches, and must not
change the preview UI, layout, icons, motion, or the download, close, and
fullscreen behaviour that were already accepted. Sample attachments stay in
memory only: their bytes are fetched on demand and persistence strips the whole
attachment, so persisted demo data never contains user-uploaded attachments and
the seeded demo library stays AI-products-only.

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
then a separator and 来源. Keep the hovered or expanded row at `var(--bc-bg-gray-hover)`; opening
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

The sidebar project "+" opens that project's separate new-task draft without
moving the home draft. The home project picker changes the current draft's
project instead.

Project instruction/member dialogs are 720px wide, constrained to the viewport
with 16px margins. Instruction drafts have a 1000-character limit and are saved
only on confirmation. Member selection currently uses explicit example data;
roles are frontend metadata, not authorization. Both dialogs save to the
project's in-memory state; cancel and dismissal discard drafts.

In project tasks, the project breadcrumb is an interactive button that uses the
same project-detail navigation handler as the sidebar. Preserve the task history
when returning to the project.

## Sidebar menu rows and pending badge

Sidebar menu rows (`.menu cell`, Figma 101:1826) are 40px tall with 8px radius,
8px vertical gap between children, and `8px 4px 8px 12px` padding, filling the
216px content width. The "待确认" (Pending) badge is a 22px tall capsule with
4px radius, `var(--bc-bg-color-low-default)` fill, `#1E63F5` 12px/20px regular text (0.012px
tracking), and 1px 4px padding, wrapped in an extra 4px horizontal padded slot
so it sits 8px from the row's right edge.

## Sidebar pinned ordering

Group headings (Pinned, Projects, Tasks) have no whole-row hover fill; retain
existing row and selected states. The standalone Pinned More, Projects add
and collapse-all heading icon buttons use the same `var(--bc-bg-gray-hover)`
as ordinary task/project rows and nested in-row actions; the alpha composes
with an already-hovered parent. The Projects
add button appears on heading hover or focus (always accessible on the touch
drawer). When collapse-all exists, it stays at the right edge and add appears
to its left; otherwise add appears at the right edge. Show the Pinned
24px More icon on hover/focus, and the existing operation menu 4px below its
bottom-left corner (viewport-aware), with “Pinned order”, “Recently updated”
(default), and “Manual order”. Use the existing selected 500 weight and 16px
blue check; no toast. Recent order mixes pinned tasks and projects by actual
recorded task activity (latest user or AI message time, or known creation
time); a project's time is the maximum across its associated tasks. Unknown
times fall after known times, retaining existing stable tie order. Recent
mode retains the entire-group drop highlight; manual mode accepts insertion
before or after top-level pin rows, uses the shared navigation insertion line
and drag lift, and never moves a task into a different project just because
it was inserted next to it. Preserve the manual sequence when switching back
to recent; append newly pinned entries, remove entries explicitly unpinned,
and isolate this same-device preference by account and existing demo lifecycle.
During a sidebar item drag, only valid drop targets give feedback. Disable
pointer hover and hover-only panels/actions in fixed navigation, account/usage
controls and the left sidebar width handle until release or cancellation.
Preserve normal selection, scrolling, width resizing, and keyboard behavior
outside that drag.

## Task header actions

The task and project detail headers are 48px high with 16px horizontal and
8px vertical padding. Keep the collapsed-sidebar navigation buttons in their
existing 24px slots, 8px apart. For independent tasks (Figma 218:8387) put
the 14px/22px medium title and 24px More button next to each other on the left,
8px apart. Project tasks (9328:37128) and project details (9397:83567) instead
use the regular 14px/22px breadcrumb with 4px horizontal padding, 8px gaps,
a 12px slash, and the 24px More immediately after it. The parent is tertiary,
the slash quaternary, and the active name primary. Preserve clickable parent
navigation and keep More visible when names truncate in tight space.
For task headers only the Artifacts (`2e4bf.svg`, tooltip "产物") button stays
on the right; project details only keep the existing right configuration
toggle. More retains the shared task or project menu and opens left-aligned to
its moved trigger, constrained to the viewport. The Artifacts panel still
aligns its right edge with the trigger.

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
corner radius. Default, hover, and pressed backgrounds use the corresponding
Low Full semantic variables.

## Automation execution-record locate

Keep the existing hover/focus locate icon only when that individual execution
record is linked to an actual, present result message in the current mode/account.
A duration, source task, or failure/success status alone is not evidence. A failed
run with a verified result can still locate it; missing/deleted/incorrect
conversation or result, unfinished/empty output, and runs with no sent result
must not expose the icon. Rendering and click validation use the same evidence
resolver, not another round's result.

## Resizable side panels

For existing draggable and collapsible side panels, use the unclamped desired
width during the same pointer drag: below half the panel’s existing minimum
width, fold; at or above that boundary, reopen to the existing legal width.
Do not persist zero as the resized width. Keep pointer capture and panel state
while held; releasing while folded uses the existing close behavior. A
cancelled gesture restores the initial legal width. An explicit editing state
or unsaved form draft disables drag-folding (the normal minimum still applies).
Keep normal drag, keyboard and double-click resizing unchanged. Use the
existing sidebar 200ms ease-in-out motion and workbench 360ms easing only at the
fold boundary, not on ordinary resizing; the automation detail uses the sidebar
motion and keeps its form mounted until the close completes. Respect reduced motion.
Desktop collapsed navigation controls begin at 20px, using the existing inline
layout and gaps; the expanded controls and mobile navigation are unchanged.

## Workbench split layout

The workbench splits the main area into conversation (default 25%) and preview,
each at least 320px wide. When the sidebar width plus the 640px split minimum no
longer fits the viewport, the sidebar auto-collapses (and re-expands when the
viewport widens or the workbench closes, unless the user collapsed it manually).
If the content area is still narrower than 640px (below 640px viewport without
the sidebar, or the sidebar manually reopened while tight), the preview becomes
a full-page panel (Figma 11301:77566): the conversation and its header are
hidden, the panel header shows a back arrow, title, and the 更多 menu only. The
fullscreen/exit-fullscreen and close buttons are hidden in this compact panel;
the back arrow closes the panel and returns to the conversation. At exactly
640px the 320 + 320 split still applies.

## Workbench card actions

After generation, the workbench card in the AI answer stretches to the full width of the message column (Figma 10427:67458, `horizontal: fill`) and shows a 24px `更多` button on card hover (also on keyboard focus and while its menu is open) at the card's right edge, reusing `src/app/components/workbench-more-actions.tsx` with the workbench panel header. The 192px menu has the same three items (`编辑信息` / `添加到导航` or `取消导航` / `删除`), icons, dialogs, and navigation store as the panel menu. Clicking the trigger must not open the workbench panel; deleting from the card removes the card, artifact, navigation entry, and source link.

Selecting `添加到导航` plays `src/app/components/workbench-nav-fly.ts`: if the sidebar has scrolled the `更多` row out of view, it first scrolls `.sidebar-scroll` back to the top **and waits until `scrollTop` reaches 0 and layout settles** (hard 300ms cap so the browser's native smooth scroll finishes within ~200–300ms; otherwise the fly target rect is captured mid-scroll and the icon lands several rows above `更多`). The card's pure 16px icon (no white tile) then arcs into the sidebar `更多` icon (e-commerce add-to-cart feel, 450ms), matches its 16px size, and only on arrival hides the original `更多` icon and takes its place with a short 180ms landing bounce. **On that same landing frame** the `更多` row label is swapped to the workbench name and the border sweep starts concurrently (so bounce and sweep run together rather than sequentially). A 72px green-to-blue gradient stroke starts at the top edge of the `更多` nav row, flows clockwise around its 8px rounded border as **one continuous SVG path** (a sub-path of the rounded rect with a tail-to-head `linearGradient`, driven by `requestAnimationFrame` with `cubic-bezier(0.42, 0, 0.58, 1)` over 550ms — tuned shorter than Figma's 800ms for cadence, Figma 11273:70006 / 11273:70013) that bends with the corners, and ends on the left edge without overshooting the start; it must **end immediately at the end position with no hold or fade-out pause** (the outbound animation finishes and the selected state appears in the same frame — a hold/fade delay reads as a hitch) — no segmented dashes (which caused seam jitter and stepped color bands), no straight rigid bar, blurred glow, box-shadow halo, or full-border gradient fill. As the sweep ends, the original `更多` icon is restored, the overlays are removed, the `navFlyActive` gate is released, and `setMoreNavSelected(workbenchId)` is called in the same frame: it highlights the `更多` row without auto-expanding the flyout, and the newly attached workbench row is highlighted (`data-selected`) when the user hovers/opens `更多`. The `更多` label **keeps the workbench name for 400ms after the sweep ends**, then reverts to `更多` (the text is swapped in place on the React text node via `nodeValue`; the label revert timer is cleared if another add-to-nav animation starts). During the animation `useNavFlyActive` suppresses all selected gray backgrounds (including the case where the new workbench is already `activeWorkbenchId`), so the highlight appears only when the border sweep finishes. Overlays live on `document.body` and are skipped under `prefers-reduced-motion: reduce`.

When the sidebar is collapsed (desktop) or the hamburger trigger is shown (narrow screens, `展开导航`), `[data-sidebar-expand-trigger]` is visible in the top bar, so the same flow targets its icon (`0c886.svg` collapsed / `81b0c.svg` narrow) instead of the `更多` row: no sidebar scroll-back and **no border sweep**. The card's pure icon flies to that icon with the same 450ms arc and 180ms landing bounce, hides the target icon only on arrival (`opacity: 0` instead of `visibility: hidden`), rests fully visible for 500ms, then the flying icon fades `100% → 0%` while the target icon fades `0% → 100%` over the same 200ms; the overlays are removed and the target's inline opacity cleared when both finish. The rest of the state handling (selected highlight gate, `setMoreNavSelected`) is shared with the sidebar path. Adding a workbench to navigation never shows a toast (`已添加到导航菜单「更多」中 / 自定义导航` was removed).

**Stage 2 (pending until the sidebar is opened):** when that first stage finishes, the flow arms a one-shot pending record `{ label, iconSrc, workbenchKey }` and waits for the user to click a `[data-sidebar-expand-trigger]` button. Opening the sidebar (desktop `展开侧边栏` width transition or narrow `展开导航` sheet) makes the sidebar `更多` row visible; the flow waits until `[data-sidebar-more-trigger]` is really on screen (inside `.sidebar-shell`, the shell's rendered width must have reached its inline target width, and the row rect must be stable for 2 frames), scrolls the sidebar to top if needed, then plays the sweep **without any flight or bounce**: a synthetic 16px workbench icon is placed directly on top of the `更多` icon (hiding the original), the label swaps to the workbench name in the same frame, and the border sweep runs 550ms. When the sweep ends the original `更多` icon is restored and `更多` is selected in that frame, while the label keeps the workbench name for 400ms and then reverts to `更多` (`setNavFlyActive` is re-applied during this stage so the selected gray stays hidden until the sweep ends). If both stages finish without the sidebar ever opening, nothing else plays; a new add-to-nav gesture in the normal (expanded) sidebar path clears any pending record.

**Sidebar task-list motion (staggered, parallel):** adding a workbench to navigation hides the task that produced it from the sidebar task list; cancelling navigation brings that task back at its original position. When it returns, the row height expands `0 → 40px` (pushing the tasks below it down) and the task title fades `opacity 0% → 100%` — both 400ms, with the title delayed **80ms** so the two properties overlap in parallel instead of playing one after another (classes `sidebar-task-row-enter` / `sidebar-task-title-enter` in `src/styles/index.css`, orchestrated by `useStandaloneTaskMotion` in `src/app/sidebar/Sidebar.tsx`). Deleting a task from the list plays the mirror exit: the task title fades `100% → 0%` immediately while the row height collapses `40 → 0px` after an 80ms delay (tasks below slide up); the removed row is kept as a non-interactive `aria-hidden` ghost (`[data-sidebar-task-ghost]`, `pointer-events: none`, classes `sidebar-task-row-exit` / `sidebar-task-title-exit`) in its original slot until the ~480ms animation finishes and is then removed. Both use `cubic-bezier(0.2, 0, 0, 1) 400ms both` with `prefers-reduced-motion: reduce` skipping the animation (no ghost is kept). Removing a task from the list because it was added to navigation does not play the exit animation.

## Extensions list header

The Skills and Experts tabs use the same header pattern and responsive
behaviour as the Projects list: tabs on the left, then the shared
`ListPageSearch` (256×32 `var(--bc-bg-gray-default)` field at ≥800px; below 800px a 32px icon
button that expands an input and collapses again when cleared and blurred) and
a primary create button on the right. The create button is a blue text button
with a plus icon ("创建技能" / "创建专家") at ≥560px and collapses to a 32×32
`project-add-circle.svg` icon button below 560px. Search filters the active
tab's cards by name or description and shows the shared empty state (centered
illustration + muted label) when nothing matches; switching tabs clears the
query. Creating does not open a form: it returns to a new-task home chat with
the composer prefilled (Figma 11195:211056) — "使用 [edit-ai] 创建技能助手
这个技能帮我创建技能，要求是：" or "使用 [edit-ai] 创建专家助手
这个技能帮我创建专家，要求是：". The assistant name is rendered as an inline
token (`edit-ai.svg`, 18px, `#1C61f1`) and the caret sits at the end, ready for
the user to type requirements; the AI handles creation in the conversation. The
Connectors tab has no search or create controls. Keep the header a fixed
48px tall (32px row + 16px gap) across all three tabs so switching to
Connectors never shifts the list; the scroll container reserves a stable
scrollbar gutter and applies the 48px top offset only at ≥800px (narrow
layouts already have the top bar).

The extensions palette (opened via `/` in the composer or the Add-content menu)
renders nothing — not even a frame or empty-state row — when the query matches
no skill, expert or connector; it reappears as soon as the query matches again.

## Extensions detail dialogs

Skill and expert cards open a centered 560px detail dialog (max height: viewport
minus 32px, body scrolls inside) over a 50% black backdrop. Header: 40px icon on
the left; 40×20 toggle switch and 32px close button on the right. The toggle
controls whether the primary "使用" button is enabled: skills default on, experts
default off. The footer always shows outline "卸载" on the left and primary "使用"
on the right. Expert dialogs additionally list associated connectors (40px logo)
and skills (40px icon) under "连接器" and "技能" sections. All secondary
description text in these dialogs (title subtitle, connector description,
associated skill description) uses the same muted `rgba(0,0,0,0.38)` (Figma
`rgba(24,24,24,0.38)`). Dismissing with Escape or backdrop click closes without
changing state; toggle state persists for the page session.

Skill and expert cards have no always-visible action button. Hovering or
keyboard-focusing a card reveals a 24px "对话" Icon Button (`200cc.svg`,
`iconbase/new-chat`, Figma 11155:68419) with a dark "使用" tooltip; the 24px
slot is reserved so card text never shifts. Clicking that button — or the
detail dialog's "使用" — returns to a new-task home and inserts that skill /
expert directly into the composer as an inline token — same style as picking it
from the extensions palette (skill: `palette-doc-0X.svg` + 7-colour cycle;
expert: its own icon + 7th-colour index), followed by a trailing space, caret at
the end, input auto-focused. The dialog's "使用" also shows the "已使用" toast;
the card's hover button does not open the detail dialog or show a toast.

## Toast

Status notifications go through the single-toast wrapper in `src/app/toast.ts`
(`import { toast } from "<relative>/toast"`), never `sonner` directly. Every
call shares one id so a new status replaces the currently visible toast instead
of stacking two; `Toaster` also sets `visibleToasts={1}` as a fallback. A
handler that finds several problems at once merges them into one message
(joined with `；`) instead of calling `toast.error` in a loop.
Use typed success, error, warning, info, and loading variants rather than a bare toast.
Confirmed file/workbench deletes show the shared Success toast 「删除成功」 only after
the deletion succeeds; closing/canceling the confirmation or failed persistence never
reports success. Shared toast colors follow the existing functional and surface tokens.

## Intent confirmation

The AI can request a group of single-choice, multiple-choice or text answers.
Limit each group to four questions and each choice question to five choices,
counting “其他” as one when custom input is enabled.
Ask only for information required to complete the request, without inventing
missing details. Before a weather lookup, check that the location appears in a
user message (including supported city aliases); otherwise ask for the location.
Offer common cities as single-choice suggestions plus “其他”; never select one
on the user's behalf. If a location question in a group is skipped, explain
that the weather cannot be checked without it.
When the model returns only a recognizable, short clarification question instead
of calling the question tool, show it as a confirmation card.
Do not convert complete answers or optional follow-up suggestions into cards.
Show the question counter and navigation only for groups with multiple questions.
Single-choice rows show the Enter icon on hover or keyboard focus for a single
question, and the right arrow for a group. Multiple-choice options and the
“其他” row are 48px tall. Preserve answers when navigating.
Single-choice selections advance immediately; multiple-choice and text answers
advance on submit. Submit the group only after every question is answered or
skipped. A custom answer must contain non-whitespace text. Single-choice custom
answers submit using the button within the “其他…” row. Label the action “下一题”
before the last question and “提交” on the last or only question. Show skip only before the
last question in groups with multiple questions; it applies to the current question. Focus multiline
input when its question appears. Closing cancels the group without sending a message. Preserve
pending questions and drafts across refreshes in their original conversation.
Render a model-provided “other” option as a custom input rather than a selectable
answer; focusing it does not submit or select an empty value. Pending questions
show the same sidebar badge and waiting state as other confirmation requests.
Show the assistant's introduction before the waiting state, and keep it in the
conversation after the group is answered or closed. Demo mode includes one
single-question task and one multi-question task, both completed locally.

## Agent process

聊天、工作台、自动化等功能显示 Agent 执行过程时，在应用的 `LocaleProvider` 内使用同一个 [AgentProcess](../src/app/components/agent-process.tsx)。聊天的 `ExecutionProcess` 负责将消息、审批和演示数据转换为组件输入。新功能可以直接传阶段数据，无需构造聊天消息。

```tsx
import { AgentProcess } from "@/app/components/agent-process";

<AgentProcess
  key={runId}
  running={running}
  durationMs={durationMs}
  stages={[{
    summary: "核对产品资料。",
    actions: [
      { icon: "search", label: "搜索产品文档" },
      { icon: "read", label: "读取定价说明" },
    ],
    pendingFrom: running ? 1 : undefined,
  }]}
/>
```

- 工具图标统一登记在 [tool-icons.json](../server/tool-icons.json)。通过 `toolIcon(name, fallback)` 解析真实调用，计划意图仅作占位。行情、天气、联网检索用搜索图标，网页正文用读取图标。分组标题对应具体操作时沿用该操作的图标，失败时优先显示失败图标。新增工具同步补充映射和回归用例。
- 每次任务使用新的 key，同一任务持续追加阶段和动作。只传已发生的动作。最后一阶段从 `pendingFrom` 开始的动作正在执行，索引从 0 开始。省略时表示已有动作都已结束。失败动作使用 `fail` 或 `react-fail` 图标并写明原因。 用户主动取消意图确认、连接器或授权时，统一用 `react-cancel`（[Figma 终止线 16px](https://www.figma.com/design/lozdW8OTkgL8sM546gweEm/AI-Chat-Component?node-id=9140-34485)）；这是取消记录，不要复用失败图标或替换关闭按钮。原图已带38%透明度，不重复叠加。
- 执行时先显示阶段说明，再逐条展示动作。完成后整段收起，点击用时回看。没有计时数据时公共组件显示「执行过程」。停止时传 `stopped`，保留已经发生的记录。历史回放传 `instant`。正文需要等动画结束时用 `onClosed` 控制显示。
- 单个动作直接展示。多个动作默认收成一组，每组可独立展开。展开的操作行与工具组左对齐，无缩进、无竖线。展开时向上箭头常显，收起时仅悬停或键盘聚焦显示箭头。保留按钮的键盘操作和 `aria-expanded`。
- 已停止且没有引导内容、说明或动作时，仅显示「已停止生成」文本，不显示箭头，不提供空的展开按钮。
- 组件内部使用 14px 字号、22px 行高、16px 图标、8px 图文间距、12px 纵向间距。用时与箭头间距为 4px。紧随过程的回答使用 `PROCESS_ANSWER_SPACING`，不要叠加父级间距。
- 调整这些规则时改公共组件，并回归聊天、工作台多组折叠、等待确认和停止生成场景。

## Browser regression shards

浏览器回归按耗时装箱成分片：`scripts/browser-shards.mjs` 把 `tests/browser/*.test.mjs`
装进若干分片，每个分片的**测试本身耗时**不超过 95 秒（安装与构建的固定开销不计入这个预算），
`scripts/browser-shards.test.mjs` 的端到端断言在最重分片超过预算时直接失败。

- 文件权重是实测的测试耗时，不是墙钟时间：用 JUnit 报告加上浏览器夹具写出的
  `.timing.json` sidecar（`BROWSER_TIMINGS_DIR`）测一次，before/after 的准备与清理会被扣除，
  结果登记到 `tests/browser/timings.json`。不要凭感觉估权重，也不要放宽 95 秒预算。
- 新增浏览器测试文件会把总和推高：先考虑把共用同一个页面的断言合并进一条用例，
  或让测试本身真的变快，再考虑别的办法。
- 浏览器夹具在页面脚本运行前注入的登录预置必须对沙箱安全：预览用的 iframe 是没有
  `allow-same-origin` 的 sandbox 文档，在那里读 `localStorage` 会抛 SecurityError。
