// Shared SQL for browser and Android headless category reconciliation.
export const CATEGORY_CATALOG_SQL = {
  version: "SELECT encrypted_value FROM app_preferences WHERE key='category_catalog_version'",
  initial: "SELECT encrypted_value FROM app_preferences WHERE key='initial_data_state'",
  categories: 'SELECT * FROM categories ORDER BY id',
  states: 'SELECT * FROM category_catalog_state',
  budgets: 'SELECT * FROM category_limits WHERE category_id IN (?,?) ORDER BY category_id',
  conflict:
    'INSERT OR IGNORE INTO category_catalog_conflicts(id,category_id,details,created_at) VALUES(?,?,?,?)',
  moveBudget: 'UPDATE category_limits SET category_id=? WHERE category_id=?',
  moveTransaction:
    "UPDATE card_transactions SET category_id=?,payload=json_set(payload,'$.categoryId',?) WHERE category_id=?",
  moveRule:
    "UPDATE recurring_rules SET payload=json_set(payload,'$.categoryId',?) WHERE json_valid(payload) AND json_extract(payload,'$.categoryId')=?",
  moveDraft:
    "UPDATE app_preferences SET encrypted_value=json_set(encrypted_value,'$.category',?,'$.categoryUnavailable',json('true')) WHERE key LIKE 'sms_purchase_review:%' AND CASE WHEN json_valid(encrypted_value) THEN json_extract(encrypted_value,'$.category')=? ELSE 0 END",
  moveState: 'UPDATE category_catalog_state SET category_id=? WHERE category_id=?',
  remove: 'DELETE FROM categories WHERE id=?',
  rename: 'UPDATE categories SET name=? WHERE id=?',
  add: 'INSERT INTO categories(id,name,icon,colour,applies_to,archived) VALUES(?,?,?,?,?,0)',
  upsertState:
    'INSERT INTO category_catalog_state(canonical_id,category_id,deleted) VALUES(?,?,?) ON CONFLICT(canonical_id) DO UPDATE SET category_id=excluded.category_id,deleted=excluded.deleted',
  saveVersion:
    "INSERT INTO app_preferences(key,encrypted_value) VALUES('category_catalog_version',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value",
} as const;

export const CATEGORY_CONFLICT_STRATEGY =
  'Retained category budget wins; otherwise the merged budget is retained. Original settings preserved here.';
