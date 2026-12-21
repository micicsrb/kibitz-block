# KibitzBlock Design System & UI Specification (v1.1.0)

## 1. Design Philosophy & Visual Identity

KibitzBlock is a calm, precision-engineered dark "Operate" utility built to disappear behind chess broadcasts until needed.

- **Brand Anchor (`assets/icons/icon.svg`):** Deep slate badge (`#0f172a`), steel border (`#334155`), crisp off-white knight (`#f8fafc`), and **Visor Blue** (`#3b82f6`) reserved exclusively for active state, primary actions, and keyboard focus.
- **Tonal Elevation Over Box-in-Box Nesting:** Separate hierarchy through 4 dark luminance steps and `1px` low-opacity hairlines rather than nested bordered cards inside bordered cards.
- **Single-Focus Hierarchy:** Never show two competing solid blue primary buttons at the same time. Every screen state has at most one primary accent CTA.
- **Zero-Dependency Native Craft:** Plain CSS custom properties, system typography, inline SVGs, and `color-scheme: only dark`. No frameworks, external fonts, or network assets.

---

## 2. Unified Design Tokens (Popup, Options & Shadow DOM Overlay)

All three surfaces (`popup.css`, `options.css`, and `:host` in `shadow-host.ts`) share one canonical token ramp:

```css
:root,
:host {
  color-scheme: only dark;

  /* Surfaces (4-step luminance elevation) */
  --kb-bg: #0f131b;               /* App canvas */
  --kb-surface: #151a24;          /* Raised bands / Options cards */
  --kb-surface-elevated: #1c2331; /* Interactive rows / inputs / pills */
  --kb-surface-hover: #242d3e;    /* Hover state */
  --kb-track: #0b0e15;            /* Recessed segmented tracks & wells */

  /* Hairlines & Borders */
  --kb-border-subtle: rgba(148, 163, 184, 0.10);
  --kb-border: rgba(148, 163, 184, 0.16);
  --kb-border-strong: rgba(148, 163, 184, 0.26);

  /* Text (3-level contrast hierarchy, off-white to prevent dark-room halation) */
  --kb-text: #eef2f7;             /* Primary (>= 12:1 on --kb-bg) */
  --kb-text-secondary: #9aa6ba;   /* Secondary labels & metadata (>= 6:1) */
  --kb-text-muted: #69758a;       /* Tertiary hints & inactive controls */

  /* Brand Accent (Visor Blue) */
  --kb-accent: #3b82f6;
  --kb-accent-hover: #2563eb;
  --kb-accent-soft: rgba(59, 130, 246, 0.16);
  --kb-accent-border: rgba(59, 130, 246, 0.45);
  --kb-focus: #60a5fa;

  /* Semantic Status */
  --kb-ok: #22c55e;
  --kb-ok-text: #86efac;
  --kb-warn: #f59e0b;
  --kb-warn-bg: rgba(245, 158, 11, 0.12);
  --kb-warn-border: rgba(245, 158, 11, 0.34);
  --kb-warn-text: #fcd34d;
  --kb-danger: #ef4444;
  --kb-danger-bg: rgba(239, 68, 68, 0.14);
  --kb-danger-border: rgba(239, 68, 68, 0.34);
  --kb-danger-text: #fca5a5;
  --kb-dormant: #64748b;

  /* Overlay Glass & Shadows */
  --kb-hud-bg: rgba(15, 19, 27, 0.94);
  --kb-pill-bg: rgba(15, 19, 27, 0.80);
  --kb-hud-border: rgba(255, 255, 255, 0.14);
  --kb-hud-shadow: 0 8px 24px rgba(0, 0, 0, 0.52);

  /* Typography */
  --kb-font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --kb-font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  /* Radii */
  --kb-radius-sm: 5px;
  --kb-radius-md: 7px;
  --kb-radius-lg: 10px;
  --kb-radius-pill: 999px;
}
```

