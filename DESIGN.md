# Huzail Antispam design direction

Working direction set for this build. Adjust the tokens in `public/styles.css` if the product identity changes.

## Reading

Reading this as: an intake and archive desk for platform operators and trust-and-safety engineers, in an archival reading-room style, dial ENERGY 2 / RHYTHM 2 / MOTION 1.

The name Huzail Antispam is a working title. The UI mark is typographic and built from CSS, not a final logo asset.

## Dials

- ENERGY 2: a dark green rail and large Fraunces verdict words create a clear desk-like presence, while the working surface stays calm enough for repetitive review.
- RHYTHM 2: the scan view is asymmetric (intake tray beside recent decisions, full-width verdict below), the library and ledger are dense tables, and the engine reference mixes prose, code, and a definition list.
- MOTION 1: motion is limited to hover and focus transitions plus the scanning indicator. No scroll reveals, parallax, or decorative entrance animations.

## Identity

- Archival reading room: cream paper, bottle green rail, ink text, and one cinnabar accent for blocked copies.
- Interval motif: tick rulers and byte-bar strips represent sampled intervals and the actual bits of each fingerprint. The motif appears only where it carries meaning (intake tray, scan report, loading indicator).
- Typography: Fraunces for display because its editorial, slightly bookish voice fits an archive ledger. Instrument Sans for interface text because it stays legible at dense sizes. IBM Plex Mono for labels, hashes, and code because those need unambiguous characters.
- Shape: modest 8 to 16 px radii for panels and controls. No pill-shaped buttons or badges. Borders and paper tone carry separation; shadows are reserved for the detail sheet and toast, where elevation communicates layering.

## Color roles

- Cream and ink: reading surface and text.
- Bottle green: registration, primary actions, and the left rail.
- Cinnabar: rejected copies, the single accent, and the active focus ring on dark surfaces.
- Semantic rule: green means "stored or registered", cinnabar means "matched and blocked". Nothing else uses them decoratively, except the small cinnabar interval in the wordmark.

## Layout rules

- Desktop: fixed 264 px rail, fluid main column capped near 1240 px.
- Below 960 px: the rail becomes a two-row top bar with horizontally scrollable navigation; the detail sheet becomes full width.
- Tables become stacked cards below 760 px so no column overflows the viewport.
- Every data view has loading, empty, and error states. The scan tray has idle, queued, scanning, error, and report states.

## Copy rules

- Plain, specific verbs. "Scan this file", "Open signature", "Remove signature", "Copy SHA-256".
- No em dashes. No invented metrics, testimonials, or uptime claims. Every number shown in the interface comes from the engine API or the local library.
