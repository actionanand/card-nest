# Card Nest – Database Console Reference

Verified against `actionanand/card-nest`, branch `feature/12-wallets-fastag-clone-recharge`, commit `00800e70256edb9e58fcb439f83a4eebc5f16824` (2 December 2026), schema migration 20. This is a browser DevTools JavaScript reference, not a new application feature. The Android app has a separate private database; this guide only operates on the currently open web database.

## 1. Safety and setup

- Use the app UI for normal edits. The repository's inspection guide recommends read-only console access; its maintenance guide documents exceptional development-only writes. Direct writes bypass application validation and Angular signals.
- Before any write, create an encrypted Card Nest backup, close other Card Nest tabs and avoid concurrent edits, background imports or sync. Never share real transaction output or secrets. Do not query `card_secrets`.
- Use the same browser profile and site origin that contains your data. A localhost database is not the deployed site database, and neither is the Android database.
- Open Card Nest, wait until loaded, press F12 and select **Console** (main page execution context).
- Paste the setup block once per page session. After a reload, run it again. Do not open or close another database connection.

```js
await customElements.whenDefined('jeep-sqlite');
var cardNestSqlite = document.querySelector('jeep-sqlite');
if (!cardNestSqlite) throw new Error('Open the Card Nest web app first.');
if (!(await cardNestSqlite.isDBOpen({ database: 'cardnest', readonly: false })).result) {
  throw new Error('Card Nest database is not open.');
}
globalThis.cardNestQuery = async function (statement, values = []) {
  var result = await cardNestSqlite.query({
    database: 'cardnest',
    statement,
    values,
    readonly: false,
  });
  return result.values ?? [];
};
globalThis.cardNestRun = async function (statement, values = []) {
  var result = await cardNestSqlite.run({
    database: 'cardnest',
    statement,
    values,
    transaction: false,
  });
  await cardNestSqlite.saveToStore({ database: 'cardnest' });
  return result.changes?.changes ?? 0;
};
console.table(await cardNestQuery('PRAGMA user_version'));
console.table(
  await cardNestQuery(`SELECT json_extract('{"x":1}', '$.x') AS json_test,
  json_set('{"x":1}', '$.x', 2) AS json_write_test`),
);
```

The JSON probe must return `1` and `{"x":2}`. If JSON functions are unavailable, stop before using the queries below. The repository documents a JavaScript JSON parsing alternative for read-only inspection. `readonly: false` selects the existing connection; SELECT does not write data.

## Parking Memo (Schema 21)

Parking tables were added in migration 21 after the schema-20 baseline above. Run
these read-only queries after the setup block. Do not inspect full FASTag identifiers.

```js
console.table(
  await cardNestQuery(`SELECT id, archived,
  json_extract(payload,'$.ownerName') AS owner,
  json_extract(payload,'$.vehicleType') AS vehicle_type,
  json_extract(payload,'$.registrationNumber') AS registration,
  json_extract(payload,'$.displayName') AS name,
  json_extract(payload,'$.archiveDuration') AS archive_policy,
  json_extract(payload,'$.archiveDeadline') AS archive_deadline,
  fastag_source_id IS NOT NULL AS fastag_linked
  FROM parking_vehicles ORDER BY archived,updated_at DESC,id`),
);

console.table(
  await cardNestQuery(`SELECT id,vehicle_id,start_timestamp,
  json_extract(vehicle_snapshot,'$.displayName') AS original_vehicle,
  json_extract(vehicle_snapshot,'$.registrationNumber') AS original_registration,
  json_extract(payload,'$.placeName') AS place,
  json_extract(payload,'$.parkingLocation') AS location
  FROM parking_sessions WHERE active=1 ORDER BY start_timestamp DESC,id`),
);

console.table(
  await cardNestQuery(`SELECT id,vehicle_id,start_timestamp,
  closing_timestamp,charge_status,charge_source_type,
  json_extract(payload,'$.placeName') AS place
  FROM parking_sessions WHERE active=0
  ORDER BY closing_timestamp DESC,id DESC LIMIT 100`),
);

console.table(
  await cardNestQuery(`SELECT active,COUNT(*) AS records
  FROM parking_sessions GROUP BY active`),
);
console.table(await cardNestQuery('PRAGMA foreign_key_check'));
```

