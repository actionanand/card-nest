import { RECONCILE_BANK_ACTIVITY_LATEST } from './bank-activity-latest';

export interface DatabaseMigration {
  readonly version: number;
  readonly statements: readonly string[];
}

export const PARKING_RETENTION_SQL = `DELETE FROM parking_sessions WHERE active=0 AND id IN (
  SELECT id FROM parking_sessions WHERE active=0 ORDER BY closing_timestamp DESC,id DESC LIMIT -1 OFFSET ?
)`;

export const CLASSIFY_LEGACY_ADJUSTMENTS = `UPDATE card_transactions SET payload=json_set(payload,'$.adjustmentPurpose',CASE WHEN EXISTS (
        SELECT 1 FROM sms_candidates c JOIN sms_reconciliation r ON r.candidate_id=c.id
        JOIN transaction_links l ON l.transaction_id=card_transactions.id AND l.relationship_type='ADJUSTMENT'
        WHERE card_transactions.id='sms-adjustment-'||c.id AND l.related_transaction_id=c.transaction_id
          AND r.target_id=c.transaction_id AND r.decision='ADJUST_BALANCE'
          AND c.state IN ('IMPORTED','MATCHED_EXISTING')
      ) THEN 'BALANCE_RECONCILIATION' ELSE 'LEGACY_MANUAL' END)
      WHERE type='ADJUSTMENT' AND json_valid(payload) AND json_extract(payload,'$.adjustmentPurpose') IS NULL`;

