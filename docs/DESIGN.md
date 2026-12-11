# Design — RoadHelp DZ provider app

The provider app is used one-handed, in gloves, in Algerian sunlight, next to a broken car. This
document is the written form of the tokens and rules the HTML prototype uses; the prototype is the
spec, and both the React Native app and the customer PWA should converge on it.

- **Prototype**: [`docs/design/prototypes/roadhelp-provider-interactive-prototype.html`](design/prototypes/roadhelp-provider-interactive-prototype.html)
  — open it directly in a browser (`file://` works; no network, no external font, no tiles).
- **Scope of the prototype**: home with the live map and the online control, the incoming offer sheet,
  the active job, earnings, and account with documents/verification. It is interactive: the AR/FR
  switch, the online toggle, the offer countdown, accept/decline, the four job steps, the month
  switcher and the document states all work.
- **Data in the prototype is illustrative** (3 km, 7 min, 2 400 DZD, 9 jobs). The product never
  invents these: distance and ETA come from OSRM through the API, the price is the frozen snapshot.

## 1. Direction

A live ride-hailing product, not a form. The screen the provider stares at is a **map**, and every
other surface is a card that floats over it. The brand is a deep **safety green**, not the black of
Uber and not the orange of a warning sign: green reads as "go / safe" in both Arabic and French
contexts, and it survives sunlight far better than mid-grey.

Preserved identity: the Arabic-first voice, the fixed-price promise, the "reviewed by an
administrator, never 'valid'" wording for documents, and the absence of commission.

What made the old screens weak: they were a vertical form with a status header. Nothing on screen said
"work is happening near you", the offer was one more card in a list, and the map was absent.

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
| `--danger`       | `#B3261E` | release/destructive, errors              | white text 6.54:1        |
| `--danger-soft`  | `#FDECEB` | error banner                             | `#B3261E` 5.72:1         |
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

- **Status bar** (app chrome): deep green, 34 px, time + signal + battery. The Android build reserves
  `StatusBar.currentHeight`; iOS uses the safe area.
- **Top bar**: avatar initial, name, class/city, and the online pill. It is the only persistent
  identity surface.
- **Duty card** (home, bottom): one line of promise ("fixed price, no negotiation") and ONE 64 dp
  button whose label is the action — `اتصل` when offline, `أوقف الاتصال` when online (`Se connecter` /
  `Se déconnecter`). The header carries a status DOT only; there is no second or third "متصل" label.
- **Offer sheet**: bottom sheet with a grabber, a 64 px countdown ring (SVG, 20 s), three facts
  (distance / ETA / price), one green Accept and one outline Decline. Fixed-price line under the
  buttons. The sheet is dismissible by the scrim, the Decline button, or expiry.
- **Active job**: map with the route, a progress card (four segments + step names), one primary button
  whose label is the state's own verb, and three secondary buttons (call, navigate, release). When no
  navigation app opens, an inline error is shown; the coordinates stay visible.
- **Earnings**: month bar, total card, job rows, the informational note. Empty month shows an
  explanation, not a bare zero: gains appear after the first **completed** job.
- **Account**: verification banner (amber pending / green approved), document rows with a state chip
  and an upload action, vehicle row, waiting-points row, sign out.
- **Tab bar**: three tabs only — **Home, Earnings, Account**. Documents and verification live inside
  Account; there is no separate "status" tab. Waiting points live inside Account as a link.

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
  directions. In React Native, `start/end` are unavailable in 0.76, so `textAlign` is chosen from
  `I18nManager.isRTL` at render time.
- Numbers stay Latin (`3,0 km`, `2 400 DZD`) in both languages, because that is what the road signs
  and maps show. Decimal comma for both `ar-DZ` and `fr-DZ`.
- Wording is Darija-friendly Arabic, short sentences, no bureaucratic vocabulary: «راك في الخدمة؟»,
  «عيّط», «نطلق». French is close to spoken Algerian French: «Je pars», «Véhicule chargé».

## 9. Motion

- Sheet: 260 ms `cubic-bezier(.2,.8,.2,1)` transform; scrim 200 ms opacity.
- Countdown ring: linear per second; the number and the arc always agree.
- No looping animation on a working screen. The only loop is the loading shimmer, and it stops when
  data arrives. Respect `prefers-reduced-motion` in the app by dropping the sheet transform.

## 10. What is deliberately not here

- No customer PWA redesign in this pass; it keeps its current screens and should be brought to these
  tokens next (see the final report).
- No dark theme: the provider app is light-only for sunlight legibility, and the prototype keeps the
  project's light default.
- The prototype's map is illustrative geometry, not the real Sétif road network; the app's map is.