History survives vehicle deletion because `vehicle_id` becomes NULL and the original
snapshot remains. Charges reference existing financial records. Retention deletes only
completed parking sessions, never active sessions, vehicles or financial rows.

## 2. Reusable transaction query

The main ledger table `card_transactions` includes credit card and non-card payment-source transactions. The latter can have a NULL `card_id`; `payload.cardId` retains the actual source identifier. Merchant or title is `payload.merchant`; Notes is `payload.notes`. There is no general `description` field on CardTransaction. A real `description` exists on source transfers, separately.

```js
globalThis.cnTransactionSelect = `
  SELECT t.id, t.transaction_date AS date,
    json_extract(t.payload, '$.transactionTime') AS time,
    t.type, t.amount_minor / 100.0 AS amount, t.currency_code AS currency,
    json_extract(t.payload, '$.merchant') AS merchant,
    json_extract(t.payload, '$.notes') AS notes,
    c.name AS category, t.category_id,
    COALESCE(cc.nickname, json_extract(t.payload, '$.cardId')) AS source,
    t.created_at, t.updated_at
  FROM card_transactions t
  LEFT JOIN categories c ON c.id = t.category_id
  LEFT JOIN credit_cards cc ON cc.id = t.card_id`;
globalThis.cnTransactionOrder = `ORDER BY t.transaction_date DESC,
  COALESCE(json_extract(t.payload, '$.transactionTime'), '') DESC,
  t.created_at DESC, t.id DESC`;
globalThis.cnTextMatch = `(instr(lower(COALESCE(json_extract(t.payload, '$.merchant'), '')), lower(?)) > 0
  OR instr(lower(COALESCE(json_extract(t.payload, '$.notes'), '')), lower(?)) > 0)`;
globalThis.cnMonthBounds = function (date = new Date()) {
  const iso = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return [
    iso(new Date(date.getFullYear(), date.getMonth(), 1)),
    iso(new Date(date.getFullYear(), date.getMonth() + 1, 1)),
  ];
};
```

Run this block after the setup. Subsequent examples reuse these variables. `instr(lower(...),lower(?))` matches literal substrings without treating `%` or `_` as wildcards. SQLite's built-in `lower()` is reliably ASCII case-insensitive (e.g. `XXXX` vs `xxxx`), not full Unicode case folding. Money is stored as minor units: 125000 INR = 1250.00. Keep currencies separate when totaling.

## 3. Read-only transaction recipes

### Last 10 transactions with title OR notes containing `xxxx` and category Other

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.category_id = ? AND ${cnTextMatch}
   ${cnTransactionOrder} LIMIT 10`,
    ['other', 'xxxx', 'xxxx'],
  ),
);
```

### Last 10 with merchant/title only

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.category_id = ?
   AND instr(lower(COALESCE(json_extract(t.payload,'$.merchant'),'')), lower(?)) > 0
   ${cnTransactionOrder} LIMIT 10`,
    ['other', 'xxxx'],
  ),
);
```

### All matching rows (no limit)

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.category_id = ? AND ${cnTextMatch}
   ${cnTransactionOrder}`,
    ['other', 'xxxx', 'xxxx'],
  ),
);
```

### Current calendar month (device/browser local date)

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.transaction_date >= ? AND t.transaction_date < ?
   ${cnTransactionOrder}`,
    cnMonthBounds(),
  ),
);
```

Uses a half-open interval (first day inclusive, first day of next month exclusive); this is a calendar month, not a card statement cycle.

### Current month with a particular category and text

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.transaction_date >= ? AND t.transaction_date < ?
   AND t.category_id = ? AND ${cnTextMatch} ${cnTransactionOrder}`,
    [...cnMonthBounds(), 'indulgences', 'yyyyy', 'yyyyy'],
  ),
);
```

### Specific day, with optional category and text

