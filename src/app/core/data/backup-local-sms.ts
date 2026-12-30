// Keep verified local SMS decisions across a replacement only if their target
// retains the same financial identity. The shared SQL runs in both restore transactions.
const targets = [
  [
    'card_transactions',
    "json_array(COALESCE(card_id,json_extract(payload,'$.cardId')),type,amount_minor,currency_code,transaction_date,json_extract(payload,'$.transactionTime'),json_extract(payload,'$.reference'))",
  ],
  [
    'source_transfers',
    "json_array(from_source_id,to_source_id,payment_transaction_id,kind,transfer_date,amount_minor,json_extract(payload,'$.reference'))",
  ],
  [
    'consumer_wallet_events',
    "json_array(wallet_id,event_type,event_date,amount_minor,balance_delta_minor,json_extract(payload,'$.reference'))",
  ],
  [
    'source_balance_adjustments',
    'json_array(source_id,reason,previous_minor,new_minor,correction_minor,created_at)',
  ],
  ['emi_installments', 'json_array(emi_plan_id,due_date,principal_minor,interest_minor)'],
  [
    'loan_commitments',
    "json_array(json_extract(payload,'$.name'),json_extract(payload,'$.installmentMinor'),json_extract(payload,'$.nextDueDate'))",
  ],
  ['statements', 'json_array(card_id,cycle_end_date)'],
  ['credit_cards', 'json_array(issuer_name,last_digits,network,created_at)'],
] as const;

const targetsView = targets
  .map(
    ([table, identity]) =>
      "SELECT '" + table + "' AS source, id, " + identity + ' AS identity FROM ' + table,
  )
  .join(' UNION ALL ');

export const STAGE_LOCAL_SMS_BINDINGS = [
  'CREATE TEMP VIEW cardnest_sms_restore_targets AS ' + targetsView,
  'CREATE TEMP TABLE cardnest_sms_restore_bindings AS SELECT c.id, c.transaction_id, COALESCE(r.target_id,c.transaction_id) AS target_id ' +
    "FROM sms_candidates c LEFT JOIN sms_reconciliation r ON r.candidate_id=c.id WHERE c.state IN ('IMPORTED','MATCHED_EXISTING')",
  'CREATE TEMP TABLE cardnest_sms_restore_verified AS SELECT b.id, t.source, t.identity ' +
    'FROM cardnest_sms_restore_bindings b JOIN cardnest_sms_restore_targets t ON t.id=b.target_id ' +
    "AND (b.transaction_id IS NULL OR t.source='card_transactions') GROUP BY b.id HAVING COUNT(*)=1",
  'CREATE UNIQUE INDEX cardnest_sms_restore_bindings_id ON cardnest_sms_restore_bindings(id)',
  'CREATE UNIQUE INDEX cardnest_sms_restore_verified_id ON cardnest_sms_restore_verified(id)',
];

export const RECONCILE_LOCAL_SMS_BINDINGS = [
  'CREATE TEMP TABLE cardnest_sms_restore_retained AS SELECT b.id,b.transaction_id FROM cardnest_sms_restore_bindings b ' +
    'JOIN cardnest_sms_restore_verified v ON v.id=b.id JOIN cardnest_sms_restore_targets t ' +
    'ON t.id=b.target_id AND t.source=v.source AND t.identity=v.identity ' +
    'WHERE b.transaction_id IS NULL OR b.transaction_id=b.target_id',
  'CREATE UNIQUE INDEX cardnest_sms_restore_retained_id ON cardnest_sms_restore_retained(id)',
  'UPDATE sms_candidates SET transaction_id=(SELECT r.transaction_id FROM cardnest_sms_restore_retained r WHERE r.id=sms_candidates.id) ' +
    'WHERE id IN (SELECT id FROM cardnest_sms_restore_retained)',
  "UPDATE sms_candidates SET state=CASE WHEN payload IS NULL THEN 'ERROR' ELSE 'PENDING' END, transaction_id=NULL, " +
    "read_at=NULL, decision='RESTORE_REVIEW_REQUIRED' WHERE id IN (SELECT id FROM cardnest_sms_restore_bindings) " +
    'AND id NOT IN (SELECT id FROM cardnest_sms_restore_retained)',
  "UPDATE sms_reconciliation SET target_id=NULL,decision='RESTORE_REVIEW_REQUIRED' WHERE candidate_id IN (SELECT id FROM cardnest_sms_restore_bindings) " +
    'AND candidate_id NOT IN (SELECT id FROM cardnest_sms_restore_retained)',
  'DROP TABLE cardnest_sms_restore_retained',
  'DROP TABLE cardnest_sms_restore_verified',
  'DROP TABLE cardnest_sms_restore_bindings',
  'DROP VIEW cardnest_sms_restore_targets',
];
