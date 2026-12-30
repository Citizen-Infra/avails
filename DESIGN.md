---
name: Avails
description: Open Index adapted to a communal time-finding tool; the grid is the working surface.
colors:
  page: "#F4F44D"
  surface: "#FFFFFF"
  task-ground: "#FFFDD4"
  action: "#2545EF"
  action-hover: "#1832CA"
  ink: "#14233A"
  secondary-ink: "#253749"
  muted-ink: "#3C4B5E"
  border: "#C8CE91"
  control-border: "#53667B"
  selected: "#E2E8FF"
  text-selection: "#FF744E"
  success: "#1E5B3F"
  success-surface: "#E2F1E9"
  success-border: "#3F7C5D"
  warning: "#714300"
  warning-surface: "#FFF1CF"
  warning-border: "#9C6800"
  danger: "#9A2831"
  danger-surface: "#FBE7E7"
  danger-border: "#BC4350"
  data-empty: "#FFFFFF"
  data-low: "#E2E8FF"
  data-mid: "#B3BEF9"
  data-high: "#2545EF"
typography:
  display:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(2.25rem, 1.5rem + 3vw, 4rem)"
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "clamp(1.875rem, 1.25rem + 2vw, 3rem)"
    lineHeight: 1.12
    letterSpacing: "-0.03em"
  title:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
  body:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 400
    lineHeight: 1.5
  body-phone:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 500
  grid-label:
    fontFamily: "Public Sans, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.3
rounded:
  sm: "0.15rem"
  md: "0.2rem"
  lg: "0.25rem"
  xl: "0.35rem"
  pill: "3.40282e38px"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  compact: "0.75rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2rem"
  section: "3rem"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    typography: "{typography.control}"
    padding: "0.625rem 0.625rem"
  button-primary-hover:
    backgroundColor: "{colors.action-hover}"
  button-outline:
    backgroundColor: "{colors.task-ground}"
    textColor: "{colors.secondary-ink}"
    rounded: "{rounded.lg}"
    typography: "{typography.control}"
    padding: "0.625rem 0.625rem"
  button-ghost:
    textColor: "{colors.secondary-ink}"
    rounded: "{rounded.lg}"
    typography: "{typography.control}"
    padding: "0.5rem"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "0.25rem 0.625rem"
  navigation:
    backgroundColor: "{colors.page}"
    textColor: "{colors.secondary-ink}"
  status-tag:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.action}"
    rounded: "{rounded.pill}"
    padding: "0.375rem 0.75rem"
  poll-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "1rem 1.25rem"
  scheduled-result:
    backgroundColor: "{colors.success-surface}"
    textColor: "{colors.success}"
    rounded: "{rounded.sm}"
    padding: "1.5rem"
  avail-cell:
    backgroundColor: "{colors.data-empty}"
    height: "1.5rem"
  scheduled-stamp:
    backgroundColor: "{colors.action}"
    textColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "2px 4px"
---

# Design System: Avails

## Overview

**Creative North Star: "Open Index"**

Avails uses the selected Citizen Infrastructure Open Index family: a yellow public-facing field, blue actions, Public Sans and calm, ruled task surfaces. It remains a plain, communal time-finding tool, not a marketing performance or an event-management dashboard. The anonymous responder on a phone sets the density requirement; the timetable gets the reading space.

