// The Android SQLite JSON exporter fails when a newer migration makes the SQL text
// longer than the table definition it cached. Exporting the application tables directly
// avoids that native substring bug and also gives CardNest a stable, plugin-independent
// backup format.
export const BACKUP_TABLES = [
  'app_preferences',
  'categories',
  'credit_cards',
  'card_relationship_groups',
  'card_relationship_members',
  'card_benefits',
  'card_important_links',
  'card_secrets',
  'card_transactions',
  'transaction_links',
  'transaction_split_groups',
  'transaction_split_members',
  'statements',
  'recurring_rules',
  'attachments',
  'emi_plans',
  'emi_installments',
  'loan_commitments',
  'monthly_income',
  'category_limits',
  'category_catalog_state',
  'category_catalog_conflicts',
  'utility_profiles',
  'mobile_recharges',
  'tv_profiles',
  'tv_recharges',
  'lpg_events',
  'bank_activity_profiles',
  'bank_activity_events',
  'bank_activity_candidates',
  'sms_candidates',
  'sms_reconciliation',
  'sms_sync_state',
  'source_transfers',
  'source_balance_adjustments',
  'consumer_wallets',
  'consumer_wallet_events',
  'consumer_wallet_event_allocations',
  'consumer_wallet_return_links',
  'consumer_wallet_credit_provenance',
  'consumer_wallet_credit_provenance_segments',
  'consumer_wallet_expense_reversals',
  'consumer_wallet_split_members',
  'parking_vehicles',
  'parking_sessions',
] as const;

// A local writer must stop if another connection replaces the ledger underneath it.
export const BACKUP_DATASET_EPOCH = 'backup_native_dataset_epoch';

// These credentials and security controls belong to the device receiving a restore.
export const DEVICE_BACKUP_PREFERENCES = new Set([
  'security_pin_hash',
  'security_lock_on_background',
  'security_biometric_unlock',
  'card_secret_master_key_v1',
  'sms_review_filters',
  'sms_swipe_actions_enabled',
  'bank_activity_discovery_cursor',
  BACKUP_DATASET_EPOCH,
]);

export const BACKUP_FORMAT = 'cardnest-portable-sqlite';
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_ROW_CHAR_LIMIT = 16 * 1024 * 1024;

export const LOCAL_BACKUP_PREFERENCE_PREFIX = 'sms_purchase_review:';
export const LOCAL_BACKUP_PREFERENCE_SQL = [
  ...[...DEVICE_BACKUP_PREFERENCES].map((key) => "key='" + key + "'"),
  'substr(key,1,' +
    LOCAL_BACKUP_PREFERENCE_PREFIX.length +
    ")='" +
    LOCAL_BACKUP_PREFERENCE_PREFIX +
    "'",
].join(' OR ');

// Retain the table slots for compatibility with older .bkcn archives.
export const LOCAL_BACKUP_TABLES: ReadonlySet<string> = new Set([
  'sms_candidates',
  'sms_reconciliation',
  'sms_sync_state',
  'bank_activity_candidates',
]);
export const PROTECTED_CARD_RESTORE_NOTICE =
  'Protected card numbers and security codes saved on this device will be cleared by this restore. Re-enter them afterward.';

// CASE short-circuits before accessing malformed JSON. Classification uses the same
// non-empty FASTag source ID as ConsumerWalletService and treats JSON null as absent.
export const CLASSIFY_BACKUP_WALLET = [
  'WITH wallet(archived,payload) AS (VALUES (?,?))',
  'SELECT CASE',
  "WHEN archived IS NULL OR archived NOT IN ('0','1') OR COALESCE(json_valid(payload),0)=0 THEN -1",
  "WHEN json_type(payload)<>'object' OR COALESCE(json_type(payload,'$.fastagSourceId'),'null') NOT IN ('null','text') THEN -1",
  "WHEN archived='0' AND COALESCE(json_extract(payload,'$.fastagSourceId'),'')='' THEN 1",
  'ELSE 0 END AS active_regular FROM wallet',
].join(' ');

export const RECONCILE_SPLIT_GROUPS = [
  'UPDATE transaction_split_groups SET anchor_transaction_id=(SELECT transaction_id FROM transaction_split_members WHERE group_id=transaction_split_groups.id ORDER BY transaction_id LIMIT 1) WHERE anchor_transaction_id IS NULL',
  "UPDATE transaction_split_groups SET currency_code=COALESCE((SELECT currency_code FROM card_transactions WHERE id=anchor_transaction_id),'INR'),updated_at=created_at WHERE updated_at=''",
];

export const BACKUP_RECEIPT_HEADER = '^data:[A-Za-z0-9!#$&^_.+*-]+/[A-Za-z0-9!#$&^_.+*-]+;base64$';
