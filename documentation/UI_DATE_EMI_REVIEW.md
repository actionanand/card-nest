# CardNest display and review workflows

## Dates and payment badges

Choose a date format in **Settings → Appearance**. The default is DD-MM-YYYY. The shared date picker displays this format, allows calendar selection or validated manual entry, and keeps ISO dates in forms and SQLite. Optional date fields can be cleared. Date-only fields are displayed without a timezone conversion. Timestamp displays resolve their calendar day using the applicable timezone, including the India time used for SMS events. Month headings and machine-readable dates keep their respective formats. The same preference is used for bank activity, wallet passes, utility history and its confirmations, payment breakdowns, SMS dates, and human-readable report exports.

Choose **Payment due display** in Appearance for **Days left** or **Relative due date**. The Cards, Dashboard, Reminders, and Payables views use the same countdown wording. In Relative due date mode, one day past due reads **Due yesterday** and two days past due reads **Overdue by 2 days**. Urgency and the actual payment date remain available, and settled obligations show their settlement or no-due status. The shared calendar clock refreshes dates after midnight and when the app returns to the foreground.

The Transactions filter dialog keeps Clear filters above Cancel and Apply. Cancel discards the current draft.

## Foreground loading

CardNest mounts one modal loading overlay at the app root. Each foreground action holds an independent token through completion or failure. Router navigation owns a token from start to the first destination render. Destinations that await data take separate tokens so navigation completion does not uncover a partially loaded page. A 75 ms display threshold prevents a flash for fast operations. The submission guard starts immediately and stays active until the operation completes. Card and loan editors await SQLite before closing or reporting success. Bank discovery, wallet return previews, and asynchronous settings saves participate in the same progress ownership. A navigation that is waiting for the transaction discard confirmation temporarily suspends its overlay.

After ten seconds, the same overlay announces that CardNest is still waiting and offers **Recovery options**. A pending route can be cancelled through the router when it is safe to do so. A standalone Android SQLite read that has not responded after 30 seconds reports a read error and disregards late results. A read within a SQLite transaction still holds the transaction open. A pending write retains its operation and duplicate-submission guard. If it stalls, the recovery panel gives steps to force stop and reopen the Android app, or close and reopen the browser tab, then inspect the saved record before entering it again. No write is retried automatically. A confirmed rollback leaves the form available for retry. If rollback or durable web persistence cannot be verified, CardNest blocks further writes in that session.

The hidden or locked app suppresses the overlay while underlying operations keep their ownership. The app loader yields to authentication and permission prompts. Cancellable SMS scans retain their own controls. Background refresh and the published Backup Suite retain their own progress handling.

## First EMI installment

**This statement** selects the current eligible card cycle. **Next statement** selects the following cycle. **This Month**, **Next Month**, **Previous Month**, and **Custom month** refer to the month containing the expected payment due date. If two eligible statements have due dates in the chosen month, choose the statement explicitly. An unavailable date requires a different selection.

A ₹3,000 no-cost purchase made on 17 December 2026, with a statement day of 20 and a 15-day payment window, has this three-installment schedule.

| Statement  | Installment due | Amount |
| ---------- | --------------- | -----: |
| 20-12-2026 | 04-01-2027      | ₹1,000 |
| 20-01-2027 | 04-02-2027      | ₹1,000 |
| 20-02-2027 | 07-03-2027      | ₹1,000 |

Previously the ordinary purchase cutoff could move the first installment to January because the generated entry was dated on the statement day. Billing now uses the installment's stored statement assignment for statement balance, carry-forward, unbilled activity, and transaction grouping. In the example, December owes ₹1,000 with no other activity under either purchase cutoff setting. An ordinary purchase on the 20th still follows the selected cutoff. Generated installment rows replace the converted purchase in the ledger, so the original principal is counted once.

The preview shows the amount, EMI type, tenure, expected due dates, interest, and total repayment. CardNest records the schedule without initiating a bank payment or marking installments as paid. When a relative choice resolves to different dates after midnight or a change in card terms, the preview updates and the user explicitly confirms those dates before saving. SQLite rechecks the reviewed ledger entry, card terms, schedule ownership, and paid status before replacing an installment schedule.

New and explicitly edited schedules use the card’s clamped statement day in short months. The last installment absorbs minor-unit rounding. Existing stored schedules remain in place until explicitly edited.

## Changes to card billing terms

An existing installment retains the exact statement and payment-due dates persisted with its schedule. Changing a card from day 20 to day 10 or 25, changing the payment window, or toggling the ordinary transaction cutoff applies to ordinary card billing and future explicitly created or edited schedules. It does not reassign an existing installment to the newly configured day. For the example above, the first installment stays unbilled until 20 December and remains due on 4 January. Statement grouping uses that exact stored date.

The card screens and notification scheduler use one balance and due-date projection on the device-local calendar. A balance can include ordinary spending and installments with different payment dates. CardNest shows the aggregate amount with **Multiple due dates** and the known dates where there is room to show the breakdown. The ledger has no issuer payment-allocation data, so CardNest does not assign the aggregate amount to one date. Dashboard, Cards, Payables, and Reminders rank mixed obligations by their earliest known due date and keep the balance in the mixed bucket. Android schedules payment alerts for each distinct eligible date, including later dates when a prior obligation is overdue. Mixed-date alerts prompt the user to review the dated payment and omit an amount. A stable payment ID uses the card, due date, and reminder offset in an ID range separate from fees, expiry, and utilities. Native delivery suppresses a repeated same-day alert for the same card and due date after rescheduling. Date-only values are kept as calendar days. Relative EMI choices and card countdowns use the shared device calendar at resume, midnight, and timezone changes. Indian SMS timestamps keep their IST interpretation.