### Curated Matte Dark Swatches (Shared by Mask Color Picker & Board Focus)
All swatches are strictly 6-digit opaque hex (`/^#[0-9a-f]{6}$/i`). Each swatch renders as an `18px` circle inside a `24px` hit target with an `8px` gap and a `1px solid rgba(255, 255, 255, 0.18)` inner ring so dark fills never vanish into `--kb-surface`. On mask row style triggers, the 6 presets display their explicit names instead of raw hex (showing `#rrggbb` only for arbitrary custom hexes):

| Preset Name | Hex | Storage Mapping (Masks) |
| :--- | :--- | :--- |
| `Slate` | `#1e222a` | `style: "solid", solidVariant: "slate", customColor: null` |
| `Black` | `#000000` | `style: "solid", solidVariant: "black", customColor: null` |
| `Midnight` | `#12151c` | `style: "solid", solidVariant: "slate", customColor: "#12151c"` (default Board Focus) |
| `Charcoal` | `#27272a` | `style: "solid", solidVariant: "slate", customColor: "#27272a"` |
| `Chess.com` | `#262421` | `style: "solid", solidVariant: "slate", customColor: "#262421"` |
| `Lichess` | `#161512` | `style: "solid", solidVariant: "slate", customColor: "#161512"` |

---

## 3. Popup Information Architecture (`360px x <= 580px`)

### Strict Single-Scroll Flex Layout
Eliminate outer card-in-card nesting and lock a 3-zone vertical shell where **only `#kb-mask-list` ever scrolls**:

```text
body / .kb-popup (width: 360px; max-height: 580px; display: flex; flex-direction: column; overflow: hidden)
├── 1. Header Bar          (flex-shrink: 0, 44px)  Brand + Status Dot | Pause/Resume/Activate + Gear
├── 2. Context Strip       (flex-shrink: 0, ~36px) Platform + Channel + collapsed "Rule: Default ▾" chip (expands 3-way Rule track)
├── 3. Status/Warn Banner  (flex-shrink: 0, 0 or 28-36px, conditional: Paused / Degraded / Notice)
├── 4. Board Focus Strip   (flex-shrink: 0, 38px)  Board Focus label + Pick/Clear chip + CSS Switch
├── 5. Masks Workspace     (flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column)
│   ├── Layout Strip       (flex-shrink: 0, 30px)  Layout <select> + [+] [Edit]
│   ├── Inline Layout Form (flex-shrink: 0, 0 or 30px, conditional: Create / Rename / Delete bar)
│   ├── Masks Header       (flex-shrink: 0, 24px)  MASKS + inline status | Rescan icon
│   ├── #kb-mask-list      (flex: 1 1 auto; min-height: 0; overflow-y: auto)  <-- ONLY SCROLL REGION
│   └── Mask Actions Row   (flex-shrink: 0, 32px)  + Add Mask (primary) | Copy Code | Clear
├── 6. Quick Toggles Grid  (flex-shrink: 0, 56px)  2x2 CSS Switches (Auto-Detect, Guess, Streamer, Hide Progress)
└── 7. Footer Bar          (flex-shrink: 0, 34px)  GitHub | contextual "E to peek" | subtle Support link
```

### Vertical Pixel Budget Verification (`360px` wide)
- **Ready + 3 Masks (closed color tray):** `44 + 54 + 38 + 32 + 114 + 34 + 56 + 34 + ~36` (padding/dividers) = **`~442px`** (`138px` headroom below `580px`).
- **Ready + 3 Masks + 1 Open Color Tray (`+78px`):** **`~520px`** (`60px` headroom, zero scrollbars).
- **Paused + 3 Frozen Masks + Paused Banner (`+30px`):** **`~472px`** (zero scrollbars).
- **Empty Active / Dormant (`0` masks):** **`~334px`** (compact, balanced, zero dead space).
- **6-8 Masks:** `#kb-mask-list` scrolls smoothly within its `flex: 1` container; `.kb-popup` never exceeds `580px` and never shows a second outer scrollbar.

