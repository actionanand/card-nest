# CardNest display and review workflows

## Dates and payment badges

Choose a date format in **Settings → Appearance**. The default is DD-MM-YYYY. The shared date picker displays this format, allows calendar selection or validated manual entry, and keeps ISO dates in forms and SQLite. Optional date fields can be cleared. Month headings and machine-readable dates keep their respective formats.

Choose **Payment due display** in Appearance for **Days left** or **Relative due date**. Status badges keep their urgency and provide access to the actual due date. The shared calendar clock refreshes dates after midnight and when the app returns to the foreground.

The Transactions filter dialog keeps Clear filters above Cancel and Apply. Cancel discards the current draft.

## Foreground loading

CardNest mounts one modal loading overlay at the app root. Each foreground action holds an independent token through completion or failure. Router navigation owns a token from start to the first destination render. Destinations that await data take separate tokens so navigation completion does not uncover a partially loaded page. The overlay waits for a browser frame so instant operations do not flash. A navigation that is waiting for the transaction discard confirmation temporarily suspends its overlay.

The hidden or locked app suppresses the overlay while underlying operations keep their ownership. The app loader yields to authentication and permission prompts. Cancellable SMS scans retain their own controls. Background refresh and the published Backup Suite retain their own progress handling.

## First EMI installment

**This statement** selects the current eligible card cycle. **Next statement** selects the following cycle. **This Month**, **Next Month**, **Previous Month**, and **Custom month** refer to the month containing the expected payment due date. If two eligible statements have due dates in the chosen month, choose the statement explicitly. An unavailable date requires a different selection.

For a ₹3,000 no-cost purchase eligible for the 20 December 2026 statement, with a 15-day payment window, the first ₹1,000 installment is expected on 4 January 2027. The preview lists the statement and due date for every installment. CardNest records the schedule without initiating a bank payment or marking historical installments as paid.

New and explicitly edited schedules use the card’s clamped statement day in short months. The last installment absorbs minor-unit rounding. Existing stored schedules remain in place until explicitly edited.

## Android SMS Review

The default type filter excludes card payment receipts, payment reminders, and statements. Use the type picker to include those categories or switch to a single **All** filter. **Restore default filters** restores the three exclusions. **Clear filters** allows all types. The first load after this update migrates a saved, unversioned All setting that matches the old type default. The previous storage format could not distinguish that default from an intentional All selection. Subsequent selections and recognizable custom type filters are retained.

Switching apps hides the review and keeps edited fields in memory. CardNest verifies the saved message and selected sources before showing the draft again. An enabled application lock still requires the existing PIN or biometric authentication. Sensitive confirmations are cleared when the app loses availability. Explicit closure, completion, dataset replacement, route departure, and Android process termination end the in-memory session.