## Android SMS Review

The default type filter excludes card payment receipts, payment reminders, and statements. Use the type picker to include those categories or switch to a single **All** filter. **Restore default filters** restores the three exclusions. **Clear filters** allows all types. The first load after this update migrates a saved, unversioned All setting that matches the old type default. The previous storage format could not distinguish that default from an intentional All selection. Subsequent selections and recognizable custom type filters are retained.

Switching apps hides the review and keeps edited fields in memory. CardNest verifies the saved message and rechecks selected sources, wallets, transactions, transfers, installments, loans, and split continuity before restoring the draft. Related purchases, existing payments and refunds, FASTag funding, and transaction evidence use the same financial identity on capture and validation. Transfers, sources, and cards compare material fields. Wallet destinations recheck the current funding rules. An invalidated reference is cleared while unrelated edits remain. Approval requires a fresh review of the cleared choices. Responses from a retired foreground session cannot populate the reopened dialog. An enabled application lock still requires the existing PIN or biometric authentication. Sensitive confirmations are cleared when the app loses availability. Explicit closure, completion, dataset replacement, route departure, and Android process termination end the in-memory session.

A temporary inbox or review-verification failure keeps the draft in memory. Use **Retry review** to verify it again or **Discard draft** to end the session explicitly. The retained form stays hidden while CardNest is backgrounded, locked, or verifying the review. Changed wallet eligibility and financial links are rechecked against SQLite before approval becomes available. SMS approval, Reject, and Review later keep the foreground loader until their write and completion steps finish. A completed action owns only the popup session that started it.

## Corrective validation

The previous hosted run reported seven timezone test failures because its probe called an obsolete editor method. The probe now runs the public EMI calculations across six process timezones and a timezone change within one process. Tests also exercise persisted billing with both statement-day settings, delayed and failed loan commits, paid-installment edit rollback, and stale SMS suggestions and reconciliation targets.

Run results for the pushed commit are recorded by the [feature branch’s Android SMS Test APK workflow](https://github.com/actionanand/card-nest/actions/workflows/android-sms-test.yml?query=branch%3Afeature%2Fapp-ui-date-emi-review-improvements). Component tests exercise the foreground lock and draft lifecycle with controlled state. Physical Android Recent Apps, PIN, and biometric testing requires an available device.

The correction keeps CardNest 1.3.0, Backup UI Suite 22.3.4, AR Dropbox Sync 1.6.2, and Android SDK 26/36/36. It uses the existing SQLite schema, encrypted backups, Android-only SMS code, and zoneless Angular configuration.

The final focused review adds regression cases for persisted billing across a card-term and timezone change, wallet funding changes during suspension, retryable validation, delayed SMS writes, and a SQLite commit whose outcome cannot be verified. Payment group dropdowns use timestamp-aware local dates for saved groups and date-only formatting for entries. Source balance adjustments use a local timestamp date instead of the UTC substring.

Local validation passed 398 focused Angular tests across 17 suites. The final durable SMS decision guard was rechecked in 228 SMS tests, including its added regression. Seven targeted SQLite scenarios passed, and the 138 scenarios outside the selected filter were left to the normal hosted suite. Production browser validation verified the transaction filter, dark calendar and live format changes, a delayed route with the global overlay, and the synthetic December installment and due badges.

The first hosted run caught an EMI test fixture that crossed midnight in India but stayed on the same day in UTC. The fixture now crosses device-local midnight. The transaction suite passed all 20 tests in each of UTC, Asia/Kolkata, and America/Los_Angeles.

No physical Android device was connected. The previous API 35 software emulator had a WebView renderer failure, so the outstanding device checklist is the actual Recent Apps round trip with lock off, PIN and biometric unlock where supported, one resulting transaction after approval, the approval and decision loaders, stale popup ownership, and normal navigation, transaction save, and duplication loaders.

## Final follow-up validation

The review reproduced zero scheduled payment alerts on 5 January for obligations due 4 and 9 January, and an unchanged related purchase was cleared after an authorized SMS review resume. The prior loader had a slow status message and could cancel navigation, but a stalled storage operation offered no recovery controls in the modal.

The regression cases verify eligible reminders for 9 January, independent IDs for different dates, date deduplication, rescheduling after edits and payments, and urgency across all four financial views. SMS tests cover both an unchanged and a modified related purchase through backgrounding and unlock, and stored wallet, card, refund, transfer, and reconciliation changes. Loader tests cover a missing Android read response, a late read and a delayed commit, failed rollback, overlapping recovery ownership, approval while backgrounded, rapid duplication, and navigation cancellation. Local validation passed 293 focused tests across seven files and 24 targeted SQLite integration cases. The local SQLite filter excluded 122 cases. The hosted feature workflow records the full release validation.

ADB found no running Android emulator or device. The physical-device checklist above remains open, including the recovery instructions during a stalled write and after foreground authentication.