export const DATABASE_MIGRATIONS: readonly DatabaseMigration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS app_preferences (key TEXT PRIMARY KEY NOT NULL, encrypted_value TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS credit_cards (id TEXT PRIMARY KEY NOT NULL, nickname TEXT NOT NULL, issuer_name TEXT NOT NULL, last_digits TEXT NOT NULL CHECK(length(last_digits) IN (4, 5)), encrypted_full_number TEXT, network TEXT NOT NULL, payload TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL COLLATE NOCASE UNIQUE, icon TEXT NOT NULL, colour TEXT, applies_to TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0)`,
      `CREATE TABLE IF NOT EXISTS card_transactions (id TEXT PRIMARY KEY NOT NULL, card_id TEXT, category_id TEXT NOT NULL, type TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0), currency_code TEXT NOT NULL, transaction_date TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE SET NULL, FOREIGN KEY(category_id) REFERENCES categories(id))`,
      `CREATE TABLE IF NOT EXISTS statements (id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, cycle_start_date TEXT NOT NULL, cycle_end_date TEXT NOT NULL, statement_date TEXT NOT NULL, due_date TEXT NOT NULL, payload TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS recurring_rules (id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, next_occurrence_date TEXT, status TEXT NOT NULL, payload TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY NOT NULL, transaction_id TEXT NOT NULL, private_path TEXT NOT NULL, encrypted_metadata TEXT NOT NULL, FOREIGN KEY(transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_transactions_card_date ON card_transactions(card_id, transaction_date)`,
      `CREATE INDEX IF NOT EXISTS idx_transactions_category ON card_transactions(category_id)`,
      `CREATE INDEX IF NOT EXISTS idx_statements_card_cycle ON statements(card_id, cycle_start_date, cycle_end_date)`,
      `CREATE INDEX IF NOT EXISTS idx_recurring_next ON recurring_rules(status, next_occurrence_date)`,
    ],
  },
  {
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS emi_plans (id TEXT PRIMARY KEY NOT NULL, transaction_id TEXT NOT NULL UNIQUE, card_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, FOREIGN KEY(transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS emi_installments (id TEXT PRIMARY KEY NOT NULL, emi_plan_id TEXT NOT NULL, installment_number INTEGER NOT NULL, statement_date TEXT NOT NULL, due_date TEXT NOT NULL, principal_minor INTEGER NOT NULL, interest_minor INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, FOREIGN KEY(emi_plan_id) REFERENCES emi_plans(id) ON DELETE CASCADE, UNIQUE(emi_plan_id, installment_number))`,
      `CREATE INDEX IF NOT EXISTS idx_emi_card_status ON emi_plans(card_id, status)`,
      `CREATE INDEX IF NOT EXISTS idx_emi_due ON emi_installments(due_date, paid)`,
    ],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS monthly_income (period_key TEXT PRIMARY KEY NOT NULL, cycle_start_date TEXT NOT NULL, cycle_end_date TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0), updated_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_monthly_income_cycle_start ON monthly_income(cycle_start_date DESC)`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS category_limits (category_id TEXT PRIMARY KEY NOT NULL, limit_minor INTEGER NOT NULL CHECK(limit_minor >= 0), show_limit INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS card_benefits (id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, name TEXT NOT NULL, note TEXT, updated_at TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_card_benefits_name ON card_benefits(name COLLATE NOCASE)`,
      `CREATE TABLE IF NOT EXISTS card_important_links (id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL, label TEXT NOT NULL, url TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS card_relationship_groups (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS card_relationship_members (group_id TEXT NOT NULL, card_id TEXT NOT NULL UNIQUE, PRIMARY KEY(group_id, card_id), FOREIGN KEY(group_id) REFERENCES card_relationship_groups(id) ON DELETE CASCADE, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS card_secrets (card_id TEXT PRIMARY KEY NOT NULL, encrypted_number TEXT, encrypted_cvv TEXT, updated_at TEXT NOT NULL, FOREIGN KEY(card_id) REFERENCES credit_cards(id) ON DELETE CASCADE)`,
    ],
  },
  {
    version: 5,
    statements: [
      `CREATE TABLE IF NOT EXISTS transaction_links (transaction_id TEXT PRIMARY KEY NOT NULL, related_transaction_id TEXT NOT NULL, relationship_type TEXT NOT NULL CHECK(relationship_type IN ('REFUND', 'ADJUSTMENT')), created_at TEXT NOT NULL, FOREIGN KEY(transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE, FOREIGN KEY(related_transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_transaction_links_related ON transaction_links(related_transaction_id)`,
      `CREATE TABLE IF NOT EXISTS transaction_split_groups (id TEXT PRIMARY KEY NOT NULL, original_amount_minor INTEGER NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS transaction_split_members (group_id TEXT NOT NULL, transaction_id TEXT NOT NULL UNIQUE, PRIMARY KEY(group_id, transaction_id), FOREIGN KEY(group_id) REFERENCES transaction_split_groups(id) ON DELETE CASCADE, FOREIGN KEY(transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE)`,
    ],
  },
  {
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS loan_commitments (id TEXT PRIMARY KEY NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_loan_commitments_status ON loan_commitments(status)`,
    ],
  },
  {
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS sms_candidates (id TEXT PRIMARY KEY NOT NULL, provider_id TEXT NOT NULL, event_at TEXT NOT NULL, kind TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('PENDING','REJECTED','IGNORED','IMPORTED','MATCHED_EXISTING','DEFERRED','ERROR')), payload TEXT, transaction_id TEXT, updated_at TEXT NOT NULL, decision TEXT, FOREIGN KEY(transaction_id) REFERENCES card_transactions(id) ON DELETE SET NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_sms_review ON sms_candidates(state, event_at DESC)`,
      `CREATE TABLE IF NOT EXISTS sms_reconciliation (id TEXT PRIMARY KEY NOT NULL, candidate_id TEXT NOT NULL UNIQUE, target_id TEXT, decision TEXT NOT NULL, amount_minor INTEGER, created_at TEXT NOT NULL, FOREIGN KEY(candidate_id) REFERENCES sms_candidates(id) ON DELETE CASCADE)`,
      `CREATE TABLE IF NOT EXISTS sms_sync_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)`,
    ],
  },
  {
    version: 8,
    statements: [
      `ALTER TABLE sms_candidates ADD COLUMN read_at TEXT`,
      `UPDATE sms_candidates SET read_at=updated_at WHERE state IN ('IMPORTED','MATCHED_EXISTING','REJECTED','IGNORED')`,
      `CREATE INDEX idx_sms_read ON sms_candidates(read_at,event_at DESC)`,
    ],
  },
  {
    version: 9,
    statements: [
      `CREATE TABLE IF NOT EXISTS source_transfers (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('TRANSFER','CASH_WITHDRAWAL','CASH_DEPOSIT','CARD_SETTLEMENT','LOAN_REPAYMENT')), from_source_id TEXT NOT NULL, to_source_id TEXT, payment_transaction_id TEXT UNIQUE, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), transfer_date TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(to_source_id IS NULL OR to_source_id <> from_source_id), FOREIGN KEY(payment_transaction_id) REFERENCES card_transactions(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_source_transfers_date ON source_transfers(transfer_date DESC)`,
      `CREATE TABLE IF NOT EXISTS source_balance_adjustments (id TEXT PRIMARY KEY NOT NULL, source_id TEXT NOT NULL, reason TEXT NOT NULL, previous_minor INTEGER, new_minor INTEGER NOT NULL, correction_minor INTEGER NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_source_balance_adjustments ON source_balance_adjustments(source_id, created_at DESC)`,
    ],
  },
  {
    version: 10,
    statements: [
      `CREATE TABLE IF NOT EXISTS utility_profiles (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('MOBILE','LPG')), archived INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_utility_profiles_kind ON utility_profiles(kind, archived)`,
      `CREATE TABLE IF NOT EXISTS mobile_recharges (id TEXT PRIMARY KEY NOT NULL, profile_id TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, plan_type TEXT NOT NULL CHECK(plan_type IN ('VOICE_DATA','VOICE_ONLY','DATA_ONLY')), amount_minor INTEGER, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(profile_id) REFERENCES utility_profiles(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_mobile_recharges_profile_dates ON mobile_recharges(profile_id, start_date, end_date)`,
      `CREATE TABLE IF NOT EXISTS lpg_events (id TEXT PRIMARY KEY NOT NULL, profile_id TEXT NOT NULL, event_type TEXT NOT NULL CHECK(event_type IN ('STARTED','EMPTY','REFILL_RECEIVED')), event_date TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(profile_id) REFERENCES utility_profiles(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_lpg_events_profile_date ON lpg_events(profile_id, event_date)`,
      `CREATE TABLE IF NOT EXISTS bank_activity_profiles (id TEXT PRIMARY KEY NOT NULL, payment_source_id TEXT, bank_name TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_activity_linked_source ON bank_activity_profiles(payment_source_id) WHERE payment_source_id IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS bank_activity_events (id TEXT PRIMARY KEY NOT NULL, profile_id TEXT NOT NULL, activity_date TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('CREDIT','DEBIT')), origin TEXT NOT NULL CHECK(origin IN ('MANUAL','ANDROID_SMS')), verification TEXT NOT NULL CHECK(verification IN ('USER_CONFIRMED','SOURCE_MATCHED')), fingerprint TEXT UNIQUE, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(profile_id) REFERENCES bank_activity_profiles(id) ON DELETE CASCADE)`,
      `CREATE INDEX IF NOT EXISTS idx_bank_activity_events_profile_date ON bank_activity_events(profile_id, activity_date DESC)`,
    ],
  },
  {
    version: 11,
    statements: [
      `CREATE TABLE IF NOT EXISTS bank_activity_candidates (fingerprint TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_bank_activity_candidates_created ON bank_activity_candidates(created_at DESC)`,
    ],
  },
  {
    version: 12,
    statements: [
      `ALTER TABLE sms_candidates ADD COLUMN received_at INTEGER`,
      `UPDATE sms_candidates SET received_at=json_extract(payload,'$.receivedAt') WHERE json_valid(payload) AND json_type(payload,'$.receivedAt')='integer'`,
      `CREATE INDEX idx_sms_receipt_order ON sms_candidates(received_at)`,
      `ALTER TABLE transaction_split_groups ADD COLUMN kind TEXT NOT NULL DEFAULT 'DIVISION' CHECK(kind IN ('DIVISION','PAYMENTS'))`,
      `ALTER TABLE transaction_split_groups ADD COLUMN anchor_transaction_id TEXT REFERENCES card_transactions(id) ON DELETE SET NULL`,
      `ALTER TABLE transaction_split_groups ADD COLUMN title TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE transaction_split_groups ADD COLUMN currency_code TEXT NOT NULL DEFAULT 'INR'`,
      `ALTER TABLE transaction_split_groups ADD COLUMN bill_total_minor INTEGER CHECK(bill_total_minor IS NULL OR bill_total_minor >= 0)`,
      `ALTER TABLE transaction_split_groups ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`,
      `UPDATE transaction_split_groups SET anchor_transaction_id=(SELECT transaction_id FROM transaction_split_members WHERE group_id=transaction_split_groups.id ORDER BY transaction_id LIMIT 1),updated_at=created_at`,
      `UPDATE transaction_split_groups SET currency_code=COALESCE((SELECT currency_code FROM card_transactions WHERE id=anchor_transaction_id),'INR')`,
      CLASSIFY_LEGACY_ADJUSTMENTS,
    ],
  },
  {
    version: 13,
    statements: [
      `CREATE TABLE category_catalog_state (canonical_id TEXT PRIMARY KEY NOT NULL,category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0,1)))`,
      `CREATE TABLE category_catalog_conflicts (id TEXT PRIMARY KEY NOT NULL,category_id TEXT NOT NULL,details TEXT NOT NULL,created_at TEXT NOT NULL)`,
    ],
  },
  { version: 14, statements: RECONCILE_BANK_ACTIVITY_LATEST },
  {
    version: 15,
    statements: [
      `CREATE TABLE consumer_wallets (id TEXT PRIMARY KEY NOT NULL, provider_id TEXT NOT NULL, wallet_kind TEXT NOT NULL CHECK(wallet_kind IN ('STANDARD','UPI_LITE')), custom_name TEXT, nickname TEXT, archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE INDEX idx_consumer_wallets_active ON consumer_wallets(archived,provider_id)`,
      `CREATE TABLE consumer_wallet_events (id TEXT PRIMARY KEY NOT NULL, wallet_id TEXT NOT NULL, event_type TEXT NOT NULL CHECK(event_type IN ('FUNDED_LOAD','PURCHASE','MANUAL_CREDIT','PROMOTIONAL_CREDIT','BALANCE_CORRECTION','UPI_LITE_RETURN','REFUND','REVERSAL','UNKNOWN_BALANCE')), event_date TEXT NOT NULL, amount_minor INTEGER NOT NULL CHECK(amount_minor > 0), balance_delta_minor INTEGER NOT NULL CHECK(balance_delta_minor <> 0), loaded_amount_minor INTEGER CHECK(loaded_amount_minor IS NULL OR loaded_amount_minor >= 0), fee_minor INTEGER CHECK(fee_minor IS NULL OR fee_minor >= 0), funding_source_kind TEXT CHECK(funding_source_kind IS NULL OR funding_source_kind IN ('CARD','BANK')), funding_source_id TEXT, source_transaction_id TEXT, return_source_id TEXT, reversal_of_event_id TEXT REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(wallet_id) REFERENCES consumer_wallets(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_events_wallet_date ON consumer_wallet_events(wallet_id,event_date DESC,created_at DESC)`,
      `CREATE INDEX idx_consumer_wallet_events_source_transaction ON consumer_wallet_events(source_transaction_id)`,
      `CREATE TABLE consumer_wallet_event_allocations (id TEXT PRIMARY KEY NOT NULL, debit_event_id TEXT NOT NULL, credit_event_id TEXT NOT NULL, allocated_minor INTEGER NOT NULL CHECK(allocated_minor > 0), expense_reversal_minor INTEGER NOT NULL DEFAULT 0 CHECK(expense_reversal_minor >= 0), created_at TEXT NOT NULL, UNIQUE(debit_event_id,credit_event_id), FOREIGN KEY(debit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, FOREIGN KEY(credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_allocations_credit ON consumer_wallet_event_allocations(credit_event_id)`,
    ],
  },
  {
    version: 16,
    statements: [
      `ALTER TABLE consumer_wallet_events ADD COLUMN event_time TEXT`,
      `ALTER TABLE consumer_wallet_events ADD COLUMN debit_amount_minor INTEGER CHECK(debit_amount_minor IS NULL OR debit_amount_minor >= 0)`,
      `ALTER TABLE consumer_wallet_events ADD COLUMN funding_category_id TEXT`,
      `ALTER TABLE consumer_wallet_events ADD COLUMN category_id TEXT`,
      `ALTER TABLE consumer_wallet_events ADD COLUMN merchant TEXT`,
      `ALTER TABLE consumer_wallet_events ADD COLUMN notes TEXT`,
      `CREATE UNIQUE INDEX idx_consumer_wallet_funded_load_transaction ON consumer_wallet_events(source_transaction_id) WHERE event_type='FUNDED_LOAD' AND source_transaction_id IS NOT NULL`,
    ],
  },
  {
    version: 17,
    statements: [
      `CREATE TABLE consumer_wallet_return_links (return_event_id TEXT PRIMARY KEY NOT NULL, wallet_id TEXT NOT NULL, bank_source_id TEXT NOT NULL, existing_bank_transaction_id TEXT UNIQUE, balance_effect TEXT, reference TEXT, note TEXT, created_at TEXT NOT NULL, FOREIGN KEY(return_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, FOREIGN KEY(wallet_id) REFERENCES consumer_wallets(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_return_bank_source ON consumer_wallet_return_links(bank_source_id,created_at)`,
      `CREATE TABLE consumer_wallet_credit_provenance (credit_event_id TEXT NOT NULL, source_credit_event_id TEXT NOT NULL, allocated_minor INTEGER NOT NULL CHECK(allocated_minor > 0), created_at TEXT NOT NULL, PRIMARY KEY(credit_event_id,source_credit_event_id), FOREIGN KEY(credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, FOREIGN KEY(source_credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_credit_provenance_source ON consumer_wallet_credit_provenance(source_credit_event_id)`,
      `CREATE TABLE consumer_wallet_expense_reversals (return_event_id TEXT NOT NULL, credit_event_id TEXT NOT NULL, funded_load_event_id TEXT NOT NULL, reversed_minor INTEGER NOT NULL CHECK(reversed_minor > 0), created_at TEXT NOT NULL, PRIMARY KEY(return_event_id,credit_event_id,funded_load_event_id), FOREIGN KEY(return_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, FOREIGN KEY(credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT, FOREIGN KEY(funded_load_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_expense_reversals_funded ON consumer_wallet_expense_reversals(funded_load_event_id,created_at)`,
      `CREATE TABLE consumer_wallet_split_members (group_id TEXT NOT NULL, wallet_event_id TEXT NOT NULL UNIQUE, member_kind TEXT NOT NULL CHECK(member_kind IN ('WALLET_PURCHASE','WALLET_REFUND')), member_order INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(group_id,wallet_event_id), FOREIGN KEY(group_id) REFERENCES transaction_split_groups(id) ON DELETE CASCADE, FOREIGN KEY(wallet_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_split_group_order ON consumer_wallet_split_members(group_id,member_order)`,
    ],
  },
  {
    version: 18,
    statements: [
      `CREATE TABLE consumer_wallet_credit_provenance_segments (id TEXT PRIMARY KEY NOT NULL,credit_event_id TEXT NOT NULL,segment_order INTEGER NOT NULL CHECK(segment_order >= 0),root_credit_event_id TEXT NOT NULL,source_purchase_event_id TEXT NOT NULL,amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),created_at TEXT NOT NULL,UNIQUE(credit_event_id,segment_order),FOREIGN KEY(credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT,FOREIGN KEY(root_credit_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT,FOREIGN KEY(source_purchase_event_id) REFERENCES consumer_wallet_events(id) ON DELETE RESTRICT)`,
      `CREATE INDEX idx_consumer_wallet_provenance_segments_root ON consumer_wallet_credit_provenance_segments(root_credit_event_id,credit_event_id,segment_order)`,
      `INSERT INTO consumer_wallet_credit_provenance_segments(id,credit_event_id,segment_order,root_credit_event_id,source_purchase_event_id,amount_minor,created_at)
       SELECT p.credit_event_id||':segment:0',p.credit_event_id,0,p.source_credit_event_id,e.reversal_of_event_id,p.allocated_minor,p.created_at
       FROM consumer_wallet_credit_provenance p
       JOIN consumer_wallet_events e ON e.id=p.credit_event_id
       JOIN consumer_wallet_events root ON root.id=p.source_credit_event_id
       JOIN consumer_wallet_events purchase ON purchase.id=e.reversal_of_event_id
       WHERE e.event_type IN ('REFUND','REVERSAL')
         AND e.reversal_of_event_id IS NOT NULL
         AND p.allocated_minor=e.amount_minor
         AND root.wallet_id=e.wallet_id AND root.balance_delta_minor>0
         AND root.event_type NOT IN ('REFUND','REVERSAL')
         AND purchase.wallet_id=e.wallet_id AND purchase.event_type='PURCHASE'
         AND NOT EXISTS (
           SELECT 1 FROM consumer_wallet_events root
           WHERE root.id=p.source_credit_event_id
             AND root.event_type IN ('REFUND','REVERSAL')
         )
         AND (SELECT COUNT(*) FROM consumer_wallet_credit_provenance p2 WHERE p2.credit_event_id=p.credit_event_id)=1`,
    ],
  },
  {
    version: 19,
    statements: [
      `CREATE TABLE tv_profiles (id TEXT PRIMARY KEY NOT NULL, provider TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE INDEX idx_tv_profiles_active ON tv_profiles(archived,provider)`,
      `CREATE TABLE tv_recharges (id TEXT PRIMARY KEY NOT NULL, profile_id TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, amount_minor INTEGER CHECK(amount_minor IS NULL OR amount_minor >= 0), payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(profile_id) REFERENCES tv_profiles(id) ON DELETE CASCADE)`,
      `CREATE INDEX idx_tv_recharges_profile_dates ON tv_recharges(profile_id,start_date,end_date)`,
    ],
  },
  {
    version: 20,
    statements: [
      `ALTER TABLE consumer_wallet_events ADD COLUMN funding_source_kind_v2 TEXT CHECK(funding_source_kind_v2 IS NULL OR funding_source_kind_v2 IN ('CARD','BANK','MEAL'))`,
      `UPDATE consumer_wallet_events SET funding_source_kind_v2=funding_source_kind WHERE funding_source_kind IS NOT NULL`,
    ],
  },
  {
    version: 21,
    statements: [
      `CREATE TABLE parking_vehicles (id TEXT PRIMARY KEY NOT NULL, fastag_source_id TEXT, normalized_registration TEXT, archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)), payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
      `CREATE UNIQUE INDEX idx_parking_vehicle_fastag_source ON parking_vehicles(fastag_source_id) WHERE fastag_source_id IS NOT NULL`,
      `CREATE UNIQUE INDEX idx_parking_vehicle_registration ON parking_vehicles(normalized_registration) WHERE fastag_source_id IS NULL AND normalized_registration IS NOT NULL AND normalized_registration <> ''`,
      `CREATE INDEX idx_parking_vehicles_archived ON parking_vehicles(archived,updated_at DESC)`,
      `CREATE TABLE parking_sessions (id TEXT PRIMARY KEY NOT NULL, vehicle_id TEXT, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)), start_timestamp TEXT NOT NULL, closing_timestamp TEXT, charge_status TEXT NOT NULL DEFAULT 'UNASSIGNED' CHECK(charge_status IN ('UNASSIGNED','ASSIGNED','FREE','UNAVAILABLE')), charge_source_type TEXT CHECK(charge_source_type IS NULL OR charge_source_type IN ('CARD_TRANSACTION','CONSUMER_WALLET_EVENT')), charge_source_id TEXT, vehicle_snapshot TEXT NOT NULL CHECK(json_valid(vehicle_snapshot)), payload TEXT NOT NULL CHECK(json_valid(payload)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, FOREIGN KEY(vehicle_id) REFERENCES parking_vehicles(id) ON DELETE SET NULL, CHECK((active=1 AND closing_timestamp IS NULL AND vehicle_id IS NOT NULL AND charge_status='UNASSIGNED') OR (active=0 AND closing_timestamp IS NOT NULL AND closing_timestamp>=start_timestamp)), CHECK(charge_status<>'ASSIGNED' OR (charge_source_type IS NOT NULL AND charge_source_id IS NOT NULL)), CHECK(charge_status NOT IN ('UNASSIGNED','FREE') OR (charge_source_type IS NULL AND charge_source_id IS NULL)))`,
      `CREATE UNIQUE INDEX idx_parking_active_vehicle ON parking_sessions(vehicle_id) WHERE active=1 AND vehicle_id IS NOT NULL`,
      `CREATE UNIQUE INDEX idx_parking_charge_assignment ON parking_sessions(charge_source_type,charge_source_id) WHERE charge_status='ASSIGNED' AND charge_source_type IS NOT NULL AND charge_source_id IS NOT NULL`,
      `CREATE INDEX idx_parking_sessions_active ON parking_sessions(active,start_timestamp DESC)`,
      `CREATE INDEX idx_parking_sessions_history ON parking_sessions(closing_timestamp DESC,id)`,
      `CREATE TRIGGER parking_charge_lock BEFORE UPDATE OF charge_status,charge_source_type,charge_source_id ON parking_sessions
       WHEN (OLD.charge_status='FREE' OR (OLD.charge_status='ASSIGNED' AND (
         (OLD.charge_source_type='CARD_TRANSACTION' AND EXISTS(SELECT 1 FROM card_transactions WHERE id=OLD.charge_source_id)) OR
         (OLD.charge_source_type='CONSUMER_WALLET_EVENT' AND EXISTS(SELECT 1 FROM consumer_wallet_events WHERE id=OLD.charge_source_id)))))
         AND (NEW.charge_status IS NOT OLD.charge_status OR NEW.charge_source_type IS NOT OLD.charge_source_type OR NEW.charge_source_id IS NOT OLD.charge_source_id)
       BEGIN SELECT RAISE(ABORT,'Parking charge is finalized'); END`,
    ],
  },
];