---

## 4. Component Specifications

### 4.1 Header & Pause / Wake vs. Dormant State Differentiation
Move Pause / Wake out of the channel card into the `44px` header so power state is anchored in one predictable spot:

| Popup State | Status Dot | Header Action Button | Conditional Banner | `+ Add Mask` Style |
| :--- | :--- | :--- | :--- | :--- |
| **Ready (Active)** | Emerald `#22c55e` + soft ring | Secondary ghost `Pause` (`--kb-surface-elevated`) | None | Primary Visor Blue |
| **Paused (`tab_override_paused`)** | Amber `#f59e0b` + soft ring | **Primary Visor Blue `Resume`** | Slim `28px` amber-tinted strip: `"Paused for this video"` (secondary controls muted via `.kb-paused-muted` at `opacity: 0.56`) | Neutral muted disabled (not blue) |
| **Dormant (`dormant_non_chess`)** | Muted slate `#64748b` (no glow) | Secondary ghost `Activate` (`--kb-surface-elevated`) | None (channel subline reads `Dormant · Non-chess video`; Board Focus & Layout strips muted/disabled while `Activate`, `Rule` chip, `+ Add Mask`, and 2x2 toggles stay live) | Primary Visor Blue (single blue CTA) |
| **Shorts / No Video / Global Off** | Muted slate `#64748b` | Hidden (or `Enable` when globally off) | Slim neutral notice strip | Disabled |

### 4.2 Context Strip & Compact Channel Rule
- Replaces the `102px` boxed `#kb-status-card` with a clean full-bleed `--kb-surface` band separated by `1px solid var(--kb-border-subtle)` (`padding: 7px 12px 8px`, `gap: 6px`).
- **Line 1 (`20px`):** Platform badge (`YOUTUBE` / `TWITCH`) + single-line truncated channel name (`font-weight: 600; text-overflow: ellipsis`) + right-aligned collapsed disclosure chip `Rule: Default ▾` (`#kb-rule-toggle`, reflecting `Default` / `Always` / `Ignore`, falling back to the muted mode tag when no channel context is available).
- **Expandable Rule Row (`24px`, collapsed by default):** Clicking the `Rule: ... ▾` chip toggles `#kb-channel-rule-row`, revealing the compact recessed `--kb-track` segmented radio pill preserving `#kb-rule-default`, `#kb-rule-allow`, and `#kb-rule-block` inputs (`Default | Always | Ignore`).

### 4.3 Board Focus Mode Strip (Popup)
- Dedicated `38px` horizontal band (`background: var(--kb-bg); border-bottom: 1px solid var(--kb-border-subtle); padding: 0 12px`):
  - Left: Minimalist board-frame SVG icon + `Board Focus` label + subtle status micro-pill when active (`Auto` or `Custom`).
  - Right: Compact `Pick` (target icon + `Set board`, shown when Board Focus is enabled so users on bar-less streams can 1-drag a board rect, plus `×` clear button when `hasManualBoardRect` is true) + sleek `32x18px` CSS toggle switch (`#kb-toggle-board-focus`).
- Muted (`opacity: 0.56` via `.kb-board-strip--disabled`) and disabled cleanly while `state === "paused"`, `state === "dormant_non_chess"`, or on unsupported routes.