```js
console.table(
  await cardNestQuery(`${cnTransactionSelect} WHERE t.transaction_date = ? ${cnTransactionOrder}`, [
    '2026-11-28',
  ]),
);
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.transaction_date = ? AND t.category_id = ?
   AND ${cnTextMatch} ${cnTransactionOrder}`,
    ['2026-11-28', 'other', 'xxxx', 'xxxx'],
  ),
);
```

### Date range / previous month / all purchases

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.transaction_date >= ? AND t.transaction_date < ?
   ${cnTransactionOrder}`,
    ['2026-11-01', '2026-12-01'],
  ),
);
var previous = new Date();
previous.setDate(1);
previous.setMonth(previous.getMonth() - 1);
console.table(
  await cardNestQuery(
    `${cnTransactionSelect} WHERE t.transaction_date >= ? AND t.transaction_date < ?
   AND t.type = 'PURCHASE' ${cnTransactionOrder}`,
    cnMonthBounds(previous),
  ),
);
```

### Category list, count and gross purchase total

```js
console.table(
  await cardNestQuery(`SELECT id,name,applies_to,archived FROM categories ORDER BY name`),
);
console.table(
  await cardNestQuery(
    `
  SELECT c.name AS category, t.currency_code AS currency, COUNT(*) AS transactions,
    SUM(t.amount_minor)/100.0 AS gross_purchases
  FROM card_transactions t JOIN categories c ON c.id=t.category_id
  WHERE t.transaction_date >= ? AND t.transaction_date < ? AND t.type='PURCHASE'
  GROUP BY c.id,c.name,t.currency_code ORDER BY gross_purchases DESC`,
    cnMonthBounds(),
  ),
);
```

Gross purchases are not net expenses or exact dashboard totals: refunds, split groups, wallet movements and other accounting rules are handled by the app.

## 4. Bulk correction: `xxxx` / Other → `yyyyy` / Indulgences

This workflow updates ordinary **PURCHASE** rows only, safely preserving amount, currency, date, source, attachments and other payload fields. It intentionally stops if any matching row is linked to wallet funding/returns, splits, refunds/adjustments, EMI, recurring transactions, or transfers. Edit those through the app's existing workflows. It does not update wallet purchases or transfer descriptions; see section 5. Do not use this as a general-purpose ledger editor.

Choose the intended field explicitly: `merchant` (Merchant or title) or `notes` (Notes). The following replaces the entire selected field with `yyyyy`, including when the previous field contains other text. It leaves the other field unchanged. If you meant substring replacement, see the optional variant below. Preview first; the 10-row limit from section 3 must NOT limit the correction.

### 4.1 Preview all rows and identify unsafe cases

```js
var correction = {
  field: 'merchant',
  find: 'xxxx',
  replacement: 'yyyyy',
  from: 'other',
  to: 'indulgences',
};
if (
  !['merchant', 'notes'].includes(correction.field) ||
  !correction.find.trim() ||
  !correction.replacement.trim()
)
  throw new Error('Invalid correction');
