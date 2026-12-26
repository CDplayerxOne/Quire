# Quire design system

This is the source of truth for how Quire looks and behaves. The product decisions behind it are in [SPEC.md](SPEC.md), and the visual reference screens are in [mockups/](mockups/README.md). If code and this document disagree, fix one of them in the same PR; don't let them drift.

## Principles

1. **Reading comes first.** A doc should read like a well-formatted Claude response: one calm column, no chrome competing with the text. Docs open in read mode.
2. **Black and white do the work.** The interface is black, white and neutral greys. Colour is rare, so when it appears it means something.
3. **The accent means "you are here".** Indigo marks the reader's position and selection, and nothing else (see [Accent](#accent)).
4. **The trust layer stays hidden until asked for.** Citations, source tracing, staleness and threads appear on hover or in **Lens**, never permanently on the page.
5. **One bold element per screen.** On most screens that's the content. The doc dial is the product's signature interaction; everything around it stays quiet.

## Themes

Dark is the default. Light ships alongside it. A warm "paper" theme (off-white page, serif reading type) may be added later as an optional theme; it is not designed yet.

Implement themes as CSS custom properties on `:root` / `[data-theme]` and map them into Tailwind v4 with `@theme`. Components read tokens and never hard-code hex values.

### Dark tokens (default)

| Token | Value | Use |
|---|---|---|
| `--q-ground` | `#000000` | Page and rail background |
| `--q-surface-1` | `#0A0A0A` | Side panels (Compose, source details in Stacks), large inputs |
| `--q-surface-2` | `#0D0D0D` | Widgets, thread cards |
| `--q-surface-3` | `#141414` | Popovers, callouts, table headers |
| `--q-surface-4` | `#1F1F1F` | Chat bubbles, small chips |
| `--q-line-subtle` | `#1A1A1A` | Top-bar divider |
| `--q-line` | `#262626` | Card and widget borders |
| `--q-line-strong` | `#2E2E2E` | Button and input borders |
| `--q-text` | `#FFFFFF` | Headings, primary text, labels on dark |
| `--q-text-body` | `#D4D4D4` | Body copy in docs |
| `--q-text-secondary` | `#A3A3A3` | Secondary text |
| `--q-text-muted` | `#8A8A8A` | Meta lines, hints, inactive icons |
| `--q-accent` | `#6E7BFF` | "You are here" (see below) |
| `--q-accent-tint` | `#232A66` | Text selection, a thread's highlighted text |
| `--q-accent-surface` | `#11152E` | Selected chip, row or option |
| `--q-trace` | `#6B6B6B` | Lens's trace mark under text from Stacks (proposed) |

### Light tokens

Rows marked **proposed** were added with the first token implementation and are awaiting the owner's approval. Contrast is against `--q-ground` (#FFFFFF) unless noted.

| Token | Value | Status |
|---|---|---|
| `--q-ground` | `#FFFFFF` | |
| `--q-surface-1` | `#FAFAFA` | |
| `--q-surface-2` | `#F7F7F7` | proposed |
| `--q-surface-3` | `#F5F5F5` | |
| `--q-surface-4` | `#EDEDED` | proposed (muted text on it: 4.55:1) |
| `--q-line-subtle` | `#F0F0F0` | proposed |
| `--q-line` | `#E5E5E5` | |
| `--q-line-strong` | `#D4D4D4` | |
| `--q-text` | `#000000` | |
| `--q-text-body` | `#262626` | |
| `--q-text-secondary` | `#525252` | proposed (7.81:1; 6.67:1 on surface-4) |
| `--q-text-muted` | `#6B6B6B` | |
| `--q-accent` | `#4152F0` | |
| `--q-accent-tint` | `#DDE1FF` | proposed (text on it: 16.29:1, body 11.74:1) |
| `--q-accent-surface` | `#EEF0FF` | proposed (text on it: 18.54:1, accent 5.03:1) |
| `--q-trace` | `#8A8A8A` | proposed (3.45:1; a mark, not text, and always with the Sources line) |