### 4.4 Layout Strip & Masks Header (Popup)
- **Dedicated Slim Layout Strip (`30px`, hidden when no channel context exists):** Sits above the Masks header with a `Layout` label, full-flex `<select>` (`Default`, `Studio`, etc.), `24x24` `+` button (New Layout, disabled at 6-layout cap), and `Edit` button (Rename or 2-click Delete active layout). Muted (`opacity: 0.56` via `.kb-paused-muted`) and disabled while `state === "paused"` or `state === "dormant_non_chess"` (closing `#kb-layout-form` if open).
- **Focused Masks Header (`24px`):** Left-aligned `MASKS` uppercase micro-label (`10.5px`, `letter-spacing: 0.06em`, `--kb-text-secondary`) + inline copy status, paired with a right-aligned `24x24` **Rescan** circular-arrow icon button (`#kb-rescan-masks`, `aria-label="Rescan eval bars"`, `360deg` spin feedback on click, disabled when paused, dormant, degraded, or `autoDetectEnabled === false`).
- **Zero Focus-Stealing Dialogs:** Creating or editing a layout MUST expand a slim `30px` inline bar directly below the Layout strip (`<input type="text" maxlength="24">` + `Save` + 2-click trash `Delete` + `×`, `Enter` submits, `Esc` cancels). Never call `window.prompt()` or `window.confirm()` inside the popup.

### 4.5 Mask Rows, Inline Color Drawer & Redraw Removal
- **Redraw is removed completely** (freeing `26px` per row and removing `replaceMaskId` branches).
- **Row Layout (`34px` height, `padding: 0 7px`, `gap: 6px`, `border-radius: 6px`, `background: var(--kb-surface)` with `1px solid var(--kb-border-subtle)`):**
  1. **Role `<select>`** (`Eval` / `Other`, `54px`, disabled on `AUTO`).
  2. **Style Swatch Trigger Button** (`min-width: 98px`, `height: 24px`, `padding: 0 6px`, `gap: 5px`): displays a `12x12` visual indicator (solid color dot with `1px rgba(255,255,255,0.22)` ring for Slate/Black/`customColor`; half-tone icon for `Match`; frosted dot for `Blur`) + concise label (`Match`, `Blur`, preset name `Slate`/`Black`/`Midnight`/`Charcoal`/`Chess.com`/`Lichess`, or raw `#rrggbb` for custom hexes) + tiny `▾` caret.
  3. **Scope / Source** (`flex: 1`): `AUTO` sky-blue pill (`rgba(56,189,248,0.14)` / `#7dd3fc`) or muted `Channel` / `Video` label.
  4. **Eye Toggle (`24x24`):** Hovering anywhere on the row OR directly on the Eye button highlights the mask on the video (preserving hover across `renderMaskList()` rebuilds and `focusout`).
  5. **Delete `×` (`24x24`, manual rows only):** Turns `--kb-danger-text` on hover.
- **Hidden vs. Paused Row Contrast:**
  - **Hidden (Active session):** Dim ONLY the role select, style button, and scope label (`opacity: 0.48`). Keep the **slashed-Eye button at `opacity: 0.85` (`1.0` on hover)** so unhiding stays obviously clickable. Hovering a hidden row triggers `.kb-mask-ghost` on the video.
  - **Paused (Frozen session):** Dim the entire row (`opacity: 0.46`), disable all controls (`pointer-events: none`), and suppress video hover highlights.