var cnCorrectionPath = '$.' + correction.field;
var cnCorrectionCategories = await cardNestQuery(
  'SELECT id,name,applies_to,archived FROM categories WHERE id IN (?,?)',
  [correction.from, correction.to],
);
console.table(cnCorrectionCategories);
if (
  correction.from === correction.to ||
  !cnCorrectionCategories.some((c) => c.id === correction.from) ||
  !cnCorrectionCategories.some(
    (c) => c.id === correction.to && c.archived === 0 && ['BOTH', 'EXPENSE'].includes(c.applies_to),
  )
) {
  throw new Error('Invalid or unavailable category');
}
var cnCorrectionRisk = `(
  t.type <> 'PURCHASE'
  OR COALESCE(json_extract(t.payload,'$.categoryId'),'') <> t.category_id
  OR COALESCE(json_extract(t.payload,'$.paymentMethod'),'') = 'WALLET_LOADING'
  OR COALESCE(json_extract(t.payload,'$.relatedTransactionId'),'') <> ''
  OR COALESCE(json_extract(t.payload,'$.splitGroupId'),'') <> ''
  OR COALESCE(json_extract(t.payload,'$.recurringRuleId'),'') <> ''
  OR COALESCE(json_extract(t.payload,'$.emiPlanId'),'') <> ''
  OR EXISTS(SELECT 1 FROM transaction_links l WHERE l.transaction_id=t.id OR l.related_transaction_id=t.id)
  OR EXISTS(SELECT 1 FROM transaction_split_members m WHERE m.transaction_id=t.id)
  OR EXISTS(SELECT 1 FROM emi_plans e WHERE e.transaction_id=t.id)
  OR EXISTS(SELECT 1 FROM consumer_wallet_events w WHERE w.source_transaction_id=t.id)
  OR EXISTS(SELECT 1 FROM consumer_wallet_return_links w WHERE w.existing_bank_transaction_id=t.id)
  OR EXISTS(SELECT 1 FROM source_transfers s WHERE s.payment_transaction_id=t.id)
)`;
var cnCorrectionWhere = `t.category_id=? AND instr(lower(COALESCE(json_extract(t.payload,?),'')),lower(?)) > 0`;
var cnCorrectionPreview = await cardNestQuery(
  `
  SELECT t.id,t.transaction_date,t.type,t.amount_minor/100.0 AS amount,t.currency_code,
    json_extract(t.payload,?) AS old_text,t.category_id,t.updated_at,t.payload,
    CASE WHEN ${cnCorrectionRisk} THEN 1 ELSE 0 END AS needs_app_edit
  FROM card_transactions t WHERE ${cnCorrectionWhere} ${cnTransactionOrder}`,
  [cnCorrectionPath, correction.from, cnCorrectionPath, correction.find],
);
console.table(
  cnCorrectionPreview.map(({ payload, ...row }) => ({
    ...row,
    new_text: correction.replacement,
    new_category: correction.to,
  })),
);
console.log(
  'Matched:',
  cnCorrectionPreview.length,
  'Requires app editing:',
  cnCorrectionPreview.filter((r) => r.needs_app_edit).length,
);
```

Review the table and category IDs. The full payload is retained privately in the console variable for a stale-data check; it is not printed. If you meant notes, change `field: 'notes'` and rerun the entire preview. The two text fields are not interchangeable.

### 4.2 Apply the reviewed correction

Only run after taking a backup and reviewing every match. This uses a single SQL UPDATE (atomic at SQLite statement level). A snapshot check ensures that if a selected row has disappeared, changed, or is now linked, the whole statement updates zero rows. Newly matching rows not in the reviewed snapshot are not included; rerun preview if needed.

```js
if (!cnCorrectionPreview.length) throw new Error('Nothing to update');
if (cnCorrectionPreview.some((r) => r.needs_app_edit))
  throw new Error('Linked or unsupported rows: use app UI; no rows updated');
if (!confirm(`Update ${cnCorrectionPreview.length} reviewed purchases?`))
  throw new Error('Cancelled');
