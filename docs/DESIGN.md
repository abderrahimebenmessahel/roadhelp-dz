# Design — RoadHelp DZ provider app

The provider app is used one-handed, in gloves, in Algerian sunlight, next to a broken car. This
document is the written form of the tokens and rules the HTML prototype uses; the prototype is the
spec, and both the React Native app and the customer PWA should converge on it.

- **Prototype (current)**: [`docs/design/prototypes/roadhelp-provider-v2.html`](design/prototypes/roadhelp-provider-v2.html)
  — the redesigned status screen, the two-leg offer and in-app navigation. Open it directly in a
  browser (`file://` works; no network, no external font, no tiles). The earlier prototype
  (`roadhelp-provider-interactive-prototype.html`) is kept as history; its header, three-tab bar and
  Darija wording are superseded.
- **Scope of the prototype**: home with the map, top overlay, permissions card, draggable sheet and
  five-slot bar; the incoming offer with both legs, its frozen breakdown and the countdown; the active
  job with the manoeuvre banner, remaining distance/ETA, auto/manual arrival and finish prompt; trips,
  earnings and account as reading screens. The AR/FR switch, the power control, the offer flow and the
  job steps all work.
- **Data in the prototype is illustrative** (3 km, 7 min, 2 621 DZD, 84 % / 3 %). The product never
  invents these: distance and ETA come from OSRM through the API, the price is the frozen snapshot, and
  the rates are the dashboard's own last-100 counts.

## 1. Direction

A live ride-hailing product, not a form. The screen the provider stares at is a **map**, and every
other surface is a card that floats over it. The brand is a deep **safety green**, not the black of
Uber and not the orange of a warning sign: green reads as "go / safe" in both Arabic and French
contexts, and it survives sunlight far better than mid-grey.

Preserved identity: the Arabic-first voice, the fixed-price promise, the "reviewed by an
administrator, never 'valid'" wording for documents, and the absence of commission.

What made the old screens weak: they were a vertical form with a status header. Nothing on screen said
"work is happening near you", the offer was one more card in a list, the map was absent, and going on
duty was repeated in three places. The redesign keeps the map but makes it the status screen's whole
background: a top overlay for notifications and today's earnings, one raised power control in the bar,
a draggable sheet that expands from the two rates into the notification list, and an offer that shows
the approach and the customer's trip as two distinct legs — the price-audit finding made visible.

## 2. Colour tokens

Measured with the WCAG relative-luminance formula; every pair below is the one used in the prototype.

| Token            | Value     | Used for                                 | Contrast                 |
| ---------------- | --------- | ---------------------------------------- | ------------------------ |
| `--ink`          | `#14201C` | body text on surface                     | 15.36:1                  |
| `--ink-2`        | `#3D4A45` | secondary copy                           | 8.50:1                   |
| `--muted`        | `#5B6863` | hints, labels                            | 5.34:1                   |
| `--surface`      | `#F6F5F1` | app background (warm, not pure white)    | —                        |
| `--card`         | `#FFFFFF` | cards, sheets                            | —                        |
| `--line`         | `#DCD8CE` | 1 px separators                          | —                        |
| `--brand`        | `#0E7C66` | primary action fill, route line, markers | white text 5.13:1        |
| `--brand-strong` | `#075E4E` | header/status bar, pressed primary       | white text 7.72:1        |
| `--brand-soft`   | `#E3F2EE` | selected tab, "approved" chip            | `#075E4E` 6.69:1         |
| `--amber`        | `#8A5200` | countdown, "in review" chip              | 5.81:1 on `--amber-soft` |
| `--amber-soft`   | `#FFF3DC` | pending-verification banner              | —                        |
| `--danger`       | `#B3261E` | power control off duty, release, errors  | white text 6.54:1        |
| `--danger-soft`  | `#FDECEB` | permission card, cancellation rate card  | —                        |
| `--rose`         | `#7A1D18` | rose card headings, permission title     | 9.11:1 on danger-soft    |
| `--offline`      | `#2A3330` | the offline control (deliberately heavy) | white text 13.01:1       |

Rules:

- **One accent, one meaning.** Green means "available / go / money earned". Amber means "waiting for
  someone else" (countdown, administrator review). Red only for destructive or failed.
- **Never colour alone.** Every state also carries an icon and a word (`مقبول`, `قيد المراجعة`,
  `ناقص`). A colour-blind provider and a screen in direct sun both still read it.
