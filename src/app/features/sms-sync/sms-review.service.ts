import { resolveCategory } from '../../core/services/category-matcher';
import type { CategoryCatalogEntry } from '../../core/data/category-catalog';
import { Service, computed, inject, signal } from '@angular/core';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { SqliteDatabase, DatabaseSession } from '../../core/data/sqlite-database';
import {
  allocateConsumerWalletDebit,
  assertChronologicalConsumerWalletLedger,
} from '../../core/data/consumer-wallet-ledger';
import { CardNestStore } from '../../core/services/card-nest-store';
import { ConsumerWalletService } from '../../core/services/consumer-wallet.service';
import { AppLockService } from '../../core/services/app-lock.service';
import { indiaTodayIso } from '../../core/services/india-date';
import { parseBankAccountIdentifier } from '../../core/services/bank-account-identifier';
import { matchesTransactionType, isPurchasePayment } from '../../core/services/money';
import {
  BalanceTiming,
  CardTransaction,
  CardStatement,
  CreditCard,
  Category,
  ConsumerWallet,
  ConsumerWalletEvent,
  EmiInstallment,
  LoanCommitment,
  PaymentSource,
  SmsPaymentMethod,
  SmsPaymentMethodDetail,
  SourceTransfer,
  WalletLoadingDetails,
  WalletBalanceReconciliation,
} from '../../core/models/domain';
import {
  composeSmsApprovalNotes,
  ValidatedSmsPaymentAnnotation,
  validateSmsPaymentAnnotation,
} from './sms-payment-method-options';
import { walletAnchorPosition } from '../../core/services/wallet-anchor';
import {
  BANK_CASH_TRACKING_KEY,
  applyBankCashTransaction,
  applyTransferEffects,
  bankTrackingEnabled,
  bankCashTracked,
  isBankOrCash,
  needsBaselineConfirmation,
  parseBankCashTracking,
  TIMING_QUESTION,
  transferKindFor,
  validTransferDate,
} from '../../core/services/source-balance';
import { environment } from '../../../environments/environment';
import {
  AndroidBankActivityEvidence,
  BankActivityService,
} from '../bank-activity/bank-activity.service';
import { matchExisting, walletComparison } from './sms-matching';
import { attachPaymentGroup, readPaymentGroups } from '../../core/services/payment-groups';
import { continuousSmsSplit, SmsSequenceAlert, SmsSplitProposal } from './sms-split-continuity';
import {
  defaultReviewFilters,
  migrateReviewFilters,
  serializeReviewFilters,
  reviewFilters,
  SMS_REVIEW_FILTERS_KEY,
  SmsReviewFilters,
} from './sms-review-filters';
import {
  SmsCandidate,
  SmsEvidence,
  ScanStatus,
  ReviewState,
  ReconciliationChoice,
  ApprovalEdits,
  PurchaseReviewDraft,
  ledgerType,
  validEvidence,
  existingSuggestions,
  transferRelationship,
  recurringRelationship,
  suspectEvidence,
  isPluxeeSource,
  normalizedIssuer,
  BankPurpose,
  accountSuffixMatches,
  bankDirection,
  bankDisplayName,
  bankExistingSuggestions,
  bankPurposes,
  bankSourceConflict,
  isBankEvidence,
  eligibleSources,
} from './sms-model';

interface SmsReconciliation {
  targetId: string;
  table:
    | 'card_transactions'
    | 'consumer_wallet_events'
    | 'source_transfers'
    | 'emi_installments'
    | 'loan_commitments';
  decision: string;
  amountMinor: number;
  at: string;
}

export function reviewSourceIdentity(source: PaymentSource): string {
  return JSON.stringify([
    source.kind,
    source.institution,
    source.lastDigits,
    source.accountFingerprint,
    source.ifscCode,
    source.vehicleNumber,
    source.fastagId,
    source.balanceCutoverAt,
  ]);
}

export function reviewCardIdentity(
  card: Pick<CreditCard, 'issuerName' | 'lastDigits' | 'currencyCode'>,
): string {
  return JSON.stringify([card.issuerName, card.lastDigits, card.currencyCode]);
}

export function reviewTransactionIdentity(
  transaction: CardTransaction | undefined,
): string | undefined {
  if (!transaction) return undefined;
  const {
    cardId,
    type,
    amountMinor,
    currencyCode,
    transactionDate,
    transactionTime,
    reference,
    relatedTransactionId,
    splitGroupId,
    paymentMethod,
  } = transaction;
  return JSON.stringify([
    cardId,
    type,
    amountMinor,
    currencyCode,
    transactionDate,
    transactionTime,
    reference,
    relatedTransactionId,
    splitGroupId,
    paymentMethod,
  ]);
}

export function reviewTransferIdentity(transfer: SourceTransfer | undefined): string | undefined {
  if (!transfer) return undefined;
  const {
    kind,
    fromSourceId,
    toSourceId,
    cardId,
    paymentTransactionId,
    amountMinor,
    currencyCode,
    transferDate,
    transferTime,
    reference,
  } = transfer;
  return JSON.stringify([
    kind,
    fromSourceId,
    toSourceId,
    cardId,
    paymentTransactionId,
    amountMinor,
    currencyCode,
    transferDate,
    transferTime,
    reference,
  ]);
}

export interface SmsReviewReference {
  readonly field: string;
  readonly id: string;
  readonly kind:
    'source' | 'wallet' | 'transaction' | 'transfer' | 'split' | 'installment' | 'loan';
  readonly sourceId?: string;
  readonly version?: string;
  readonly amountMinor?: number;
  readonly transactionType?: CardTransaction['type'];
  readonly transactionDate?: string;
  readonly unlinked?: 'FASTAG' | 'BANK_PAYMENT' | 'BANK';
}

export interface BankApproval {
  splitTargetId?: string;
  purpose: BankPurpose;
  /** The bank account named in the message. */
  sourceId: string;
  amountMinor: number;
  description: string;
  transactionDate: string;
  categoryId?: string;
  categoryOverridden?: boolean;
  /** Existing ledger entry (purchase/receipt) or card payment to link instead of creating one. */
  existingId?: string;
  /** Other owned account for a transfer. Counterparty names never establish ownership. */
  counterpartySourceId?: string;
  existingTransferId?: string;
  cardId?: string;
  allowSeparate?: boolean;
  /** Answer for a date-only event on the day this account's balance was confirmed. */
  baselineTiming?: BalanceTiming;
  paymentMethod?: SmsPaymentMethod;
  paymentMethodDetail?: SmsPaymentMethodDetail;
  paymentMethodCustom?: string;
  smsAdditionalComment?: string;
  walletLoading?: WalletLoadingDetails;
  walletLoadingApproved?: boolean;
}

function hasAnnotationValues(annotation: ValidatedSmsPaymentAnnotation): boolean {
  return annotation.paymentMethod !== 'NONE' || !!annotation.smsAdditionalComment;
}

function normalizedFastagMerchant(value: string | undefined): string {
  return (value ?? '')
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function annotateSmsRecord<T extends CardTransaction | SourceTransfer>(
  record: T,
  annotation: ValidatedSmsPaymentAnnotation,
  newlyApprovedSms: boolean,
  updatedAt: string,
  auditInformation: readonly string[] = [],
): T {
  return {
    ...record,
    updatedAt,
    paymentMethod: annotation.paymentMethod,
    paymentMethodDetail: annotation.paymentMethodDetail,
    paymentMethodCustom: annotation.paymentMethodCustom,
    smsAdditionalComment: annotation.smsAdditionalComment,
    notes: composeSmsApprovalNotes({
      existingNotes: record.notes,
      previousAnnotation: record,
      annotation,
      newlyApprovedSms,
      preserveSmsMarker: record.origin === 'SMS',
      auditInformation,
    }),
  };
}

interface NativeSms {
  status(): Promise<ScanStatus>;
  enable(options: { since: number; batch: number }): Promise<ScanStatus>;
  openSettings(): Promise<void>;
  disable(): Promise<ScanStatus>;
  cancel(): Promise<ScanStatus>;
  scanPage(): Promise<ScanStatus>;
  beginScan(options?: { rescanHistory: boolean }): Promise<void>;
  catchUp(): Promise<void>;
  pending(): Promise<{ items: unknown[] }>;
  acknowledge(options: { ids: string[] }): Promise<void>;
  parseText(options: { text: string }): Promise<{ item: unknown }>;
  clear(): Promise<void>;
  recheckSaved(options: {
    items: { id: string; providerId: string; receivedAt: number }[];
  }): Promise<{ items: unknown[] }>;
}
const native = registerPlugin<NativeSms>('CardNestSms');
const FASTAG_FUNDING_DECISION = 'FASTAG_TOPUP_FUNDED:';
const FASTAG_CREDIT_BINDING =
  "c.kind='FASTAG_TOPUP' AND EXISTS (SELECT 1 FROM sms_reconciliation r " +
  "WHERE r.candidate_id=c.id AND r.target_id=c.transaction_id AND r.decision GLOB '" +
  FASTAG_FUNDING_DECISION +
  "*')";

export interface SmsDismissal {
  readonly id: string;
  readonly token: string | null;
  readonly at: string;
  readonly expires: number;
  readonly previous: {
    state: ReviewState;
    read_at: string | null;
    decision: string | null;
    updated_at: string;
    transaction_id: string | null;
  };
}

export class SmsReviewFilterRefreshError extends Error {
  readonly preferencesSaved = true;

  constructor(cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : 'Filter preferences were saved, but the SMS Review inbox could not refresh.',
    );
    this.name = 'SmsReviewFilterRefreshError';
  }
}

