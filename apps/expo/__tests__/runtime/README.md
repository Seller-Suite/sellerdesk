# Local web runtime check (synthetic, test-only)

`responsiveRuntime.mjs` drives the **web export** of the mounted read-only routes in a real headless Chrome at 320, 390, 768 and
1280 CSS pixels. It is separate from the Jest route suites: those read declared accessibility props, this reads the rendered DOM,
real keyboard focus and real pixels.

What it uses, all local:

- One loopback server (`127.0.0.1`) serves the exported build and the fake API from `runtimeFixtures.ts`. Only reads are answered;
  anything else gets a 404 and is listed under `apiLog`.
- A separate headless Chrome with a throwaway profile under `--out`, with every non-loopback host blocked.
  It never touches a running browser or any real account, workspace, provider or credential.
- No new package, download or config change. It needs Node 22.18+ (it loads the `.ts` fixtures directly) and an installed Chrome.

Run (from `apps/expo`, after installing dependencies):

```bash
EXPO_PUBLIC_API_URL=http://127.0.0.1:47321 EXPO_NO_TELEMETRY=1 CI=1 \
  npx expo export --platform web --output-dir /tmp/sd-rt/dist
node __tests__/runtime/responsiveRuntime.mjs --dist /tmp/sd-rt/dist --out /tmp/sd-rt/evidence --scheme light
```

Options: `--scheme light|dark`, `--member read|write` (a write-permitted member holds `products.write`), `--gate on|off` (the fake
server's write-capability switch, served only to a write member), `--ledger full|masked` (stock history with or without order, actor
and note) and `--only <routeNames>`. Besides the route pages it clicks through three Products and Inventory states with real mouse
events: `productsDrilldown`, `inventoryDetail` (a modal sheet below 1280, a standing panel at 1280) and `inventoryHistory`.
Every page is probed for `Add product`, `Adjust stock`, `View history`, `Recorded by:`, `Order:` and `Note:`, in visible text and in
accessible names, so a write affordance cannot appear unnoticed.

It writes `evidence.json` and one PNG per route and width. Per route and width it records: whether the expected synthetic content
rendered, horizontal overflow, focusable elements without an accessible-name approximation, targets under 24 and 44 CSS pixels,
headings, landmarks, document title, and the Tab order (each stop's role, name, geometry and whether `:focus-visible` shows a ring).

## Observed in this run (Chrome headless, light, 320/390/768/1280, current main `76429a42`)

| Member / server            | Products (all widths) | Inventory detail and history (all widths)                              |
| -------------------------- | --------------------- | ---------------------------------------------------------------------- |
| write member, gate on      | `Add product` present | no `Adjust stock` anywhere; `View history` present; actor, order shown |
| write member, gate off     | no `Add product`      | no `Adjust stock`; same as above                                       |
| read member, ledger masked | no `Add product`      | no `Adjust stock`; no `Recorded by:` or `Order:`                       |

`Adjust stock` stays absent even with the gate on because `STOCK_ADJUSTMENT_MOUNT_ENABLED` is hard-false (`src/inventory/constants.ts`);
the run also saw no `write-capabilities` request from the Inventory route. All routes and states loaded, none overflowed horizontally,
and recorded Tab stops had visible focus rings. The narrow Inventory sheet had an unnamed presentation Tab stop (see finding 5). The runtime script records observations; it does not assert acceptance. The Jest suite `accessibilityWriteGates` asserts the same gates in the React tree.

## Not covered

- No native, iOS Simulator, Android or device evidence. A simulator run needs a dev-client native build, which this check does not make.
- No screen reader, no contrast measurement, no pinch-zoom or text-size scaling, no touch input. Chrome is emulated at the stated
  widths; Safari and Firefox were not run.
- Tab order is read from a keyboard-only walk that starts at the body, so it covers the whole page; it was not checked in Safari or
  Firefox, where focus behaviour differs.
- Only the read-only paths: no create, edit, payment or send flow, and the loading, error, empty and refusal states stay in the Jest suites.
- Targets below 44px are reported, not failed: the design's own minimum is not set in the repo.

## Production findings recorded from this run (fixes held, no source changed)

1. **Raw route names as screen titles.** `src/shell/workspaceShell.tsx` declares `Stack.Screen` entries for `orders`, `products`,
   `inventory`, `customers`, `account-settings`, `home` and `index`, but not `orders/[orderId]` or `members`. On web and mobile the
   order detail header and its level-1 heading read `orders/[orderId]`, and the roster reads `members`.
2. **Empty `document.title`** on every route (web), so browser tabs and screen-reader page announcements carry no page name.
3. **No landmarks.** No `main`, `nav` or `header` element or role was rendered on any route at any width, including the desktop sidebar.
4. **Flat heading levels.** Every heading renders as `<h1>` (`role="heading"` without a level), so one order detail page has 13 of them.
5. **Sheet scrim takes a Tab stop (observed, cause unconfirmed).** In the narrow variant sheet on Inventory (390 and 768) Tab goes
   `Close`, `View history`, then a full-viewport `div` (`role="presentation"`, `tabindex="-1"`, no name) with a visible outline.
   `packages/ui/src/bottomSheet/bottomSheet.tsx` sets `focusable={false}` on that scrim, so this may be Chrome treating the
   scrollable region as keyboard-focusable; it was seen in Chrome only.
6. **Back control.** On every mobile route the back link is named `inbox, back` and is 30 x 30 CSS pixels, below 44.
   On Orders at 320 and 390 the quick-queue chips are 40 pixels high.

Repro: run the commands above (add `--only inventoryDetail` for 5) and open `evidence.json` (`layout.headings`, `layout.landmarks`, `layout.title`,
`layout.under44Examples`, `tabOrder`) or the `orderDetail-390.png` screenshot.