- Sunlight contrast target is **≥ 5:1 for normal text**, above the WCAG AA 4.5 floor. The prototype's
  smallest text (11 px labels) is only used for non-essential metadata; actions and prices are 16 px+.

## 3. Type

System fonts only: `"Noto Naskh Arabic", "Segoe UI", Tahoma, …` for Arabic and Latin, with a monospace
stack for numbers. No downloaded font in the prototype, and no Arabic web font at runtime: Android and
iOS already carry a Naskh face, and a font download is a blank screen on a bad connection.

| Role       | Size / line | Weight | Use                            |
| ---------- | ----------- | ------ | ------------------------------ |
| Display    | 34 / 40     | 800    | month total                    |
| Title      | 22 / 28     | 800    | screen title                   |
| Heading    | 19 / 26     | 800    | offer title, card heading      |
| Body       | 16 / 24     | 500    | instructions, status           |
| Body small | 14 / 21     | 500    | document rows                  |
| Caption    | 12 / 18     | 600    | hints, timestamps, attribution |
| Micro      | 11 / 16     | 700    | chip labels, step names        |

Numbers are `font-variant-numeric: tabular-nums` (`--num`): a countdown that shifts width is a
countdown that looks broken.

**Units and money (one formatter, `api/format.ts`):** Arabic `4 د` · `3,1 كم` · `2 184 دج`; French
`4 min` · `3,1 km` · `2 184 DA`. Latin digits, comma decimals, a plain space between thousands and a
non-breaking space before the unit; prices are whole dinars from the frozen snapshot. `2.184,3 DZD`
is the defect this rule replaces.

## 4. Space, radius, touch

- Spacing scale: **4, 8, 12, 16, 24, 32** (`--space-1..6`). Screens use 16 px padding; cards 14 px.
- Radius: 12 (inputs/chips), 16 (cards), 24 (bottom sheet top / duty card), 44 (phone surface).
- **Touch targets: 48 dp minimum** (`--touch`), the primary job action is **60 dp**, the online control
  **64 dp**. The constitution's 44 px is the customer PWA floor; a gloved hand on a roadside gets more.
- One primary action per state. Secondary actions are outline buttons in a row; destructive
  ("release") is the third, quieter one and never adjacent to the primary by accident.

## 5. Components

- **Status bar** (app chrome): the map/sheet start below the phone's own status area; the app root
  applies the top safe-area inset. There is no coloured app header.
- **Top overlay** (status screen): three round/ pill controls over the map — a white bell with a red
  count badge (leading/left), a dark pill with today's earnings and its label (centre), a white menu
  (trailing/right). The overlay is laid out LTR inside so the bell stays on the physical left in both
  languages; the pill is symmetric and its text follows the locale.
- **Permissions card** ("إجراء مطلوب"): rose surface, dismissible X, one sentence naming both the
  "always" location permission and the battery setting, one dark button that asks the OS. It appears
  only when a permission is actually missing — it is a fact, not an onboarding ad.
- **Bottom sheet**: white, 260 px collapsed, drag handle; status dot + `في الخدمة` / `خارج الخدمة`;
  hint "اسحب للأعلى…"; an orders row (receipt icon, "الطلبات", "بناءً على آخر 100 طلب", chevron); two
  rate cards (green acceptance / rose cancellation) and their sample caption. Swiping up or tapping
  the bell/orders row expands it to show the notification list. The status shown is the server's.
- **Locate-me**: one white round button on the map's leading edge, above the sheet; it re-centres the
  camera, nothing else.
- **Bottom bar**: five slots — الحالة، الرحلات، **power**, الأرباح، الحساب. The power is a 64 px circle
  raised 24 px above the bar, red off duty and green on duty, disabled until verification; its label
  under it only READS the state. Icons sit above their labels as separate text nodes. There is no other
  online control in the app.
- **Offer sheet**: grabber, title and problem/vehicle, a 62 px countdown ring (20 s); two leg cards
  with a coloured dot — green `المسافة إلى العميل` (approach), ink `مسافة الرحلة` (customer trip),
  each with its own distance and ETA; the frozen price; a breakdown card (base, distance fare with the
  billable km, surcharges, min-fare/cap, total); one green Accept and one outline Decline; the
  fixed-price line. When the snapshot has no breakdown the card says so. The trip card reads the
  priced distance, never the dispatch distance.