The light theme has only been designed for the phone reading screen. Light status colours are chosen one at a time, as screens need them, and listed under [Status colours (light)](#status-colours-light). Until a status has a light row there, don't use it in the light theme: the dark colour would apply and fail contrast on white.

### Status colours (dark)

Status colours appear **only** in Lens, in diffs and in source statuses in Stacks. Never use them for decoration.

| Meaning | Text | Surface | Line |
|---|---|---|---|
| Possibly stale | `#F2B35B` | `#1C1508` | `#5A4520` |
| Inserted (diff) | `#7EE2A8` | `#0F2A1C` | `#1F4D33` |
| Deleted (diff) | `#FF8A8A` | `#2E1414` | `#B85A5A` (strike-through) |
| Destructive action | `#FF8A8A` | none | `#3A1F1F` |

### Status colours (light)

Only the statuses listed here have a light colour. Contrast is against `--q-ground` (#FFFFFF) and `--q-surface-3` (#F5F5F5, a button's hover).

| Meaning | Text | Surface | Line | Status |
|---|---|---|---|---|
| Destructive action | `#B42318` | none | `#F2CFCF` | proposed (6.57:1; 6.03:1 on surface-3) |
| Inserted (diff) | `#0A6B3B` | `#E8F6EE` | `#9BD3B0` | proposed (6.61:1; 5.93:1 on its surface; 6.06:1 on surface-3) |
| Deleted (diff) | `#B42318` | `#FDECEC` | `#D97B73` (strike-through) | proposed (6.57:1; 5.76:1 on its surface; 6.03:1 on surface-3) |
| Possibly stale | `#8A5200` | `#FDF3E1` | `#E0B66A` | proposed (6.39:1; 5.80:1 on its surface; 5.86:1 on surface-3; muted text on its surface 4.84:1; ground text on it as a fill 6.39:1) |

## Accent

Indigo (`--q-accent`) is used **only** for:

- the ribbon in the logo
- the dial's selection tick and the ring around the Docs icon when the dial is open
- the current-section marker and reading-progress bar
- text selection and the text a thread is about (`--q-accent-tint`)
- selected chips, rows and options (`--q-accent-surface` with an accent border)
- the hovered or focused citation, and focus rings
- progress on whatever is happening right now (for example, the section being written during a streamed build)

Main buttons are **not** indigo. The primary button is white on black (black on white in light), and the secondary button is an outline.

## Typography

- **Instrument Sans** (Google Fonts, variable `wdth` 75–100 and `wght` 400–700) for everything: interface and reading text.
- **JetBrains Mono** for code, addresses and other literal values in content. Don't use it for decorative labels.
- Headings use a condensed width (`font-stretch: 85–88%`) and slightly tight tracking. This is the main typographic signature.

| Role | Size / line height | Weight | Width | Tracking |
|---|---|---|---|---|
| Doc title | 48 / 1.05 | 600 | 85% | -0.02em |
| Section heading (h2) | 26 / 1.2 | 600 | 88% | -0.01em |
| Body (reading) | 17.5 / 1.7 | 400 | 100% | 0 |
| UI label / button | 13–14 | 400–600 | 100% | 0 |
| Meta / hints | 12–13 | 400 | 100% | 0 |
| Phone: title / h2 / body | 34 / 22 / 16.5 | 600 / 600 / 400 | 85% / 88% / 100% | |

The reading column is at most **680px** wide (about 70 characters per line). Widgets may extend 40px past each side of the column.

Use sentence case everywhere. No all-caps labels, and no eyebrow labels above headings.

## Shape and spacing

- Spacing is on a 4px grid. Common steps: 4, 8, 12, 16, 24, 32, 40, 64.
- Radius encodes size: 8px for buttons and inputs, 10px for chips and small cards, 12px for callouts and diff blocks, 14px for widgets and thread cards, 16px for large tiles. Round (pill) for rail buttons and filter chips.
- Avoid shadows. The only exceptions are floating layers (popovers, thread cards), which use `0 16px 40px rgba(0,0,0,0.6–0.7)`.
- Icons: `lucide-react` (already a dependency), 20px, stroke 1.6. Use 14–16px inside buttons. Icon-only buttons need an `aria-label`.

## Layout

```
┌────┬──────────────────────────────────────────────────────────────┐
│logo│ CS 341 ▾  [+ New doc]   Current doc title      Lens Edit ▣   │ ← top bar, always visible
│    ├──────────────────────────────────────────────────────────────┤
│    │ ─ Why…          ┌──────── reading column ≤680px ─────┐       │
│ ◉  │ ━ Splitting…    │ Title                              │       │ ← section markers (left)
│ ▢  │ ─ The TLB       │ Body…                              │ [Ask] │ ← threads (right, Lens/Ask)
│    │                 └────────────────────────────────────┘       │
│ CD │                                                              │ [Compose panel 400px, optional]
└────┴──────────────────────────────────────────────────────────────┘
 rail: 64px, Docs/Stacks centered vertically
```

- **There is no doc sidebar.** You switch docs with the dial.
- Compose opens as a 400px right-hand panel. Section markers hide while it's open.
- Threads take a 320px right-hand column when Lens is on or a thread is open.

## Components

### Rail
64px wide, `--q-ground`, 1px right border in `--q-line-subtle`. The logo sits at the top (30px). **Docs** and **Stacks** are 44px round buttons, centered vertically as a group. The account avatar is at the bottom; it opens a small disclosure above it (`--q-surface-3`, 1px `--q-line` border, radius 12) with **Settings** and **Sign out**, each 44px tall. Escape closes it and returns focus to the avatar; a click outside also closes it. Settings and Sign out ask before leaving unsaved changes, like the rail's links. Active button: `--q-surface-4` background with a `--q-text` icon. Inactive: `--q-text-muted` icon. Icons (lucide, 20px, stroke 1.6): Docs is `FileText` and Stacks is `Archive`.

### Top bar
Always visible. Left to right: workspace switcher (name + chevron), **New doc** (outline button), the current location in muted text, then the actions for the current context (read mode: Lens, Edit toggle, Publish, Compose).

### Doc dial (signature interaction)
- Opens when you **hover** or **click** the Docs icon. On touch devices it opens on **tap** and turns with a **swipe**.
- It's a semicircle centered on the Docs icon. Doc titles sit along the arc, rotated to follow it. The selected title is at 0°: 22px, weight 600, white. The others shrink and fade with distance (16 / 14.5 / 13.5 / 13px, opacity 0.7 / 0.45 / 0.28 / 0.16), with up to 4 visible on each side.
- Mockup geometry: label radius 190px, 15° between titles, tick ring of radius 160px with ticks every 7.5°, a longer accent tick at 0°, and an accent ring (r = 30) around the Docs icon.
- **Scrolling turns the dial** (throttle wheel input to about one step per 140ms; trackpads fire many events). **Clicking a title opens it.** Turning alone never opens a doc.
- **Type to filter:** a filter box above the dial narrows it to matching titles. If nothing matches, say so plainly.
- Closes when the pointer leaves the dial or you press **Esc**. Arrow keys turn it and **Enter** opens the selected doc.
- The page behind dims (`rgba(0,0,0,0.82)`), but the top bar stays clear.
- **Implementation note:** use a smaller radius than the mockup, or make the inside of the semicircle scrollable, so the dial fits on small screens. Verify it with 30+ docs.

### Section markers
A vertical list at the left of the reading area, one row per h2. Each row has a 2px bar (12px wide, `#3A3A3A`) and a 12px muted label. The current section gets a 24px accent bar and a white label. Clicking a row scrolls to that section.

### Buttons
- **Primary:** white background, black text, weight 600, 32px tall (44px for main calls to action), radius 8.
- **Secondary:** transparent, 1px `--q-line-strong` border, `--q-text-body` text.
- **Toggle on** (e.g. Lens on): white background, black text, with `aria-pressed="true"`.
- **Destructive:** secondary style with destructive text and border.

### Text fields
- **Default:** 44px tall, radius 8, `--q-surface-1` background, 1px `--q-line-strong` border, `--q-text` input text (16px on phones so iOS doesn't zoom, 14px from 640px up) and `--q-text-muted` placeholder. The label sits above: 14px, weight 500, `--q-text`. An optional hint sits below: 12px, `--q-text-muted`.
- **Error:** no status colour; errors stay black and white. The border turns `--q-text` and gains a 1px inset ring in `--q-text`, so it reads as 2px without shifting the layout. The message sits straight under the input (above any hint): 13px `--q-text`, led by a 14px lucide `CircleAlert` icon that is `aria-hidden`. The input gets `aria-invalid="true"` and `aria-describedby` pointing at the message (then the hint). The message is not a live region: after a failed submit, focus moves to the field to fix, which reads the message as its description, and a live region as well would read it twice. Focus moves even when the field already has it (Enter submitted from there), so the message is never silent. When one message covers several fields (a wrong username or password), every field it covers is marked invalid, the message sits under the last of them, and focus goes to that last field.
- **Focus:** the usual accent focus ring (see Accessibility) shows on top of the error style.
- A message that isn't about what was typed (a rate limit, a lost connection) is not a field error: no icon and no invalid fields. It sits under the form's button in `--q-text-body`, has `role="alert"`, and focus goes back to the button.
- Same rules in both themes; the tokens do the switching.

### Edit mode (proposed)
Read mode is the default; the top bar's **Edit** is a toggle (`aria-pressed`): secondary when off, primary (toggle on) when on. It's hidden below 640px, because phones are read-only (SPEC §4). While editing, the top bar shows a muted status ("Unsaved changes", "Saving…", "Saved"), then **Save** (secondary, disabled until something changed), then Edit. Ctrl/Cmd+S saves, and turning Edit off with changes saves first. The title is edited in place in the title's own type. Each text block's markdown source sits in a textarea: `--q-surface-1` background, 1px `--q-line-strong` border, radius 8, 16px `--q-text`, growing with its content. Images and widgets stay as they read. A failed save sits above the doc in a `--q-surface-3` callout (radius 12) and keeps every edit. Leaving by the rail, the workspace switcher or **New doc** with unsaved changes asks first with the browser's confirm ("You have unsaved changes. Leave this doc without saving them?"); cancelling keeps every edit. Closing or reloading the tab gets the browser's own warning. After confirming **New doc**, the current editor waits for creation before accepting any more changes. If creation fails, the same draft becomes editable again.

### Citations
Superscript number, 11px, muted grey: a button named "Source {n}: {title}". On hover or focus, and while open, it gets an accent background with ground-coloured text (black in dark). It's a disclosure, not a tooltip, because its popover holds a link: hover, focus, Enter or Space open it (Enter never closes it), and it closes on Escape or once both the pointer and focus have left. Escape works also when only the pointer opened it, and closes only the popover; if focus was inside, it goes back to the number. The popover (`--q-surface-3`, radius 12, the floating-layer shadow) shows the source title (13px, 600), the excerpt as plain text (at most 6 lines), and an **Open in Stacks** link (44px tall) to the source page with the cited chunks marked (`/stacks/<id>?chunks=<id1>,<id2>`). It's at most 320px wide, and always fully in view: it stays 16px inside the window and 8px inside any box that scrolls or clips it (like the Ask card), narrowing to the room there is and shifting left as far as it must. On touch screens the number's hit area is padded out to about 44px.

### Lens marks (proposed)
Lens opens from the top bar's **Lens** toggle, the first of the read-mode actions (before Ask and Edit): secondary when off, toggle on when on, with `aria-pressed`. It's offered in read mode at every width, phones included, because it needs no side column, and it's hidden while editing. It only adds marks to the doc, so Ask and Compose work as usual while it's on. Sources load only while Lens is on.

- **Traced text:** a text block that records which Stacks chunks it came from gets the trace mark on all its text: a dotted underline in `--q-trace`, 1.5px thick, offset 5px. Sources are recorded per block for now, so the whole block is marked.
- **Sources line:** below a traced block, in muted 12px text, "Sources" and then a citation superscript per source, numbered from 1 in the block (see Citations). Each opens the source's current chunks for that block on the source page. A chunk still counts when its source has a chunk with the same text (the same content hash), even under a new id.
- **Possibly stale block:** when a source no longer has the text of one of the block's chunks, or was removed from Stacks, the block sits on the stale surface (radius 12) with one line in stale text above it, led by a 10px stale dot: "A source this came from has changed since it was written." with a **See what changed** link (44px tall, 1px stale-line border) to the changed passage, or "A source this came from was removed from Stacks." with no link. Chunks that are still there stay cited. From 1024px up, **Propose update** (stale fill with ground text, semibold, radius 8, 44px, after See what changed; ground on stale is 11.37:1 dark and 6.39:1 light) opens Compose with the block's changed sources picked and a prompt to update it that quotes the block's first 80 characters, which you can edit before sending. For a removed source nothing is picked and the prompt asks to update the block from what's still in Stacks, or remove it. If Compose is open, it replaces the prompt and picks and keeps the session. It's disabled while Ask is open or Compose is working. Accepting an update that cites the changed sources replaces the block's outdated chunks from them, which clears the mark. A removed source's chunks stay on the block, so an accepted edit doesn't clear that mark; removing the block does.
- **States:** a `role="status"` line under the title says "Checking sources…" while sources load and "Nothing in this doc is traced to Stacks yet." when no block records sources. A block whose source couldn't be loaded says "Couldn't check this block's sources." in muted 12px text.
- **Later:** thread counts (an 18px white circle with a black number, in the left margin of the paragraph), orphaned threads (a dashed outline button in the thread column) and a keyboard shortcut.

### Thread card (Ask) (proposed)
Ask opens from the top bar's **Ask** toggle, after Lens and before Edit, or from a floating **Ask** button just above a selection in a text block: `--q-surface-3`, radius 10, the floating-layer shadow, named "Ask about the selected text". The toggle is secondary when closed and toggle on when open, with `aria-pressed` and `aria-controls` naming the thread. It's offered in read mode only and from 1024px up, where the 320px column fits beside the reading column (once open, the toggle stays if the window narrows, so the thread can still be closed). The toggle asks about the current selection when there is one, else about the whole doc, which is also the keyboard route. Ask, Compose and Edit are exclusive: while a thread is open, Compose and Edit are disabled, and Ask is disabled while Compose is open.

The thread is a 320px `<aside>` labelled "Ask", sticky beside the doc, holding one card: `--q-surface-2`, radius 14, padding 16, with the floating-layer shadow. From top to bottom:

- **Header:** a 16px `MessageCircleQuestion` icon, "Ask" (14px, 600) and an icon button "Close Ask".
- **About:** the selected text in the accent surface (radius 10), shown as text and cut at 280 characters with "…", or "About this doc".
- **Sources:** the Compose panel's source chips, with the hint "Ask reads the sources you pick and searches the rest of Stacks." Picks stay for every question in the thread.
- **Conversation:** each question in a right-aligned `--q-surface-4` bubble (radius 12), then the answer as plain text: while it streams, the text so far; once done, each passage followed by its citation superscripts (see Citations), numbered by first appearance across the whole thread. An answer with no citations adds "This answer cites no sources." in muted text. Model text is always shown as text.
- **Promote:** under each finished answer, **Promote** (secondary, 44px on touch), named "Promote answer {n}", reading "Promoting…" while it's sent. It's disabled while an answer is coming or another answer is being promoted. Promote proposes the answer as one new quote block after the quoted block, or at the top for a thread about the whole doc (SPEC §10, Promote), and closes the thread: Compose opens with that block as change 1 in the usual review cards (see Diffs), its card focused and a polite "Answer promoted. Accept or reject change 1 in the doc." The panel shows the question as the prompt and the server's note, and a follow-up prompt joins that session. Nothing changes in the doc until the change is accepted. An answer over 20,000 characters shows "This answer is too long to promote." in muted 13px text instead. A failed promote shows under that answer in the Errors style: the server's message (with **Reload doc** when the quoted text is gone), "Your session ended. Sign in again to promote this answer." after a sign-out, "Couldn't promote this answer. Check your connection and try again." when the request fails, and otherwise "Couldn't promote this answer. Try again." Closing or reopening the thread drops a promote still being sent.
- **Progress:** a `role="status"` line led by the same pulsing accent bar as Compose: "Reading the doc and your sources…", "Thinking…", "Writing…".
- **Errors:** a `role="alert"` callout (`--q-surface-3`, radius 12): the server's message when it sends one (the missing-key message adds **Open settings**; "The text you selected isn't in this doc any more…" adds **Reload doc**), "Your session ended. Sign in again to use Ask." after a sign-out, "Ask lost its connection before it finished. Try again." when the stream breaks off, and otherwise "Ask couldn't answer. Try again." A failed question stays in the field and its partial answer is removed.
- **Question:** a 3-row textarea labelled "Ask a question" ("Follow-up question" after the first answer; visually hidden labels), in the Compose prompt's style, taking up to 4,000 characters (the API's limit), placeholder "Ask about this text." / "Ask about this doc." / "Ask a follow-up question.", then **Ask** (primary), disabled while an answer runs or is being promoted, or the field is blank.

Below the card, in muted 12px text: "Temporary. Closing this thread discards it." Keyboard: opening the thread focuses the question. Ctrl/Cmd+Enter asks and Enter adds a line. Escape anywhere in the thread, or **Close Ask**, closes it and returns focus to the toggle; closing stops an answer that's still coming. **Keep** and promoting to a **New doc** come later, with stored threads, so the card shows neither (as with Compose's Pin session). A phone sheet comes later too.

### Compose panel (proposed)
Compose opens from the top bar's **Compose** toggle, after Edit: secondary when closed, toggle on when open, with `aria-pressed` and `aria-controls` naming the panel. It's offered in read mode only and from 1024px up, where a 400px panel fits beside the reading column (once open, the toggle stays if the window narrows, so Compose can still be closed); Edit is disabled while it's open, so an accepted change never makes unsaved edits stale. The panel is a 400px `<aside>` labelled "Compose" on `--q-surface-1` with a 1px `--q-line-subtle` left border. It stays in view while the doc scrolls, and its middle scrolls on its own. From top to bottom:

- **Header:** a 16px pencil icon, "Compose" (14px, 600) and an icon button "Close Compose".
- **Context chips:** "Open doc: {title}" and "Stacks: {n} sources" ("1 source", "no sources"), 12px on `--q-surface-4`, radius 10.
- **Sources:** a group of toggle chips, one per Stacks source in the workspace (title, then its kind in muted text), radius 10, with `aria-pressed`. Picked chips use the accent surface with an accent border and a check; others are outlined. Below them: "Compose reads the sources you pick and searches the rest of Stacks." At 20 picks the rest are disabled and the hint reads "Pick up to 20 sources." It says "Loading sources…" while loading, "Couldn't load your Stacks." with **Try again** on failure, and "Nothing in Stacks yet." with a link to Stacks when empty. Picks stay for every prompt in the session.
- **Conversation:** each prompt in a right-aligned `--q-surface-4` bubble (radius 12), Claude's note as plain text, then the proposed changes as a numbered list of rows (1px `--q-line-strong` border, radius 10): the summary in 13px 600, the kind ("Edit text", "New text block", "Remove block") muted below. A prompt that proposed nothing says "No changes proposed." Model text is always shown as text.
- **Progress:** a `role="status"` line while a prompt runs, led by a small accent bar that pulses (still with `prefers-reduced-motion`): "Reading the doc and your sources…", "Thinking…", "Writing changes…", then "Writing change {n}…".
- **Errors:** a `role="alert"` callout (`--q-surface-3`, radius 12) with the server's message when it sends one ("Add your Claude API key in settings to use AI." adds an **Open settings** link), "Your session ended. Sign in again to use Compose." after a sign-out, "Compose lost its connection before it finished. Try again." when the stream breaks off, and otherwise "Compose couldn't finish. Try again." A failed prompt stays in the field.
- **Prompt:** a 3-row textarea labelled "Message Compose" (visually hidden label), `--q-ground` with a 1px `--q-line-strong` border, radius 10, 16px on phones and 14px from 640px up, placeholder "Ask Compose to write or restructure this doc.". **Send** (primary) is disabled while a prompt runs or the field is blank. The hint below: "This session ends when you close it. Accepted changes save this prompt in version history."

Keyboard: opening the panel focuses the prompt. Ctrl/Cmd+Enter sends and Enter adds a line. Escape anywhere in the panel, or **Close Compose**, closes it and returns focus to the toggle. Closing while a prompt runs asks first with the browser's confirm ("Close Compose while it's working? It will still finish on your API key, but you won't see its changes here."). Closing ends the session in the interface. Mockup 03's **Pin session** comes later, with the backend support it needs.

### Diffs (Compose proposals)
Each pending change is a card (radius 12, padding 16px 20px) outlined 1.5px in the inserted-line colour, placed directly below the block it changes: edits and removals below their block, a new block below the block it follows, and a new first block above the first block. Several cards for one block go in change order, and the block itself reads as it is until a change is accepted. The card is a group named by its header (12px, 600, inserted text): "Change 1: edit text", "new text block" or "remove block". **Reject** (secondary) and **Accept** (primary) sit beside it, named "Reject change 1" / "Accept change 1". An edit shows the changed paragraph's markdown source (at most 280 characters each side, "…" where cut) with the removed text struck through in the deleted colours and the added text in the inserted colours; each is prefixed "Removed: " / "Added: " for screen readers. A new block shows as it will read on a faint inserted surface. A removal strikes the block's source, or says "Removes this image." / "Removes this widget." above the block shown dimmed. A change that no longer fits the doc says so ("This change no longer fits the doc.", or the server's message) and offers **Reject** only. A decided card leaves the doc. After a decision, focus moves to the next pending card, or to the Compose prompt when none is left (after a failure, to the card that failed), and a polite live region says "Change 1 accepted." (or "Accepted 3 changes."). While Compose has pending changes, the top bar shows "N proposed changes" (13px, 600) with **Reject all** and **Accept all** before Edit and Compose; Accept all accepts in change order, each on the revision the last one returned, and stops at the first failure; it skips changes the server already refused as no longer fitting, and is disabled when only those are left. A failure that isn't about one card (the doc changed, a lost connection, a sign-out) sits above the doc in a `--q-surface-3` callout, with **Reload doc** when the doc changed. The panel's summary rows jump to their card and say "Accepted", "Rejected" or "Doesn't fit" once decided. Closing Compose with pending changes asks first ("Close Compose? Changes you haven't accepted won't be shown again."). Diff colours are defined in both themes (see Status colours). Mockup 03 shows edits as rendered text replaced in place; that can come later.

### Widgets
A container of `--q-surface-2` with a 1px `--q-line` border, radius 14 and padding 24px 28px. Widgets get the theme tokens injected as CSS variables (see SPEC §5) and must look native in both themes.

### Stacks source (proposed)
One source on its own page (`/stacks/<id>`), in its workspace's frame with Stacks active and "Stacks" as the location. The content sits in the 680px reading column: a **Back to Stacks** link (44px tall) to that workspace's list, the title in the doc title's type, a muted meta line ("PDF · 12 chunks"), the index status, then the source's text. The text shows as plain text in the reading body type with its line breaks kept, never as markdown: citation offsets point into this exact text.

- **Status:** plain text in a `role="status"` line, no status colour: "Indexing…", "Indexed" or "Not indexed". "Not indexed" adds the reason in `--q-text-body` and **Index again** (secondary, 44px), which reads "Indexing…" while it's sent. While a source is indexing, the page checks again every 3 seconds, at most 40 times (about 2 minutes, failed checks included). When the server doesn't report a status, the line isn't shown.
- **Remove from Stacks** (secondary, 44px) sits at the end. It asks in place, below a 1px `--q-line` divider: "Remove “{title}” from Stacks? This can't be undone." with **Remove from Stacks** (destructive, "Removing…" while it's sent) and **Cancel** (secondary). The question and its buttons form a group named by the question, so it's read when focus moves to Cancel as it opens; focus returns to the trigger when it's cancelled. Once removed (or already gone), the page says "Removed from Stacks." and goes back to the workspace's Stacks list. A failure keeps the question open with the reason below it.
- **Cited passage:** a citation's link (`?chunks=`) marks the cited chunks, from the first to the last, in `--q-accent-surface` (it means "you are here"), with screen-reader text where it starts and ends. The page scrolls it to the centre (smoothly unless reduced motion is on) and focuses it, with the accent focus ring. If any cited chunk is gone, a `role="status"` line above the text says "This passage has changed since it was cited. Here's the source as it is now.", and if none is left nothing is marked. Without the parameter the page is unchanged.
- Mockup 04 shows source details as a side panel beside the table. That panel is the later form, once the table has row selection; until then this page stands in for it.

### Stacks table
A plain `<table>` with `--q-surface-1` background, a `--q-surface-3` header row, 1px row dividers, and the selected row in `--q-accent-surface`. Status column: plain text, except "may be stale", which uses the stale colour with a dot.

## Logo

A ring with a ribbon bookmark tilted 45°. The ribbon is the Q's tail and cuts a gap into the ring where it crosses. Files are in [design/](design/):

- `logo-on-dark.svg`: white ring, `#6E7BFF` ribbon
- `logo-on-light.svg`: black ring, `#4152F0` ribbon
- `logo-mono.svg`: one colour (`currentColor`), for favicons (16px) and single-colour uses

Geometry (48×48 viewBox): ring centre (21, 20), radius 13, stroke 4. Ribbon 8 × 20 with a 3.5-unit fork, starting 7 units from the centre at 45° and rotated −45°. The gap around the ribbon is 2.6 units, made with a mask. Use thicker strokes at small sizes: 4.5 at 24px, 5.5 at 16px.

Wordmark: lowercase **quire** in Instrument Sans 600, 85% width, −0.03em tracking. Show the lockup (mark + wordmark) only on sign-in and published pages; inside the app the mark is enough.

## Motion

Keep motion minimal and only in response to something the user did: the dial turning, panels opening, a diff being accepted. Don't animate on page load. Respect `prefers-reduced-motion`; with it on, the dial jumps instead of easing.

## Accessibility

- Text contrast is at least 4.5:1 (3:1 for 24px+). All the token pairs above pass on their intended backgrounds.
- Focus ring: 2px `--q-accent` outline with a 2px offset on every interactive element.
- Touch targets are at least 44px.
- Use real `<button>`, `<a href>` and `<label>`/`<input>` elements, never clickable divs.
- The dial must work fully from the keyboard and announce the selected doc (for example with a `listbox` and `aria-activedescendant`).
- Colours that must be told apart (inserted vs deleted, stale) also differ in lightness and come with text or a symbol, not hue alone.