var cnSnapshot = JSON.stringify(
  cnCorrectionPreview.map((r) => ({ id: r.id, payload: r.payload, updated_at: r.updated_at })),
);
var cnNow = new Date().toISOString();
var cnUpdated = await cardNestRun(
  `
  UPDATE card_transactions
  SET category_id=?, payload=json_set(payload, ?, ?, '$.categoryId', ?, '$.updatedAt', ?), updated_at=?
  WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
    AND (SELECT COUNT(*) FROM card_transactions t JOIN json_each(?) s
         ON t.id=json_extract(s.value,'$.id')
         AND t.payload=json_extract(s.value,'$.payload')
         AND t.updated_at=json_extract(s.value,'$.updated_at')
         WHERE ${cnCorrectionWhere} AND NOT ${cnCorrectionRisk}) = ?
    AND EXISTS(SELECT 1 FROM categories WHERE id=? AND archived=0 AND applies_to IN ('BOTH','EXPENSE'))`,
  [
    correction.to,
    cnCorrectionPath,
    correction.replacement,
    correction.to,
    cnNow,
    cnNow,
    cnSnapshot,
    cnSnapshot,
    correction.from,
    cnCorrectionPath,
    correction.find,
    cnCorrectionPreview.length,
    correction.to,
  ],
);
console.log('Reported updated rows:', cnUpdated, 'Expected:', cnCorrectionPreview.length);
```

Do not blindly retry if saving fails or reported changes differ: inspect the actual rows first. `cardNestRun` saves the database to IndexedDB. Verify the reviewed IDs, not simply a count of all rows containing the new text.

### 4.3 Verify, then reload

```js
console.table(
  await cardNestQuery(
    `${cnTransactionSelect}
  WHERE t.id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) ${cnTransactionOrder}`,
    [cnSnapshot],
  ),
);
console.table(
  await cardNestQuery(`SELECT id FROM card_transactions
  WHERE category_id <> COALESCE(json_extract(payload,'$.categoryId'),'')`),
);
console.table(await cardNestQuery('PRAGMA integrity_check'));
console.table(await cardNestQuery('PRAGMA foreign_key_check'));
```

Expected: each selected row has the new text/category, integrity check = `ok`, foreign-key check = no rows, and no newly introduced category mismatch. Reload the application after successful persistence. If anything is unexpected, use the app's encrypted backup restore workflow rather than making speculative repairs.

**Optional substring-only replacement:** If you want `Shop xxxx order` → `Shop yyyyy order` instead of replacing the entire title, preview the transformed field first. SQLite `replace(original, 'xxxx', 'yyyyy')` is case-sensitive, unlike the search above. Do not use it for mixed-case values without adjusting and testing the matching logic. The default guarded recipe deliberately replaces the whole chosen field, not every occurrence in both fields.

## 5. All activities, including wallet events and transfers (read-only)

The Transactions screen combines ledger transactions with consumer-wallet events and can group split payments. Transfers have separate presentation. The following raw row view is useful for auditing, not an exact reproduction of grouped UI or expense totals. It omits funded-load wallet mirror events because the main ledger already contains the funding debit (consistent with the ALL-source activity projection). It includes source transfers as a separate kind; a card-settlement transfer can correspond to a ledger payment. Do not total these rows as expenses. The separate Bank Activity feature is covered below.

```js
globalThis.cnActivities = `WITH activities AS (
  SELECT 'TRANSACTION' AS kind,t.id,t.transaction_date AS date,
    COALESCE(json_extract(t.payload,'$.transactionTime'),'') AS time,t.type AS event_type,
    t.amount_minor/100.0 AS amount,t.currency_code AS currency,t.category_id,
    json_extract(t.payload,'$.merchant') AS description,json_extract(t.payload,'$.notes') AS notes,
    COALESCE(cc.nickname,json_extract(t.payload,'$.cardId')) AS source,t.created_at
  FROM card_transactions t LEFT JOIN credit_cards cc ON cc.id=t.card_id
  UNION ALL
  SELECT 'WALLET_EVENT',w.id,w.event_date,COALESCE(w.event_time,''),w.event_type,
    w.amount_minor/100.0,'INR',w.category_id,w.merchant,
    COALESCE(w.notes,json_extract(w.payload,'$.memo')),
    COALESCE(cw.nickname,cw.custom_name,cw.provider_id),w.created_at
  FROM consumer_wallet_events w JOIN consumer_wallets cw ON cw.id=w.wallet_id
  WHERE w.event_type <> 'FUNDED_LOAD'
  UNION ALL
  SELECT 'TRANSFER',s.id,s.transfer_date,COALESCE(json_extract(s.payload,'$.transferTime'),''),s.kind,
    s.amount_minor/100.0,json_extract(s.payload,'$.currencyCode'),NULL,
    json_extract(s.payload,'$.description'),json_extract(s.payload,'$.notes'),s.from_source_id,s.created_at
  FROM source_transfers s
) SELECT a.*,c.name AS category FROM activities a LEFT JOIN categories c ON c.id=a.category_id`;
globalThis.cnActivityOrder = 'ORDER BY a.date DESC,a.time DESC,a.created_at DESC,a.id DESC';
```

### All activities in current month

```js
console.table(
  await cardNestQuery(
    `${cnActivities}
  WHERE a.date>=? AND a.date<? ${cnActivityOrder}`,
    cnMonthBounds(),
  ),
);
```

### Particular day with category Other and containing text

```js
console.table(
  await cardNestQuery(
    `${cnActivities}
  WHERE a.date=? AND a.category_id=? AND
    (instr(lower(COALESCE(a.description,'')),lower(?))>0 OR instr(lower(COALESCE(a.notes,'')),lower(?))>0)
  ${cnActivityOrder}`,
    ['2026-11-28', 'other', 'xxxx', 'xxxx'],
  ),
);
```

### Current month with category and/or text

```js
console.table(
  await cardNestQuery(
    `${cnActivities}
  WHERE a.date>=? AND a.date<? AND a.category_id=? ${cnActivityOrder}`,
    [...cnMonthBounds(), 'indulgences'],
  ),
);
console.table(
  await cardNestQuery(
    `${cnActivities}
  WHERE a.date>=? AND a.date<? AND
    (instr(lower(COALESCE(a.description,'')),lower(?))>0 OR instr(lower(COALESCE(a.notes,'')),lower(?))>0)
  ${cnActivityOrder}`,
    [...cnMonthBounds(), 'xxxx', 'xxxx'],
  ),
);
```

Transfers have no category in this schema and are excluded by a category filter. To inspect all wallet events including funding mirrors, query the wallet table directly:

```js
console.table(
  await cardNestQuery(
    `SELECT w.id,w.event_date,w.event_time,w.event_type,
  w.amount_minor/100.0 AS amount,w.balance_delta_minor/100.0 AS balance_change,
  w.merchant,w.notes,c.name AS category,w.source_transaction_id,w.funding_source_kind_v2
  FROM consumer_wallet_events w LEFT JOIN categories c ON c.id=w.category_id
  WHERE w.event_date>=? AND w.event_date<? ORDER BY w.event_date DESC,w.event_time DESC,w.created_at DESC`,
    cnMonthBounds(),
  ),
);
```

### Separate Bank Activity screen

`bank_activity_events` is a separate bank-observation model, without a transaction category or description field in its event type. Do not treat observations as ledger expenses or attempt to categorize them with transaction UPDATEs.

```js
console.table(
  await cardNestQuery(
    `SELECT e.id,e.activity_date,e.direction,e.origin,e.verification,p.bank_name
  FROM bank_activity_events e JOIN bank_activity_profiles p ON p.id=e.profile_id
  WHERE e.activity_date>=? AND e.activity_date<? ORDER BY e.activity_date DESC,e.created_at DESC`,
    cnMonthBounds(),
  ),
);
```

## 6. Useful database diagnostics

```js
console.table(
  await cardNestQuery(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ),
);
console.table(await cardNestQuery('PRAGMA table_info(card_transactions)'));
console.table(await cardNestQuery('PRAGMA foreign_key_list(card_transactions)'));
console.table(await cardNestQuery('PRAGMA integrity_check'));
console.table(await cardNestQuery('PRAGMA foreign_key_check'));
```

`cardNestQuery is not defined` after reload: rerun sections 1 and 2 (and section 5 setup for activity recipes). `No available connection`: check that the app is initialized and use the existing read/write connection, not a new connection.

## 7. Repository references

All references pinned to the reviewed commit:

- [Backend data maintenance](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/documentation/BACKEND_DATA_MAINTENANCE.md)
- [Web SQLite and IndexedDB inspection](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/documentation/WEB_SQLITE_INDEXEDDB_INSPECTION.md)
- [Database schema](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/documentation/DATABASE_SCHEMA.md)
- [SQLite architecture](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/documentation/SQLITE.md)
- [Migrations](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/src/app/core/data/migrations.ts)
- [Domain models](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/src/app/core/models/domain.ts)
- [Default categories](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/src/app/core/data/default-categories.json)
- [Transaction write safeguards](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/src/app/core/services/card-nest-store.ts#L4025-L4140)
- [Activity projection](https://github.com/actionanand/card-nest/blob/00800e70256edb9e58fcb439f83a4eebc5f16824/src/app/features/transactions/transactions.ts#L1243-L1313)

The examples are based on the reviewed repository; no real database has been accessed or modified. Recheck schema and category IDs after future migrations.

Validation: the guarded bulk UPDATE and combined activity SELECT were exercised against a synthetic SQLite schema with matching, nonmatching, stale and linked transactions. The live jeep-sqlite browser adapter and real user data were not tested.