- **Active job**: full-screen map following the driver heading-up with the active leg; a compact
  status card (state, leg chip, five progress segments) and a dark manoeuvre banner (direction icon,
  distance, Arabic sentence); a bottom card with remaining distance/ETA, the finish prompt near the
  destination, ONE primary action whose label is the state's verb, the manual-arrival link only while
  `EN_ROUTE`, and four quiet actions: call, voice, overflow (external map), release. The external map
  lives only in the overflow.
- **Trips / Earnings**: month bar, summary cells, one row per completed job with `DD/MM` and the
  frozen price the customer paid, and the informational note. Empty months explain themselves.
- **Account**: verification banner (amber pending / green approved), document rows with a state chip
  and an upload action, vehicle row, waiting-points row, sign out.
- **Tabs**: four reading tabs plus the raised power. Documents, verification and waiting points live
  inside Account; there is no separate "status" page beyond the map.

## 6. States

Every data screen implements all four, and the prototype's side panel can force them:

| State   | What the provider sees                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading | Skeleton blocks with a shimmer, never a spinner over an empty screen. The screen keeps its title and controls.                                          |
| Empty   | An icon, a sentence that says WHY it is empty, and the next action (retry / complete a document).                                                       |
| Offline | A banner at the top of the map ("no network — offers return when it does"), the last offers kept, and every write still attempted (the server decides). |
| Error   | Inline red banner with a plain sentence; the screen stays usable; no stack trace, no internal id.                                                       |

Offer expiry is its own state: the ring reaches zero, the sheet closes, and the list says another
provider took it — not "something went wrong".

## 7. Icons and imagery

- **Inline SVG only**, 24 px grid, 2 px stroke, round caps. No emoji anywhere — not as an icon, not as
  an avatar, not as decoration. The prototype defines every icon in the file; the app uses
  `@expo/vector-icons` (vector fonts, no raster assets).
- The map is drawn in SVG **in the prototype only**. The product renders the self-hosted OpenMapTiles
  archive (`tiles-xyz`, `/region/{z}/{x}/{y}.mvt`) and shows `© OpenStreetMap` attribution. No public
  tile server, ever (AGENTS.md §4).

## 8. RTL and language

- Arabic is the default (`lang="ar" dir="rtl"`); French is a switch, not a separate layout. The app
  flips via `I18nManager.forceRTL`.
- Layout uses logical properties (`inset-inline`, `padding-inline`) so one stylesheet serves both
  directions — except the two overlays whose physical side is part of the reference (the bell stays
  left, the power stays centre), which set `direction: ltr` explicitly.
- In React Native, `start/end` are unavailable in 0.76, so `textAlign` is chosen from
  `I18nManager.isRTL` at render time.
- Numbers stay Latin (`3,0 km`, `2 621 دج`) in both languages, because that is what the road signs
  and maps show. Decimal comma for both `ar-DZ` and `fr-DZ`.
- **Wording is Modern Standard Arabic**, one term per concept, in [`docs/GLOSSARY.ar.md`](GLOSSARY.ar.md).
  No Darija: the old «راك في الخدمة؟», «عيّط», «نطلق» are banned; use «في الخدمة», «الاتصال بالعميل»,
  «بدء التوجه». French is the second product language, not a translation of a Darija sentence.
- Percentages are `80٪` / `80 %`; a rate below the sample floor is `—`, never `0 %`.

## 9. Motion

- Sheet: the RN sheet follows the finger (PanResponder) and lands on the nearest snap point without a
  timed animation, so an interrupted gesture can never leave it mid-flight. The prototype shows the
  same two stops with a 260 ms CSS transition for feel; that is presentation, not the app's contract.
- Countdown ring: linear per second; the number and the arc always agree.
- No looping animation on a working screen. The only loop is the loading shimmer, and it stops when
  data arrives. Respect `prefers-reduced-motion` in the app by dropping the sheet transition.
- Voice: one sentence per manoeuvre, keyed by step; re-renders on the same step say nothing.

## 10. What is deliberately not here

- No customer PWA redesign in this pass; it keeps its current screens and should be brought to these
  tokens and the glossary next.
- No dark theme: the provider app is light-only for sunlight legibility, and the prototype keeps the
  project's light default.
- The prototype's map is illustrative geometry, not the real Sétif road network; the app's map is.
- The earlier prototype (`roadhelp-provider-interactive-prototype.html`) is kept for comparison. Its
  three-tab bar, header and Darija strings are superseded by v2 and by `docs/GLOSSARY.ar.md`.
