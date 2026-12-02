# Spending Analytics

The Stats & Budget page has three sections: Overview, Spending analysis, and Budget. The existing overview continues to use the configured budget cycle. Spending analysis has a single Filters popup; draft changes take effect only after Apply. Reset resets the draft, while closing the popup discards draft edits.

## Periods

Calendar month boundaries are the first and last local calendar dates. Budget cycles use the configured cycle start day. Last 3, 6, and 12 month presets include the current partial month/cycle and preceding periods. Current and previous period comparisons use equal elapsed dates for an incomplete current period. Custom date boundaries are inclusive. Month ranges include both selected months; in cycle mode each selected month identifies the cycle's start month. All time begins at the earliest available consolidated spending date and includes the latest available date (or today when later). Dates use the device-local calendar and the global display date format.

## Filters

Category IDs, payment-source IDs, normalized text and currency are applied together to a single spending snapshot. Archived categories or sources remain available when retained history references them. Merchant/title and notes search is case-insensitive, whitespace-normalized literal substring matching; search text is not persisted. Selecting a category or merchant in its breakdown drills into the analysis filter. Relative period presets are recalculated when reopened; stable filters are persisted in local application preferences.

## Spending calculations

All expense totals use `CardNestStore.consolidatedSpending()`, backed by `projectConsolidatedSpending()`. Positive signed contributions are gross expenses; negative contributions are reductions; net spending is their signed sum. Payments, transfers and balance corrections are not new expenses. Wallet loads contribute their real funding debit only when the original transaction is unavailable; wallet purchases remain informational and are not added a second time. UPI Lite funded-principal reversals follow stored provenance. Monetary calculations use integer minor units and reports filter by one currency at a time.

Purchase count and average purchase amount include only positive source-transaction entries recognized by the shared purchase-payment rules. Retained funding entries and accounting reversals are not purchases. Monthly averages divide by every displayed period, including periods with zero spending. No previous-period percentage is calculated when the prior net amount is zero or negative; reports show `New spending` for a positive amount after zero and `N/A` when a percentage is not meaningful.

## Category, merchant and budget analysis

Category analytics use stored transaction category IDs and never rerun Category Rules or recategorize historical transactions. Merchant groups use normalized case and whitespace only; unrelated merchant names are not fuzzy-merged. Missing names are shown as Unknown merchant. Refunds are attributed only through the transaction's existing relationship/provenance metadata or their own stored merchant metadata.

Budget rows compare selected spending with today's configured INR monthly category limit. Historical limit snapshots are not stored, so multi-period remaining-budget values are not presented as historical facts. Categories without a configured limit show `No budget configured`.

## PDF export

The analysis view and PDF use the same immutable snapshot for totals, month rows, category rows, merchant rows and matching contributions. Export adds selected date range, period mode, category, source, currency and search filters. It calls the existing ExportService PDF delivery pipeline, preserving browser print/Save as PDF and Android native save/share. The existing HTML export escapes report titles, labels and all table cell content. The numerical monthly trend is included as a table; no canvas-only chart export is used.

## Architecture and limitations

`spending-analysis.ts` contains pure date resolution, filtering, aggregation, comparison and ExportDocument preparation. `SpendingAnalysisPanel` owns draft/applied filters and renders the snapshot. The existing financial projection remains the accounting authority; `CategorySpendingPage` remains the budget-limit editor. Source currency conversion is not inferred: choose one currency for each report. Informational consumer-wallet spending remains separate from consolidated expenses.