The canonical foundation is [`Citizen-Infra/design-system`](https://github.com/Citizen-Infra/design-system/tree/6df5682711d11d1dde20453d0e06a78aca48b34f), revision `6df5682711d11d1dde20453d0e06a78aca48b34f` (`0.2.0-draft.1`), installed through immutable HTTPS Git. This supersedes Village Notice Board, Geist and the single-teal app palette. Product truth and plain language remain in [PRODUCT.md](PRODUCT.md). This record describes the implemented light-only frontend, not unused package themes or every package display minimum. Server email styling is outside this frontend system.

Source authority: [role adapter](client/src/styles/globals.css), [app geometry/type](client/src/styles/open-index.css), [grid states](client/src/styles/avail-grid.css) and [grid presentation helpers](client/src/lib/gridPresentation.js). Frontmatter records their resolved canonical values; implementation must keep consuming package roles rather than copying a second palette.

**Key Characteristics:**
- Yellow masthead and landing-route field; pale task ground; blue actions and footer.
- Public Sans, whole-word headings and task-specific phone density.
- Discrete white dated slots beneath continuous translucent blue layers; glyph-free personal availability and neutral conflict marks. Recurring weekly grids retain their existing rules.
- Existing shadcn/Radix control owners and native mouse, touch and keyboard interactions.
- Availability counts and names recoverable through interaction and accessible labels, not resting in-cell numbers.

## Colors

Bright yellow/blue identity surrounds a quieter working surface. White is an intentional canonical surface; the old pure-white and cool-neutral prohibitions no longer apply.

### Primary
- **Index Yellow** (`page`): masthead and the `/` route's field, including signed-in creation, and inverse footer focus. Dated poll selections do not use yellow.
- **Action Blue** (`action`, `action-hover`): primary actions, links, footer, save surfaces, dense scheduled stamps and the grid's overlap axis. White provides inverse text; stamps retain their check and full time range.

### Secondary
- **Selection Pale Blue** (`selected`): open status tags and pending/finalized grid selection; component text uses its assigned action role.
- **Text-selection Coral** (`text-selection`): native text selection only. This is not a warm panel theme.

### Tertiary
- **Overlap scale:** dated polls use fixed blue layers with opacity `min(0.88, 1 − 0.78^count)`. A lone vote is 22% blue, independent of the poll's maximum or visible date page. The cap leaves the white slot structure visible beneath the paint. No peak normalization or opaque single-vote fill remains. Existing `data-empty/low/mid/high` aliases remain for the legacy weekly grid/coaching roles; dynamic dated opacity consumes canonical action blue directly, not a copied palette.
- **Success**, **Warning** and **Danger**: retain separate text/surface/border families for confirmed results, cleanup warnings, errors and deletion outside the grid. Calendar conflicts instead use sparse opaque ink/white hatching and an opaque white/ink title tag, not a danger wash.

### Neutral
- **Task Ground** (`task-ground`) and **Surface White** (`surface`): main poll ground and controls/cards/popovers respectively.
- **Ink**, **Secondary Ink** and **Muted Ink**: readable hierarchy; ink also supplies focus outlines.
- **Rule** (`border`) and **Control Rule** (`control-border`): light dividers versus input, outer-grid and hour-boundary definition.

**The Signal Separation Rule.** In dated polls, separate white slot structure from continuous blue availability paint. Group votes and the current personal draft contribute layers; an edit replaces the saved personal vote, without double counting. Neutral conflict strokes sit above the paint. Personal selected-state labels retain non-colour ownership recovery, with no glyphs or yellow edges; organizer block-selection checks and finalized check/time stamps remain. Keep keyboard focus explicit and never rely on blue alone to identify scheduled time.

## Typography

**Display / Body / Control Font:** Public Sans, with `ui-sans-serif, system-ui, sans-serif` fallback. Normal and italic variable files cover weights 400–700; fonts are bundled locally through the package font stylesheet imported by [main.jsx](client/src/main.jsx).

**Character:** Direct, public-facing sans typography with a substantial title and compact working labels. Weight and spacing carry hierarchy; no second display family is introduced.

### Hierarchy
- **Display:** the larger landing-route H1 applies to both signed-out introduction (700) and signed-in “New poll” (600), with an 18ch maximum measure.
- **Headline:** ordinary page/poll H1, usually 700; the page clamp is approximately 30–48px at the default root. Display is approximately 36–64px. These are responsive rem-based roles, not fixed pixel root sizing.
- **Title:** the common section role is 600 at 1.25rem; result text has its existing 1.25–1.5rem responsive assignment.
- **Body:** fallback body is 1.125rem on desktop, 1rem below 50rem, line-height 1.5. Explicit utility copy/control assignments often remain 1–1.25rem; not every desktop paragraph is 18px.
- **Control / Grid label:** ordinary controls use 1rem; grid labels and metadata use 0.875rem. Compact dated stamps use 0.75rem so a check and the complete range fit one 24px row on narrow dates. Grid dates use 1rem. Time-axis labels follow the browser clock convention, with 0.75rem type when a day period is shown. They use line-height 1; stamp ranges use 1.2. Dates and times use tabular numerals.

**The Working Type Rule.** Proportionate phone density and whole-word headings take precedence over the shared package's display-sized floors. Keep the root resizable; never force a fixed root font or hyphenate ordinary heading words to fit.

## Layout

Retain the standard product layout: a compact masthead, title/actions/timezone, then the grid. Poll content uses a centered 64rem maximum; landing and creation use 56rem, with 1–1.5rem responsive horizontal gutters. At the existing 64rem large breakpoint the poll can use a 13rem response/save sidebar that leaves space for seven dates; below it the save strip is fixed to the bottom. Poll main content reserves 8rem bottom space when that strip exists.

The spacing rhythm is quarter-rem based. Working groups usually use 0.5–1.5rem gaps, cards 1–2rem padding and major groups 3rem separation. The masthead has intrinsic height with a 4rem minimum and wrapping controls, not a fixed clipping box.

Dated poll rows are 2.75rem (44px at the default root) below 50rem or with a coarse primary pointer. Wider fine-pointer layouts use dense 1.5rem rows (24px), keeping a 12-hour half-hour field at 576px. Keep logical cells contiguous, with zero CSS column gap. An inset of 1px vertically and 2px horizontally creates discrete white tiles over a 10% action-blue/white bed; the paint covers each full cell, including those visual gutters. Hit targets remain the full row height. Scope the geometry to `.avails-dated-grid`; recurring weekly rows remain 2.75rem. Reserve a 4rem time axis and budget 6rem per date/day: capacity is `clamp(1, floor((width − 4 × rootSize) / (6 × rootSize)), 7)`. Both dated grids balance pages within that capacity; weekly pages use the same width budget. Keep selected slot keys across page/width changes instead of squeezing seven columns into a phone. Weekly phone grids scroll with the outer page and keep visible/sticky day headers; the first time label is not negatively shifted into the header.

## Elevation & Depth

Flat at rest: fields, poll cards, result panels and scheduled stamps use solid tones, not a hero gradient or shimmer. Personal dated-grid selections use blue fill without checks or inset edges; organizer blocks retain checks. Focus rings communicate keyboard position, not elevation. Existing Radix dialogs/menus retain their overlay behavior and utility shadows; the package's overlay-shadow token is not a new universal card style.

The legacy weekly empty-cell hint remains bounded and respects reduced motion. Dated tiles do not pulse: their structure and 8% additional blue hover feedback supply the affordance. Do not add ambient grid animation.

## Shapes

Small, practical corners: the adapter's base control radius is 0.25rem; its small/medium/extra-large derivatives are recorded in frontmatter. Result sections use the small derivative, ordinary controls and poll cards the base, and status pills the full radius. Dated white tiles use 0.125rem corners, while blue paint remains square and continuous across neighboring cells. Neither layer intercepts input. Weekly grid rules retain their non-intercepting one-pixel overlays. Do not substitute unused larger package radii.

## Components

### Buttons
Existing shadcn buttons, not a replacement control framework. Primary actions use action blue on white with contextual action-hover; outline and ghost actions recede into the ground. Standard data-slot buttons have a 2.75rem minimum height, intrinsic height and wrapping text, with 0.625rem vertical padding. Icon actions have the same minimum width. Calendar day buttons deliberately retain their seven-column matrix with a 2rem minimum height: this is a dense two-dimensional exception, not an exact rendered height or a general action target.

Focus uses the canonical ink outline (3px, offset 3px), with existing shadcn rings where assigned. Enabled native actions retain the existing one-pixel active nudge. Destructive/error styling remains semantic; existing dialog/control owners remain authoritative.

### Inputs / Fields
White surfaces, control-border strokes and base-radius corners. Inputs retain 0.625rem horizontal / 0.25rem vertical padding and a 2.75rem minimum height. Placeholders use muted ink; focus uses ink/ring and invalid state uses danger. Dialog content scrolls within `100dvh − 2rem` rather than growing beyond the phone.

### Cards / Containers
Poll-list cards are white, ruled, unshadowed and base-radius, with 1rem vertical / 1.25rem horizontal padding; their border turns action blue on hover. Confirmed result panels use success text/surface/border, small corners and 1.5rem padding, increasing to 2rem at the small breakpoint. An explicit scheduled label and full result statement remain outside the dense stamp.

### Chips / Tags
Open status is a pale-blue pill with action text. Scheduled poll-list status uses the existing neutral treatment. Community tags are small-cornered, outlined metadata. Calendar tags stay compact with ink text and border on opaque white; full titles are recovered through the grid's accessible name, wrapping tooltip and native disclosure, not by shrinking the tag.

### Navigation
Yellow top bar, existing sixteen-cell blue/white logo and Avails wordmark; sparse familiar navigation, no new app-shell sidebar. The footer is blue with white copy and yellow inverse focus. The standalone SVG favicon reuses the same mark geometry and resolves the two roles from the pin; it is not new artwork.

### Availability grid
In dated polls, `::after` draws an inset white tile and `::before` paints the full cell with translucent blue. A new personal draft adds one layer. Editing a saved response subtracts its old membership and adds the current draft/drag preview; removing a personal vote leaves other people's layers intact. Read-only and focused-person views show saved responses only. Saved availability counts/names remain unchanged in accessible names/tooltips, and personal selected/read-only ownership labels remain available. There are no personal checkmarks or replacement glyphs. Busy cells retain opaque neutral strokes above the blue layer, including during drag previews, and full-title recovery. An organizer block adds one selection layer and retains its check, not a finalized stamp. Hover adds 8% blue without an outline. Only tapped read-only state and keyboard focus use inset outlines. Preserve selection controllers and date/timezone keys; both poll views use viewer-timezone responses. Do not replace removed personal glyphs with another per-cell badge without explicit approval. This is the selected B prototype treatment, scoped to dated polls rather than weekly patterns.

Preserve drag painting, touch painting, roving focus and arrow/Space/Enter interactions. Scheduling keeps the same date page and participant filter, focuses the one-day selection instructions and hides response controls until exit. Organizer touch movement uses hit-testing within its own grid while retaining the single-date constraint. Weekly availability supports rectangular painting across visible days with edge scrolling in the desktop frame. Mouse hover previews a participant. A tap, click or keyboard activation pins or clears their availability. Counts/names remain available through existing tap/focus/hover and ARIA presentation; noninteractive tooltips must not intercept painting in nearby dense rows. Do not invent resting in-cell counts. Both dated grids show up to two calendar titles side by side when the set of conflicts changes, with a count for additional events. Cell labels include every title, even without availability counts. A native details/summary readout below the grid lists each visible event once with its full title and time range. Tags and tooltips never intercept painting.

**Passive overlay hit-testing rule.** For portalled grid tooltips, disable pointer events on both the visible content and its positioning wrapper, scoped by `.avails-grid-tooltip`; disabling only the content leaves an invisible hit area. Verify the actual `elementFromPoint` target beneath an open, wrapped tooltip and repeat add/remove gestures without dismissing it first. Do not apply this policy to interactive popovers or unrelated tooltips.

**Roving-focus verification rule.** Keyboard navigation applies DOM focus on the next animation frame. Wait for the expected row/column to be the active, focus-visible, `tabIndex=0` cell before reading its outline; do not resolve an arbitrary `:focus-visible` cell and inspect it after focus may have moved away. Reset repeated scenarios through supported keyboard/pointer input or a fresh mount, not DOM `.focus()` alone: programmatic DOM focus does not update the grid's internal navigation coordinates. A failed test setup or unsynchronized sample alone is not evidence of a missing product focus ring.

### Scheduled stamp
Solid blue with a white check and complete unbroken 24-hour time range at 0.75rem in dated polls, with no additional outline. It spans `rowCount × slotHeight − 2px`, using the same row variable as the grid. “Scheduled” is screen-reader-only inside this compact stamp; the result panel and cell accessible labels state it explicitly. Do not claim a visible word that is not painted.

## Do's and Don'ts

### Do:
- **Do** consume pinned canonical roles and separate grid meanings with intensity, edges, hatching and explicit stamps rather than unrelated hues.
- **Do** prioritize anonymous phone responders, proportional text, whole-word headings and user font resizing.
- **Do** preserve keyboard/touch behavior and non-color recovery of counts, names, conflicts and scheduled time.
- **Do** keep personal availability compact, borderless and glyph-free, with blue fills, accessible selected-state labels and explicit keyboard focus; reserve meeting checks for organizer blocks/finalized stamps.
- **Do** retain the existing logo geometry and separate AGPL app, MIT shared-code and OFL font notices.

### Don't:
- **Don't** restore Geist/teal authority, fork a competing palette or treat unused package dark/warm/fresh themes as implemented product features.
- **Don't** squeeze seven dates into every viewport, fix the root font size or force shared display floors onto phone controls.
- **Don't** rely on color alone, hide full conflict titles behind clipped tags or insert counts into every resting cell.
- **Don't** add promotional eyebrows, gradient text, accent stripes, crypto styling, advertising or invented testimonials/user numbers.
- **Don't** treat a local visual review as WCAG certification, live integration verification or publication approval.