- **Single-Open Inline Style & Color Drawer** (renders inside the `<li>` below the `34px` row; clicking another row's style trigger closes the previous drawer; `Esc` closes drawer without closing popup):
  - **Top row (`26px`):** 3-way segmented mode strip `Match` | `Solid` | `Blur` (`Blur` disabled on `Eval` rows; `Match` disabled when canvas degraded).
  - **Bottom row (`30px`, shown when `Solid` is active):** 6 matte dark swatch buttons (`Slate`, `Black`, `Midnight`, `Charcoal`, `Chess.com`, `Lichess`) + right-aligned compact monospace `#RRGGBB` text input (`width: 72px`, live color preview dot, commits valid opaque 6-digit hex on `Enter` or `blur`, shows `--kb-danger` outline on invalid input). Never use native `<input type="color">`.

### 4.6 Quick Toggles & Footer (Popup)
- **2x2 Quick Toggles Grid (`padding: 8px 12px`):** Replace native checkboxes with custom `30x16px` CSS toggle switches (`Auto-Detect`, `Guess the Eval`, `Streamer Mode`, YouTube-only `Hide Progress`).
- **Footer (`34px`, `--kb-surface` with top hairline):**
  - Left: Muted ghost `GitHub` link (`--kb-text-secondary`, brightens on hover).
  - Center: Contextual micro-hint `Hold E to peek` (rendered ONLY when `maskCount > 0 || boardFocusActive` and `!streamerMode`; hidden when empty/dormant, saving `26px`).
  - Right: Subtle ghost `♥ Support` link (muted warm amber heart `#fbbf24`, neutral text, subtle warm hover tint without competing with primary buttons).

---

## 5. Options Page (`options.html`) Additions & Alignment

Keep the proven `740px` centered single-column layout (`options.css`), align tokens with Section 2, and apply four targeted updates:
1. **Upgrade checkboxes to right-rail aligned `34x18px` (`flex-shrink: 0`) custom CSS switches** (`justify-content: space-between; align-items: center; gap: 16px`) matching Popup switches, and give `Reset (E)` a proper ghost-button border/hover state.
2. **Add Card: `Board Focus & On-Screen Controls`** (placed between *Activation & Mask Appearance* and *Peek, Guess the Eval & Spoiler Shield*):
   - **Board Focus Background:** 2-way segmented choice `Solid Matte` (`solid`) vs `Frosted Dark` (`frosted`), plus the 6 shared matte dark swatches (`gap: 8px`) + `#RRGGBB` input (enabled when `Solid Matte` is selected, defaulting to `#12151c`).
   - **On-Screen Eye Toggle:** CSS switch (`Show quick toggle on video player`, default `false`) + 3-way scope segmented control (`All masks` | `Custom only` | `Auto only`).
3. **Update Saved Channels Card:** Display layout counts alongside mask counts (e.g., `2 layouts · 3 masks · Updated 12/21/2026`).
4. **Progressive Disclosure Boundary:** Board Focus background style/color and On-Screen Eye Pill scope live exclusively in Options; frequent in-stream toggles live in Popup.

---

## 6. Shadow DOM Overlay HUD Specifications

### 6.1 Selection Mode HUD Fix (`selection-tool.ts` & `shadow-host.ts`)
- Fix `.kb-hud` width wrapping bug: `width: max-content; max-width: calc(100% - 24px); flex-wrap: wrap; justify-content: center;` so it renders as a single crisp horizontal bar on standard players (wrapping gracefully only on narrow `<560px` players).
- Anchor at `bottom: 16px` (or `bottom: 58px` if YouTube/Twitch controls are hovered) with `background: var(--kb-hud-bg); backdrop-filter: blur(10px); border: 1px solid var(--kb-hud-border); box-shadow: var(--kb-hud-shadow);`.
- Remove idle `opacity: 0.78` (use `opacity: 1` at rest so text never washes out over clocks/cams); keep `.kb-hud--ghost` (`opacity: 0.14; pointer-events: none`) strictly during active box drag.
- Place `⋮⋮` drag grip inline at the far left (`flex-shrink: 0`), never on a separate stacked row.

### 6.2 Board Focus Seamless Subsumed-Mask & Frosted Eval-Guard Rules (`focus-mask.ts` & `mask-layer.ts`)
- When `boardFocusActive === true`, any mask whose `rect` does not intersect `boardRect` (completely covered by the 4 surround panels) keeps `pointer-events: auto` (preserving click-to-peek, hover outline, and Guess-the-Eval) and applies one of two mode-specific guards:
  - **Solid Matte (`boardFocusStyle === "solid"`):** Applies `.kb-mask--focus-subsumed { background: transparent !important; backdrop-filter: none !important; }` so outside masks blend invisibly into `#12151c` / custom matte surrounds without mismatched dark stripes.
  - **Frosted Dark (`boardFocusStyle === "frosted"`):** Applies `.kb-mask--focus-frosted-eval { background: #0e1117 !important; backdrop-filter: none !important; }` to outside `eval` masks so frosted backdrop blur never leaks white-vs-dark evaluation bar ratios, while non-eval masks stay cleanly subsumed.

### 6.3 On-Screen Eye Pill (`src/ui/overlay/quick-toggle.ts`)
- **Placement:** `position: absolute; top: 54px; right: 14px;` inside the Shadow DOM overlay (`z-index` above `maskContainer`, below `guessContainer` and `selectionContainer`). Horizontal collision nudging (`right: <maskWidth + 14>px`, clamped inside `contentRect`) triggers strictly for narrow right-edge bars (`width <= 80px` and `width <= contentRect.width * 0.10`) so wider right-side masks leave the pill anchored cleanly at the top-right.
- **Dimensions & Dual-Contrast Framing:** `height: 28px; padding: 0 9px; border-radius: 999px; gap: 5px; font-size: 11.5px; font-weight: 600;` with `background: var(--kb-pill-bg); backdrop-filter: blur(8px); border: 1px solid var(--kb-hud-border); box-shadow: 0 2px 10px rgba(0, 0, 0, 0.45);` (legible over both pure-white and pure-black video frames).
- **Clear Protected vs. Revealed Visual Signaling:**
  - **Protected (Masks active):** Slashed-eye / visor icon only (ultra-minimal footprint, tooltip `Reveal masks (All/Custom/Auto)`), neutral dark glass.
  - **Revealed (Masks lifted via pill):** Open-eye icon + compact scope label (`Shown`, `Custom shown`, or `Auto shown`) + Visor Blue accent border (`rgba(59, 130, 246, 0.72)`) and subtle blue tint (`rgba(59, 130, 246, 0.20)`), ensuring the user never forgets spoiler shielding is temporarily off.
- **Idle & Visibility Lifecycle:** Fades to `opacity: 0; pointer-events: none` (`180ms ease`) after `2000ms` of pointer idle; wakes on passive player `pointermove`, pill hover, or keyboard focus; stays `display: none` when disabled in Options, `streamerMode === true`, `SelectionTool` is active, `state !== "ready"`, or `0` matching masks exist for the configured scope.

### 6.4 Hover Ghost Preview (`.kb-mask-ghost`) & Guess Picker Polish
- **Ghost Preview:** Single reusable `pointer-events: none` node inside `MaskLayer` shown when hovering a hidden mask row (or its Eye icon) in the popup:
  `border: 2px dashed rgba(96, 165, 250, 0.92); background: rgba(96, 165, 250, 0.12); border-radius: 2px; box-shadow: 0 0 0 1px rgba(15, 19, 27, 0.60);`
- **Guess Picker (`guess-picker.ts`):** Keep the proven `208 x 84px` 5-step layout and neutral-open focus handling; unify border/shadow to `1px solid var(--kb-hud-border)` + `var(--kb-hud-shadow)` so it pops cleanly over both light board squares and dark Board Focus surrounds.

---

## 7. Anti-Pattern Floor (Hard Gates for Stage 4 Review)

1. **Zero double scrollbars:** Only `#kb-mask-list` scrolls inside the `360 x <= 580px` popup; zero horizontal scrollbars anywhere in Popup or Options.
2. **Zero OS focus-stealing dialogs inside Popup:** Never use `<input type="color">`, `window.prompt()`, or `window.confirm()`.
3. **Zero competing primary CTAs:** At most one solid Visor Blue button visible per popup state.
4. **Zero em-dashes (`\u2014`):** Use colons, parentheses, or middle dots (`·`) in all UI strings, tooltips, and docs.
5. **Accessible targets & focus:** Minimum `24x24px` icon hit targets in Popup (`28px` overlay pill), `2px solid #60a5fa` `:focus-visible` rings on all interactive elements, and descriptive `aria-label` / `aria-pressed` attributes.