# CardNest display and review workflows

## Dates and payment badges

Choose a date format in **Settings → Appearance**. The default is DD-MM-YYYY. The shared date picker displays this format, allows calendar selection or validated manual entry, and keeps ISO dates in forms and SQLite. Optional date fields can be cleared. Date-only fields are displayed without a timezone conversion. Timestamp displays resolve their calendar day using the applicable timezone, including the India time used for SMS events. Month headings and machine-readable dates keep their respective formats. The same preference is used for bank activity, wallet passes, utility history and its confirmations, payment breakdowns, SMS dates, and human-readable report exports.

Choose **Payment due display** in Appearance for **Days left** or **Relative due date**. The Cards, Dashboard, Reminders, and Payables views use the same countdown wording. In Relative due date mode, one day past due reads **Due yesterday** and two days past due reads **Overdue by 2 days**. Urgency and the actual payment date remain available, and settled obligations show their settlement or no-due status. The shared calendar clock refreshes dates after midnight and when the app returns to the foreground.

The Transactions filter dialog keeps Clear filters above Cancel and Apply. Cancel discards the current draft.

## Foreground loading

CardNest mounts one modal loading overlay at the app root. Each foreground action holds an independent token through completion or failure. Router navigation owns a token from start to the first destination render. Destinations that await data take separate tokens so navigation completion does not uncover a partially loaded page. A 75 ms display threshold prevents a flash for fast operations. The submission guard starts immediately and stays active until the operation completes. Card and loan editors await SQLite before closing or reporting success. Bank discovery, wallet return previews, and asynchronous settings saves participate in the same progress ownership. A navigation that is waiting for the transaction discard confirmation temporarily suspends its overlay.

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

## Android SMS Review

The default type filter excludes card payment receipts, payment reminders, and statements. Use the type picker to include those categories or switch to a single **All** filter. **Restore default filters** restores the three exclusions. **Clear filters** allows all types. The first load after this update migrates a saved, unversioned All setting that matches the old type default. The previous storage format could not distinguish that default from an intentional All selection. Subsequent selections and recognizable custom type filters are retained.

Switching apps hides the review and keeps edited fields in memory. CardNest verifies the saved message and rechecks selected sources, wallets, transactions, transfers, installments, loans, and split continuity before restoring the draft. An invalidated reference is cleared while unrelated edits remain. Approval requires a fresh review of the cleared choices. Responses from a retired foreground session cannot populate the reopened dialog. An enabled application lock still requires the existing PIN or biometric authentication. Sensitive confirmations are cleared when the app loses availability. Explicit closure, completion, dataset replacement, route departure, and Android process termination end the in-memory session.

## Corrective validation

The previous hosted run reported seven timezone test failures because its probe called an obsolete editor method. The probe now runs the public EMI calculations across six process timezones and a timezone change within one process. Tests also exercise persisted billing with both statement-day settings, delayed and failed loan commits, paid-installment edit rollback, and stale SMS suggestions and reconciliation targets.

Run results for the pushed commit are recorded by the [feature branch’s Android SMS Test APK workflow](https://github.com/actionanand/card-nest/actions/workflows/android-sms-test.yml?query=branch%3Afeature%2Fapp-ui-date-emi-review-improvements). Component tests exercise the foreground lock and draft lifecycle with controlled state. Physical Android Recent Apps, PIN, and biometric testing requires an available device.

The correction keeps CardNest 1.3.0, Backup UI Suite 22.3.4, AR Dropbox Sync 1.6.2, and Android SDK 26/36/36. It uses the existing SQLite schema, encrypted backups, Android-only SMS code, and zoneless Angular configuration.