@Service()
export class SmsReviewService {
  private readonly database = inject(SqliteDatabase);
  private readonly bankActivity = inject(BankActivityService);
  private readonly store = inject(CardNestStore);
  private readonly consumerWallets = inject(ConsumerWalletService);
  readonly lock = inject(AppLockService);
  readonly status = signal<ScanStatus | null>(null);
  readonly candidates = signal<readonly SmsCandidate[]>([]);
  readonly fastagCreditDebitIds = signal<ReadonlySet<string>>(new Set());
  readonly busy = signal(false);
  readonly reconciling = signal(false);
  readonly verificationFailed = signal(false);
  readonly walletHistoryRefreshNeeded = signal(false);
  private refreshQueue: Promise<void> = Promise.resolve();
  private pendingRefreshes = 0;
  readonly requestingPermission = signal(false);
  readonly changingSync = signal(false);
  readonly syncEnabled = computed(
    () => this.status()?.permission === 'granted' && this.status()?.enabled === true,
  );
  readonly canScan = computed(() => {
    const status = this.status();
    return (
      status?.permission === 'granted' &&
      status.enabled &&
      !this.requestingPermission() &&
      !this.changingSync()
    );
  });
  readonly error = signal('');
  readonly duplicates = signal(0);
  readonly reviewPage = signal(0);
  readonly total = signal(0);
  readonly pendingTotal = signal(0);
  readonly matchedTotal = signal(0);
  readonly importedTotal = signal(0);
  readonly unreadTotal = signal(0);
  readonly markingRead = signal(false);
  readonly savedTotal = signal(0);
  readonly notice = signal('');
  private accessRevision = 0;
  private refreshRevision = 0;
  private reviewEntryAttempted = false;
  /** Called only by deliberate SMS Review navigation, never application startup. */
  async enterFromReview(days: number): Promise<void> {
    this.assertUnlocked();
    await this.refreshAccess();
    if (
      this.reviewEntryAttempted ||
      this.status()?.permission !== 'not requested' ||
      this.status()?.canRequest === false
    )
      return;
    this.reviewEntryAttempted = true;
    await this.enable(days);
  }
  private filters = defaultReviewFilters();
  private filterWrites: Promise<void> = Promise.resolve();
  async loadReviewFilters(): Promise<SmsReviewFilters> {
    this.assertUnlocked();
    await this.filterWrites;
    this.filters = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ encrypted_value: string }>(
        'SELECT encrypted_value FROM app_preferences WHERE key=?',
        [SMS_REVIEW_FILTERS_KEY],
      );
      if (!row) return defaultReviewFilters();
      let saved: unknown;
      try {
        saved = JSON.parse(row.encrypted_value);
      } catch {
        return defaultReviewFilters();
      }
      const filters = migrateReviewFilters(saved);
      if (saved && typeof saved === 'object' && !('typeDefaultsVersion' in saved)) {
        await tx.run('UPDATE app_preferences SET encrypted_value=? WHERE key=?', [
          serializeReviewFilters(filters),
          SMS_REVIEW_FILTERS_KEY,
        ]);
      }
      return filters;
    });
    this.reviewPage.set(0);
    return { ...this.filters };
  }

  async validateResumedReview(
    candidate: SmsCandidate,
    references: readonly SmsReviewReference[],
  ): Promise<readonly string[] | null> {
    this.assertUnlocked();
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{
        state: ReviewState;
        transaction_id: string | null;
        payload: string | null;
        decision: string | null;
      }>('SELECT state,transaction_id,payload,decision FROM sms_candidates WHERE id=?', [
        candidate.id,
      ]);
      if (
        !row ||
        row.state !== candidate.state ||
        (row.transaction_id || '') !== (candidate.transactionId || '') ||
        (row.decision || '') !== (candidate.decision || '') ||
        JSON.stringify(row.payload ? JSON.parse(row.payload) : null) !==
          JSON.stringify(candidate.item)
      )
        return null;

      const sources = references.some(({ kind }) => kind === 'source')
        ? await this.readStoredSources(tx)
        : [];
      const invalid: string[] = [];
      for (const reference of references) {
        const valid =
          reference.kind === 'source'
            ? await this.validResumedSource(tx, sources, reference)
            : await this.validResumedTarget(tx, candidate, reference);
        if (!valid) invalid.push(reference.field);
      }
      return invalid;
    });
    this.assertUnlocked();
    return result;
  }

  private async validResumedSource(
    tx: DatabaseSession,
    sources: readonly PaymentSource[],
    reference: SmsReviewReference,
  ): Promise<boolean> {
    const source = sources.find(({ id }) => id === reference.id);
    if (source)
      return (
        !source.archived &&
        (!reference.version || reviewSourceIdentity(source) === reference.version)
      );
    const [card] = await tx.query<{ payload: string }>(
      'SELECT payload FROM credit_cards WHERE id=?',
      [reference.id],
    );
    if (!card) return false;
    const stored = JSON.parse(card.payload) as CreditCard;
    return (
      !stored.archived &&
      !stored.deletedAt &&
      (!reference.version || reviewCardIdentity(stored) === reference.version)
    );
  }

  private async validResumedTarget(
    tx: DatabaseSession,
    candidate: SmsCandidate,
    reference: SmsReviewReference,
  ): Promise<boolean> {
    const { id, kind, version, sourceId, amountMinor, transactionType, transactionDate } =
      reference;
    switch (kind) {
      case 'wallet':
        return (
          !!sourceId &&
          this.store.canResumeWalletLoad(
            tx,
            id,
            sourceId,
            transactionDate,
            candidate.item?.eventTime,
          )
        );
      case 'split': {
        if (!sourceId) return false;
        const rows = await tx.query<{ payload: string }>('SELECT payload FROM card_transactions');
        const ledger = rows.map(({ payload }) => JSON.parse(payload) as CardTransaction);
        return this.matchesSplitTarget(tx, candidate.id, sourceId, ledger, id);
      }
      case 'transaction': {
        const [row] = await tx.query<{ payload: string }>(
          'SELECT payload FROM card_transactions WHERE id=?',
          [id],
        );
        if (!row) return false;
        const transaction = JSON.parse(row.payload) as CardTransaction;
        if (
          transaction.emiCancelled ||
          (version && reviewTransactionIdentity(transaction) !== version) ||
          (sourceId && transaction.cardId !== sourceId) ||
          (transactionType && transaction.type !== transactionType) ||
          (amountMinor !== undefined && transaction.amountMinor !== amountMinor) ||
          (transactionDate && transaction.transactionDate !== transactionDate)
        )
          return false;
        if (reference.unlinked === 'FASTAG') {
          const [claim] = await tx.query<{ id: string }>(
            'SELECT id FROM sms_reconciliation WHERE target_id=? AND decision LIKE ? LIMIT 1',
            [id, FASTAG_FUNDING_DECISION + '%'],
          );
          return !claim;
        }
        if (reference.unlinked === 'BANK' || reference.unlinked === 'BANK_PAYMENT') {
          const claimed = await this.bankTransactionClaimed(
            tx,
            candidate.id,
            id,
            transaction.paymentMethod === 'WALLET_LOADING',
          );
          if (claimed || reference.unlinked === 'BANK') return !claimed;
          const [funding] = await tx.query<{ id: string }>(
            'SELECT id FROM source_transfers WHERE payment_transaction_id=? LIMIT 1',
            [id],
          );
          return !funding;
        }
        return true;
      }
      case 'transfer': {
        const [row] = await tx.query<{ payload: string }>(
          'SELECT payload FROM source_transfers WHERE id=?',
          [id],
        );
        if (!row) return false;
        const transfer = JSON.parse(row.payload) as SourceTransfer;
        return (
          (!version || reviewTransferIdentity(transfer) === version) &&
          (amountMinor === undefined || transfer.amountMinor === amountMinor)
        );
      }
      case 'installment': {
        const [row] = await tx.query<{ payload: string }>(
          'SELECT payload FROM emi_installments WHERE id=? AND paid=0',
          [id],
        );
        if (!row) return false;
        const installment = JSON.parse(row.payload) as EmiInstallment;
        return (
          !installment.paid &&
          installment.totalMinor === amountMinor &&
          (!version || installment.dueDate === version)
        );
      }
      case 'loan': {
        const [row] = await tx.query<{ payload: string }>(
          'SELECT payload FROM loan_commitments WHERE id=?',
          [id],
        );
        if (!row) return false;
        const loan = JSON.parse(row.payload) as LoanCommitment;
        return loan.installmentMinor === amountMinor && (!version || loan.status === version);
      }
      case 'source':
        return false;
    }
  }

  async filterReview(
    filters: Pick<SmsReviewFilters, 'state' | 'kind' | 'search' | 'source'> &
      Partial<SmsReviewFilters> & {
        from?: string;
        to?: string;
        read?: string;
      },
  ): Promise<void> {
    this.assertUnlocked();
    const applied = reviewFilters({
      ...filters,
      sortOrder: filters.sortOrder ?? this.filters.sortOrder,
    });
    const write = this.filterWrites.then(async () => {
      await this.database.run(
        'INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value',
        [SMS_REVIEW_FILTERS_KEY, serializeReviewFilters(applied)],
      );
      this.filters = applied;
      this.reviewPage.set(0);
      try {
        await this.refresh();
      } catch (error: unknown) {
        throw new SmsReviewFilterRefreshError(error);
      }
    });
    this.filterWrites = write.catch(() => undefined);
    await write;
  }

  async turnPage(direction: number): Promise<void> {
    this.reviewPage.update((page) => Math.max(0, page + direction));
    await this.refresh();
  }
  private cancelled = false;
  private reconciliationCursor = '';
  private automaticCursor = '';
  private reparseCursor = '';
  private recheckOriginals(
    items: { id: string; providerId: string; receivedAt: number }[],
  ): Promise<{ items: unknown[] }> {
    return native.recheckSaved({ items });
  }
  /** Explicit provider recheck, not a historical scan or a financial repair. */
  async recheckSaved(): Promise<void> {
    this.assertUnlocked();
    const rows = await this.database.query<{ id: string; payload: string }>(
      "SELECT id,payload FROM sms_candidates WHERE payload IS NOT NULL AND state='PENDING' AND id>? ORDER BY id LIMIT 50",
      [this.reparseCursor],
    );
    const requests = rows.flatMap((row) => {
      const item: unknown = JSON.parse(row.payload);
      return validEvidence(item)
        ? [{ id: row.id, providerId: item.providerId, receivedAt: item.receivedAt }]
        : [];
    });
    const result = requests.length ? await this.recheckOriginals(requests) : { items: [] };
    const allowed = new Set(requests.map((item) => item.id));
    if (!result.items.every((item) => validEvidence(item) && allowed.has(item.id)))
      throw new Error('Invalid recheck evidence. Saved decisions are retained.');
    await this.stage(result.items as SmsEvidence[]);
    this.reparseCursor = rows.length === 50 ? rows.at(-1)!.id : '';
    this.notice.set(
      `${result.items.length} saved messages reparsed. ${requests.length - result.items.length} originals unavailable; verify their evidence manually. No financial records changed.`,
    );
    await this.refresh();
  }
  /** User-requested cleanup: old dismissed evidence only, with permanent dedup tombstones. */
  async cleanCompletedEvidence(): Promise<number> {
    this.assertUnlocked();
    const count = await this.database.atomic(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        "SELECT id FROM sms_candidates WHERE state IN ('REJECTED','IGNORED') AND payload IS NOT NULL AND updated_at < ? ORDER BY updated_at LIMIT 200",
        [new Date(Date.now() - 90 * 86400000).toISOString()],
      );
      for (const row of rows)
        await tx.run(
          "UPDATE sms_candidates SET payload=NULL,decision=COALESCE(decision,'') || ' · Optional evidence cleared after 90 days' WHERE id=? AND state IN ('REJECTED','IGNORED')",
          [row.id],
        );
      return rows.length;
    });
    await this.refresh();
    return count;
  }

  /** Bounded batches, serialized with manual writes. This path never writes financial tables. */
  async reevaluatePending(
    options: { pending?: boolean; automatic?: boolean } = {},
  ): Promise<number> {
    this.assertUnlocked();
    return this.database.atomic(async (tx) => {
      const [wallets] = await tx.query<{ encrypted_value: string }>(
        "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
      );
      const sources = wallets ? (JSON.parse(wallets.encrypted_value) as PaymentSource[]) : [];
      const cards = (await tx.query<{ payload: string }>('SELECT payload FROM credit_cards')).map(
        (row) => JSON.parse(row.payload) as import('../../core/models/domain').CreditCard,
      );
      const pending =
        options.pending === false
          ? []
          : await tx.query<{ id: string; payload: string }>(
              "SELECT id,payload FROM sms_candidates WHERE state='PENDING' AND payload IS NOT NULL AND COALESCE(decision,'')<>'RESTORE_REVIEW_REQUIRED' " +
                "AND NOT EXISTS (SELECT 1 FROM sms_reconciliation r WHERE r.candidate_id=sms_candidates.id AND (r.target_id IS NOT NULL OR r.decision<>'INVALIDATED_AUTOMATIC_LINK')) " +
                'AND id>? ORDER BY id LIMIT 200',
              [this.reconciliationCursor],
            );
      if (options.pending !== false)
        this.reconciliationCursor = pending.length === 200 ? pending[pending.length - 1].id : '';
      const evidence = pending.flatMap((row) => {
        try {
          const value: unknown = JSON.parse(row.payload);
          return validEvidence(value) && value.id === row.id ? [value] : [];
        } catch {
          return [];
        }
      });
      const dates = evidence.map((item) => item.eventDate).sort();
      const ledgerRows = dates.length
        ? await tx.query<{ payload: string }>(
            "SELECT payload FROM card_transactions WHERE transaction_date BETWEEN date(?,'-3 days') AND date(?,'+3 days') LIMIT 5001",
            [dates[0], dates[dates.length - 1]],
          )
        : [];
      const ledger = ledgerRows.map((entry) => JSON.parse(entry.payload) as CardTransaction);
      const bindings: { transaction_id: string }[] = [];
      if (ledger.length <= 5000)
        for (let start = 0; start < ledger.length; start += 400) {
          const batch = ledger.slice(start, start + 400);
          bindings.push(
            ...(await tx.query<{ transaction_id: string }>(
              `SELECT transaction_id FROM sms_candidates WHERE transaction_id IN (${batch.map(() => '?').join(',')}) AND state IN ('IMPORTED','MATCHED_EXISTING')`,
              batch.map((entry) => entry.id),
            )),
          );
        }
      const claimed = new Set(bindings.map((binding) => binding.transaction_id));
      const proposals = evidence.map((item) => ({
        item,
        match: matchExisting(item, cards, sources, ledger, claimed),
      }));
      const competingRows = dates.length
        ? await tx.query<{ payload: string }>(
            "SELECT payload FROM sms_candidates WHERE state='PENDING' AND payload IS NOT NULL AND json_extract(payload,'$.eventDate') BETWEEN date(?,'-1 day') AND date(?,'+1 day') LIMIT 5001",
            [dates[0], dates[dates.length - 1]],
          )
        : [];
      const competing = new Map<string, number>();
      for (const row of competingRows) {
        const item: unknown = JSON.parse(row.payload);
        if (!validEvidence(item)) continue;
        const proposal = matchExisting(item, cards, sources, ledger, claimed);
        // Any competing purchase suggestion prevents an automatic identity decision.
        if (item.kind !== 'PURCHASE' && proposal.confidence !== 'HIGH_CONFIDENCE_EXISTING')
          continue;
        for (const target of proposal.transactionIds)
          competing.set(target, (competing.get(target) ?? 0) + 1);
      }
      let linked = 0;
      const savedReviews = new Set(
        (
          await tx.query<{ key: string }>(
            "SELECT key FROM app_preferences WHERE key LIKE 'sms_purchase_review:%'",
          )
        ).map((row) => row.key),
      );
      for (const { item, match } of proposals) {
        this.assertUnlocked();
        if (!ledgerType(item) || ledgerRows.length > 5000 || competingRows.length > 5000) continue;
        if (
          savedReviews.has(`sms_purchase_review:${item.id}`) ||
          match.confidence !== 'HIGH_CONFIDENCE_EXISTING' ||
          competing.get(match.transactionIds[0]) !== 1 ||
          claimed.has(match.transactionIds[0])
        )
          continue;
        const now = new Date().toISOString();
        const decision = `AUTO_EXISTING: ${match.reason}`;
        await this.resolveSmsCandidate(
          tx,
          item.id,
          'MATCHED_EXISTING',
          {
            targetId: match.transactionIds[0],
            table: 'card_transactions',
            decision,
            amountMinor: item.amountMinor,
            at: now,
          },
          'automatic',
          false,
        );
        linked++;
        claimed.add(match.transactionIds[0]);
      }
      // Automatically created links are checked against current ledger/source metadata on revisit.
      // Explicit decisions keep their local identity and are reviewed when a restore retires their target.
      const automatic =
        options.automatic === false
          ? []
          : await tx.query<{
              id: string;
              payload: string | null;
              transaction_id: string | null;
            }>(
              "SELECT id,payload,transaction_id FROM sms_candidates WHERE state='MATCHED_EXISTING' AND decision LIKE 'AUTO_EXISTING:%' AND id>? ORDER BY id LIMIT 200",
              [this.automaticCursor],
            );
      if (options.automatic !== false)
        this.automaticCursor = automatic.length === 200 ? automatic[automatic.length - 1].id : '';
      for (const row of automatic) {
        if (!row.payload) continue;
        const item = JSON.parse(row.payload) as SmsEvidence;
        // A parser upgrade is not permission to undo a previously resolved relationship.
        // Legacy evidence is surfaced for explicit inspection, while its ledger remains intact.
        if (suspectEvidence(item)) continue;
        const [target] = await tx.query<{ payload: string }>(
          'SELECT payload FROM card_transactions WHERE id=?',
          [row.transaction_id],
        );
        const match = matchExisting(
          item,
          cards,
          sources,
          target ? [JSON.parse(target.payload) as CardTransaction] : [],
        );
        if (match.confidence === 'HIGH_CONFIDENCE_EXISTING') continue;
        await tx.run(
          "UPDATE sms_candidates SET state='PENDING',transaction_id=NULL,decision='Previous automatic link needs review after ledger/source changes' WHERE id=?",
          [row.id],
        );
        await tx.run(
          "UPDATE sms_reconciliation SET target_id=NULL,decision='INVALIDATED_AUTOMATIC_LINK' WHERE candidate_id=?",
          [row.id],
        );
      }
      return linked;
    });
  }
  async relatedFor(candidate: SmsCandidate): Promise<readonly SmsCandidate[]> {
    this.assertUnlocked();
    const item = candidate.item;
    if (
      !item ||
      (!item.reference &&
        !item.standingInstructionReference &&
        !['PURCHASE', 'SCHEDULED_CHARGE'].includes(item.kind))
    )
      return [];
    const rows = await this.database.query<{
      id: string;
      state: ReviewState;
      kind: SmsEvidence['kind'];
      event_at: string;
      payload: string;
      transaction_id: string;
    }>(
      `SELECT * FROM sms_candidates WHERE id != ? AND payload IS NOT NULL AND payload LIKE ? LIMIT 50`,
      [candidate.id, `%${item.reference ?? item.standingInstructionReference ?? item.eventDate}%`],
    );
    return rows.flatMap((row) => {
      const other: unknown = JSON.parse(row.payload);
      if (
        !validEvidence(other) ||
        (!recurringRelationship(item, other) &&
          (!item.reference || other.reference !== item.reference)) ||
        other.amountMinor !== item.amountMinor
      )
        return [];
      if (
        !recurringRelationship(item, other) &&
        !transferRelationship(item, other) &&
        !(
          ledgerType(item) === ledgerType(other) ||
          item.kind === 'PAYMENT_INITIATED' ||
          other.kind === 'PAYMENT_INITIATED'
        )
      )
        return [];
      return [
        {
          id: row.id,
          state: row.state,
          kind: row.kind,
          eventAt: row.event_at,
          item: other,
          transactionId: row.transaction_id,
        },
      ];
    });
  }
  private assertUnlocked(): void {
    if (Capacitor.getPlatform() !== 'android' || this.lock.locked() || !this.lock.foreground())
      throw new Error('Unlock CardNest on Android to review SMS.');
  }
  refresh(): Promise<void> {
    const revision = ++this.refreshRevision;
    this.pendingRefreshes++;
    this.reconciling.set(true);
    // Keep batch cursors private to one refresh and publish only verified results.
    const work = this.refreshQueue.then(async () => {
      if (revision !== this.refreshRevision) return;
      this.verificationFailed.set(false);
      try {
        await this.refreshSnapshot(revision);
      } catch (error) {
        if (revision === this.refreshRevision) {
          this.candidates.set([]);
          this.fastagCreditDebitIds.set(new Set());
          this.verificationFailed.set(true);
        }
        throw error;
      }
    });
    this.refreshQueue = work.catch(() => undefined);
    return work.finally(() => {
      this.pendingRefreshes--;
      this.reconciling.set(this.pendingRefreshes > 0);
    });
  }
  private async refreshSnapshot(revision: number): Promise<void> {
    this.assertUnlocked();
    if (this.walletHistoryRefreshNeeded()) {
      await this.consumerWallets.reloadFinancialHistory();
      this.walletHistoryRefreshNeeded.set(false);
    }
    await this.refreshAccess();
    await this.handoff();
    // Finish revalidating saved automatic links first. Any invalidated evidence is
    // then included in the complete pending pass, even if its ID sorts earlier.
    this.automaticCursor = '';
    do {
      await this.reevaluatePending({ pending: false });
      if (revision !== this.refreshRevision) return;
    } while (this.automaticCursor);
    this.reconciliationCursor = '';
    do {
      await this.reevaluatePending({ automatic: false });
      if (revision !== this.refreshRevision) return;
    } while (this.reconciliationCursor);
    const [totals] = await this.database.query<{
      saved: number;
      pending: number;
      unread: number;
      matched: number;
      imported: number;
    }>(
      `SELECT COUNT(*) AS saved, COALESCE(SUM(CASE WHEN state='PENDING' THEN 1 ELSE 0 END),0) AS pending, COALESCE(SUM(CASE WHEN state='MATCHED_EXISTING' THEN 1 ELSE 0 END),0) AS matched, COALESCE(SUM(CASE WHEN state='IMPORTED' THEN 1 ELSE 0 END),0) AS imported, COALESCE(SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END),0) AS unread FROM sms_candidates`,
    );
    if (revision !== this.refreshRevision || this.lock.locked() || !this.lock.foreground()) return;
    this.savedTotal.set(totals.saved);
    this.pendingTotal.set(totals.pending);
    this.matchedTotal.set(totals.matched ?? 0);
    this.importedTotal.set(totals.imported ?? 0);
    this.unreadTotal.set(totals.unread);
    const filters = this.filters;
    const kinds =
      filters.mode === 'MULTIPLE' ? filters.kinds : filters.kind === 'ALL' ? null : [filters.kind];
    const kindClause =
      kinds === null ? '1=1' : kinds.length ? `kind IN (${kinds.map(() => '?').join(',')})` : '0=1';
    const hideAdded =
      filters.hideAlreadyAdded &&
      filters.state !== 'MATCHED_EXISTING' &&
      filters.state !== 'IMPORTED';
    const where = `WHERE (? = 'ALL' OR state = ?) AND (${kindClause}) ${hideAdded ? "AND state NOT IN ('IMPORTED','MATCHED_EXISTING')" : ''}
      AND (? = '' OR (COALESCE(json_extract(payload,'$.merchant'),'') || ' ' || COALESCE(json_extract(payload,'$.reference'),'')) LIKE ?)
      AND (? = '' OR (COALESCE(json_extract(payload,'$.cardDigits'),'') || ' ' || COALESCE(json_extract(payload,'$.vehicleNumber'),'') || ' ' || COALESCE(json_extract(payload,'$.issuer'),'')) LIKE ?)
      AND (? = '' OR COALESCE(json_extract(payload,'$.eventDate'),substr(event_at,1,10)) >= ?)
      AND (? = '' OR COALESCE(json_extract(payload,'$.eventDate'),substr(event_at,1,10)) <= ?)
      AND (? = 'ALL' OR (? = 'UNREAD' AND read_at IS NULL) OR (? = 'READ' AND read_at IS NOT NULL))`;
    const values = [
      filters.state,
      filters.state,
      ...(kinds ?? []),
      filters.search,
      `%${filters.search}%`,
      filters.source,
      `%${filters.source}%`,
      filters.from,
      filters.from,
      filters.to,
      filters.to,
      filters.read,
      filters.read,
      filters.read,
    ];
    const [count] = await this.database.query<{ total: number }>(
      `SELECT COUNT(*) AS total FROM sms_candidates ${where}`,
      values,
    );
    if (revision !== this.refreshRevision || this.lock.locked() || !this.lock.foreground()) return;
    this.total.set(count.total);
    this.reviewPage.update((page) => Math.min(page, Math.max(0, Math.ceil(count.total / 200) - 1)));
    const orderBy =
      this.filters.sortOrder === 'TRANSACTION_DESC'
        ? 'event_at DESC, id'
        : `CASE
          WHEN payload IS NOT NULL AND json_valid(payload)
            AND json_type(payload, '$.receivedAt') IN ('integer','real')
            AND CAST(json_extract(payload, '$.receivedAt') AS REAL) BETWEEN 0 AND 8640000000000000
          THEN CAST(json_extract(payload, '$.receivedAt') AS REAL)
          ELSE CAST(strftime('%s', event_at) AS REAL) * 1000
        END DESC, event_at DESC, id`;
    const rows = await this.database.query<{
      id: string;
      state: ReviewState;
      kind: SmsEvidence['kind'];
      event_at: string;
      payload: string | null;
      transaction_id: string;
      read_at: string | null;
      decision: string | null;
    }>(`SELECT * FROM sms_candidates ${where} ORDER BY ${orderBy} LIMIT 200 OFFSET ?`, [
      ...values,
      this.reviewPage() * 200,
    ]);
    const creditBindings = rows.some((row) => row.kind === 'FASTAG_TOPUP')
      ? await this.database.query<{ transaction_id: string }>(
          'SELECT DISTINCT c.transaction_id FROM sms_candidates c ' +
            "WHERE c.state IN ('IMPORTED','MATCHED_EXISTING') AND " +
            FASTAG_CREDIT_BINDING,
        )
      : [];
    if (revision !== this.refreshRevision || this.lock.locked() || !this.lock.foreground()) return;
    this.fastagCreditDebitIds.set(
      new Set(creditBindings.map(({ transaction_id }) => transaction_id)),
    );
    this.candidates.set(
      rows.map((r) => ({
        id: r.id,
        state: r.state,
        kind: r.kind,
        eventAt: r.event_at,
        item: r.payload ? (JSON.parse(r.payload) as SmsEvidence) : null,
        transactionId: r.transaction_id,
        readAt: r.read_at,
        decision: r.decision,
      })),
    );
  }
  async markRead(id: string, read: boolean): Promise<void> {
    this.assertUnlocked();
    const readAt = read ? new Date().toISOString() : null;
    await this.database.run('UPDATE sms_candidates SET read_at=?,updated_at=? WHERE id=?', [
      readAt,
      this.nextDecisionAt(),
      id,
    ]);
    ++this.refreshRevision;
    this.candidates.update((items) =>
      items
        .map((item) => (item.id === id ? { ...item, readAt } : item))
        .filter(
          (item) =>
            this.filters.read === 'ALL' ||
            (this.filters.read === 'READ' ? !!item.readAt : !item.readAt),
        ),
    );
    try {
      await this.refresh();
    } catch {
      this.notice.set('Read state saved. Refresh the inbox to reload counts.');
    }
  }
  /** Keep the original candidate as a dedup tombstone. Never touch financial tables. */
  private lastDismissalTime = 0;
  private nextDecisionAt(): string {
    this.lastDismissalTime = Math.max(Date.now(), this.lastDismissalTime + 1);
    return new Date(this.lastDismissalTime).toISOString();
  }
  async dismiss(id: string): Promise<SmsDismissal | null> {
    this.assertUnlocked();
    const dismissal = await this.database.atomic(async (tx) => {
      const [previous] = await tx.query<SmsDismissal['previous']>(
        'SELECT state,read_at,decision,updated_at,transaction_id FROM sms_candidates WHERE id=?',
        [id],
      );
      if (!previous) return null;
      const at = this.nextDecisionAt();
      const token =
        previous.decision === 'RESTORE_REVIEW_REQUIRED' ||
        ['IMPORTED', 'MATCHED_EXISTING'].includes(previous.state)
          ? previous.decision
          : `DISMISS:${crypto.randomUUID()}`;
      await tx.run(
        "UPDATE sms_candidates SET state=CASE WHEN state IN ('PENDING','DEFERRED','ERROR') THEN 'IGNORED' ELSE state END,read_at=?,decision=?,updated_at=? WHERE id=?",
        [at, token, at, id],
      );
      return { id, token, at, expires: Date.now() + 7000, previous };
    });
    if (!dismissal) return null;
    ++this.refreshRevision;
    this.candidates.update((items) => items.filter((item) => item.id !== id));
    await this.refreshAfterDismissal();
    return { ...dismissal, expires: Date.now() + 7000 };
  }
  async undoDismissal(dismissal: SmsDismissal): Promise<void> {
    this.assertUnlocked();
    if (Date.now() > dismissal.expires) return;
    const previous = dismissal.previous;
    const restored = await this.database.atomic((tx) =>
      tx.run(
        'UPDATE sms_candidates SET state=?,read_at=?,decision=?,updated_at=? WHERE id=? AND decision IS ? AND updated_at=? AND read_at=? AND transaction_id IS ? AND state=?',
        [
          previous.state,
          previous.read_at,
          previous.decision,
          previous.updated_at,
          dismissal.id,
          dismissal.token,
          dismissal.at,
          dismissal.at,
          previous.transaction_id,
          ['PENDING', 'DEFERRED', 'ERROR'].includes(previous.state) ? 'IGNORED' : previous.state,
        ],
      ),
    );
    ++this.refreshRevision;
    if (!restored) this.notice.set('This suggestion changed. Its newer decision was retained.');
    await this.refreshAfterDismissal();
  }
  private async refreshAfterDismissal(): Promise<void> {
    try {
      await this.refresh();
    } catch {
      this.notice.set('Suggestion decision saved. Refresh the inbox to reload counts.');
    }
  }
  /** Explicit adjustment of a matched meal snapshot; never called by discovery or auto-linking. */
  async adjustMatchedBalance(candidate: SmsCandidate): Promise<void> {
    this.assertUnlocked();
    const sources = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string; transaction_id: string }>(
        "SELECT payload,transaction_id FROM sms_candidates WHERE id=? AND state IN ('MATCHED_EXISTING','IMPORTED')",
        [candidate.id],
      );
      if (!row?.payload || !row.transaction_id)
        throw new Error('Choose a recorded wallet transaction first.');
      const item = JSON.parse(row.payload) as SmsEvidence;
      if (!validEvidence(item) || item.id !== candidate.id)
        throw new Error('Valid retained SMS evidence is required.');
      const [reconciliation] = await tx.query<{ decision: string }>(
        'SELECT decision FROM sms_reconciliation WHERE candidate_id=?',
        [candidate.id],
      );
      if (reconciliation?.decision.includes('BALANCE_RECONCILIATION'))
        return this.readStoredSources(tx);
      const [pref] = await tx.query<{ encrypted_value: string }>(
        "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
      );
      if (!pref) throw new Error('Saved wallet unavailable.');
      const sources = JSON.parse(pref.encrypted_value) as PaymentSource[];
      const ledger = (
        await tx.query<{ payload: string }>('SELECT payload FROM card_transactions')
      ).map((entry) => JSON.parse(entry.payload) as CardTransaction);
      const existing = ledger.find((entry) => entry.id === row.transaction_id);
      const source = sources.find((source) => source.id === existing?.cardId);
      if (!source || !existing) throw new Error('Recorded wallet entry unavailable.');
      if (
        !matchesTransactionType(existing, ledgerType(item)) ||
        existing.amountMinor !== item.amountMinor ||
        existing.transactionDate !== item.eventDate ||
        (existing.transactionTime && existing.transactionTime !== item.eventTime)
      )
        throw new Error(
          'The recorded entry changed. Review the transaction before adjusting its balance.',
        );
      const comparison = walletComparison(item, source, ledger, existing.id, sources);
      if (!comparison?.canAdjust)
        throw new Error(comparison?.explanation ?? 'The balance cannot be safely adjusted.');
      const delta = comparison.difference;
      this.reconcilePluxeeBalance(source, item, existing.id, comparison, new Date().toISOString());
      await tx.run("UPDATE app_preferences SET encrypted_value=? WHERE key='payment_sources'", [
        JSON.stringify(sources),
      ]);
      await this.saveSmsReconciliation(
        tx,
        candidate.id,
        {
          targetId: existing.id,
          table: 'card_transactions',
          decision: `${reconciliation?.decision ?? 'EXPLICIT_MATCH'}; BALANCE_RECONCILIATION: saved ${comparison.current}; expected ${comparison.expected}; reported ${comparison.reported}; baseline correction ${delta}`,
          amountMinor: item.amountMinor,
          at: new Date().toISOString(),
        },
        'balance-adjustment',
      );
      return sources;
    });
    this.store.acceptCommittedImport(null, sources);
    await this.refresh();
  }

  private async resolveSmsCandidate(
    tx: DatabaseSession,
    candidateId: string,
    state: 'IMPORTED' | 'MATCHED_EXISTING',
    reconciliation: SmsReconciliation,
    mode: 'explicit' | 'automatic' = 'explicit',
    markRead = true,
  ): Promise<void> {
    this.assertUnlocked();
    const { targetId, table, decision, at } = reconciliation;
    if (table === 'card_transactions') {
      // A load has one debit notice and, when available, one independently confirmed FASTag credit.
      const isFastagCredit = decision.startsWith(FASTAG_FUNDING_DECISION);
      const claims = await tx.query<{ is_credit: number; claim_count: number }>(
        'SELECT CASE WHEN (' +
          FASTAG_CREDIT_BINDING +
          ') THEN 1 ELSE 0 END AS is_credit, COUNT(*) AS claim_count ' +
          'FROM consumer_wallet_events load JOIN sms_candidates c ON c.transaction_id=load.source_transaction_id ' +
          "WHERE load.event_type='FUNDED_LOAD' AND load.source_transaction_id=? AND c.id<>? " +
          "AND c.state IN ('IMPORTED','MATCHED_EXISTING') GROUP BY is_credit",
        [targetId, candidateId],
      );
      if (claims.some(({ is_credit }) => is_credit === (isFastagCredit ? 1 : 0)))
        throw new Error(
          isFastagCredit
            ? 'This funding debit is already linked to another FASTag credit.'
            : 'This wallet load is already linked to another funding debit message.',
        );
      // An ordinary purchase can be converted to Wallet Loading during this operation.
      // If it already had conflicting links, refuse the new conversion without touching them.
      if (claims.some(({ claim_count }) => claim_count > 1))
        throw new Error('This debit has multiple existing SMS links. Choose a different debit.');
    }
    const updated = await tx.run(
      'UPDATE sms_candidates SET state=?,transaction_id=?,decision=?,updated_at=?,read_at=COALESCE(read_at,?) ' +
        "WHERE id=? AND state IN ('PENDING','DEFERRED') AND transaction_id IS NULL",
      [
        state,
        table === 'card_transactions' ? targetId : null,
        decision,
        at,
        markRead ? at : null,
        candidateId,
      ],
    );
    if (updated !== 1) throw new Error('Reopen this suggestion for review.');
    await this.saveSmsReconciliation(tx, candidateId, reconciliation, mode);
  }

  private async saveSmsReconciliation(
    tx: DatabaseSession,
    candidateId: string,
    { targetId, table, decision, amountMinor, at }: SmsReconciliation,
    mode: 'explicit' | 'automatic' | 'balance-adjustment',
  ): Promise<void> {
    this.assertUnlocked();
    // Domain checks run in the caller's transaction. This final write also requires
    // the selected target to exist and keeps the audit row's original identity.
    const changed = await tx.run(
      `INSERT INTO sms_reconciliation(id,candidate_id,target_id,decision,amount_minor,created_at)
       SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ${table} WHERE id=?)
       ON CONFLICT(candidate_id) DO UPDATE SET
         target_id=excluded.target_id,decision=excluded.decision,
         amount_minor=excluded.amount_minor,created_at=excluded.created_at
       WHERE (sms_reconciliation.target_id IS NULL AND (
           sms_reconciliation.decision='INVALIDATED_AUTOMATIC_LINK' AND ? IN ('automatic','explicit')
           OR sms_reconciliation.decision='RESTORE_REVIEW_REQUIRED' AND ?='explicit'
         )) OR (sms_reconciliation.target_id=excluded.target_id AND ?='balance-adjustment')`,
      [
        crypto.randomUUID(),
        candidateId,
        targetId,
        decision,
        amountMinor,
        at,
        targetId,
        mode,
        mode,
        mode,
      ],
    );
    if (changed !== 1)
      throw new Error(
        'The financial target or existing SMS reconciliation changed. Review it again.',
      );
  }

  private async readStoredSources(tx: DatabaseSession): Promise<PaymentSource[]> {
    const [row] = await tx.query<{ encrypted_value: string }>(
      "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
    );
    return row ? (JSON.parse(row.encrypted_value) as PaymentSource[]) : [];
  }

  private reconcilePluxeeBalance(
    source: PaymentSource,
    item: SmsEvidence,
    transactionId: string,
    comparison: NonNullable<ReturnType<typeof walletComparison>>,
    recordedAt: string,
  ): void {
    const record: WalletBalanceReconciliation = {
      candidateId: item.id,
      transactionId,
      eventAt: item.eventAt,
      eventAmountMinor: item.amountMinor,
      eventType: item.kind === 'PLUXEE_TOPUP' ? 'TOPUP' : 'PURCHASE',
      savedBalanceMinor: comparison.current,
      predictedBalanceMinor: comparison.expectedAfter,
      reportedBalanceMinor: comparison.reported,
      correctionMinor: comparison.difference,
      recordedAt,
    };
    source.balanceReconciliation ??= record;
    source.latestBalanceReconciliation = record;
    source.balanceMinor = comparison.reported;
    source.balanceCutoverAt = item.eventAt;
    source.balanceSnapshotMinor = comparison.reported;
    source.balanceCutoverReason = 'SMS_RECONCILIATION';
    source.autoLoad = false;
  }
  async markAllRead(): Promise<number> {
    this.assertUnlocked();
    if (this.markingRead()) return 0;
    this.markingRead.set(true);
    try {
      const count = await this.database.atomic((tx) =>
        tx.run('UPDATE sms_candidates SET read_at=? WHERE read_at IS NULL', [
          new Date().toISOString(),
        ]),
      );
      ++this.refreshRevision;
      this.unreadTotal.set(0);
      this.candidates.update((items) =>
        this.filters.read === 'UNREAD'
          ? []
          : items.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })),
      );
      try {
        await this.refresh();
      } catch {
        this.notice.set('Read state saved. Refresh the inbox to reload counts.');
      }
      return count;
    } finally {
      this.markingRead.set(false);
    }
  }
  async enable(days: number): Promise<void> {
    this.assertUnlocked();
    if (this.requestingPermission() || this.changingSync() || this.busy()) return;
    this.requestingPermission.set(true);
    this.error.set('');
    const revision = ++this.accessRevision;
    try {
      const status = await native.enable({
        since: days === 0 ? 0 : Date.now() - days * 86400000,
        batch: environment.smsPageSize,
      });
      if (revision !== this.accessRevision) return;
      this.accessRevision++;
      this.status.set(status);
      if (status.permission !== 'granted' || !status.enabled)
        this.error.set(
          status.permissionMessage ??
            'Android did not grant both SMS permissions. Check app settings or paste a message.',
        );
    } catch (error: unknown) {
      if (revision !== this.accessRevision) return;
      this.accessRevision++;
      this.error.set(
        error instanceof Error
          ? error.message
          : 'Android could not request SMS access. Check app settings or paste a message.',
      );
      try {
        await this.refreshAccess();
      } catch {
        /* Preserve the request error if the bridge is unavailable. */
      }
    } finally {
      this.requestingPermission.set(false);
    }
  }
  async refreshAccess(): Promise<void> {
    this.assertUnlocked();
    const revision = this.accessRevision;
    const status = await native.status();
    if (revision === this.accessRevision) {
      if (
        !this.requestingPermission() &&
        status.permission === 'granted' &&
        this.status()?.permission !== 'granted'
      )
        this.error.set('');
      this.status.set(status);
    }
  }
  async openSettings(): Promise<void> {
    this.assertUnlocked();
    await native.openSettings();
  }
  async disable(): Promise<void> {
    this.assertUnlocked();
    if (this.changingSync() || this.requestingPermission()) return;
    this.changingSync.set(true);
    this.cancelled = true;
    const revision = ++this.accessRevision;
    try {
      const status = await native.disable();
      if (revision === this.accessRevision) {
        this.accessRevision++;
        this.status.set(status);
      }
    } finally {
      this.changingSync.set(false);
    }
  }
  async cancel(): Promise<void> {
    this.cancelled = true;
    const revision = ++this.accessRevision;
    const status = await native.cancel();
    if (revision === this.accessRevision) {
      this.accessRevision++;
      this.status.set(status);
    }
  }
  async scan(rescanHistory = false): Promise<void> {
    if (this.busy()) return;
    this.assertUnlocked();
    this.busy.set(true);
    this.cancelled = false;
    this.error.set('');
    try {
      await this.refreshAccess();
      if (!this.canScan()) {
        this.error.set(
          this.status()?.permissionMessage ?? 'Enable both SMS permissions before scanning.',
        );
        return;
      }
      if (rescanHistory) await native.beginScan({ rescanHistory });
      else await native.beginScan();
      let more = true;
      while (more && !this.cancelled && !this.lock.locked() && this.lock.foreground()) {
        await this.handoff();
        const status = await native.scanPage();
        this.status.set(status);
        more = status.more;
      }
      await this.refresh();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Scan failed. Retry is safe.');
      if (!this.lock.locked() && this.lock.foreground()) {
        try {
          await this.refreshAccess();
        } catch {
          /* Keep the original scan failure. */
        }
      }
    } finally {
      this.busy.set(false);
      if (
        !this.cancelled &&
        this.canScan() &&
        this.status()?.backgroundPending &&
        (!this.lock.foreground() || this.lock.locked())
      )
        await native.catchUp();
    }
  }
  async paste(text: string): Promise<void> {
    this.assertUnlocked();
    const result = await native.parseText({ text });
    if (!validEvidence(result.item))
      throw new Error('No supported financial event found. OTP and marketing are discarded.');
    await this.stage([result.item]);
    await this.refresh();
  }
  private async stage(items: readonly SmsEvidence[]): Promise<void> {
    const activityCandidates: AndroidBankActivityEvidence[] = [];
    await this.database.atomic(async (tx) => {
      const [retention] = await tx.query<{ value: string }>(
        `SELECT value FROM sms_sync_state WHERE key='retention_cutoff'`,
      );
      for (const incoming of items) {
        const accountRaw = incoming.accountMask ?? incoming.accountDigits;
        const account = accountRaw ? parseBankAccountIdentifier(accountRaw) : undefined;
        const counterpartyRaw =
          incoming.counterpartyAccountMask ?? incoming.counterpartyAccountDigits;
        const counterparty = counterpartyRaw
          ? parseBankAccountIdentifier(counterpartyRaw)
          : undefined;
        const sanitized = {
          ...incoming,
          accountDigits: account?.suffix,
          accountMask: account?.mask,
          counterpartyAccountDigits: counterparty?.suffix,
          counterpartyAccountMask: counterparty?.mask,
        };
        delete sanitized.nativeQueueId;
        // A provider row ID is only a lookup hint. Adopt a legacy local identity
        // only if the saved evidence agrees on receipt and financial identity.
        const [exact] = sanitized.sourceMessageId?.startsWith('sms2-')
          ? await tx.query<{ id: string }>(
              "SELECT id FROM sms_candidates WHERE id=? OR (provider_id=? AND json_valid(payload) AND json_extract(payload,'$.sourceMessageId')=?) ORDER BY id=? DESC LIMIT 1",
              [sanitized.id, sanitized.providerId, sanitized.sourceMessageId, sanitized.id],
            )
          : [];
        const legacy =
          sanitized.sourceMessageId && !exact
            ? await tx.query<{ id: string; payload: string }>(
                "SELECT id,payload FROM sms_candidates WHERE provider_id=? AND payload IS NOT NULL AND json_valid(payload) AND COALESCE(json_extract(payload,'$.sourceMessageId'),'') NOT LIKE 'sms2-%' AND json_extract(payload,'$.receivedAt')=?",
                [sanitized.providerId, sanitized.receivedAt],
              )
            : [];
        const compatible = legacy.filter(({ payload }) => {
          const saved: unknown = JSON.parse(payload);
          return (
            validEvidence(saved) &&
            saved.kind === sanitized.kind &&
            saved.currency === sanitized.currency &&
            saved.amountMinor === sanitized.amountMinor &&
            saved.reference === sanitized.reference &&
            saved.issuer === sanitized.issuer &&
            saved.accountDigits === sanitized.accountDigits &&
            saved.cardDigits === sanitized.cardDigits
          );
        });
        const [old] =
          !sanitized.sourceMessageId && sanitized.legacyId && sanitized.legacyId !== sanitized.id
            ? await tx.query<{ id: string }>('SELECT id FROM sms_candidates WHERE id=?', [
                sanitized.legacyId,
              ])
            : [];
        const matched = exact ?? (compatible.length === 1 ? compatible[0] : undefined) ?? old;
        const item = matched ? { ...sanitized, id: matched.id } : sanitized;
        if (!retention || item.eventDate >= retention.value)
          activityCandidates.push({
            fingerprint: item.id,
            parserVersion: item.parserVersion,
            activityDate: item.eventDate,
            kind: item.kind,
            direction: bankDirection(item),
            purposeHint: item.purposeHint,
            accountDigits: item.accountDigits,
            accountMask: item.accountMask,
            counterpartyAccountDigits: item.counterpartyAccountDigits,
            counterpartyAccountMask: item.counterpartyAccountMask,
            issuer: item.issuer,
            reference: item.reference,
            amountMinor: item.amountMinor,
            currencyCode: item.currency,
            activityTime: item.eventTimeExplicit ? item.eventTime : undefined,
            dateFallback: item.dateFallback,
            merchant: item.merchant,
          });
        const changes = await tx.run(
          `INSERT OR IGNORE INTO sms_candidates(id, provider_id, event_at, kind, state, payload, updated_at, received_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            item.id,
            item.providerId,
            item.eventAt,
            item.kind,
            retention && item.eventDate < retention.value ? 'IGNORED' : 'PENDING',
            retention && item.eventDate < retention.value ? null : JSON.stringify(item),
            new Date().toISOString(),
            item.receivedAt,
          ],
        );
        if (!changes) this.duplicates.update((n) => n + 1);
        if (!changes && !(retention && item.eventDate < retention.value)) {
          // Reparsed evidence may improve a pending row, but cannot reset a decision/read flag.
          await tx.run(
            "UPDATE sms_candidates SET payload=?,kind=?,event_at=?,updated_at=? WHERE id=? AND state='PENDING'",
            [JSON.stringify(item), item.kind, item.eventAt, new Date().toISOString(), item.id],
          );
        }
      }
    });
    for (const candidate of activityCandidates) {
      await this.bankActivity.ingestAndroidSms(candidate);
    }
  }
  private async handoff(): Promise<void> {
    // A refresh cannot retain or drain an unbounded inbox; subsequent refreshes resume safely.
    for (let page = 0; page < 5; page++) {
      this.assertUnlocked();
      const { items } = await native.pending();
      if (!items.length) return;
      if (!items.every(validEvidence))
        throw new Error('Invalid native evidence; queue preserved for recovery.');
      await this.stage(items);
      // Crash here replays INSERT OR IGNORE without losing review decisions.
      await native.acknowledge({ ids: items.map((item) => item.nativeQueueId ?? item.id) });
    }
  }
  async decide(
    candidate: SmsCandidate,
    state: 'REJECTED' | 'DEFERRED' | 'IGNORED' | 'PENDING',
    expectedState?: ReviewState,
  ): Promise<'committed' | 'committed-refresh-failed' | 'unchanged'> {
    this.assertUnlocked();
    const changed = await this.database.atomic(async (tx) => {
      this.assertUnlocked();
      return tx.run(
        `UPDATE sms_candidates SET state=?, decision=CASE WHEN decision='RESTORE_REVIEW_REQUIRED' THEN decision ELSE ? END, updated_at=? WHERE id=? AND state<>? AND state NOT IN ('IMPORTED','MATCHED_EXISTING') AND (? IS NULL OR state=?)`,
        [
          state,
          'Manual review: ' + state,
          this.nextDecisionAt(),
          candidate.id,
          state,
          expectedState ?? null,
          expectedState ?? null,
        ],
      );
    });
    if (!changed) return 'unchanged';
    try {
      await this.refresh();
      return 'committed';
    } catch {
      return 'committed-refresh-failed';
    }
  }

  async rejectBatch(candidates: readonly SmsCandidate[]): Promise<void> {
    this.assertUnlocked();
    await this.database.atomic(async (tx) => {
      for (const candidate of candidates.slice(0, 200))
        await tx.run(
          `UPDATE sms_candidates SET state='REJECTED',updated_at=? WHERE id=? AND state IN ('PENDING','DEFERRED')`,
          [new Date().toISOString(), candidate.id],
        );
    });
    await this.refresh();
  }
  private async sequenceAlerts(
    tx: Pick<DatabaseSession, 'query'>,
    candidateId: string,
  ): Promise<readonly SmsSequenceAlert[]> {
    const [current] = await tx.query<{ payload: string | null; received_at: number | null }>(
      'SELECT payload,received_at FROM sms_candidates WHERE id=?',
      [candidateId],
    );
    if (!current) return [];
    let evidence: SmsEvidence | null = null;
    try {
      const value: unknown = current.payload ? JSON.parse(current.payload) : null;
      if (validEvidence(value)) evidence = value;
    } catch {
      return [];
    }
    const receipt = current.received_at ?? evidence?.receivedAt;
    if (!Number.isSafeInteger(receipt) || receipt === undefined) return [];
    const rows = [
      ...(await tx.query<{
        id: string;
        kind: SmsEvidence['kind'];
        payload: string | null;
        state: string;
        transaction_id: string | null;
        received_at: number | null;
        discovery_order: number;
      }>(
        `SELECT rowid AS discovery_order,id,kind,payload,state,transaction_id,received_at FROM sms_candidates
       WHERE COALESCE(received_at,CASE WHEN json_valid(payload) THEN json_extract(payload,'$.receivedAt') END) BETWEEN ? AND ?
          OR CASE WHEN json_valid(payload) THEN json_extract(payload,'$.reference') END=? ORDER BY rowid LIMIT 5001`,
        [receipt - 1800000, receipt, evidence?.reference ?? null],
      )),
    ];
    if (rows.length > 5000) return [];
    if (rows.length) {
      const orders = rows.map((row) => row.discovery_order);
      const barriers = await tx.query<(typeof rows)[number]>(
        `SELECT rowid AS discovery_order,id,kind,payload,state,transaction_id,received_at FROM sms_candidates WHERE rowid BETWEEN ? AND ? AND received_at IS NULL AND CASE WHEN json_valid(payload) THEN json_extract(payload,'$.receivedAt') END IS NULL LIMIT 5001`,
        [Math.min(...orders), Math.max(...orders)],
      );
      if (barriers.length > 5000) return [];
      for (const row of barriers) if (!rows.some((other) => other.id === row.id)) rows.push(row);
    }
    return rows.map((row) => {
      let item: SmsEvidence | null = null;
      try {
        const value: unknown = row.payload ? JSON.parse(row.payload) : null;
        if (validEvidence(value)) item = value;
      } catch {
        /* Missing evidence is a continuity barrier. */
      }
      return {
        id: row.id,
        kind: row.kind,
        item,
        state: row.state,
        transactionId: row.transaction_id ?? undefined,
        receivedAt: row.received_at ?? item?.receivedAt ?? null,
        discoveryOrder: row.discovery_order,
      };
    });
  }

  async splitSuggestion(
    candidate: SmsCandidate,
    sourceId: string,
  ): Promise<SmsSplitProposal | null> {
    this.assertUnlocked();
    return continuousSmsSplit(
      await this.sequenceAlerts(this.database, candidate.id),
      candidate.id,
      sourceId,
      this.store.transactions(),
    );
  }

  private async assertSplitTarget(
    tx: DatabaseSession,
    id: string,
    sourceId: string,
    ledger: readonly CardTransaction[],
    target: string,
  ): Promise<void> {
    if (!(await this.matchesSplitTarget(tx, id, sourceId, ledger, target)))
      throw new Error(
        'Financial SMS continuity changed or could not be verified. Approve normally and combine payments manually in Transactions.',
      );
  }

  private async matchesSplitTarget(
    tx: DatabaseSession,
    id: string,
    sourceId: string,
    ledger: readonly CardTransaction[],
    target: string,
  ): Promise<boolean> {
    const proposal = continuousSmsSplit(await this.sequenceAlerts(tx, id), id, sourceId, ledger);
    const groups = await readPaymentGroups(tx);
    const resolved =
      groups.find((group) => group.id === target || group.memberIds.includes(target))?.id ?? target;
    return proposal?.targetId === resolved;
  }

  async loadPurchaseReview(id: string): Promise<PurchaseReviewDraft | null> {
    this.assertUnlocked();
    const [row] = await this.database.query<{ encrypted_value: string }>(
      'SELECT encrypted_value FROM app_preferences WHERE key=?',
      [`sms_purchase_review:${id}`],
    );
    if (!row) return null;
    try {
      const draft: unknown = JSON.parse(row.encrypted_value);
      if (!draft || typeof draft !== 'object') return null;
      const values = draft as Record<string, unknown>;
      if (
        values['bankPurpose'] !== undefined &&
        !['PURCHASE', 'INCOME', 'TRANSFER', 'CARD_SETTLEMENT', 'LOAN_REPAYMENT'].includes(
          String(values['bankPurpose']),
        )
      )
        return null;
      if (
        ['categoryOverridden', 'categoryUnavailable'].some(
          (key) => values[key] !== undefined && typeof values[key] !== 'boolean',
        )
      )
        return null;
      if (
        values['splitTargetId'] !== undefined &&
        (typeof values['splitTargetId'] !== 'string' || values['splitTargetId'].length > 150)
      )
        return null;
      if (
        !['CARD', 'BANK'].includes(String(values['mode'])) ||
        typeof values['separate'] !== 'boolean' ||
        ![
          'source',
          'amount',
          'merchant',
          'transactionDate',
          'category',
          'existing',
          'paymentMethod',
          'paymentMethodDetail',
          'paymentMethodCustom',
          'smsAdditionalComment',
        ].every((key) => typeof values[key] === 'string' && values[key].length <= 500)
      )
        return null;
      return draft as PurchaseReviewDraft;
    } catch {
      return null;
    }
  }

  async savePurchaseReview(id: string, draft: PurchaseReviewDraft | null): Promise<void> {
    this.assertUnlocked();
    await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ state: string }>(
        'SELECT state FROM sms_candidates WHERE id=?',
        [id],
      );
      if (!row || !['PENDING', 'DEFERRED'].includes(row.state)) return;
      const key = `sms_purchase_review:${id}`;
      if (!draft) await tx.run('DELETE FROM app_preferences WHERE key=?', [key]);
      else
        await tx.run(
          'INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value',
          [key, JSON.stringify(draft)],
        );
    });
  }

  async approveFastagTopup(
    candidate: SmsCandidate,
    fastagSourceId: string,
    fundingSourceId: string,
    debitAmountMinor: number,
    confirmed: boolean,
    existingTransactionId = '',
    identityConfirmed = false,
    allowSeparate = false,
  ): Promise<void> {
    this.assertUnlocked();
    if (!confirmed) throw new Error('Review and explicitly confirm the FASTag funding debit.');
    if (!Number.isSafeInteger(debitAmountMinor) || debitAmountMinor <= 0)
      throw new Error('Enter a positive funding debit amount.');
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ state: string; payload: string | null }>(
        'SELECT state,payload FROM sms_candidates WHERE id=?',
        [candidate.id],
      );
      if (!row) throw new Error('Saved FASTag suggestion is unavailable.');
      if (['IMPORTED', 'MATCHED_EXISTING'].includes(row.state)) return null;
      if (!row.payload || !['PENDING', 'DEFERRED'].includes(row.state))
        throw new Error('Reopen this FASTag item for review first.');
      const parsed: unknown = JSON.parse(row.payload);
      if (!validEvidence(parsed) || parsed.id !== candidate.id || parsed.kind !== 'FASTAG_TOPUP')
        throw new Error('This item is not a FASTag top-up alert.');
      if (parsed.dateFallback)
        throw new Error(
          'The FASTag top-up event date is not explicit. Verify its date before funding.',
        );
      const [pref] = await tx.query<{ encrypted_value: string }>(
        "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
      );
      const sources = pref
        ? (JSON.parse(pref.encrypted_value) as PaymentSource[])
        : this.store.paymentSources().map((source) => ({ ...source }));
      const fastag = sources.find((source) => source.id === fastagSourceId);
      if (!fastag || fastag.kind !== 'FASTAG' || fastag.archived)
        throw new Error('Choose an active FASTag wallet.');
      const hasFastagIdentifiers = !!parsed.vehicleNumber || !!parsed.fastagId;
      const matchingFastags = eligibleSources(parsed, this.store.cards(), sources);
      if (
        hasFastagIdentifiers &&
        (matchingFastags.length !== 1 || matchingFastags[0] !== fastag.id) &&
        !identityConfirmed
      )
        throw new Error(
          'Confirm the selected FASTag because vehicle/ID evidence is unmatched or ambiguous.',
        );
      const [walletRow] = await tx.query<{ id: string; archived: number; payload: string }>(
        "SELECT id,archived,payload FROM consumer_wallets WHERE json_extract(payload,'$.fastagSourceId')=?",
        [fastag.id],
      );
      if (!walletRow || walletRow.archived)
        throw new Error('FASTag wallet ledger is unavailable. Reload Wallets and retry.');
      const wallet = JSON.parse(walletRow.payload) as ConsumerWallet;
      if (wallet.fastagSourceId !== fastag.id)
        throw new Error('FASTag wallet identity does not match this source.');
      if (
        wallet.fastagBalanceCutoverAt &&
        Date.parse(parsed.eventAt) < Date.parse(wallet.fastagBalanceCutoverAt)
      )
        throw new Error(
          'This FASTag top-up predates the verified balance baseline. Verify the current balance before applying it.',
        );
      const fundingCard = this.store.cards().find((card) => card.id === fundingSourceId);
      const fundingSource = sources.find((source) => source.id === fundingSourceId);
      if (
        fundingCard &&
        (fundingCard.archived || fundingCard.deletedAt || fundingCard.currencyCode !== 'INR')
      )
        throw new Error('Choose an active INR credit card as the funding source.');
      if (
        !fundingCard &&
        (!fundingSource || fundingSource.kind !== 'DEBIT' || fundingSource.archived)
      )
        throw new Error('Choose an active Bank/UPI source or credit card.');
      const decisionPrefix = FASTAG_FUNDING_DECISION + fastag.id + ':';
      const decision = decisionPrefix + fundingSourceId;
      if (parsed.eventTimeExplicit) {
        const [sameCredit] = await tx.query<{ id: string }>(
          'SELECT c.id FROM sms_candidates c JOIN sms_reconciliation r ON r.candidate_id=c.id ' +
            "WHERE c.kind='FASTAG_TOPUP' AND c.state IN ('IMPORTED','MATCHED_EXISTING') AND r.target_id IS NOT NULL " +
            "AND substr(r.decision,1,length(?))=? AND json_extract(c.payload,'$.eventTimeExplicit')=1 " +
            "AND json_extract(c.payload,'$.eventAt')=? AND json_extract(c.payload,'$.amountMinor')=? LIMIT 1",
          [decisionPrefix, decisionPrefix, parsed.eventAt, parsed.amountMinor],
        );
        if (sameCredit) throw new Error('This FASTag credit is already linked to a funding debit.');
      }
      let transaction: CardTransaction;
      if (existingTransactionId) {
        const [existingRow] = await tx.query<{ payload: string }>(
          'SELECT payload FROM card_transactions WHERE id=?',
          [existingTransactionId],
        );
        const existing = existingRow ? (JSON.parse(existingRow.payload) as CardTransaction) : null;
        if (
          !existing ||
          existing.cardId !== fundingSourceId ||
          existing.type !== 'PURCHASE' ||
          existing.amountMinor !== debitAmountMinor ||
          existing.currencyCode !== 'INR' ||
          existing.transactionDate !== parsed.eventDate
        )
          throw new Error('Choose a matching existing source debit for this FASTag top-up.');
        transaction =
          existing.paymentMethod === 'WALLET_LOADING'
            ? existing
            : { ...existing, paymentMethod: 'WALLET_LOADING', updatedAt: new Date().toISOString() };
      } else {
        const [possibleDebit] = await tx.query<{ id: string }>(
          "SELECT id FROM card_transactions WHERE type='PURCHASE' AND amount_minor=? AND currency_code='INR' " +
            "AND transaction_date=? AND COALESCE(card_id,json_extract(payload,'$.cardId'))=? LIMIT 1",
          [debitAmountMinor, parsed.eventDate, fundingSourceId],
        );
        if (possibleDebit && !allowSeparate)
          throw new Error(
            'Review the possible existing funding debit. Link it or confirm a separate debit.',
          );
        const timestamp = new Date().toISOString();
        transaction = {
          id: `fastag-funding-sms-${parsed.id}`,
          cardId: fundingSourceId,
          type: 'PURCHASE',
          amountMinor: debitAmountMinor,
          currencyCode: 'INR',
          transactionDate: parsed.eventDate,
          transactionTime: parsed.eventTimeExplicit ? parsed.eventTime : undefined,
          merchant: `FASTag top-up · ${fastag.nickname}`,
          categoryId: 'other',
          attachmentIds: [],
          origin: 'MANUAL',
          paymentMethod: 'WALLET_LOADING',
          notes: `Confirmed from FASTag credit SMS ${parsed.id}`,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
      }
      const saved = await this.store.saveSmsFastagFunding(tx, transaction, {
        walletId: wallet.id,
        loadedAmountMinor: parsed.amountMinor,
      });
      const now = new Date().toISOString();
      await this.resolveSmsCandidate(
        tx,
        candidate.id,
        existingTransactionId ? 'MATCHED_EXISTING' : 'IMPORTED',
        {
          targetId: saved.transaction.id,
          table: 'card_transactions',
          decision,
          amountMinor: parsed.amountMinor,
          at: now,
        },
      );
      return { transaction: saved.transaction, sources: saved.sources };
    });
    if (!result) {
      this.notice.set(
        'This FASTag top-up was already resolved. No additional funding debit was created.',
      );
      return;
    }
    this.store.acceptCommittedImport(result.transaction, result.sources);
    await this.consumerWallets.reloadFinancialHistory();
    this.notice.set('FASTag credit linked to the explicitly confirmed funding debit.');
    await this.refresh();
  }

  async approve(
    candidate: SmsCandidate,
    sourceId: string,
    amountMinor: number,
    merchant: string,
    existingId = '',
    reconciliation: ReconciliationChoice = 'PENDING',
    allowSeparate = false,
    settlementDate = '',
    statementDueMinor = 0,
    edits: ApprovalEdits = {},
  ): Promise<void> {
    this.assertUnlocked();
    const annotation = validateSmsPaymentAnnotation(edits, 'CARD');
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ state: string; payload: string | null }>(
        'SELECT state, payload FROM sms_candidates WHERE id = ?',
        [candidate.id],
      );
      if (!row)
        throw new Error('Saved suggestion is unavailable. Refresh the inbox before reviewing.');
      if (['IMPORTED', 'MATCHED_EXISTING'].includes(row.state)) return null;
      if (!row.payload || !['PENDING', 'DEFERRED'].includes(row.state))
        throw new Error('Reopen this item for review first.');
      const item: unknown = JSON.parse(row.payload);
      if (!validEvidence(item) || item.id !== candidate.id)
        throw new Error('Evidence unavailable.');
      if (suspectEvidence(item))
        throw new Error(
          'Possible statement or scheduled-charge misclassification. Recheck the original SMS before adding.',
        );
      const type = ledgerType(item);
      if (!type)
        throw new Error(
          'This notification is evidence only. Link or reconcile it explicitly; do not create spending.',
        );
      if (
        (edits.walletLoading &&
          (type !== 'PURCHASE' ||
            !['PURCHASE', 'PLUXEE_PURCHASE'].includes(item.kind) ||
            edits.walletLoadingApproved !== true ||
            !!edits.splitTargetId ||
            !edits.walletLoading.walletId.trim() ||
            !Number.isSafeInteger(edits.walletLoading.loadedAmountMinor) ||
            edits.walletLoading.loadedAmountMinor <= 0)) ||
        (!edits.walletLoading && edits.walletLoadingApproved)
      )
        throw new Error('Review and approve Wallet Loading only for a separate purchase debit.');
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !sourceId)
        throw new Error('Choose source and a valid amount.');
      const card = this.store.cards().find((c) => c.id === sourceId && !c.deletedAt);
      const [pref] = await tx.query<{ encrypted_value: string }>(
        `SELECT encrypted_value FROM app_preferences WHERE key = 'payment_sources'`,
      );
      const sources = pref
        ? (JSON.parse(pref.encrypted_value) as PaymentSource[])
        : this.store.paymentSources().map((source) => ({ ...source }));
      const source = sources.find((s) => s.id === sourceId);
      if (!existingId && (card?.archived || source?.archived))
        throw new Error(
          item.kind.startsWith('PLUXEE')
            ? 'This Pluxee wallet is archived. Restore it before creating a new transaction.'
            : 'This source is archived. Restore it before creating a new transaction; existing historical records can still be matched.',
        );
      const wallet = item.kind.startsWith('PLUXEE') || item.kind.startsWith('FASTAG');
      if (wallet && hasAnnotationValues(annotation))
        throw new Error('Payment method annotations are available only for card SMS reviews.');
      if (reconciliation === 'APPLY_EVENT' && !item.kind.startsWith('PLUXEE'))
        throw new Error('Explicit historical event application is only supported for Pluxee.');
      if (
        wallet
          ? !source || source.kind !== (item.kind.startsWith('FASTAG') ? 'FASTAG' : 'MEAL')
          : !card
      )
        throw new Error('Source type does not match this event.');
      if (card && card.currencyCode !== item.currency)
        throw new Error(
          'Currency differs from this card. Use manual entry with an explicit currency conversion.',
        );
      if (source?.kind === 'FASTAG') {
        const fastagMatches = eligibleSources(item, this.store.cards(), sources);
        if (
          (item.vehicleNumber || item.fastagId) &&
          (fastagMatches.length !== 1 || fastagMatches[0] !== source.id) &&
          edits.fastagIdentityConfirmed !== true
        )
          throw new Error(
            'Confirm the selected FASTag because vehicle/ID evidence is unmatched or ambiguous.',
          );
      }
      if (
        item.kind.startsWith('PLUXEE') &&
        (!source ||
          !isPluxeeSource(source) ||
          source.archived ||
          (item.issuer && normalizedIssuer(item.issuer) !== 'pluxee') ||
          (item.cardDigits && item.cardDigits !== source.lastDigits) ||
          !!item.accountDigits)
      )
        throw new Error('Choose the Pluxee wallet that matches the message suffix.');
      const ledger = (
        await tx.query<{ payload: string }>('SELECT payload FROM card_transactions')
      ).map((r) => JSON.parse(r.payload) as CardTransaction);
      const now = new Date().toISOString();
      let recordedDecision: string = reconciliation;
      const transactionDate = edits.transactionDate ?? item.eventDate;
      if (edits.splitTargetId) {
        if (
          existingId ||
          allowSeparate ||
          type !== 'PURCHASE' ||
          transactionDate !== item.eventDate ||
          amountMinor !== item.amountMinor
        )
          throw new Error(
            'Split grouping is a distinct new-payment decision. Keep the original SMS amount/date and do not select an existing duplicate.',
          );
        await this.assertSplitTarget(tx, item.id, sourceId, ledger, edits.splitTargetId);
      }
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(transactionDate) ||
        !Number.isFinite(Date.parse(transactionDate)) ||
        new Date(transactionDate).toISOString().slice(0, 10) !== transactionDate
      )
        throw new Error('Enter a valid event date.');
      if (item.kind === 'FASTAG_TOLL') {
        if (!source || source.kind !== 'FASTAG' || source.archived)
          throw new Error('Choose an active FASTag wallet.');
        if (existingId) throw new Error('Choose FASTag wallet activity, not a card transaction.');
        if (transactionDate !== item.eventDate)
          throw new Error('Keep the FASTag toll date from the SMS event timestamp.');
        const [walletRow] = await tx.query<{ id: string; payload: string; archived: number }>(
          "SELECT id,payload,archived FROM consumer_wallets WHERE json_extract(payload,'$.fastagSourceId')=?",
          [source.id],
        );
        if (!walletRow || walletRow.archived)
          throw new Error('FASTag wallet ledger is unavailable. Reload Wallets and retry.');
        const wallet = JSON.parse(walletRow.payload) as ConsumerWallet;
        if (wallet.fastagSourceId !== source.id)
          throw new Error('FASTag wallet identity does not match the selected source.');
        if (
          wallet.fastagBalanceCutoverAt &&
          Date.parse(item.eventAt) < Date.parse(wallet.fastagBalanceCutoverAt)
        )
          throw new Error(
            'This toll predates the verified balance baseline. Verify the current balance before applying it.',
          );
        const eventTime = item.eventTimeExplicit === true ? item.eventTime : undefined;
        const eventId = `fastag-sms-${item.id}`;
        const [sameIdRow] = await tx.query<{ payload: string }>(
          'SELECT payload FROM consumer_wallet_events WHERE id=?',
          [eventId],
        );
        const exactExisting = sameIdRow
          ? (JSON.parse(sameIdRow.payload) as ConsumerWalletEvent)
          : undefined;
        if (
          exactExisting &&
          (exactExisting.walletId !== walletRow.id ||
            exactExisting.eventType !== 'PURCHASE' ||
            exactExisting.eventDate !== item.eventDate ||
            exactExisting.amountMinor !== amountMinor ||
            exactExisting.eventTime !== eventTime)
        )
          throw new Error('This FASTag SMS identity was already used for a different toll event.');
        const candidates = exactExisting
          ? []
          : await tx.query<{ payload: string }>(
              "SELECT payload FROM consumer_wallet_events WHERE wallet_id=? AND event_type='PURCHASE' AND event_date=? AND amount_minor=?",
              [walletRow.id, item.eventDate, amountMinor],
            );
        const normalizedMerchant = normalizedFastagMerchant(item.merchant);
        const likelyDuplicate = candidates
          .map((candidate) => JSON.parse(candidate.payload) as ConsumerWalletEvent)
          .find(
            (event) =>
              !!normalizedMerchant &&
              normalizedFastagMerchant(event.merchant) === normalizedMerchant &&
              ((item.reference && event.reference === item.reference) ||
                (item.eventTimeExplicit === true && event.eventTime === item.eventTime) ||
                item.eventTimeExplicit !== true),
          );
        if (likelyDuplicate && !allowSeparate)
          throw new Error(
            'Possible duplicate FASTag toll: verify the plaza and exact event time, then confirm if this is a separate crossing.',
          );
        const duplicate = exactExisting;
        const now = new Date().toISOString();
        if (duplicate) {
          const decision = `FASTAG_TOLL_MATCHED:${duplicate.id}`;
          await this.resolveSmsCandidate(tx, candidate.id, 'MATCHED_EXISTING', {
            targetId: duplicate.id,
            table: 'consumer_wallet_events',
            decision,
            amountMinor,
            at: now,
          });
          return { fastagEvent: 'MATCHED' as const };
        }
        const event: ConsumerWalletEvent = {
          id: eventId,
          walletId: walletRow.id,
          eventType: 'PURCHASE',
          eventDate: item.eventDate,
          eventTime,
          amountMinor,
          balanceDeltaMinor: -amountMinor,
          merchant: merchant.trim().slice(0, 100) || item.merchant,
          reference: item.reference,
          memo: 'FASTag toll approved from SMS',
          createdAt: now,
          updatedAt: now,
        };
        await tx.run(
          'INSERT INTO consumer_wallet_events(id,wallet_id,event_type,event_date,event_time,amount_minor,balance_delta_minor,merchant,notes,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          [
            event.id,
            event.walletId,
            event.eventType,
            event.eventDate,
            event.eventTime ?? null,
            event.amountMinor,
            event.balanceDeltaMinor,
            event.merchant ?? null,
            event.memo ?? null,
            JSON.stringify(event),
            event.createdAt,
            event.updatedAt,
          ],
        );
        await allocateConsumerWalletDebit(tx, event, amountMinor);
        await assertChronologicalConsumerWalletLedger(tx, walletRow.id);
        const decision = `FASTAG_TOLL_RECORDED:${event.id}`;
        await this.resolveSmsCandidate(tx, candidate.id, 'IMPORTED', {
          targetId: event.id,
          table: 'consumer_wallet_events',
          decision,
          amountMinor,
          at: now,
        });
        await tx.run('DELETE FROM app_preferences WHERE key=?', [`sms_purchase_review:${item.id}`]);
        return { fastagEvent: 'RECORDED' as const };
      }
      const linkedTransaction = existingId
        ? ledger.find((entry) => entry.id === existingId)
        : undefined;
      if (item.kind === 'PURCHASE') {
        if (
          existingId &&
          ![
            ...existingSuggestions(item, sourceId, ledger, amountMinor, transactionDate),
            ...existingSuggestions(item, sourceId, ledger, amountMinor),
          ].some((entry) => entry.id === existingId)
        )
          throw new Error(
            'The selected purchase no longer matches its source, amount, currency, reference or timing. Review it again.',
          );
        const bindings = await tx.query<{ payload: string; transaction_id: string }>(
          "SELECT payload,transaction_id FROM sms_candidates WHERE state IN ('IMPORTED','MATCHED_EXISTING') AND payload IS NOT NULL",
        );
        const referenced = item.reference
          ? ledger.filter(
              (entry) =>
                entry.cardId === sourceId &&
                isPurchasePayment(entry) &&
                entry.reference === item.reference,
            )
          : [];
        if (referenced.some((entry) => entry.id !== existingId))
          throw new Error(
            'This referenced purchase is already recorded. Match its existing entry.',
          );
        for (const binding of bindings) {
          const other = JSON.parse(binding.payload) as SmsEvidence;
          const sameSource = ledger.some(
            (entry) => entry.id === binding.transaction_id && entry.cardId === sourceId,
          );
          if (
            sameSource &&
            item.reference &&
            other.kind === 'PURCHASE' &&
            other.reference === item.reference &&
            binding.transaction_id !== existingId
          )
            throw new Error(
              'This referenced purchase is already linked. Match its existing entry.',
            );
          if (
            existingId &&
            binding.transaction_id === existingId &&
            item.reference &&
            other.reference &&
            other.reference !== item.reference
          )
            throw new Error(
              'That purchase is already linked to other SMS evidence. Review its identity first.',
            );
        }
        recordedDecision = existingId
          ? 'EXPLICIT_MATCH'
          : allowSeparate
            ? 'CONFIRMED_SEPARATE_PURCHASE'
            : 'NEW_PURCHASE';
      }
      const comparison = source
        ? walletComparison(item, source, ledger, existingId || undefined, sources)
        : null;
      const unchangedEvent =
        amountMinor === item.amountMinor &&
        transactionDate === item.eventDate &&
        (!existingId ||
          (linkedTransaction?.cardId === sourceId &&
            matchesTransactionType(linkedTransaction, type) &&
            linkedTransaction.amountMinor === item.amountMinor &&
            linkedTransaction.transactionDate === item.eventDate &&
            (!linkedTransaction.transactionTime ||
              linkedTransaction.transactionTime === item.eventTime)));
      if (reconciliation === 'ADJUST_BALANCE' && item.kind.startsWith('PLUXEE')) {
        if (!unchangedEvent)
          throw new Error(
            'Restore the SMS amount, event date and recorded time before reconciling.',
          );
        if (!comparison?.canAdjust)
          throw new Error(
            comparison?.explanation ?? 'Verify the meal wallet and event order first.',
          );
      }
      const reconcileTopupSnapshot =
        reconciliation === 'PENDING' && unchangedEvent && comparison?.automaticRepair === true;
      const categoryRows = await tx.query<{
        id: string;
        name: string;
        icon: string;
        appliesTo: Category['appliesTo'];
        archived: number;
      }>('SELECT id,name,icon,applies_to AS appliesTo,archived FROM categories');
      const usableCategories = categoryRows.map((row) => ({ ...row, archived: !!row.archived }));
      const categoryStates = await tx.query<CategoryCatalogEntry>(
        'SELECT canonical_id,category_id,deleted FROM category_catalog_state',
      );
      const purposeCategory =
        type === 'PAYMENT'
          ? 'payment'
          : ['CASHBACK', 'REFUND'].includes(type ?? '') ||
              item.kind === 'PLUXEE_TOPUP' ||
              item.kind === 'FASTAG_TOPUP'
            ? 'contra-expenses'
            : type === 'CREDIT'
              ? 'income'
              : 'other';
      const defaultCategory = resolveCategory(
        purposeCategory,
        usableCategories,
        type ?? 'PURCHASE',
        categoryStates,
      );
      const selectedCategory = edits.categoryId
        ? resolveCategory(edits.categoryId, usableCategories, type ?? 'PURCHASE', categoryStates)
        : defaultCategory;
      const categoryWasExplicit = edits.categoryOverridden ?? !!edits.categoryId;
      if (
        (!existingId || reconciliation === 'REPAIR_EXISTING') &&
        categoryWasExplicit &&
        edits.categoryId &&
        selectedCategory !== edits.categoryId
      )
        throw new Error(
          'The selected category is unavailable or incompatible. Choose a valid category.',
        );
      let statement: CardStatement | null = null;
      let transaction: CardTransaction | null = null;
      let balanceAdjustment: CardTransaction | null = null;
      let fundingTransfer: SourceTransfer | null = null;
      let transactionId = existingId;
      if (existingId) {
        const existing = ledger.find((t) => t.id === existingId);
        if (!existing || existing.cardId !== sourceId || !matchesTransactionType(existing, type))
          throw new Error('Existing entry must have the same source and event type.');
        if (existing.amountMinor !== amountMinor && reconciliation !== 'REPAIR_EXISTING')
          throw new Error('Amounts differ. Repair the existing transaction before linking.');
        if (reconciliation === 'REPAIR_EXISTING') {
          if (!source || existing.type !== 'CREDIT')
            throw new Error('Only a confirmed existing wallet top-up can be repaired here.');
          transaction = {
            ...existing,
            amountMinor,
            merchant: merchant.trim().slice(0, 100),
            transactionDate,
            categoryId: selectedCategory ?? existing.categoryId,
            updatedAt: now,
          };
          await tx.run(
            'UPDATE card_transactions SET amount_minor=?,transaction_date=?,category_id=?,payload=?,updated_at=? WHERE id=?',
            [
              amountMinor,
              transactionDate,
              transaction.categoryId,
              JSON.stringify(transaction),
              now,
              existingId,
            ],
          );
          if (existing.sourceBalanceApplied !== false && !source.noLimit) {
            source.balanceMinor = (source.balanceMinor ?? 0) + amountMinor - existing.amountMinor;
            if (!Number.isSafeInteger(source.balanceMinor))
              throw new Error('Wallet balance would overflow.');
            await tx.run(
              `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
              [JSON.stringify(sources)],
            );
          }
        } else if (hasAnnotationValues(annotation) || edits.walletLoading) {
          transaction = annotateSmsRecord(existing, annotation, false, now);
          if (edits.walletLoading)
            transaction = { ...transaction, paymentMethod: 'WALLET_LOADING' };
          await tx.run('UPDATE card_transactions SET payload=?,updated_at=? WHERE id=?', [
            JSON.stringify(transaction),
            now,
            existing.id,
          ]);
          if (existing.type === 'PAYMENT') {
            const [funded] = await tx.query<{ payload: string }>(
              'SELECT payload FROM source_transfers WHERE payment_transaction_id=?',
              [existing.id],
            );
            if (funded) {
              fundingTransfer = annotateSmsRecord(
                JSON.parse(funded.payload) as SourceTransfer,
                annotation,
                false,
                now,
              );
              await tx.run('UPDATE source_transfers SET payload=?,updated_at=? WHERE id=?', [
                JSON.stringify(fundingTransfer),
                now,
                fundingTransfer.id,
              ]);
            }
          }
        }
      } else {
        if (reconciliation === 'REPAIR_EXISTING')
          throw new Error('Select the existing top-up to repair.');
        if (
          (item.kind === 'PLUXEE_TOPUP' || item.kind === 'PLUXEE_PURCHASE') &&
          [source?.balanceReconciliation, source?.latestBalanceReconciliation].some(
            (record) =>
              !!record &&
              Date.parse(record.eventAt) === Date.parse(item.eventAt) &&
              record.eventAmountMinor === item.amountMinor &&
              record.eventType === (item.kind === 'PLUXEE_TOPUP' ? 'TOPUP' : 'PURCHASE'),
          )
        )
          throw new Error(
            'This wallet event is already reconciled. Match its existing entry, or review its saved reconciliation if deleted.',
          );
        if (
          !allowSeparate &&
          !edits.splitTargetId &&
          (existingSuggestions(item, sourceId, ledger).length ||
            existingSuggestions(item, sourceId, ledger, amountMinor, transactionDate).length)
        )
          throw new Error(
            'Possible existing transaction. Match it or explicitly confirm a separate event.',
          );
        if (
          item.reference &&
          ledger.some(
            (entry) =>
              entry.cardId === sourceId &&
              entry.reference === item.reference &&
              entry.currencyCode === item.currency &&
              (entry.amountMinor === item.amountMinor || entry.amountMinor === amountMinor) &&
              matchesTransactionType(entry, type),
          )
        ) {
          throw new Error('This referenced transaction is already recorded. Match it instead.');
        }
        // Cross-message issuer confirmations with a shared reference cannot post twice.
        if (item.reference && (type === 'PAYMENT' || item.kind.startsWith('PLUXEE'))) {
          const bindings = await tx.query<{ payload: string; transaction_id: string }>(
            `SELECT payload,transaction_id FROM sms_candidates WHERE state IN ('IMPORTED','MATCHED_EXISTING') AND payload IS NOT NULL`,
          );
          if (
            bindings.some((r) => {
              const other = JSON.parse(r.payload) as SmsEvidence;
              return (
                other.reference === item.reference &&
                other.amountMinor === item.amountMinor &&
                ledgerType(other) === type &&
                ledger.some((t) => t.id === r.transaction_id && t.cardId === sourceId)
              );
            })
          )
            throw new Error('This referenced event is already linked. Match its existing entry.');
        }
        const cutoffDate = source?.balanceCutoverAt
          ? item.kind.startsWith('PLUXEE')
            ? indiaTodayIso(new Date(source.balanceCutoverAt))
            : source.balanceCutoverAt.slice(0, 10)
          : '';
        const uncertainSnapshotDay =
          item.kind.startsWith('PLUXEE') &&
          !!cutoffDate &&
          transactionDate === cutoffDate &&
          item.eventTimeExplicit !== true;
        const beforeCutover =
          !!source?.balanceCutoverAt &&
          ((item.kind.startsWith('PLUXEE')
            ? Date.parse(item.eventAt) <= Date.parse(source.balanceCutoverAt)
            : Date.parse(item.eventAt) < Date.parse(source.balanceCutoverAt)) ||
            transactionDate < cutoffDate);
        const knownSnapshot =
          source?.balanceCutoverReason === 'SMS_RECONCILIATION' &&
          !item.dateFallback &&
          transactionDate === item.eventDate &&
          !uncertainSnapshotDay;
        if (
          (beforeCutover || uncertainSnapshotDay) &&
          !reconcileTopupSnapshot &&
          !knownSnapshot &&
          reconciliation !== 'RETAIN_BALANCE' &&
          reconciliation !== 'APPLY_EVENT'
        )
          throw new Error(
            item.kind.startsWith('PLUXEE')
              ? 'Verify whether this event is included in the saved balance snapshot. Choose retain balance if included, or apply event if it has not affected funds.'
              : 'Historical wallet event precedes the balance snapshot. Choose retain balance to avoid double-counting.',
          );
        const retainBalance =
          (item.kind.startsWith('PLUXEE') && reconciliation === 'RETAIN_BALANCE') ||
          ((beforeCutover || uncertainSnapshotDay) &&
            !reconcileTopupSnapshot &&
            reconciliation !== 'APPLY_EVENT');
        transactionId = `sms-${item.id}`;
        transaction = annotateSmsRecord(
          {
            id: transactionId,
            cardId: sourceId,
            type,
            amountMinor,
            currencyCode: 'INR',
            transactionDate,
            transactionTime:
              (item.eventTimeExplicit === true || item.eventTimeFromReceipt === true) &&
              (item.kind !== 'PURCHASE' || transactionDate === item.eventDate)
                ? item.eventTime
                : undefined,
            reference: item.reference,
            merchant: merchant.trim().slice(0, 100),
            categoryId: selectedCategory,
            attachmentIds: [],
            createdAt: now,
            updatedAt: now,
            origin: 'SMS',
          },
          annotation,
          true,
          now,
          item.dateFallback ? ['SMS event date unavailable; received date used.'] : [],
        );
        if (edits.walletLoading) transaction = { ...transaction, paymentMethod: 'WALLET_LOADING' };
        transaction.sourceBalanceApplied = !retainBalance;
        // A verified SMS balance already contains earlier events; applying one would double-count.
        if (!retainBalance && source && walletAnchorPosition(source, transaction) === 'BEFORE')
          throw new Error(
            'The verified Pluxee balance already includes this earlier event. Choose retain balance.',
          );
        if (edits.relatedTransactionId) {
          const original = ledger.find((t) => t.id === edits.relatedTransactionId);
          if (
            type !== 'REFUND' ||
            !original ||
            original.type !== 'PURCHASE' ||
            original.cardId !== sourceId
          )
            throw new Error('Choose an original purchase on the same source.');
          transaction.relatedTransactionId = original.id;
        }
        await tx.run(
          `INSERT INTO card_transactions(id,card_id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [
            transaction.id,
            card?.id ?? null,
            transaction.categoryId,
            type,
            amountMinor,
            'INR',
            transactionDate,
            JSON.stringify(transaction),
            now,
            now,
          ],
        );
        if (transaction.relatedTransactionId)
          await tx.run(
            `INSERT INTO transaction_links(transaction_id,related_transaction_id,relationship_type,created_at) VALUES (?,?,'REFUND',?)`,
            [transaction.id, transaction.relatedTransactionId, now],
          );
        if (source && !source.noLimit && !retainBalance) {
          const walletDebit = type === 'PURCHASE' || item.kind === 'PLUXEE_FEE';
          source.balanceMinor =
            (source.balanceMinor ?? 0) + (walletDebit ? -amountMinor : amountMinor);
          if (!Number.isSafeInteger(source.balanceMinor))
            throw new Error('Wallet balance would overflow.');
          await tx.run(
            `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
            [JSON.stringify(sources)],
          );
        }
      }
      if (edits.walletLoading) {
        if (!transaction)
          throw new Error('The selected card debit could not be loaded as a wallet event.');
        await this.store.saveApprovedWalletLoad(tx, transaction, edits.walletLoading);
      }
      if (edits.fundingSourceId) {
        if (type !== 'PAYMENT' || !card)
          throw new Error('Only a card payment can be funded from a bank account.');
        const [trackingRow] = await tx.query<{ encrypted_value: string }>(
          'SELECT encrypted_value FROM app_preferences WHERE key=?',
          [BANK_CASH_TRACKING_KEY],
        );
        const settings = parseBankCashTracking(trackingRow?.encrypted_value);
        if (!bankTrackingEnabled(settings) || !settings.askCardSettlementFunding)
          throw new Error('Turn on bank deduction for card payments in Settings first.');
        const bank = sources.find((entry) => entry.id === edits.fundingSourceId);
        if (!bank || bank.kind !== 'DEBIT' || !bankCashTracked(bank, settings))
          throw new Error('Choose a tracked bank account with a confirmed balance.');
        const payment = existingId
          ? ledger.find((entry) => entry.id === existingId)
          : (transaction ?? undefined);
        if (!payment) throw new Error('Card payment unavailable.');
        const [funded] = await tx.query<{ payload: string }>(
          'SELECT payload FROM source_transfers WHERE payment_transaction_id=?',
          [payment.id],
        );
        if (funded) {
          const existingFunding = JSON.parse(funded.payload) as SourceTransfer;
          if (existingFunding.fromSourceId !== bank.id)
            throw new Error('This card payment is already funded from another bank account.');
          if (hasAnnotationValues(annotation)) {
            fundingTransfer = annotateSmsRecord(existingFunding, annotation, false, now);
            await tx.run('UPDATE source_transfers SET payload=?,updated_at=? WHERE id=?', [
              JSON.stringify(fundingTransfer),
              now,
              fundingTransfer.id,
            ]);
          }
        } else {
          fundingTransfer = annotateSmsRecord(
            applyTransferEffects(
              sources,
              null,
              {
                id: `sms-funding-${item.id}`,
                kind: 'CARD_SETTLEMENT',
                fromSourceId: bank.id,
                cardId: payment.cardId,
                paymentTransactionId: payment.id,
                amountMinor: payment.amountMinor,
                currencyCode: 'INR',
                transferDate: payment.transactionDate,
                transferTime: payment.transactionTime,
                description: payment.merchant,
                reference: item.reference,
                origin: 'SMS',
                balanceTiming: edits.fundingTiming,
                createdAt: now,
                updatedAt: now,
              },
              settings,
              now,
            ),
            annotation,
            true,
            now,
          );
          await tx.run(
            `INSERT INTO source_transfers(id,kind,from_source_id,to_source_id,payment_transaction_id,amount_minor,transfer_date,payload,created_at,updated_at) VALUES (?,?,?,NULL,?,?,?,?,?,?)`,
            [
              fundingTransfer.id,
              fundingTransfer.kind,
              fundingTransfer.fromSourceId,
              payment.id,
              fundingTransfer.amountMinor,
              fundingTransfer.transferDate,
              JSON.stringify(fundingTransfer),
              now,
              now,
            ],
          );
          await tx.run(
            `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
            [JSON.stringify(sources)],
          );
        }
      }
      if (reconcileTopupSnapshot && source && comparison) {
        this.reconcilePluxeeBalance(source, item, transactionId, comparison, now);
        await tx.run(
          `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
          [JSON.stringify(sources)],
        );
        const adjustmentLabel = comparison.difference < 0 ? 'decrease' : 'increase';
        recordedDecision =
          `APPROVED_BALANCE_RECONCILIATION: wallet ${source.id}; before ${comparison.current}; ` +
          `saved ${comparison.expectedAfter}; reported ${comparison.reported}; ` +
          `baseline ${adjustmentLabel} ${Math.abs(comparison.difference)} minor units; event ${item.eventAt}`;
      }
      if (
        reconciliation === 'ADJUST_BALANCE' &&
        item.kind.startsWith('PLUXEE') &&
        source &&
        comparison
      ) {
        this.reconcilePluxeeBalance(source, item, transactionId, comparison, now);
        recordedDecision =
          `EXPLICIT_BALANCE_RECONCILIATION: wallet ${source.id}; before ${comparison.current}; ` +
          `expected ${comparison.expectedAfter}; reported ${comparison.reported}; ` +
          `baseline correction ${comparison.difference}; event ${item.eventAt}`;
        await tx.run(
          `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
          [JSON.stringify(sources)],
        );
      } else if (reconciliation === 'ADJUST_BALANCE') {
        if (
          !source ||
          !wallet ||
          source.noLimit ||
          !Number.isSafeInteger(item.reportedBalanceMinor) ||
          (item.reportedBalanceMinor ?? -1) < 0
        )
          throw new Error('A reported wallet balance is required.');
        if (
          (source.balanceCutoverAt &&
            Date.parse(item.eventAt) < Date.parse(source.balanceCutoverAt)) ||
          ledger.some(
            (entry) =>
              entry.cardId === sourceId &&
              entry.id !== existingId &&
              entry.transactionDate >= item.eventDate,
          )
        )
          throw new Error(
            'This balance snapshot may be older than tracked activity. Retain the calculated balance.',
          );
        const delta = (item.reportedBalanceMinor ?? 0) - (source.balanceMinor ?? 0);
        if (delta) {
          balanceAdjustment = {
            id: `sms-adjustment-${item.id}`,
            cardId: sourceId,
            type: 'ADJUSTMENT',
            adjustmentPurpose: 'BALANCE_RECONCILIATION',
            adjustmentDirection: delta > 0 ? 'DECREASE' : 'INCREASE',
            amountMinor: Math.abs(delta),
            currencyCode: 'INR',
            transactionDate: item.eventDate,
            categoryId: 'other',
            merchant: 'Approved wallet balance reconciliation',
            notes: `Explicit user adjustment to reported balance at ${item.eventAt}`,
            relatedTransactionId: transactionId,
            attachmentIds: [],
            createdAt: now,
            updatedAt: now,
          };
          await tx.run(
            `INSERT INTO card_transactions(id,card_id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES (?,NULL,?,?,?,?,?,?,?,?)`,
            [
              balanceAdjustment.id,
              'other',
              'ADJUSTMENT',
              Math.abs(delta),
              'INR',
              item.eventDate,
              JSON.stringify(balanceAdjustment),
              now,
              now,
            ],
          );
          await tx.run(
            `INSERT INTO transaction_links(transaction_id,related_transaction_id,relationship_type,created_at) VALUES (?,?,'ADJUSTMENT',?)`,
            [balanceAdjustment.id, transactionId, now],
          );
        }
        source.balanceMinor = item.reportedBalanceMinor;
        source.balanceCutoverAt = item.eventAt;
        source.balanceSnapshotMinor = item.reportedBalanceMinor;
        await tx.run(
          `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
          [JSON.stringify(sources)],
        );
      }
      if (edits.splitTargetId) {
        const groupId = await attachPaymentGroup(tx, [transactionId], edits.splitTargetId);
        recordedDecision = `SPLIT_PAYMENT:${groupId}`;
        if (transaction) transaction = { ...transaction, splitGroupId: groupId };
      }
      await this.resolveSmsCandidate(
        tx,
        candidate.id,
        existingId ? 'MATCHED_EXISTING' : 'IMPORTED',
        {
          targetId: transactionId,
          table: 'card_transactions',
          decision: recordedDecision,
          amountMinor,
          at: now,
        },
      );
      await tx.run('DELETE FROM app_preferences WHERE key=?', [`sms_purchase_review:${item.id}`]);
      if (reconciliation === 'FULLY_PAID') {
        if (
          type !== 'PAYMENT' ||
          !card ||
          !/^\d{4}-\d{2}-\d{2}$/.test(settlementDate) ||
          !Number.isFinite(Date.parse(settlementDate)) ||
          !Number.isSafeInteger(statementDueMinor) ||
          statementDueMinor < 0
        )
          throw new Error('Choose a statement date and valid original due amount.');
        const [stored] = await tx.query<{ payload: string }>(
          'SELECT payload FROM statements WHERE card_id = ? AND statement_date = ?',
          [sourceId, settlementDate],
        );
        const previous = stored ? (JSON.parse(stored.payload) as CardStatement) : null;
        statement = {
          id: previous?.id ?? crypto.randomUUID(),
          cardId: sourceId,
          cycleStartDate: previous?.cycleStartDate ?? settlementDate,
          cycleEndDate: previous?.cycleEndDate ?? settlementDate,
          statementDate: settlementDate,
          dueDate: previous?.dueDate ?? item.eventDate,
          calculatedAmountMinor: previous?.calculatedAmountMinor ?? statementDueMinor,
          bankStatementAmountMinor: previous?.bankStatementAmountMinor ?? statementDueMinor,
          totalPaidMinor:
            (previous?.totalPaidMinor ?? 0) +
            (previous?.reconciledPaymentId === transactionId ? 0 : amountMinor),
          status: 'FULLY_PAID',
          reconciledPaymentId: transactionId,
          reconciledPaymentAmountMinor: amountMinor,
          notes:
            'User explicitly settled this statement; actual payment amount retained. Overall outstanding remains ledger-derived.',
        };
        await tx.run(
          `INSERT INTO statements(id,card_id,cycle_start_date,cycle_end_date,statement_date,due_date,payload) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`,
          [
            statement.id,
            sourceId,
            statement.cycleStartDate,
            statement.cycleEndDate,
            settlementDate,
            statement.dueDate,
            JSON.stringify(statement),
          ],
        );
      }
      return { transaction, sources, statement, balanceAdjustment, fundingTransfer };
    });
    if (result && 'fastagEvent' in result) {
      if (result.fastagEvent === 'RECORDED') await this.consumerWallets.reloadFinancialHistory();
    } else if (result) {
      this.store.acceptCommittedImport(result.transaction, result.sources);
      if (edits.walletLoading) this.walletHistoryRefreshNeeded.set(true);
      if (edits.splitTargetId) await this.store.refreshPaymentLedger();
      if (result.balanceAdjustment)
        this.store.acceptCommittedImport(result.balanceAdjustment, result.sources);
      if (result.statement) this.store.acceptCommittedStatement(result.statement);
      if (result.fundingTransfer)
        this.store.acceptCommittedTransfer(result.fundingTransfer, result.sources);
    }
    ++this.refreshRevision;
    this.notice.set(
      !result
        ? 'This suggestion was already resolved. No additional transaction was added.'
        : result && 'fastagEvent' in result
          ? result.fastagEvent === 'MATCHED'
            ? 'Duplicate FASTag toll matched to existing wallet activity; no second debit was recorded.'
            : 'FASTag toll recorded in wallet history; consolidated expenses were unchanged.'
          : existingId
            ? reconciliation === 'REPAIR_EXISTING'
              ? 'Existing wallet top-up repaired and matched.'
              : 'Matched existing transaction. Its recorded details are retained.'
            : 'Transaction approved and saved.',
    );
    // The ledger is already durable. A bridge/permission/inbox refresh error must not
    // tell the user the financial write failed or encourage a second manual entry.
    if (this.candidates().some((item) => item.id === candidate.id))
      this.total.update((total) => Math.max(0, total - 1));
    if (result && candidate.state === 'PENDING')
      this.pendingTotal.update((total) => Math.max(0, total - 1));
    this.candidates.update((items) => items.filter((item) => item.id !== candidate.id));
    try {
      await this.refresh();
    } catch {
      this.notice.set(
        result
          ? 'Transaction approved and saved. Review inbox could not refresh; retry refresh safely.'
          : 'Review decision retained. No additional transaction was added. Retry inbox refresh safely.',
      );
    }
  }

  /** Bank/aggregator/loan notices can bind to existing records, never create money or schedules. */
  async reconcileEvidence(
    candidate: SmsCandidate,
    targetId: string,
    targetKind: 'TRANSACTION' | 'INSTALLMENT' | 'LOAN',
  ): Promise<void> {
    this.assertUnlocked();
    const installment = await this.database.atomic(async (tx) => {
      const decision = `CONFIRMED_${targetKind}`;
      const [row] = await tx.query<{
        state: string;
        payload: string | null;
        decision: string | null;
        target_id: string | null;
      }>(
        'SELECT c.state,c.payload,r.decision,r.target_id FROM sms_candidates c LEFT JOIN sms_reconciliation r ON r.candidate_id=c.id WHERE c.id=?',
        [candidate.id],
      );
      if (
        row?.state === 'MATCHED_EXISTING' &&
        row.target_id === targetId &&
        row.decision === decision
      )
        return null;
      if (!row?.payload || !['PENDING', 'DEFERRED'].includes(row.state))
        throw new Error('Item is no longer pending.');
      const item: unknown = JSON.parse(row.payload);
      if (
        !validEvidence(item) ||
        item.id !== candidate.id ||
        !['BANK_DEBIT', 'BANK_CREDIT', 'BANK_TRANSFER', 'PAYMENT_INITIATED', 'LOAN_DEBIT'].includes(
          item.kind,
        )
      )
        throw new Error('This message cannot confirm a financial event.');
      let updated: EmiInstallment | null = null;
      if (targetKind === 'TRANSACTION') {
        const [target] = await tx.query<{ payload: string }>(
          'SELECT payload FROM card_transactions WHERE id = ?',
          [targetId],
        );
        if (!target) throw new Error('Choose an existing transaction.');
        const payment = JSON.parse(target.payload) as CardTransaction;
        if (payment.amountMinor !== item.amountMinor || payment.type !== 'PAYMENT')
          throw new Error(
            'Choose a matching existing card payment. This evidence does not confirm issuer receipt.',
          );
      } else if (targetKind === 'INSTALLMENT') {
        if (item.kind !== 'LOAN_DEBIT') throw new Error('Loan debit evidence required.');
        const [target] = await tx.query<{ payload: string }>(
          'SELECT payload FROM emi_installments WHERE id = ?',
          [targetId],
        );
        if (!target) throw new Error('Choose an existing installment.');
        updated = JSON.parse(target.payload) as EmiInstallment;
        if (updated.totalMinor !== item.amountMinor || updated.paid)
          throw new Error('Verify the installment amount and payment status.');
        updated = { ...updated, paid: true };
        await tx.run('UPDATE emi_installments SET paid = 1,payload = ? WHERE id = ?', [
          JSON.stringify(updated),
          targetId,
        ]);
      } else {
        if (item.kind !== 'LOAN_DEBIT') throw new Error('Loan debit evidence required.');
        const [target] = await tx.query<{ payload: string }>(
          'SELECT payload FROM loan_commitments WHERE id = ?',
          [targetId],
        );
        if (!target) throw new Error('Choose an existing loan commitment.');
        const loan = JSON.parse(target.payload) as { installmentMinor: number };
        if (loan.installmentMinor !== item.amountMinor)
          throw new Error('Loan installment amount differs. Keep this unmatched until verified.');
        // Loan commitments have no paid-installment ledger; retain an explicit dated reconciliation.
      }
      await this.resolveSmsCandidate(
        tx,
        candidate.id,
        'MATCHED_EXISTING',
        {
          targetId,
          table:
            targetKind === 'TRANSACTION'
              ? 'card_transactions'
              : targetKind === 'INSTALLMENT'
                ? 'emi_installments'
                : 'loan_commitments',
          decision,
          amountMinor: item.amountMinor,
          at: new Date().toISOString(),
        },
        'explicit',
        false,
      );
      return updated;
    });
    if (installment)
      this.store.emiInstallments.update((items) =>
        items.map((i) => (i.id === installment.id ? installment : i)),
      );
    await this.refresh();
  }

  /**
   * Explicit Bank/UPI review. Ledger rows, balances, transfers, funding links and the SMS decision
   * commit together; nothing here runs from discovery or background scanning.
   */
  private async bankTransactionClaimed(
    tx: DatabaseSession,
    candidateId: string,
    transactionId: string,
    allowFastagCredit: boolean,
  ): Promise<boolean> {
    const [claimed] = await tx.query<{ id: string }>(
      "SELECT c.id FROM sms_candidates c WHERE c.transaction_id=? AND c.state IN ('IMPORTED','MATCHED_EXISTING') AND c.id<>? " +
        'AND NOT (?=1 AND ' +
        FASTAG_CREDIT_BINDING +
        ')',
      [transactionId, candidateId, allowFastagCredit ? 1 : 0],
    );
    return !!claimed;
  }

  async approveBank(candidate: SmsCandidate, approval: BankApproval): Promise<void> {
    this.assertUnlocked();
    const annotation = validateSmsPaymentAnnotation(approval, 'BANK');
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ state: string; payload: string | null }>(
        'SELECT state, payload FROM sms_candidates WHERE id = ?',
        [candidate.id],
      );
      if (!row)
        throw new Error('Saved suggestion is unavailable. Refresh the inbox before reviewing.');
      if (['IMPORTED', 'MATCHED_EXISTING'].includes(row.state)) return null;
      if (!row.payload || !['PENDING', 'DEFERRED'].includes(row.state))
        throw new Error('Reopen this item for review first.');
      const item: unknown = JSON.parse(row.payload);
      if (!validEvidence(item) || item.id !== candidate.id || !isBankEvidence(item))
        throw new Error('This message cannot record a bank event.');
      const [pref] = await tx.query<{ encrypted_value: string }>(
        'SELECT encrypted_value FROM app_preferences WHERE key=?',
        [BANK_CASH_TRACKING_KEY],
      );
      const settings = parseBankCashTracking(pref?.encrypted_value);
      if (!bankPurposes(item, settings).includes(approval.purpose))
        throw new Error('Choose how this bank message should be recorded.');
      if (
        (approval.purpose === 'WALLET_LOADING' &&
          (!approval.walletLoading ||
            approval.walletLoadingApproved !== true ||
            !approval.walletLoading.walletId.trim() ||
            !Number.isSafeInteger(approval.walletLoading.loadedAmountMinor) ||
            approval.walletLoading.loadedAmountMinor <= 0)) ||
        (approval.purpose !== 'WALLET_LOADING' && approval.walletLoading)
      )
        throw new Error(
          'Choose a wallet, loaded amount and confirm Wallet Loading before approval.',
        );
      const direction = bankDirection(item);
      const amountMinor = approval.amountMinor;
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
        throw new Error('Enter a valid amount.');
      const date = approval.transactionDate;
      if (!validTransferDate(date)) throw new Error('Enter a valid event date.');
      const [stored] = await tx.query<{ encrypted_value: string }>(
        "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
      );
      const sources = stored
        ? (JSON.parse(stored.encrypted_value) as PaymentSource[])
        : this.store.paymentSources().map((source) => ({ ...source }));
      const source = sources.find((item) => item.id === approval.sourceId && !item.archived);
      if (!source) throw new Error('Choose the bank account named in this message.');
      const conflict = bankSourceConflict(item, source);
      if (conflict) throw new Error(conflict);
      const ledger = (
        await tx.query<{ payload: string }>('SELECT payload FROM card_transactions')
      ).map((entry) => JSON.parse(entry.payload) as CardTransaction);
      const now = new Date().toISOString();
      const time =
        item.eventTimeExplicit === true && date === item.eventDate ? item.eventTime : undefined;
      if (approval.splitTargetId) {
        if (
          approval.purpose !== 'PURCHASE' ||
          approval.existingId ||
          approval.allowSeparate ||
          date !== item.eventDate ||
          amountMinor !== item.amountMinor
        )
          throw new Error(
            'Split grouping requires a distinct new purchase with the original SMS amount and date.',
          );
        await this.assertSplitTarget(tx, item.id, source.id, ledger, approval.splitTargetId);
      }
      // An unknown issuer stays unknown unless the user explicitly enrolled this account's bank.
      const bankName =
        bankDisplayName(item.issuer) ?? (source.lastDigits ? source.institution : undefined);
      const accountSuffix = item.accountDigits ?? source.lastDigits;
      const description = approval.description.trim().slice(0, 100);
      let transaction: CardTransaction | null = null;
      let transfer: SourceTransfer | null = null;
      let linkedTransactionId: string | null = null;
      let targetId: string;
      let state: 'IMPORTED' | 'MATCHED_EXISTING' = 'IMPORTED';
      let transferAlreadyStored = false;
      const insertLedger = async (entry: CardTransaction, creditCardId: string | null) => {
        await tx.run(
          `INSERT INTO card_transactions(id,card_id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [
            entry.id,
            creditCardId,
            entry.categoryId,
            entry.type,
            entry.amountMinor,
            'INR',
            entry.transactionDate,
            JSON.stringify(entry),
            now,
            now,
          ],
        );
      };
      const assertUnclaimed = async (transactionId: string, allowFastagCredit = false) => {
        if (await this.bankTransactionClaimed(tx, item.id, transactionId, allowFastagCredit))
          throw new Error('That entry is already linked to another message.');
      };
      if (
        approval.purpose === 'PURCHASE' ||
        approval.purpose === 'WALLET_LOADING' ||
        approval.purpose === 'INCOME'
      ) {
        const type =
          approval.purpose === 'PURCHASE' || approval.purpose === 'WALLET_LOADING'
            ? 'PURCHASE'
            : 'CREDIT';
        if (type === 'PURCHASE' && item.reference) {
          if (
            ledger.some(
              (entry) =>
                entry.cardId === source.id &&
                matchesTransactionType(entry, type) &&
                entry.reference === item.reference &&
                entry.id !== approval.existingId,
            )
          )
            throw new Error('This referenced bank purchase is already recorded. Match it instead.');
          const bindings = await tx.query<{ payload: string; transaction_id: string }>(
            "SELECT payload,transaction_id FROM sms_candidates WHERE state IN ('IMPORTED','MATCHED_EXISTING') AND payload IS NOT NULL AND id<>?",
            [item.id],
          );
          if (
            bindings.some((binding) => {
              const other = JSON.parse(binding.payload) as SmsEvidence;
              return (
                other.reference === item.reference &&
                bankDirection(other) === direction &&
                ledger.some(
                  (entry) => entry.id === binding.transaction_id && entry.cardId === source.id,
                ) &&
                binding.transaction_id !== approval.existingId
              );
            })
          )
            throw new Error('This referenced bank purchase is already linked. Match it instead.');
        }
        if ((type === 'PURCHASE') !== (direction === 'DEBIT'))
          throw new Error('The message direction does not match this choice.');
        if (approval.existingId) {
          const existing = ledger.find((entry) => entry.id === approval.existingId);
          if (
            !existing ||
            existing.cardId !== source.id ||
            !matchesTransactionType(existing, type) ||
            existing.amountMinor !== amountMinor
          )
            throw new Error(
              'Choose an existing entry with the same account, direction and amount.',
            );
          if (
            type === 'PURCHASE' &&
            ![
              ...bankExistingSuggestions(item, type, source.id, ledger, amountMinor, date),
              ...bankExistingSuggestions(item, type, source.id, ledger, amountMinor),
            ].some((entry) => entry.id === existing.id)
          )
            throw new Error(
              'The selected purchase no longer matches its currency, reference or timing. Review it again.',
            );
          await assertUnclaimed(existing.id, existing.paymentMethod === 'WALLET_LOADING');
          targetId = linkedTransactionId = existing.id;
          state = 'MATCHED_EXISTING';
          if (approval.purpose === 'WALLET_LOADING' || hasAnnotationValues(annotation)) {
            transaction = annotateSmsRecord(
              approval.purpose === 'WALLET_LOADING'
                ? { ...existing, paymentMethod: 'WALLET_LOADING' }
                : existing,
              annotation,
              false,
              now,
            );
            if (approval.purpose === 'WALLET_LOADING')
              transaction = { ...transaction, paymentMethod: 'WALLET_LOADING' };
            await tx.run('UPDATE card_transactions SET payload=?,updated_at=? WHERE id=?', [
              JSON.stringify(transaction),
              now,
              existing.id,
            ]);
          }
        } else {
          if (
            !approval.allowSeparate &&
            !approval.splitTargetId &&
            (bankExistingSuggestions(item, type, source.id, ledger, amountMinor, date).length ||
              (type === 'PURCHASE' &&
                bankExistingSuggestions(item, type, source.id, ledger).length))
          )
            throw new Error(
              'Possible existing transaction. Match it or explicitly confirm a separate event.',
            );
          if (item.reference) {
            const bindings = await tx.query<{ payload: string }>(
              "SELECT payload FROM sms_candidates WHERE state IN ('IMPORTED','MATCHED_EXISTING') AND payload IS NOT NULL AND id<>?",
              [item.id],
            );
            if (
              bindings.some((binding) => {
                const other = JSON.parse(binding.payload) as SmsEvidence;
                return (
                  other.reference === item.reference &&
                  other.amountMinor === item.amountMinor &&
                  bankDirection(other) === direction &&
                  accountSuffixMatches(other.accountDigits, item.accountDigits)
                );
              })
            )
              throw new Error('This referenced bank event is already recorded. Match it instead.');
          }
          const categoryRows = await tx.query<{
            id: string;
            name: string;
            icon: string;
            colour: string | null;
            appliesTo: Category['appliesTo'];
            archived: number;
          }>('SELECT id,name,icon,colour,applies_to AS appliesTo,archived FROM categories');
          const categories = categoryRows.map((row) => ({
            ...row,
            colour: row.colour ?? undefined,
            archived: !!row.archived,
          }));
          const categoryStates = await tx.query<CategoryCatalogEntry>(
            'SELECT canonical_id,category_id,deleted FROM category_catalog_state',
          );
          const categoryPurpose = approval.purpose === 'INCOME' ? 'INCOME' : 'PURCHASE';
          const suggestedCategory =
            approval.categoryId ??
            resolveCategory(
              approval.purpose === 'INCOME' ? 'income' : 'other',
              categories,
              categoryPurpose,
              categoryStates,
            );
          const categoryId = resolveCategory(
            suggestedCategory,
            categories,
            categoryPurpose,
            categoryStates,
          );
          const categoryWasExplicit = approval.categoryOverridden ?? !!approval.categoryId;
          if (categoryWasExplicit && approval.categoryId && categoryId !== approval.categoryId)
            throw new Error(
              'The selected category is unavailable or incompatible. Choose a valid category.',
            );
          if (!approval.baselineTiming && needsBaselineConfirmation(source, settings, date, time))
            throw new Error(TIMING_QUESTION);
          transaction = annotateSmsRecord(
            applyBankCashTransaction(
              sources,
              null,
              {
                id: `sms-${item.id}`,
                cardId: source.id,
                type,
                amountMinor,
                currencyCode: 'INR',
                transactionDate: date,
                transactionTime: time,
                reference: item.reference,
                merchant: description || undefined,
                categoryId,
                bankName,
                accountSuffix,
                origin: 'SMS',
                balanceTiming: approval.baselineTiming,
                attachmentIds: [],
                createdAt: now,
                updatedAt: now,
              },
              settings,
              now,
            ),
            annotation,
            true,
            now,
            item.dateFallback ? ['SMS event date unavailable; received date used.'] : [],
          );
          if (approval.purpose === 'WALLET_LOADING')
            transaction = { ...transaction, paymentMethod: 'WALLET_LOADING' };
          await insertLedger(transaction, null);
          targetId = linkedTransactionId = transaction.id;
        }
        if (approval.purpose === 'WALLET_LOADING') {
          if (!transaction)
            throw new Error('The selected existing debit could not be loaded as a wallet event.');
          await this.store.saveApprovedWalletLoad(tx, transaction, approval.walletLoading!);
        }
      } else if (approval.purpose === 'TRANSFER') {
        const other = sources.find(
          (entry) => entry.id === approval.counterpartySourceId && !entry.archived,
        );
        if (!other || !isBankOrCash(other) || other.id === source.id)
          throw new Error('Choose the other account or cash that you own.');
        if (
          other.kind === 'DEBIT' &&
          other.lastDigits &&
          item.counterpartyAccountDigits &&
          !accountSuffixMatches(other.lastDigits, item.counterpartyAccountDigits)
        )
          throw new Error('The other account suffix differs from the message.');
        const from = direction === 'DEBIT' ? source : other;
        const to = direction === 'DEBIT' ? other : source;
        const existing = (
          await tx.query<{ payload: string }>(
            'SELECT payload FROM source_transfers WHERE from_source_id=? AND to_source_id=? AND amount_minor=?',
            [from.id, to.id, amountMinor],
          )
        )
          .map((entry) => JSON.parse(entry.payload) as SourceTransfer)
          .filter(
            (entry) => !(entry.reference && item.reference && entry.reference !== item.reference),
          );
        if (approval.existingTransferId) {
          const linked = existing.find((entry) => entry.id === approval.existingTransferId);
          if (!linked)
            throw new Error('Choose an existing transfer between these accounts with this amount.');
          targetId = linked.id;
          state = 'MATCHED_EXISTING';
          if (hasAnnotationValues(annotation)) {
            transfer = annotateSmsRecord(linked, annotation, false, now);
            await tx.run('UPDATE source_transfers SET payload=?,updated_at=? WHERE id=?', [
              JSON.stringify(transfer),
              now,
              linked.id,
            ]);
            transferAlreadyStored = true;
          }
        } else {
          if (
            !approval.allowSeparate &&
            existing.some(
              (entry) =>
                (!!entry.reference && entry.reference === item.reference) ||
                Math.abs(Date.parse(entry.transferDate) - Date.parse(date)) <= 86400000,
            )
          )
            throw new Error('Possible existing transfer. Link it so the money moves only once.');
          transfer = annotateSmsRecord(
            applyTransferEffects(
              sources,
              null,
              {
                id: `sms-transfer-${item.id}`,
                kind: transferKindFor(from, to),
                fromSourceId: from.id,
                toSourceId: to.id,
                amountMinor,
                currencyCode: 'INR',
                transferDate: date,
                transferTime: time,
                description: description || undefined,
                reference: item.reference,
                origin: 'SMS',
                balanceTiming: approval.baselineTiming,
                createdAt: now,
                updatedAt: now,
              },
              settings,
              now,
            ),
            annotation,
            true,
            now,
          );
          targetId = transfer.id;
        }
      } else {
        if (direction !== 'DEBIT') throw new Error('Only an outgoing bank debit can fund this.');
        if (source.kind !== 'DEBIT' || !bankCashTracked(source, settings))
          throw new Error("Set this bank account's current balance first.");
        let fundedPayment: CardTransaction | null = null;
        let existingFunding: SourceTransfer | null = null;
        if (approval.purpose === 'CARD_SETTLEMENT') {
          if (approval.existingId) {
            const payment = ledger.find((entry) => entry.id === approval.existingId);
            if (
              !payment ||
              payment.type !== 'PAYMENT' ||
              !this.store.cards().some((card) => card.id === payment.cardId) ||
              payment.amountMinor !== amountMinor
            )
              throw new Error('Choose the recorded card payment with the same amount.');
            const [funded] = await tx.query<{ payload: string }>(
              'SELECT payload FROM source_transfers WHERE payment_transaction_id=?',
              [payment.id],
            );
            fundedPayment = payment;
            if (hasAnnotationValues(annotation)) {
              transaction = annotateSmsRecord(payment, annotation, false, now);
              await tx.run('UPDATE card_transactions SET payload=?,updated_at=? WHERE id=?', [
                JSON.stringify(transaction),
                now,
                payment.id,
              ]);
              fundedPayment = transaction;
            }
            if (funded) {
              const matchedFunding = JSON.parse(funded.payload) as SourceTransfer;
              existingFunding = matchedFunding;
              if (matchedFunding.fromSourceId !== source.id) {
                const existingFundingSource = sources.find(
                  (entry) => entry.id === matchedFunding.fromSourceId,
                );
                throw new Error(
                  `This card payment is already funded from ${existingFundingSource?.nickname ?? 'another bank account'}, not ${source.nickname}. Choose the matching bank account or review the payment separately.`,
                );
              }
              if (hasAnnotationValues(annotation)) {
                transfer = annotateSmsRecord(existingFunding, annotation, false, now);
                await tx.run('UPDATE source_transfers SET payload=?,updated_at=? WHERE id=?', [
                  JSON.stringify(transfer),
                  now,
                  existingFunding.id,
                ]);
                transferAlreadyStored = true;
              }
            }
            state = 'MATCHED_EXISTING';
          } else {
            const card = this.store
              .cards()
              .find((entry) => entry.id === approval.cardId && !entry.archived && !entry.deletedAt);
            if (!card) throw new Error('Choose the credit card that was paid.');
            if (
              !approval.allowSeparate &&
              ledger.some(
                (entry) =>
                  entry.cardId === card.id &&
                  entry.type === 'PAYMENT' &&
                  entry.amountMinor === amountMinor &&
                  Math.abs(Date.parse(entry.transactionDate) - Date.parse(date)) <= 3 * 86400000,
              )
            )
              throw new Error(
                'Possible existing card payment. Match it so the payment is counted once.',
              );
            fundedPayment = transaction = annotateSmsRecord(
              {
                id: `sms-${item.id}`,
                cardId: card.id,
                type: 'PAYMENT',
                amountMinor,
                currencyCode: 'INR',
                transactionDate: date,
                transactionTime: time,
                reference: item.reference,
                merchant: description || `Card payment from ${bankName ?? source.nickname}`,
                categoryId: 'payment',
                bankName,
                accountSuffix,
                origin: 'SMS',
                attachmentIds: [],
                createdAt: now,
                updatedAt: now,
              },
              annotation,
              true,
              now,
              item.dateFallback ? ['SMS event date unavailable; received date used.'] : [],
            );
            await insertLedger(transaction, card.id);
          }
          await assertUnclaimed(fundedPayment.id);
          linkedTransactionId = fundedPayment.id;
        }
        if (!existingFunding) {
          transfer = annotateSmsRecord(
            applyTransferEffects(
              sources,
              null,
              {
                id: `sms-${approval.purpose === 'CARD_SETTLEMENT' ? 'funding' : 'loan'}-${item.id}`,
                kind: approval.purpose,
                fromSourceId: source.id,
                cardId: fundedPayment?.cardId,
                paymentTransactionId: fundedPayment?.id,
                amountMinor: fundedPayment?.amountMinor ?? amountMinor,
                currencyCode: 'INR',
                transferDate: fundedPayment?.transactionDate ?? date,
                transferTime: fundedPayment ? fundedPayment.transactionTime : time,
                description: description || undefined,
                reference: item.reference,
                origin: 'SMS',
                balanceTiming: approval.baselineTiming,
                createdAt: now,
                updatedAt: now,
              },
              settings,
              now,
            ),
            annotation,
            true,
            now,
            item.dateFallback ? ['SMS event date unavailable; received date used.'] : [],
          );
        }
        const resolvedTargetId = fundedPayment?.id ?? transfer?.id;
        if (!resolvedTargetId)
          throw new Error('Unable to resolve the approved bank settlement or loan repayment.');
        targetId = resolvedTargetId;
      }
      if (transfer && !transferAlreadyStored)
        await tx.run(
          `INSERT INTO source_transfers(id,kind,from_source_id,to_source_id,payment_transaction_id,amount_minor,transfer_date,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
          [
            transfer.id,
            transfer.kind,
            transfer.fromSourceId,
            transfer.toSourceId ?? null,
            transfer.paymentTransactionId ?? null,
            transfer.amountMinor,
            transfer.transferDate,
            JSON.stringify(transfer),
            now,
            now,
          ],
        );
      let decision = `BANK_${approval.purpose}${state === 'MATCHED_EXISTING' ? '_LINKED' : approval.purpose === 'PURCHASE' && approval.allowSeparate ? '_CONFIRMED_SEPARATE' : ''}`;
      if (approval.splitTargetId) {
        const groupId = await attachPaymentGroup(tx, [targetId], approval.splitTargetId);
        decision = `BANK_PURCHASE_SPLIT:${groupId}`;
        if (transaction) transaction = { ...transaction, splitGroupId: groupId };
      }
      await tx.run('DELETE FROM app_preferences WHERE key=?', [`sms_purchase_review:${item.id}`]);
      await this.resolveSmsCandidate(tx, candidate.id, state, {
        targetId,
        table: targetId === linkedTransactionId ? 'card_transactions' : 'source_transfers',
        decision,
        amountMinor,
        at: now,
      });
      await tx.run(
        `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
        [JSON.stringify(sources)],
      );
      return { transaction, transfer, sources, state };
    });
    if (result) {
      this.store.acceptCommittedImport(result.transaction, result.sources);
      if (approval.purpose === 'WALLET_LOADING') this.walletHistoryRefreshNeeded.set(true);
      if (approval.splitTargetId) await this.store.refreshPaymentLedger();
      this.store.acceptCommittedTransfer(result.transfer, result.sources);
    }
    ++this.refreshRevision;
    this.notice.set(
      !result
        ? 'This suggestion was already resolved. Nothing was added again.'
        : result.state === 'MATCHED_EXISTING'
          ? 'Linked to the existing record. No money was counted again.'
          : 'Bank event approved and saved.',
    );
    if (this.candidates().some((item) => item.id === candidate.id))
      this.total.update((total) => Math.max(0, total - 1));
    if (result && candidate.state === 'PENDING')
      this.pendingTotal.update((total) => Math.max(0, total - 1));
    this.candidates.update((items) => items.filter((item) => item.id !== candidate.id));
    try {
      await this.refresh();
    } catch {
      this.notice.set(
        result
          ? 'Bank event saved. Review inbox could not refresh; retry refresh safely.'
          : 'Review decision retained. Nothing was added again. Retry inbox refresh safely.',
      );
    }
  }
}
