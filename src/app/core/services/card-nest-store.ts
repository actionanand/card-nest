import { eligibleWalletLoadingDestinations, WalletLoadingFundingKind } from './wallet-loading';
import { createEmiSchedule, eligibleEmiCycles } from './emi';
import { DateFormatService } from './date-format.service';
import { Service, computed, inject, signal } from '@angular/core';
import { CommittedSaveRefreshError } from './committed-save-refresh-error';
import {
  ADD_ON_RELATIONSHIPS,
  AddOnCardProfile,
  BalanceTiming,
  BankCashTrackingSettings,
  CardTransaction,
  CardStatement,
  Category,
  CardNetwork,
  CreditCard,
  DashboardSnapshot,
  EmiInstallment,
  EmiPlan,
  LoanCommitment,
  MonthlyIncomeRecord,
  PaymentSource,
  PaymentGroup,
  RecurringRule,
  SourceBalanceAdjustment,
  SourceTransfer,
  ConsumerWallet,
  ConsumerWalletEvent,
  ConsumerWalletExpenseReversal,
  WalletLoadingDetails,
} from '../models/domain';
import { DatabaseSession, SqliteDatabase } from '../data/sqlite-database';
import { assertChronologicalConsumerWalletLedger } from '../data/consumer-wallet-ledger';
import { walletEffectApplies } from './wallet-anchor';
import {
  bankDisplayName,
  displayBankAccountSuffix,
  fingerprintCompleteBankAccount,
  fingerprintsMatch,
  fingerprintsProveDistinct,
  legacyFingerprintCompleteBankAccount,
  matchesBank,
  parseBankAccountIdentifier,
} from './bank-account-identifier';
import {
  BANK_CASH_TRACKING_KEY,
  DEFAULT_BANK_CASH_TRACKING,
  bankTrackingEnabled,
  cashTrackingEnabled,
  applyBankCashTransaction,
  applyTransferEffects,
  applyWalletTransaction,
  bankAccountLabel,
  bankCashTracked,
  hasWalletBaseline,
  isBankOrCash,
  liquidTotals,
  parseBankCashTracking,
  sourceBalanceTrackingEnabled,
  reverseBalanceEffect,
  reverseTransferEffects,
  TIMING_QUESTION,
  needsBaselineConfirmation,
  transferKindFor,
  validTransferDate,
} from './source-balance';
import {
  CardBillingDue,
  isTransactionIncludedInStatement,
  paymentDueDate,
  latestStatementDateFor,
  normalizeCardDueDateRule,
  previousStatementDate,
  toIsoDate,
} from './billing-cycle';
import { calculateOutstanding, transactionEffect } from './money';
import {
  netInformationalWalletSpending,
  projectConsolidatedSpending,
  sumConsolidatedSpending,
} from './financial-spending';
import {
  attachPaymentGroup,
  detachPaymentGroup,
  eligiblePaymentMember,
  PaymentGroupEdits,
  readPaymentGroups,
} from './payment-groups';
import { indiaTimeOfDay, indiaTodayIso } from './india-date';
import { currentLocalCalendar, DeviceCalendarClock } from './device-date';
import { APP_ENVIRONMENT } from './app-environment';
import { initialiseAppData } from '../data/app-initialization';
import { CustomCategoryRule, merchantTokens } from './category-matcher';
import {
  DEFAULT_CATEGORIES,
  CATEGORY_REGISTRY,
  categoryDefinition,
  formatNewCategoryName,
  normalizedCategoryName,
} from '../data/category-definitions';
import {
  reconcileCategoryCatalog,
  deletePersistedCategory,
  CategoryCatalogEntry,
  CategoryMigrationRecord,
} from '../data/category-catalog';
import {
  configureMoneyDisplay,
  countryOption,
  countryOptionForCurrency,
  isSupportedDisplayCurrency,
} from './currency-display';

const FLASH_SOURCE_STORAGE_KEY = 'cardnest_flash_transaction_source_id';
const CATEGORY_RULES_KEY = 'custom_category_rules';
const PAYMENT_SOURCES_PREFERENCE_KEY = 'payment_sources';
const BANK_ACCOUNT_FINGERPRINT_KEY = 'bank_account_fingerprint_key';
const MAX_ADD_ON_PROFILES = 5;

function assertValidAddOnProfiles(
  profiles: readonly AddOnCardProfile[] | undefined,
  previousProfiles: readonly AddOnCardProfile[] = [],
  enabled = false,
): void {
  if (!profiles) return;
  if (profiles.filter((profile) => !profile.deletedAt).length > MAX_ADD_ON_PROFILES)
    throw new Error(`A primary card can have up to ${MAX_ADD_ON_PROFILES} Add-On profiles.`);
  const ids = new Set<string>();
  for (const profile of profiles) {
    const previous = previousProfiles.find((item) => item.id === profile.id);
    if (
      !profile.id ||
      ids.has(profile.id) ||
      profile.name.trim().length < 1 ||
      profile.name.trim().length > 50 ||
      (profile.lastDigits !== undefined && !/^\d{4}$/.test(profile.lastDigits)) ||
      (profile.relationship !== undefined &&
        !ADD_ON_RELATIONSHIPS.includes(profile.relationship)) ||
      (profile.network !== undefined &&
        !(
          [
            'VISA',
            'MASTERCARD',
            'RUPAY',
            'AMERICAN_EXPRESS',
            'DISCOVER',
            'DINERS_CLUB',
            'JCB',
            'UNIONPAY',
            'OTHER',
          ] as CardNetwork[]
        ).includes(profile.network)) ||
      (!previous && (!enabled || !profile.relationship || !profile.network)) ||
      typeof profile.archived !== 'boolean'
    )
      throw new Error(
        'Check the Add-On profile name, relationship, network and optional last four digits.',
      );
    ids.add(profile.id);
  }
}

function readFlashSourcePreference(): string | null {
  try {
    return globalThis.localStorage?.getItem(FLASH_SOURCE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeFlashSourcePreference(id: string): void {
  try {
    globalThis.localStorage?.setItem(FLASH_SOURCE_STORAGE_KEY, id);
  } catch {
    // SQLite remains the secondary preference store when browser storage is unavailable.
  }
}

function clearFlashSourcePreference(): void {
  try {
    globalThis.localStorage?.removeItem(FLASH_SOURCE_STORAGE_KEY);
  } catch {
    // The in-memory signal is still reset below.
  }
}

function normalizePrimaryBankSources(sources: readonly PaymentSource[]): PaymentSource[] {
  const banks = sources.filter(
    (source) =>
      source.kind === 'DEBIT' &&
      !source.archived &&
      source.id !== 'source-debit' &&
      source.institution !== 'Primary bank',
  );
  if (!banks.length) return sources.map((source) => ({ ...source }));
  const primaryId = banks.find((source) => source.isPrimaryBank)?.id ?? banks[0].id;
  return sources.map((source) => {
    if (source.kind !== 'DEBIT') return source;
    if (source.id === 'source-debit') return { ...source, archived: true, isPrimaryBank: false };
    if (source.institution === 'Primary bank') return source;
    return { ...source, isPrimaryBank: !source.archived && source.id === primaryId };
  });
}

function sampleCards(today: string): readonly CreditCard[] {
  return [
    {
      id: 'card-demo-one',
      nickname: 'Everyday',
      issuerName: 'Northstar Bank',
      lastDigits: '4821',
      network: 'VISA',
      subtype: 'Visa Signature',
      theme: 'indigo',
      statementDay: 18,
      dueDateMode: 'DAYS_AFTER_STATEMENT',
      daysAfterStatement: 20,
      adjustDueDateOnWeekend: true,
      creditLimitMinor: 25000000,
      currencyCode: 'INR',
      openingBalanceMinor: 0,
      remindToSettle: true,
      annualFeeEnabled: true,
      annualFee: {
        amountMinor: 99900,
        renewalMonth: 10,
        renewalDay: 12,
        frequencyMonths: 12,
        waiverThresholdMinor: 10000000,
        waiverPeriod: 'ANNIVERSARY',
      },
      emergencyPhones: [],
      supportEmails: [],
      archived: false,
      createdAt: today,
      updatedAt: today,
    },
    {
      id: 'card-demo-two',
      nickname: 'Travel',
      issuerName: 'Atlas Credit',
      lastDigits: '1907',
      network: 'MASTERCARD',
      subtype: 'World',
      theme: 'teal',
      statementDay: 4,
      dueDateMode: 'DAYS_AFTER_STATEMENT',
      daysAfterStatement: 20,
      adjustDueDateOnWeekend: true,
      creditLimitMinor: 40000000,
      currencyCode: 'INR',
      openingBalanceMinor: 0,
      remindToSettle: true,
      annualFeeEnabled: false,
      emergencyPhones: [],
      supportEmails: [],
      archived: false,
      createdAt: today,
      updatedAt: today,
    },
  ];
}

const CATEGORIES = DEFAULT_CATEGORIES;

function sampleTransactions(today: string): readonly CardTransaction[] {
  const monthStart = `${today.slice(0, 7)}-01`;
  return [
    {
      id: 'tx-1',
      cardId: 'card-demo-one',
      type: 'PURCHASE',
      amountMinor: 284900,
      currencyCode: 'INR',
      transactionDate: today,
      merchant: 'Fresh Basket',
      categoryId: 'groceries',
      attachmentIds: [],
      createdAt: today,
      updatedAt: today,
    },
    {
      id: 'tx-2',
      cardId: 'card-demo-two',
      type: 'PURCHASE',
      amountMinor: 1249900,
      currencyCode: 'INR',
      transactionDate: monthStart,
      merchant: 'Skyline Hotels',
      categoryId: 'travel',
      attachmentIds: [],
      createdAt: today,
      updatedAt: today,
    },
    {
      id: 'tx-3',
      cardId: 'card-demo-one',
      type: 'PURCHASE',
      amountMinor: 89900,
      currencyCode: 'INR',
      transactionDate: monthStart,
      merchant: 'Streambox',
      categoryId: 'subscription',
      attachmentIds: [],
      createdAt: today,
      updatedAt: today,
    },
    {
      id: 'tx-4',
      cardId: 'card-demo-one',
      type: 'PAYMENT',
      amountMinor: 500000,
      currencyCode: 'INR',
      transactionDate: monthStart,
      merchant: 'Payment received',
      categoryId: 'payment',
      attachmentIds: [],
      createdAt: today,
      updatedAt: today,
    },
  ];
}

const TRANSACTION_CACHE_KEY = 'cardnest.transactions.cache.v1';

function defaultPaymentSources(): readonly PaymentSource[] {
  return [
    {
      id: 'source-cash',
      nickname: 'Cash',
      kind: 'CASH',
      noLimit: true,
      autoLoad: false,
      archived: false,
    },
    {
      id: 'source-debit',
      nickname: 'Bank / UPI',
      kind: 'DEBIT',
      institution: 'Primary bank',
      noLimit: true,
      autoLoad: false,
      archived: false,
    },
    {
      id: 'source-meal',
      nickname: 'Pluxee meal card',
      kind: 'MEAL',
      institution: 'Pluxee',
      noLimit: false,
      balanceMinor: 0,
      autoLoad: false,
      lastLoadedPeriod: currentLocalCalendar().monthIso,
      archived: false,
    },
  ];
}

class WalletLoadEligibilityError extends Error {}

@Service()
export class CardNestStore {
  private readonly displayDates = inject(DateFormatService);
  private readonly calendarClock = inject(DeviceCalendarClock);
  private readonly legacyNonCardCutoff = new Date().toISOString().slice(0, 10);
  private readonly database = inject(SqliteDatabase);
  private readonly environment = inject(APP_ENVIRONMENT);
  private dataWasCleared = false;
  private walletReturnTransactionIds = new Set<string>();
  readonly cards = signal<readonly CreditCard[]>([]);
  readonly transactions = signal<readonly CardTransaction[]>([]);
  readonly paymentGroups = signal<readonly PaymentGroup[]>([]);
  readonly walletFinancialEvents = signal<readonly ConsumerWalletEvent[]>([]);
  readonly walletExpenseReversals = signal<readonly ConsumerWalletExpenseReversal[]>([]);
  readonly transactionWriteError = signal('');
  readonly initialisationWarning = signal('');
  readonly categories = signal<readonly Category[]>(CATEGORIES);
  readonly categoryCatalog = signal<readonly CategoryCatalogEntry[]>([]);
  readonly customCategoryRules = signal<readonly CustomCategoryRule[]>([]);
  readonly categoryMigrationRecords = signal<readonly CategoryMigrationRecord[]>([]);
  readonly paymentSources = signal<readonly PaymentSource[]>(defaultPaymentSources());
  readonly recurringRules = signal<readonly RecurringRule[]>([]);
  readonly loans = signal<readonly LoanCommitment[]>([]);
  readonly emiPlans = signal<readonly EmiPlan[]>([]);
  readonly emiInstallments = signal<readonly EmiInstallment[]>([]);
  private readonly installmentAssignments = computed(
    () =>
      new Map(
        this.emiInstallments().map(
          (item) => [item.emiPlanId + ':' + item.installmentNumber, item] as const,
        ),
      ),
  );

  private installmentAssignment(transaction: CardTransaction): EmiInstallment | undefined {
    if (!transaction.emiPlanId || !transaction.emiInstallmentNumber) return undefined;
    return this.installmentAssignments().get(
      transaction.emiPlanId + ':' + transaction.emiInstallmentNumber,
    );
  }

  installmentStatementDate(transaction: CardTransaction): string | undefined {
    return this.installmentAssignment(transaction)?.statementDate;
  }

  private isBilled(
    transaction: CardTransaction,
    statement: Date,
    card: CreditCard,
    calendarDate?: string,
  ): boolean {
    const assigned = this.installmentStatementDate(transaction);
    return assigned && calendarDate
      ? assigned <= calendarDate
      : isTransactionIncludedInStatement(transaction.transactionDate, statement, card, assigned);
  }

  readonly reconciledStatements = signal<readonly CardStatement[]>([]);
  readonly monthlyBudgetMinor = signal(0);
  readonly monthlyIncomeMinor = signal(0);
  readonly budgetCycleStartDay = signal(1);
  readonly incomeHistory = signal<readonly MonthlyIncomeRecord[]>([]);
  readonly profileTitle = signal('');
  readonly profileName = signal('');
  readonly displayCountryCode = signal('IN');
  readonly displayCurrencyCode = signal('INR');
  readonly emiMinimumMinor = signal(250_000);
  readonly spendHighlightThresholdMinor = signal(400_000);
  readonly highlightDashboardSpending = signal(true);
  readonly flashTransactionSourceId = signal(readFlashSourcePreference() ?? '');
  readonly snoozedReminderCardIds = signal<readonly string[]>([]);
  readonly bankCashTracking = signal<BankCashTrackingSettings>({ ...DEFAULT_BANK_CASH_TRACKING });
  readonly transfers = signal<readonly SourceTransfer[]>([]);
  readonly balanceAdjustments = signal<readonly SourceBalanceAdjustment[]>([]);
  readonly liquidFunds = computed(() =>
    liquidTotals(this.paymentSources(), this.bankCashTracking()),
  );

  async fingerprintBankAccount(value: string): Promise<string | undefined> {
    const compact = value.trim().replace(/[\s-]/g, '');
    if (!/^\d{6,24}$/.test(compact)) return undefined;
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const keyHex = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ encrypted_value: string }>(
        'SELECT encrypted_value FROM app_preferences WHERE key=?',
        [BANK_ACCOUNT_FINGERPRINT_KEY],
      );
      if (row) {
        if (!/^[a-f0-9]{64}$/.test(row.encrypted_value))
          throw new Error(
            'Saved bank identity key is invalid; account fingerprints were not changed.',
          );
        return row.encrypted_value;
      }
      const key = crypto.getRandomValues(new Uint8Array(32));
      const encoded = [...key].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      await tx.run('INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?)', [
        BANK_ACCOUNT_FINGERPRINT_KEY,
        encoded,
      ]);
      return encoded;
    });
    const key = new Uint8Array(keyHex.match(/.{2}/g)!.map((byte) => Number.parseInt(byte, 16)));
    return fingerprintCompleteBankAccount(compact, key);
  }
  readonly bankAccounts = computed(() =>
    this.paymentSources().filter((source) => source.kind === 'DEBIT' && !source.archived),
  );
  /** Bank accounts that may fund a card settlement: both toggles on and a confirmed balance. */
  readonly cardSettlementFundingAccounts = computed(() => {
    const settings = this.bankCashTracking();
    return bankTrackingEnabled(settings) && settings.askCardSettlementFunding
      ? this.bankAccounts().filter((source) => bankCashTracked(source, settings))
      : [];
  });
  readonly profileDisplayName = computed(() => {
    const name = this.profileName().trim();
    return name ? [this.profileTitle(), name].filter(Boolean).join(' ') : '';
  });
  readonly currentIncomePeriod = computed(() =>
    this.incomePeriodFor(this.localFinancialDate(new Date()), this.budgetCycleStartDay()),
  );
  readonly currentIncomePeriodLabel = computed(() => {
    const period = this.currentIncomePeriod();
    const start = new Date(`${period.cycleStartDate}T12:00:00`);
    const end = new Date(`${period.cycleEndDate}T12:00:00`);
    return `${this.displayDates.format(start)} – ${this.displayDates.format(end)}`;
  });
  readonly activeCards = computed(() =>
    this.cards().filter((card) => !card.archived && !card.deletedAt),
  );
  readonly alphabeticalActiveCards = computed(() =>
    [...this.activeCards()].sort((left, right) =>
      left.nickname.localeCompare(right.nickname, undefined, { sensitivity: 'base' }),
    ),
  );
  readonly activePaymentSources = computed(() =>
    this.paymentSources().filter((source) => !source.archived),
  );
  readonly consolidatedSpending = computed(() =>
    projectConsolidatedSpending(
      this.transactions(),
      this.walletFinancialEvents(),
      this.walletExpenseReversals(),
      new Set(
        this.paymentSources()
          .filter((source) => source.kind === 'FASTAG')
          .map((source) => source.id),
      ),
    ),
  );

  acceptWalletFinancialHistory(
    events: readonly ConsumerWalletEvent[],
    reversals: readonly ConsumerWalletExpenseReversal[],
  ): void {
    this.walletFinancialEvents.set(events);
    this.walletExpenseReversals.set(reversals);
  }

  readonly dashboard = computed<DashboardSnapshot>(() => {
    const reference = new Date();
    const cards = this.activeCards();
    const outstandingMinor = cards.reduce(
      (sum, card) => sum + Math.max(0, this.cardOutstanding(card.id, reference)),
      0,
    );
    const statementDueMinor = cards.reduce(
      (sum, card) => sum + this.cardDueAmount(card.id, reference),
      0,
    );
    const totalCredit = cards.reduce((sum, card) => sum + (card.creditLimitMinor ?? 0), 0);
    const budgetCycle = this.currentIncomePeriod();
    const monthlySpendMinor = sumConsolidatedSpending(
      this.consolidatedSpending(),
      budgetCycle.cycleStartDate,
      budgetCycle.cycleEndDate,
    );
    return {
      outstandingMinor,
      statementDueMinor,
      unbilledMinor: Math.max(0, outstandingMinor - statementDueMinor),
      availableCreditMinor: Math.max(0, totalCredit - outstandingMinor),
      monthlySpendMinor,
      walletSpendingMinor: netInformationalWalletSpending(
        this.walletFinancialEvents(),
        budgetCycle.cycleStartDate,
        budgetCycle.cycleEndDate,
      ),
      remainingBudgetMinor: Math.max(0, this.monthlyBudgetMinor() - monthlySpendMinor),
      utilisationPercent:
        totalCredit === 0 ? 0 : Math.round((outstandingMinor / totalCredit) * 1000) / 10,
    };
  });

  async initialisePreferences(): Promise<void> {
    if (!this.database.ready()) return;
    this.initialisationWarning.set('');
    const calendar = this.currentFinancialCalendar();
    await initialiseAppData(this.database, this.environment.seedDemoData, {
      categories: CATEGORIES,
      cards: sampleCards(calendar.dateIso),
      transactions: sampleTransactions(calendar.dateIso),
      income: {
        ...this.currentIncomePeriod(),
        amountMinor: 8000000,
        updatedAt: new Date().toISOString(),
      },
    });
    const durableUi = await this.database.query<{ key: string; encrypted_value: string }>(
      "SELECT key,encrypted_value FROM app_preferences WHERE key IN ('sms_swipe_actions_enabled','show_transaction_time')",
    );
    const swipePreference = durableUi.find((row) => row.key === 'sms_swipe_actions_enabled');
    this.smsSwipeActionsEnabled.set(swipePreference?.encrypted_value === '1');
    this.showTransactionTime.set(
      durableUi.some((row) => row.key === 'show_transaction_time' && row.encrypted_value === '1'),
    );
    const preferences = await this.database.query<{ key: string; encrypted_value: string }>(
      `SELECT key, encrypted_value FROM app_preferences
       WHERE key IN ('budget_cycle_start_day', 'monthly_budget_minor', 'profile_title', 'profile_name', 'default_country_code', 'default_currency_code', 'emi_minimum_minor', 'spend_highlight_threshold_minor', 'highlight_dashboard_spending', 'flash_transaction_source_id', 'snoozed_reminder_card_ids', 'payment_sources', 'data_cleared', '${BANK_CASH_TRACKING_KEY}')`,
    );
    const values = new Map(preferences.map((item) => [item.key, item.encrypted_value]));
    this.dataWasCleared = values.get('data_cleared') === '1';
    const cycleDay = Number(values.get('budget_cycle_start_day'));
    const budget = Number(values.get('monthly_budget_minor'));
    this.budgetCycleStartDay.set(
      Number.isInteger(cycleDay) && cycleDay >= 1 && cycleDay <= 28 ? cycleDay : 1,
    );
    if (Number.isFinite(budget) && budget >= 0) this.monthlyBudgetMinor.set(budget);
    else this.monthlyBudgetMinor.set(0);
    this.profileTitle.set(values.get('profile_title') ?? '');
    this.profileName.set(values.get('profile_name') ?? '');
    const savedCountry = countryOption(values.get('default_country_code') ?? 'IN');
    let countryCode = savedCountry?.countryCode ?? 'IN';
    const savedCurrency = values.get('default_currency_code') ?? '';
    const currencyCode = isSupportedDisplayCurrency(savedCurrency)
      ? savedCurrency
      : (savedCountry?.currencyCode ?? 'INR');
    const matchingCountry = countryOptionForCurrency(currencyCode, countryCode);
    countryCode = matchingCountry?.countryCode ?? countryCode;
    this.displayCountryCode.set(countryCode);
    this.displayCurrencyCode.set(currencyCode);
    configureMoneyDisplay(countryCode, currencyCode);
    if (values.get('default_country_code') !== countryCode) {
      await this.upsertPreference('default_country_code', countryCode);
    }
    if (values.get('default_currency_code') !== currencyCode) {
      await this.upsertPreference('default_currency_code', currencyCode);
    }
    const emiMinimum = Number(values.get('emi_minimum_minor'));
    if (Number.isFinite(emiMinimum) && emiMinimum >= 0) this.emiMinimumMinor.set(emiMinimum);
    const spendThreshold = Number(values.get('spend_highlight_threshold_minor'));
    if (Number.isFinite(spendThreshold) && spendThreshold >= 0)
      this.spendHighlightThresholdMinor.set(spendThreshold);
    const highlightSpending = values.get('highlight_dashboard_spending');
    if (highlightSpending !== undefined)
      this.highlightDashboardSpending.set(highlightSpending !== '0');
    const locallyStoredFlashSource = readFlashSourcePreference();
    const preferredFlashSource =
      locallyStoredFlashSource ?? values.get('flash_transaction_source_id') ?? '';
    this.flashTransactionSourceId.set(preferredFlashSource);
    writeFlashSourcePreference(preferredFlashSource);
    try {
      const snoozed = JSON.parse(values.get('snoozed_reminder_card_ids') ?? '[]') as unknown;
      this.snoozedReminderCardIds.set(
        Array.isArray(snoozed) ? snoozed.filter((id): id is string => typeof id === 'string') : [],
      );
    } catch {
      this.snoozedReminderCardIds.set([]);
    }
    try {
      const sources = JSON.parse(values.get(PAYMENT_SOURCES_PREFERENCE_KEY) ?? '[]') as unknown;
      if (Array.isArray(sources) && values.has(PAYMENT_SOURCES_PREFERENCE_KEY)) {
        this.paymentSources.set(sources as PaymentSource[]);
      } else this.paymentSources.set(defaultPaymentSources());
    } catch {
      this.paymentSources.set(defaultPaymentSources());
    }
    if (!values.has(PAYMENT_SOURCES_PREFERENCE_KEY)) {
      const sources = await this.database.atomic(async (tx) => {
        await tx.run('INSERT OR IGNORE INTO app_preferences(key,encrypted_value) VALUES(?,?)', [
          PAYMENT_SOURCES_PREFERENCE_KEY,
          JSON.stringify(defaultPaymentSources()),
        ]);
        return this.readStoredSources(tx);
      });
      this.paymentSources.set(sources);
    }
    if (this.paymentSources().some((source) => source.kind === 'MEAL' && source.autoLoad)) {
      const sources = await this.database.atomic(async (tx) => {
        const stored = await this.readStoredSources(tx);
        const updated = stored.map((source) =>
          source.kind === 'MEAL' ? { ...source, autoLoad: false } : source,
        );
        await this.writeStoredSources(tx, updated);
        return updated;
      });
      this.paymentSources.set(sources);
    }
    const normalizedSources = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      const normalized = normalizePrimaryBankSources(stored);
      if (JSON.stringify(stored) !== JSON.stringify(normalized))
        await this.writeStoredSources(tx, normalized);
      return normalized;
    });
    this.paymentSources.set(normalizedSources);
    await this.loadBankCashTracking(values.get(BANK_CASH_TRACKING_KEY));
    await Promise.all([this.loadCurrentIncome(), this.loadCards()]);
    await this.loadCategories();
    await this.loadCustomCategoryRules();
    await this.loadCategoryLimits();
    await this.loadTransactions();
    await this.loadTransfers();
    const statementRows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM statements',
    );
    this.reconciledStatements.set(
      statementRows.map((row) => JSON.parse(row.payload) as CardStatement),
    );
    await this.loadRecurringRules();
    let recurringFailure: { error: unknown } | undefined;
    const historyFailures: { area: string; error: unknown }[] = [];
    try {
      await this.materializeRecurringTransactions();
    } catch (error: unknown) {
      recurringFailure = { error };
    }
    try {
      await this.loadEmiPlans();
    } catch (error: unknown) {
      historyFailures.push({ area: 'EMI history could not be fully loaded', error });
    }
    try {
      await this.loadLoans();
    } catch (error: unknown) {
      historyFailures.push({ area: 'Loan history could not be loaded', error });
    }
    const failures = [
      ...historyFailures,
      ...(recurringFailure
        ? [{ area: 'Recurring generation failed', error: recurringFailure.error }]
        : []),
    ];
    if (failures.length) {
      const warning = failures
        .map(
          ({ area, error }) => `${area}: ${error instanceof Error ? error.message : String(error)}`,
        )
        .join('. ');
      this.initialisationWarning.set(warning);
      if (failures.length === 1) throw failures[0].error;
      throw new AggregateError(
        failures.map(({ error }) => error),
        warning,
      );
    }
  }

  readonly smsSwipeActionsEnabled = signal(false);
  readonly showTransactionTime = signal(false);
  async setDurableUiPreference(
    key: 'sms_swipe_actions_enabled' | 'show_transaction_time',
    enabled: boolean,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('SQLite storage is unavailable.');
    await this.upsertPreference(key, enabled ? '1' : '0');
    (key === 'sms_swipe_actions_enabled'
      ? this.smsSwipeActionsEnabled
      : this.showTransactionTime
    ).set(enabled);
  }

  async setMonthlyIncome(amountMinor: number): Promise<void> {
    if (!this.database.ready()) throw new Error('SQLite storage is unavailable.');
    const period = this.currentIncomePeriod();
    await this.writeIncome(this.database, period, amountMinor);
    this.monthlyIncomeMinor.set(amountMinor);
    await this.refreshIncomeHistory();
  }

  private async writeIncome(
    session: Pick<DatabaseSession, 'run'>,
    period: Pick<MonthlyIncomeRecord, 'periodKey' | 'cycleStartDate' | 'cycleEndDate'>,
    amountMinor: number,
  ): Promise<void> {
    const updatedAt = new Date().toISOString();
    await session.run(
      `INSERT INTO monthly_income
       (period_key, cycle_start_date, cycle_end_date, amount_minor, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(period_key) DO UPDATE SET
         cycle_start_date = excluded.cycle_start_date,
         cycle_end_date = excluded.cycle_end_date,
         amount_minor = excluded.amount_minor,
         updated_at = excluded.updated_at`,
      [period.periodKey, period.cycleStartDate, period.cycleEndDate, amountMinor, updatedAt],
    );
  }

  async setDisplayCountry(countryCode: string): Promise<void> {
    const option = countryOption(countryCode);
    if (!option) return;
    await this.persistDisplayPreferences(option.countryCode, option.currencyCode);
  }

  async setDisplayCurrency(currencyCode: string): Promise<void> {
    if (!isSupportedDisplayCurrency(currencyCode)) return;
    const country = countryOptionForCurrency(currencyCode, this.displayCountryCode());
    if (!country) return;
    await this.persistDisplayPreferences(country.countryCode, currencyCode);
  }

  private async persistDisplayPreferences(
    countryCode: string,
    currencyCode: string,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('SQLite storage is unavailable.');
    await this.database.atomic(async (tx) => {
      await this.upsertPreference('default_country_code', countryCode, tx);
      await this.upsertPreference('default_currency_code', currencyCode, tx);
    });
    this.displayCountryCode.set(countryCode);
    this.displayCurrencyCode.set(currencyCode);
    configureMoneyDisplay(countryCode, currencyCode);
  }

  async setMonthlyBudget(amountMinor: number): Promise<void> {
    await this.upsertPreference('monthly_budget_minor', String(amountMinor));
    this.monthlyBudgetMinor.set(amountMinor);
  }

  async setBudgetCycleStartDay(day: number): Promise<void> {
    if (!this.database.ready()) throw new Error('SQLite storage is unavailable.');
    const safeDay = Math.min(28, Math.max(1, Math.round(day)));
    const currentIncome = this.monthlyIncomeMinor();
    const period = this.incomePeriodFor(this.localFinancialDate(new Date()), safeDay);
    const amount = await this.database.atomic(async (tx) => {
      const existing = await this.findIncome(period.periodKey, tx);
      await this.upsertPreference('budget_cycle_start_day', String(safeDay), tx);
      if (!existing) await this.writeIncome(tx, period, currentIncome);
      return existing?.amountMinor ?? currentIncome;
    });
    this.budgetCycleStartDay.set(safeDay);
    this.monthlyIncomeMinor.set(amount);
    await this.refreshIncomeHistory();
  }

  async setProfileTitle(title: string): Promise<void> {
    await this.upsertPreference('profile_title', title);
    this.profileTitle.set(title);
  }

  async setProfileName(name: string): Promise<void> {
    const cleanName = name.trim().slice(0, 60);
    await this.upsertPreference('profile_name', cleanName);
    this.profileName.set(cleanName);
  }

  async setEmiMinimum(amountMinor: number): Promise<void> {
    await this.upsertPreference('emi_minimum_minor', String(amountMinor));
    this.emiMinimumMinor.set(amountMinor);
  }

  async setSpendHighlightThreshold(amountMinor: number): Promise<void> {
    await this.upsertPreference('spend_highlight_threshold_minor', String(amountMinor));
    this.spendHighlightThresholdMinor.set(amountMinor);
  }

  async setHighlightDashboardSpending(enabled: boolean): Promise<void> {
    await this.upsertPreference('highlight_dashboard_spending', enabled ? '1' : '0');
    this.highlightDashboardSpending.set(enabled);
  }

  async setFlashTransactionSource(id: string): Promise<void> {
    writeFlashSourcePreference(id);
    this.flashTransactionSourceId.set(id);
    if (!this.database.ready()) return;
    try {
      await this.upsertPreference('flash_transaction_source_id', id);
    } catch {
      // This small device preference remains durable in local storage even if SQLite is busy.
    }
  }

  async setReminderSnoozed(cardId: string, snoozed: boolean): Promise<void> {
    const current = this.snoozedReminderCardIds();
    const updated = snoozed
      ? [...new Set([...current, cardId])]
      : current.filter((id) => id !== cardId);
    this.snoozedReminderCardIds.set(updated);
    await this.upsertPreference('snoozed_reminder_card_ids', JSON.stringify(updated));
  }

  private currentFinancialCalendar(reference = new Date()) {
    this.calendarClock.calendar();
    return currentLocalCalendar(reference);
  }

  private localFinancialDate(reference: Date): Date {
    return new Date(`${this.currentFinancialCalendar(reference).dateIso}T12:00:00`);
  }

  cardOutstanding(cardId: string, reference = new Date()): number {
    const card = this.cards().find((item) => item.id === cardId);
    const currentMonth = this.currentFinancialCalendar(reference).monthIso;
    return card
      ? calculateOutstanding(
          card.openingBalanceMinor,
          this.transactions().filter(
            (item) =>
              item.cardId === cardId &&
              !item.emiCancelled &&
              item.transactionDate.slice(0, 7) <= currentMonth,
          ),
        )
      : 0;
  }

  cardDueAmount(cardId: string, reference?: Date): number {
    return this.cardBillingDue(cardId, reference).amountMinor;
  }

  private readonly currentCardBilling = computed(() => {
    const calendarDate = this.currentFinancialCalendar().dateIso;
    return new Map(
      this.cards().map(
        (card) => [card.id, this.calculateCardBillingDue(card, calendarDate)] as const,
      ),
    );
  });

  cardBillingDue(cardId: string, reference?: Date): CardBillingDue {
    if (!reference) {
      const due = this.currentCardBilling().get(cardId);
      if (due) return due;
    }
    const calendarDate = this.currentFinancialCalendar(reference).dateIso;
    const card = this.cards().find((item) => item.id === cardId);
    return card
      ? this.calculateCardBillingDue(card, calendarDate)
      : { amountMinor: 0, calendarDate, statementDate: null, dueDate: null, dueDates: [] };
  }

  private calculateCardBillingDue(card: CreditCard, calendarDate: string): CardBillingDue {
    const latest = latestStatementDateFor(new Date(calendarDate + 'T00:00:00'), card.statementDay);
    const latestIso = toIsoDate(latest);
    const currentMonth = calendarDate.slice(0, 7);
    const rows = this.transactions().filter(
      (item) =>
        item.cardId === card.id &&
        !item.emiCancelled &&
        item.transactionDate.slice(0, 7) <= currentMonth,
    );
    const settled = this.reconciledStatements().find(
      (statement) =>
        statement.cardId === card.id &&
        statement.statementDate === latestIso &&
        statement.status === 'FULLY_PAID' &&
        rows.some(
          (item) =>
            item.id === statement.reconciledPaymentId &&
            item.type === 'PAYMENT' &&
            item.amountMinor === statement.reconciledPaymentAmountMinor,
        ),
    );
    let ordinaryBilled = settled ? 0 : card.openingBalanceMinor;
    let installmentBilled = 0;
    let laterCredits = 0;
    const cycles: { statementDate: string; dueDate: string }[] = [];
    for (const transaction of rows) {
      const effect = transactionEffect(transaction);
      const installment = this.installmentAssignment(transaction);
      if (installment) {
        if (
          installment.statementDate > calendarDate ||
          (settled && installment.statementDate <= latestIso)
        )
          continue;
        installmentBilled += effect;
        if (effect > 0 && !installment.paid) cycles.push(installment);
      } else if (isTransactionIncludedInStatement(transaction.transactionDate, latest, card)) {
        if (!settled) ordinaryBilled += effect;
      } else if (effect < 0 && transaction.id !== settled?.reconciledPaymentId) {
        laterCredits += effect;
      }
    }
    const amountMinor = Math.max(0, ordinaryBilled + installmentBilled + laterCredits);
    if (ordinaryBilled > 0)
      cycles.push({ statementDate: latestIso, dueDate: toIsoDate(paymentDueDate(latest, card)) });
    const dueDates =
      amountMinor > 0 ? [...new Set(cycles.map(({ dueDate }) => dueDate))].sort() : [];
    const statements = new Set(cycles.map(({ statementDate }) => statementDate));
    return {
      amountMinor,
      calendarDate,
      dueDates,
      // Card payments are ledger credits without an installment allocation. A mixed balance
      // carries the known component dates, with no single date asserted for the total.
      statementDate: amountMinor > 0 && statements.size === 1 ? cycles[0].statementDate : null,
      dueDate: dueDates.length === 1 ? dueDates[0] : null,
    };
  }

  private latestStatementFor(card: CreditCard, reference: Date): Date {
    return latestStatementDateFor(this.localFinancialDate(reference), card.statementDay);
  }

  /** The balance carried into the latest statement, i.e. everything billed before this cycle. */
  cardCarriedForwardMinor(cardId: string, reference = new Date()): number {
    const card = this.cards().find((item) => item.id === cardId);
    if (!card) return 0;
    const previousStatement = previousStatementDate(
      this.latestStatementFor(card, reference),
      card.statementDay,
    );
    return this.transactions()
      .filter(
        (item) =>
          item.cardId === cardId &&
          !item.emiCancelled &&
          this.isBilled(item, previousStatement, card),
      )
      .reduce((total, item) => total + transactionEffect(item), card.openingBalanceMinor);
  }

  cardOutstandingTransactions(cardId: string, reference = new Date()): readonly CardTransaction[] {
    const card = this.cards().find((item) => item.id === cardId);
    if (!card) return [];
    const previousStatement = previousStatementDate(
      this.latestStatementFor(card, reference),
      card.statementDay,
    );
    const currentMonth = this.currentFinancialCalendar(reference).monthIso;
    return this.transactions().filter(
      (item) =>
        item.cardId === cardId &&
        !item.emiCancelled &&
        item.transactionDate.slice(0, 7) <= currentMonth &&
        !this.isBilled(item, previousStatement, card),
    );
  }

  cardStatementTransactions(cardId: string, reference = new Date()): readonly CardTransaction[] {
    const card = this.cards().find((item) => item.id === cardId);
    if (!card) return [];
    const latestStatement = this.latestStatementFor(card, reference);
    const previousStatement = previousStatementDate(latestStatement, card.statementDay);
    const { dateIso, monthIso: currentMonth } = this.currentFinancialCalendar(reference);
    return this.transactions().filter(
      (item) =>
        item.cardId === cardId &&
        !item.emiCancelled &&
        item.transactionDate.slice(0, 7) <= currentMonth &&
        // Transactions billed in the latest statement cycle only.
        ((this.isBilled(item, latestStatement, card, dateIso) &&
          !this.isBilled(item, previousStatement, card)) ||
          // Payments and refunds made after the statement that reduce this due.
          (!this.isBilled(item, latestStatement, card, dateIso) && transactionEffect(item) < 0)),
    );
  }

  cardUnbilledTransactions(cardId: string, reference = new Date()): readonly CardTransaction[] {
    const card = this.cards().find((item) => item.id === cardId);
    if (!card) return [];
    const latestStatement = this.latestStatementFor(card, reference);
    const { dateIso, monthIso: currentMonth } = this.currentFinancialCalendar(reference);
    return this.transactions().filter(
      (item) =>
        item.cardId === cardId &&
        !item.emiCancelled &&
        item.transactionDate.slice(0, 7) <= currentMonth &&
        !this.isBilled(item, latestStatement, card, dateIso) &&
        transactionEffect(item) >= 0,
    );
  }

  addCard(card: CreditCard): void {
    assertValidAddOnProfiles(
      card.addOnProfiles,
      [],
      card.addOnCardsEnabled ?? !!card.addOnProfiles?.length,
    );
    this.cards.update((cards) => [...cards, card]);
    void this.persistCard(card);
  }
  updateCard(updated: CreditCard): void {
    const previous = this.cards().find((card) => card.id === updated.id);
    const enabled =
      updated.addOnCardsEnabled ?? previous?.addOnCardsEnabled ?? !!previous?.addOnProfiles?.length;
    assertValidAddOnProfiles(updated.addOnProfiles, previous?.addOnProfiles, enabled);
    this.cards.update((cards) => cards.map((card) => (card.id === updated.id ? updated : card)));
    void this.persistCard(updated);
  }
  async updateCardAndWait(updated: CreditCard, linkedCard?: CreditCard): Promise<void> {
    const previous = this.cards().find((card) => card.id === updated.id);
    const enabled =
      updated.addOnCardsEnabled ?? previous?.addOnCardsEnabled ?? !!previous?.addOnProfiles?.length;
    assertValidAddOnProfiles(updated.addOnProfiles, previous?.addOnProfiles, enabled);
    if (!this.database.ready()) throw new Error('Database is not ready.');
    await this.database.atomic(async (tx) => {
      if (linkedCard) await this.writeCard(tx, linkedCard);
      await this.writeCard(tx, updated);
    });
    this.cards.update((cards) => {
      const next = cards.map((card) =>
        card.id === updated.id
          ? updated
          : linkedCard && card.id === linkedCard.id
            ? linkedCard
            : card,
      );
      return next.some((card) => card.id === updated.id) ? next : [...next, updated];
    });
  }

  async setAddOnProfileArchived(
    cardId: string,
    profileId: string,
    archived: boolean,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const card = this.cards().find((item) => item.id === cardId);
    const profile = card?.addOnProfiles?.find((item) => item.id === profileId);
    if (!card || !profile || profile.deletedAt || card.archived || card.deletedAt)
      throw new Error('This Add-On profile can no longer be changed.');
    const timestamp = new Date().toISOString();
    const updated: CreditCard = {
      ...card,
      addOnProfiles: card.addOnProfiles?.map((item) =>
        item.id === profileId ? { ...item, archived, updatedAt: timestamp } : item,
      ),
      updatedAt: timestamp,
    };
    await this.persistCard(updated);
    this.cards.update((cards) => cards.map((item) => (item.id === cardId ? updated : item)));
  }
  async deleteAddOnProfile(cardId: string, profileId: string): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const updated = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM credit_cards WHERE id=?',
        [cardId],
      );
      const card = row ? (JSON.parse(row.payload) as CreditCard) : null;
      const profile = card?.addOnProfiles?.find((item) => item.id === profileId);
      if (!card || !profile) throw new Error('Add-On profile not found.');
      const [history] = await tx.query<{ count: number }>(
        "SELECT COUNT(*) AS count FROM card_transactions WHERE card_id=? AND json_extract(payload,'$.addOnCardId')=?",
        [cardId, profileId],
      );
      const timestamp = new Date().toISOString();
      const addOnProfiles = history.count
        ? card.addOnProfiles?.map((item) =>
            item.id === profileId
              ? { ...item, archived: true, deletedAt: timestamp, updatedAt: timestamp }
              : item,
          )
        : card.addOnProfiles?.filter((item) => item.id !== profileId);
      const next = { ...card, addOnProfiles, updatedAt: timestamp };
      assertValidAddOnProfiles(next.addOnProfiles, card.addOnProfiles, true);
      await tx.run('UPDATE credit_cards SET payload=?,updated_at=? WHERE id=?', [
        JSON.stringify(next),
        timestamp,
        cardId,
      ]);
      return next;
    });
    this.cards.update((items) => items.map((item) => (item.id === cardId ? updated : item)));
  }
  async refreshPaymentGroups(): Promise<void> {
    if (this.database.ready()) this.paymentGroups.set(await readPaymentGroups(this.database));
  }
  async refreshPaymentLedger(): Promise<void> {
    await this.loadTransactions();
  }

  async combinePayments(
    ids: readonly string[],
    targetId = ids[0] ?? '',
    edits: PaymentGroupEdits = {},
    walletEventIds: readonly string[] = [],
  ): Promise<string> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const id = await this.database.atomic((tx) =>
      attachPaymentGroup(tx, ids, targetId, edits, walletEventIds),
    );
    await this.loadTransactions();
    return id;
  }

  async removePaymentMember(id: string, dissolve = false): Promise<void> {
    await this.database.atomic((tx) => detachPaymentGroup(tx, id, dissolve));
    await this.loadTransactions();
  }

  async updatePaymentGroup(id: string, edits: PaymentGroupEdits): Promise<void> {
    await this.database.atomic(async (tx) => {
      const group = (await readPaymentGroups(tx)).find((row) => row.id === id);
      if (!group) throw new Error('Payment group no longer exists.');
      const bill = edits.billTotalMinor === undefined ? group.billTotalMinor : edits.billTotalMinor;
      if (bill !== null && (!Number.isSafeInteger(bill) || bill < 0))
        throw new Error('Enter a valid bill total.');
      await tx.run(
        'UPDATE transaction_split_groups SET title=?,bill_total_minor=?,updated_at=? WHERE id=?',
        [(edits.title ?? group.title).trim().slice(0, 150), bill, new Date().toISOString(), id],
      );
    });
    await this.loadTransactions();
  }

  /** Manual saves publish only after all ledger, grouping and balance writes commit. */
  async saveManualTransaction(
    transaction: CardTransaction,
    targetId = '',
    unlinkConfirmed = false,
    recurringRule?: RecurringRule,
    archivedSourceReassignmentConfirmedFor = '',
    walletLoading?: WalletLoadingDetails,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    if (transaction.addOnCardId && transaction.origin === 'SMS')
      throw new Error('Add-On attribution is available only for manual transactions.');
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM card_transactions WHERE id=?',
        [transaction.id],
      );
      const previous = row ? (JSON.parse(row.payload) as CardTransaction) : null;
      const [previousWalletLoadRow] = await tx.query<{ id: string; payload: string }>(
        "SELECT id,payload FROM consumer_wallet_events WHERE event_type='FUNDED_LOAD' AND source_transaction_id=?",
        [transaction.id],
      );
      const previousWalletLoad = previousWalletLoadRow
        ? (JSON.parse(previousWalletLoadRow.payload) as ConsumerWalletEvent)
        : null;
      if (
        !Number.isSafeInteger(transaction.amountMinor) ||
        transaction.amountMinor <= 0 ||
        !validTransferDate(transaction.transactionDate)
      )
        throw new Error('Enter a valid amount and transaction date.');
      if (
        transaction.paymentMethod === 'WALLET_LOADING' &&
        (!walletLoading || transaction.type !== 'PURCHASE')
      )
        throw new Error(
          'Wallet Loading requires a purchase debit, active destination wallet and loaded amount.',
        );
      if (
        walletLoading &&
        (transaction.paymentMethod !== 'WALLET_LOADING' || transaction.type !== 'PURCHASE')
      )
        throw new Error('Wallet loading details are only valid for a purchase debit.');
      if (previousWalletLoad && !walletLoading)
        throw new Error(
          'This debit already funds a wallet. Keep Wallet Loading selected or reverse the linked load first.',
        );
      const sources = await this.readStoredSources(tx);
      const card = this.cards().find((item) => item.id === transaction.cardId && !item.deletedAt);
      const previousCard = previous
        ? this.cards().find((item) => item.id === previous.cardId && !item.deletedAt)
        : undefined;
      if (transaction.addOnCardId) {
        const profile = card?.addOnProfiles?.find((item) => item.id === transaction.addOnCardId);
        const retainedArchivedProfile = previous?.addOnCardId === transaction.addOnCardId;
        const addOnEnabled = card?.addOnCardsEnabled ?? !!card?.addOnProfiles?.length;
        if (
          !profile ||
          (profile.archived && !retainedArchivedProfile) ||
          (!addOnEnabled && !retainedArchivedProfile)
        )
          throw new Error('Choose an active Add-On profile belonging to the selected card.');
      }
      if (recurringRule && recurringRule.addOnCardId !== transaction.addOnCardId)
        throw new Error('Recurring attribution must match the saved transaction.');
      const archivedCardReassignment =
        !!previous && !!previousCard?.archived && previous.cardId !== transaction.cardId;
      if (card?.archived && (!previous || previous.cardId !== card.id))
        throw new Error('Archived credit cards cannot be used for new transactions.');
      const previousGroup = (await readPaymentGroups(tx)).find((group) =>
        group.memberIds.includes(transaction.id),
      );
      if (archivedCardReassignment) {
        if (!card || card.archived)
          throw new Error('Archived transactions can only be reassigned to an active credit card.');
        if (transaction.type === 'PAYMENT' && previous?.type !== 'PAYMENT')
          throw new Error(
            'A card payment cannot be reassigned from an archived card. Record it on the card it settles.',
          );
        if (archivedSourceReassignmentConfirmedFor !== card.id)
          throw new Error(
            `Confirm moving this transaction from its archived card to ${card.nickname} · ${card.lastDigits}.`,
          );
        const [funding] = await tx.query<{ id: string }>(
          'SELECT id FROM source_transfers WHERE payment_transaction_id=?',
          [transaction.id],
        );
        const [emiPlan] = await tx.query<{ id: string }>(
          'SELECT id FROM emi_plans WHERE transaction_id=?',
          [transaction.id],
        );
        const statements = await tx.query<{ payload: string }>('SELECT payload FROM statements');
        const hasReconciledStatement = statements.some((row) => {
          const statement = JSON.parse(row.payload) as { reconciledPaymentId?: string };
          return statement.reconciledPaymentId === transaction.id;
        });
        const linkedRows = await tx.query<{ payload: string }>(
          'SELECT payload FROM card_transactions WHERE id<>?',
          [transaction.id],
        );
        const hasRelatedTransaction = linkedRows.some((row) => {
          const linked = JSON.parse(row.payload) as CardTransaction;
          return linked.relatedTransactionId === transaction.id;
        });
        if (
          previousGroup ||
          previous?.splitGroupId ||
          previous?.relatedTransactionId ||
          transaction.relatedTransactionId ||
          previous?.emiPlanId ||
          emiPlan ||
          previous?.recurringRuleId ||
          previous?.type === 'PAYMENT' ||
          funding ||
          hasReconciledStatement ||
          hasRelatedTransaction
        )
          throw new Error(
            'This transaction has linked financial history and cannot be reassigned safely. Edit it on its original card or resolve its links first.',
          );
      }
      if (!card && !sources.some((item) => item.id === transaction.cardId))
        throw new Error('Choose an existing payment source.');
      if (transaction.currencyCode !== (card?.currencyCode ?? 'INR'))
        throw new Error('The payment currency differs from the source.');
      if (targetId === transaction.id) throw new Error('A payment cannot link to itself.');
      const next = { ...transaction };
      if (previous?.sourceBalanceApplied === false && previous.cardId !== next.cardId)
        next.sourceBalanceApplied = true;
      if (previousGroup) next.splitGroupId = previousGroup.id;
      if (
        previousGroup &&
        eligiblePaymentMember(next) &&
        previousGroup.currency !== next.currencyCode
      )
        throw new Error('Unlink this payment before changing its currency.');
      if (next.type === 'ADJUSTMENT') {
        if (targetId) {
          if (previous?.adjustmentPurpose === 'BALANCE_RECONCILIATION')
            throw new Error(
              'A verified balance correction is not a merchant payment. Record the real payment separately.',
            );
          if (next.adjustmentDirection === 'DECREASE')
            throw new Error(
              'A decreasing legacy adjustment cannot be a new positive Split payment.',
            );
          next.adjustmentPurpose = 'SPLIT_PAYMENT';
          next.adjustmentDirection = 'INCREASE';
          const group = (await readPaymentGroups(tx)).find(
            (item) => item.id === targetId || item.memberIds.includes(targetId),
          );
          const anchorId = group?.anchorId ?? targetId;
          if (anchorId === next.id && !previousGroup)
            throw new Error('A payment cannot link to itself.');
          next.relatedTransactionId = anchorId === next.id ? undefined : (anchorId ?? undefined);
        } else if (
          !previous ||
          previous.type !== 'ADJUSTMENT' ||
          (previous.adjustmentPurpose === 'SPLIT_PAYMENT' && !!previous.splitGroupId)
        )
          throw new Error('Choose the related purchase or payment group for this Split payment.');
        else {
          next.adjustmentPurpose = previous.adjustmentPurpose ?? 'LEGACY_MANUAL';
          if (
            next.relatedTransactionId &&
            !(
              await tx.query('SELECT id FROM card_transactions WHERE id=?', [
                next.relatedTransactionId,
              ])
            ).length
          )
            next.relatedTransactionId = undefined;
        }
      } else {
        next.adjustmentPurpose = undefined;
        next.adjustmentDirection = undefined;
        if (next.type !== 'REFUND') next.relatedTransactionId = undefined;
      }
      if (
        previous &&
        previousGroup &&
        (!eligiblePaymentMember(next) || (previous.type !== next.type && !targetId))
      ) {
        if (!unlinkConfirmed)
          throw new Error('Confirm removing this payment from its group before changing its type.');
        await detachPaymentGroup(tx, next.id);
        next.splitGroupId = undefined;
      }
      const saved = await this.writeTransaction(tx, next, !!walletLoading);
      if (walletLoading)
        await this.saveWalletLoadEvent(tx, next, walletLoading, previousWalletLoad);
      let savedRule: RecurringRule | undefined;
      if (recurringRule) {
        if (
          !card ||
          recurringRule.cardId !== next.cardId ||
          recurringRule.id !== next.recurringRuleId
        )
          throw new Error('The recurring schedule must belong to this credit-card transaction.');
        const [existingRule] = await tx.query<{ payload: string }>(
          'SELECT payload FROM recurring_rules WHERE id=?',
          [recurringRule.id],
        );
        savedRule = existingRule
          ? (JSON.parse(existingRule.payload) as RecurringRule)
          : recurringRule;
        if (!existingRule) await this.writeRecurringRule(tx, savedRule);
      }
      if (previous && previous.type !== next.type) {
        const note = `MANUAL_TYPE_CHANGE:${previous.type}->${next.type}`;
        await tx.run(
          "UPDATE sms_candidates SET decision='EXPLICIT_TYPE_CHANGE: '||COALESCE(decision,'')||'; '||? WHERE transaction_id=? AND state IN ('IMPORTED','MATCHED_EXISTING')",
          [note, next.id],
        );
        await tx.run("UPDATE sms_reconciliation SET decision=decision||'; '||? WHERE target_id=?", [
          note,
          next.id,
        ]);
      }
      if (targetId && (next.type === 'ADJUSTMENT' || next.type === 'PURCHASE'))
        await attachPaymentGroup(tx, [next.id], targetId);
      return { ...saved, savedRule };
    });
    // The durable write is now complete. Publish the exact committed row even if a later read fails.
    if (result.savedRule) {
      const rule = result.savedRule;
      this.recurringRules.update((rules) => [...rules.filter((item) => item.id !== rule.id), rule]);
    }
    this.publishStoredBalances(result.wallets);
    this.transactions.update((items) => [
      result.persisted,
      ...items.filter((item) => item.id !== result.persisted.id),
    ]);
    try {
      await this.loadTransactions();
      if (result.fundingChanged) await this.loadTransfers();
    } catch (error: unknown) {
      throw new CommittedSaveRefreshError(transaction.id, error);
    }
  }

  async writeWalletReturnCredit(
    tx: DatabaseSession,
    transaction: CardTransaction,
  ): Promise<{ transaction: CardTransaction; sources: PaymentSource[] }> {
    if (transaction.type !== 'CREDIT' || transaction.paymentMethod === 'WALLET_LOADING')
      throw new Error('A wallet return must be recorded as a Bank credit.');
    const sources = await this.readStoredSources(tx);
    if (!sources.some((source) => source.id === transaction.cardId && source.kind === 'DEBIT'))
      throw new Error('Choose an active registered Bank/UPI account.');
    const [existing] = await tx.query<{ id: string }>(
      'SELECT id FROM card_transactions WHERE id=?',
      [transaction.id],
    );
    if (existing) throw new Error('This Bank return credit ID is already in use.');
    const saved = await this.writeTransaction(tx, transaction);
    return { transaction: saved.persisted, sources: saved.wallets };
  }

  async deleteRecordedTransaction(id: string): Promise<void> {
    const result = await this.database.atomic((tx) => this.removeTransactionInSession(tx, id));
    this.publishStoredBalances(result.wallets);
    this.transactions.update((items) => items.filter((item) => item.id !== id));
    try {
      if (result.funding) await this.loadTransfers();
      await this.loadTransactions();
    } catch (error: unknown) {
      throw new CommittedSaveRefreshError(id, error, 'deleted');
    }
  }

  addTransaction(transaction: CardTransaction): void {
    if (transaction.paymentMethod === 'WALLET_LOADING') {
      this.transactionWriteError.set(
        'Record Wallet Loading through the atomic transaction editor with its wallet details.',
      );
      return;
    }
    this.transactions.update((items) => {
      const updated = [transaction, ...items];
      this.cacheTransactions(updated);
      return updated;
    });
    this.adjustPaymentSourceBalance(transaction, 1);
    void this.persistTransaction(transaction);
  }

  /** SMS import calls this only after the ledger, binding and balances commit together. */
  acceptCommittedImport(
    transaction: CardTransaction | null,
    sources: readonly PaymentSource[],
    walletReturnTransactionId?: string,
  ): void {
    if (walletReturnTransactionId) this.walletReturnTransactionIds.add(walletReturnTransactionId);
    if (transaction)
      this.transactions.update((items) => {
        const next = [transaction, ...items.filter((item) => item.id !== transaction.id)];
        this.cacheTransactions(next);
        return next;
      });
    this.paymentSources.set(sources);
  }

  acceptCommittedStatement(statement: CardStatement): void {
    this.reconciledStatements.update((items) => [
      statement,
      ...items.filter((item) => item.id !== statement.id),
    ]);
  }

  async addWallet(source: PaymentSource): Promise<void> {
    if (source.kind !== 'FASTAG' && source.kind !== 'MEAL')
      throw new Error('Choose a wallet kind.');
    if (!source.nickname.trim() || this.paymentSources().some((item) => item.id === source.id))
      throw new Error('Invalid wallet.');
    const sources = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      if (stored.some((item) => item.id === source.id)) throw new Error('Wallet already exists.');
      const next = [...(stored.length ? stored : this.paymentSources()), source];
      await this.writeStoredSources(tx, next);
      return next;
    });
    this.paymentSources.set(sources);
  }
  updateTransaction(updated: CardTransaction): boolean {
    const existing = this.transactions().find((transaction) => transaction.id === updated.id);
    if (!existing) return false;
    if (this.walletReturnTransactionIds.has(updated.id)) {
      this.transactionWriteError.set(
        'This Bank credit is linked to a UPI Lite return and cannot be edited independently.',
      );
      return false;
    }
    if (existing.paymentMethod === 'WALLET_LOADING' || updated.paymentMethod === 'WALLET_LOADING') {
      this.transactionWriteError.set(
        'Edit this funding debit through Wallet Loading so its linked wallet credit can be validated atomically.',
      );
      return false;
    }
    if (existing.sourceBalanceApplied === false && updated.cardId !== existing.cardId)
      updated = { ...updated, sourceBalanceApplied: true };
    if (existing.splitGroupId) {
      void this.saveManualTransaction(
        updated,
        updated.type === 'ADJUSTMENT' && updated.adjustmentPurpose === 'SPLIT_PAYMENT'
          ? (updated.relatedTransactionId ?? '')
          : '',
      ).catch((error: unknown) =>
        this.transactionWriteError.set(
          error instanceof Error ? error.message : 'Unable to save grouped payment.',
        ),
      );
      return true;
    }
    this.adjustPaymentSourceBalance(existing, -1);
    this.transactions.update((items) => {
      const next = items.map((transaction) =>
        transaction.id === updated.id ? updated : transaction,
      );
      this.cacheTransactions(next);
      return next;
    });
    this.adjustPaymentSourceBalance(updated, 1);
    void this.persistTransaction(updated);
    return true;
  }
  deleteTransaction(transactionId: string): boolean {
    const existing = this.transactions().find((transaction) => transaction.id === transactionId);
    if (!existing) return false;
    if (this.walletReturnTransactionIds.has(transactionId)) {
      this.transactionWriteError.set(
        'This Bank credit is linked to a UPI Lite return and cannot be deleted independently.',
      );
      return false;
    }
    if (existing.paymentMethod === 'WALLET_LOADING') {
      this.transactionWriteError.set(
        'Delete this funding debit from Transactions so its linked wallet activity is refreshed.',
      );
      return false;
    }
    if (existing.splitGroupId) {
      void this.deleteRecordedTransaction(transactionId).catch((error: unknown) =>
        this.transactionWriteError.set(
          error instanceof Error ? error.message : 'Unable to delete grouped payment.',
        ),
      );
      return true;
    }
    this.adjustPaymentSourceBalance(existing, -1);
    this.transactions.update((items) => {
      const next = items.filter((transaction) => transaction.id !== transactionId);
      this.cacheTransactions(next);
      return next;
    });
    if (this.database.ready()) {
      void this.removePersistedTransaction(transactionId);
    }
    return true;
  }
  private readonly pendingTransactionDrafts = new Map<string, CardTransaction>();

  private async saveNewTransactionDraft(
    key: string,
    draft: CardTransaction,
    paymentCardId?: string,
  ): Promise<void> {
    this.pendingTransactionDrafts.set(key, draft);
    const result = await this.database.atomic(async (tx) => {
      const [existing] = await tx.query<{ payload: string }>(
        'SELECT payload FROM card_transactions WHERE id=?',
        [draft.id],
      );
      if (existing)
        return {
          persisted: JSON.parse(existing.payload) as CardTransaction,
          wallets: await this.readStoredSources(tx),
        };
      if (paymentCardId) {
        const [row] = await tx.query<{ payload: string }>(
          'SELECT payload FROM credit_cards WHERE id=?',
          [paymentCardId],
        );
        const card = row ? (JSON.parse(row.payload) as CreditCard) : null;
        if (!card || card.deletedAt) throw new Error('Choose an existing credit card.');
        return this.writeTransaction(tx, { ...draft, currencyCode: card.currencyCode });
      }
      return this.writeTransaction(tx, draft);
    });
    this.pendingTransactionDrafts.delete(key);
    this.publishStoredBalances(result.wallets);
    this.transactions.update((items) => [
      result.persisted,
      ...items.filter((item) => item.id !== draft.id),
    ]);
    await this.refreshCommittedLedger(draft.id);
  }

  async duplicateTransaction(transactionId: string): Promise<CardTransaction | null> {
    const existing = this.transactions().find((transaction) => transaction.id === transactionId);
    if (!existing) return null;
    if (existing.paymentMethod === 'WALLET_LOADING')
      throw new Error(
        'Duplicate the real wallet-load funding debit manually with a new wallet event.',
      );
    const duplicateFromSms = existing.origin === 'SMS';
    const timestamp = new Date().toISOString();
    const key = `duplicate:${transactionId}`;
    const duplicate: CardTransaction = this.pendingTransactionDrafts.get(key) ?? {
      ...existing,
      id: crypto.randomUUID(),
      origin: 'MANUAL',
      reference: duplicateFromSms ? undefined : existing.reference,
      bankName: duplicateFromSms ? undefined : existing.bankName,
      accountSuffix: duplicateFromSms ? undefined : existing.accountSuffix,
      paymentMethod: duplicateFromSms ? undefined : existing.paymentMethod,
      paymentMethodDetail: duplicateFromSms ? undefined : existing.paymentMethodDetail,
      paymentMethodCustom: duplicateFromSms ? undefined : existing.paymentMethodCustom,
      smsAdditionalComment: undefined,
      balanceEffect: undefined,
      recurringRuleId: undefined,
      generatedOccurrenceDate: undefined,
      emiPlanId: undefined,
      emiInstallmentNumber: undefined,
      emiTenureMonths: undefined,
      emiOriginalAmountMinor: undefined,
      emiCancelled: undefined,
      relatedTransactionId: undefined,
      splitGroupId: undefined,
      splitOriginalAmountMinor: undefined,
      transactionDate: indiaTodayIso(),
      sourceBalanceApplied: this.paymentSources().some(
        (source) => source.id === existing.cardId && source.kind === 'MEAL',
      )
        ? true
        : existing.origin === 'SMS'
          ? undefined
          : existing.sourceBalanceApplied,
      balanceTiming: undefined,
      balanceTimingAt: undefined,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.saveNewTransactionDraft(key, duplicate);
    return duplicate;
  }
  async saveEmiPlan(
    plan: EmiPlan,
    installments: readonly EmiInstallment[],
    review?: { purchase: CardTransaction; previousPlan?: EmiPlan },
  ): Promise<void> {
    const result = await this.database.atomic(async (tx) => {
      const ledger = await this.readTransactionRows(tx);
      const transaction = ledger.find((item) => item.id === plan.transactionId);
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM emi_plans WHERE id=?',
        [plan.id],
      );
      const expectedPlan = review?.previousPlan;
      const previous = row ? (JSON.parse(row.payload) as EmiPlan) : null;
      if (
        !transaction ||
        transaction.cardId !== plan.cardId ||
        transaction.type !== 'PURCHASE' ||
        (transaction.emiPlanId && transaction.emiPlanId !== plan.id) ||
        (previous &&
          (previous.cardId !== plan.cardId || previous.transactionId !== plan.transactionId))
      )
        throw new Error('This purchase no longer belongs to the selected EMI plan.');
      if (expectedPlan && (!previous || JSON.stringify(previous) !== JSON.stringify(expectedPlan)))
        throw new Error('The EMI plan changed. Reopen it before editing the schedule.');
      if (
        previous &&
        (review || transaction.emiInstallmentNumber) &&
        (previous.status === 'CANCELLED' || previous.status === 'COMPLETED')
      )
        throw new Error('This EMI schedule has already ended.');
      if (previous && (transaction.emiInstallmentNumber || expectedPlan)) {
        const [paid] = await tx.query<{ id: string }>(
          'SELECT id FROM emi_installments WHERE emi_plan_id=? AND paid<>0 LIMIT 1',
          [plan.id],
        );
        if (paid) throw new Error('A started EMI schedule cannot be moved.');
      }
      if (review) {
        if (
          transaction.id !== review.purchase.id ||
          transaction.updatedAt !== review.purchase.updatedAt
        )
          throw new Error('The purchase changed. Open it again before saving an EMI plan.');
        const [cardRow] = await tx.query<{ payload: string }>(
          'SELECT payload FROM credit_cards WHERE id=?',
          [plan.cardId],
        );
        const card = cardRow ? (JSON.parse(cardRow.payload) as CreditCard) : null;
        if (!card || card.deletedAt || card.archived)
          throw new Error('The card is no longer active.');
        const purchaseDate =
          plan.originalTransactionDate ?? (previous ? undefined : transaction.transactionDate);
        const earliestStatement = purchaseDate
          ? eligibleEmiCycles(purchaseDate, purchaseDate, card, 'THIS_STATEMENT', '')[0]
              ?.statementDate
          : previous?.startDate;
        const currentSchedule = createEmiSchedule(plan, card);
        if (
          !earliestStatement ||
          !installments.length ||
          installments[0].statementDate < earliestStatement ||
          currentSchedule.length !== installments.length ||
          currentSchedule.some(
            (item, index) =>
              item.statementDate !== installments[index].statementDate ||
              item.dueDate !== installments[index].dueDate ||
              item.totalMinor !== installments[index].totalMinor,
          )
        )
          throw new Error(
            'Card billing dates changed. Open the editor and review the updated schedule.',
          );
      }
      // A rescheduled plan replaces, rather than duplicates, its future generated transactions.
      for (const existing of ledger.filter(
        (item) => item.emiPlanId === plan.id && item.id !== plan.transactionId,
      )) {
        await this.removeTransactionInSession(tx, existing.id);
      }
      const storedInstallments = installments.map((installment) => ({
        ...installment,
        id: installment.id ?? crypto.randomUUID(),
        emiPlanId: plan.id,
      }));
      if (storedInstallments.length) {
        const merchant = transaction.merchant?.replace(/ · EMI \d+\/\d+$/, '') || 'Purchase';
        const [firstInstallment, ...futureInstallments] = storedInstallments;
        await this.writeTransaction(tx, {
          ...transaction,
          amountMinor: firstInstallment.totalMinor,
          transactionDate: firstInstallment.statementDate,
          merchant: `${merchant} · EMI 1/${plan.tenureMonths}`,
          emiPlanId: plan.id,
          emiInstallmentNumber: 1,
          emiTenureMonths: plan.tenureMonths,
          emiOriginalAmountMinor: plan.convertedAmountMinor,
          updatedAt: new Date().toISOString(),
        });
        for (const installment of futureInstallments) {
          const timestamp = new Date().toISOString();
          await this.writeTransaction(tx, {
            ...transaction,
            id: crypto.randomUUID(),
            amountMinor: installment.totalMinor,
            transactionDate: installment.statementDate,
            merchant: `${merchant} · EMI ${installment.installmentNumber}/${plan.tenureMonths}`,
            taxIncluded: false,
            taxMinor: undefined,
            relatedTransactionId: undefined,
            attachmentIds: [],
            recurringRuleId: undefined,
            generatedOccurrenceDate: undefined,
            emiPlanId: plan.id,
            emiInstallmentNumber: installment.installmentNumber,
            emiTenureMonths: plan.tenureMonths,
            emiOriginalAmountMinor: undefined,
            createdAt: timestamp,
            updatedAt: timestamp,
          });
        }
      }
      await this.persistEmiPlan(tx, plan, storedInstallments);
      return {
        ledger: await this.readTransactionRows(tx),
        wallets: await this.readStoredSources(tx),
        installments: storedInstallments,
      };
    });
    this.transactions.set(result.ledger);
    this.publishStoredBalances(result.wallets);
    this.emiPlans.update((plans) => [plan, ...plans.filter((item) => item.id !== plan.id)]);
    this.emiInstallments.update((items) => [
      ...items.filter((item) => item.emiPlanId !== plan.id),
      ...result.installments,
    ]);
    await this.refreshCommittedLedger(plan.transactionId);
  }

  async closeEmiPlan(planId: string): Promise<void> {
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM emi_plans WHERE id=?',
        [planId],
      );
      const plan = row ? (JSON.parse(row.payload) as EmiPlan) : null;
      if (!plan || plan.status !== 'ACTIVE') return null;
      const instant = new Date();
      const closedAt = instant.toISOString();
      const currentMonth = currentLocalCalendar(instant).monthIso;
      const updatedPlan: EmiPlan = { ...plan, status: 'CANCELLED', closedAt };
      for (const transaction of (await this.readTransactionRows(tx)).filter(
        (item) => item.emiPlanId === planId && item.transactionDate.slice(0, 7) > currentMonth,
      )) {
        await this.writeTransaction(tx, {
          ...transaction,
          emiCancelled: true,
          updatedAt: closedAt,
        });
      }
      await tx.run('UPDATE emi_plans SET status=?,payload=? WHERE id=?', [
        updatedPlan.status,
        JSON.stringify(updatedPlan),
        planId,
      ]);
      return {
        plan: updatedPlan,
        ledger: await this.readTransactionRows(tx),
        wallets: await this.readStoredSources(tx),
      };
    });
    if (!result) return;
    this.transactions.set(result.ledger);
    this.publishStoredBalances(result.wallets);
    this.emiPlans.update((plans) => plans.map((plan) => (plan.id === planId ? result.plan : plan)));
    await this.refreshCommittedLedger(result.plan.transactionId);
  }

  private async readTransactionRows(tx: DatabaseSession): Promise<CardTransaction[]> {
    return (await this.database.readTransactionPayloads(tx)).map(
      (row) => JSON.parse(row.payload) as CardTransaction,
    );
  }

  private async refreshCommittedLedger(transactionId: string): Promise<void> {
    try {
      this.cacheTransactions(this.transactions());
      const snapshot = await this.database.atomic(async (tx) => ({
        ledger: await this.readTransactionRows(tx),
        groups: await readPaymentGroups(tx),
        transfers: (
          await tx.query<{ payload: string }>(
            'SELECT payload FROM source_transfers ORDER BY transfer_date DESC, created_at DESC',
          )
        ).map((row) => JSON.parse(row.payload) as SourceTransfer),
        wallets: await this.readStoredSources(tx),
      }));
      this.transactions.set(snapshot.ledger);
      this.paymentGroups.set(snapshot.groups);
      this.transfers.set(snapshot.transfers);
      this.publishStoredBalances(snapshot.wallets);
      this.cacheTransactions(snapshot.ledger);
    } catch (error: unknown) {
      throw new CommittedSaveRefreshError(transactionId, error);
    }
  }

  async splitTransaction(
    transactionId: string,
    parts: readonly { sourceId: string; amountMinor: number; balanceTiming?: BalanceTiming }[],
  ): Promise<readonly CardTransaction[]> {
    const result = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM card_transactions WHERE id=?',
        [transactionId],
      );
      const original = row ? (JSON.parse(row.payload) as CardTransaction) : null;
      if (
        !original ||
        !eligiblePaymentMember(original) ||
        original.paymentMethod === 'WALLET_LOADING' ||
        original.emiPlanId ||
        original.recurringRuleId ||
        (await readPaymentGroups(tx)).some((group) => group.memberIds.includes(transactionId))
      )
        throw new Error(
          'Only an ungrouped positive purchase payment without EMI or recurrence can be divided.',
        );
      if (
        parts.length < 2 ||
        parts.some((part) => !Number.isSafeInteger(part.amountMinor) || part.amountMinor <= 0) ||
        parts.reduce((sum, part) => sum + part.amountMinor, 0) !== original.amountMinor
      )
        throw new Error('Payment parts must be positive and total the original amount.');
      const sources = await this.readStoredSources(tx);
      const timestamp = new Date().toISOString();
      const entries: CardTransaction[] = [];
      for (const [index, part] of parts.entries()) {
        const card = this.cards().find((item) => item.id === part.sourceId && !item.deletedAt);
        if (!card && !sources.some((item) => item.id === part.sourceId))
          throw new Error('Choose an existing payment source.');
        if ((card?.currencyCode ?? 'INR') !== original.currencyCode)
          throw new Error('Payment currencies must match.');
        const entry: CardTransaction = {
          ...original,
          id: index === 0 ? original.id : crypto.randomUUID(),
          cardId: part.sourceId,
          amountMinor: part.amountMinor,
          splitOriginalAmountMinor: original.amountMinor,
          balanceTiming: part.balanceTiming ?? (index === 0 ? original.balanceTiming : undefined),
          balanceTimingAt: part.balanceTiming
            ? timestamp
            : index === 0
              ? original.balanceTimingAt
              : undefined,
          ...(index === 0
            ? {}
            : {
                origin: 'MANUAL' as const,
                reference: undefined,
                attachmentIds: [],
                notes: undefined,
                transactionTime: undefined,
                relatedTransactionId: undefined,
                balanceEffect: undefined,
                sourceBalanceApplied: undefined,
                bankName: undefined,
                accountSuffix: undefined,
                paymentMethod: undefined,
                paymentMethodDetail: undefined,
                paymentMethodCustom: undefined,
                smsAdditionalComment: undefined,
              }),
          createdAt: index === 0 ? original.createdAt : timestamp,
          updatedAt: timestamp,
        };
        if (
          index === 0 &&
          original.sourceBalanceApplied === false &&
          original.cardId !== entry.cardId
        )
          entry.sourceBalanceApplied = true;
        const saved = await this.writeTransaction(tx, entry);
        entries.push(saved.persisted);
      }
      const groupId = crypto.randomUUID();
      await tx.run(
        `INSERT INTO transaction_split_groups(id,original_amount_minor,created_at,kind,anchor_transaction_id,title,currency_code,bill_total_minor,updated_at) VALUES(?,?,?,'DIVISION',?,?,?,?,?)`,
        [
          groupId,
          original.amountMinor,
          timestamp,
          original.id,
          original.merchant ?? '',
          original.currencyCode,
          original.amountMinor,
          timestamp,
        ],
      );
      for (const entry of entries) {
        await tx.run('INSERT INTO transaction_split_members(group_id,transaction_id) VALUES(?,?)', [
          groupId,
          entry.id,
        ]);
        await tx.run('UPDATE card_transactions SET payload=? WHERE id=?', [
          JSON.stringify({ ...entry, splitGroupId: groupId }),
          entry.id,
        ]);
      }
      const note = `EXPLICIT_DIVISION:${groupId}`;
      await tx.run(
        "UPDATE sms_candidates SET decision=?||'; '||COALESCE(decision,'') WHERE transaction_id=? AND state IN ('IMPORTED','MATCHED_EXISTING')",
        [note, original.id],
      );
      await tx.run("UPDATE sms_reconciliation SET decision=decision||'; '||? WHERE target_id=?", [
        note,
        original.id,
      ]);
      return entries.map((entry) => ({ ...entry, splitGroupId: groupId }));
    });
    await this.loadTransactions();
    this.publishStoredBalances(await this.readStoredSources(this.database));
    return result;
  }
  async addRecurringRule(rule: RecurringRule): Promise<void> {
    if (this.cards().some((card) => card.id === rule.cardId)) {
      const saved = await this.database.atomic(async (tx) => {
        const [existing] = await tx.query<{ payload: string }>(
          'SELECT payload FROM recurring_rules WHERE id=?',
          [rule.id],
        );
        if (existing) return JSON.parse(existing.payload) as RecurringRule;
        await this.writeRecurringRule(tx, rule);
        return rule;
      });
      this.recurringRules.update((rules) => [
        ...rules.filter((item) => item.id !== saved.id),
        saved,
      ]);
      await this.materializeRecurringTransactions();
      return;
    }
    this.recurringRules.update((rules) => [...rules, rule]);
    void this.persistRecurringRule(rule);
    this.materializeNonCardRecurringTransactions(this.legacyNonCardCutoff);
  }
  async updateRecurringRule(ruleId: string, amountMinor: number): Promise<void> {
    if (amountMinor <= 0) return;
    const rule = this.recurringRules().find((item) => item.id === ruleId);
    if (rule && this.cards().some((card) => card.id === rule.cardId)) {
      await this.updatePersistedRecurringRule(ruleId, { amountMinor });
      return;
    }
    this.recurringRules.update((rules) =>
      rules.map((rule) => (rule.id === ruleId ? { ...rule, amountMinor } : rule)),
    );
    const updated = this.recurringRules().find((rule) => rule.id === ruleId);
    if (updated) void this.persistRecurringRule(updated);
  }
  async terminateRecurringRule(ruleId: string): Promise<void> {
    const rule = this.recurringRules().find((item) => item.id === ruleId);
    if (rule && this.cards().some((card) => card.id === rule.cardId)) {
      await this.updatePersistedRecurringRule(ruleId, {
        status: 'COMPLETED',
        nextOccurrenceDate: undefined,
      });
      return;
    }
    this.recurringRules.update((rules) =>
      rules.map((rule) =>
        rule.id === ruleId ? { ...rule, status: 'COMPLETED', nextOccurrenceDate: undefined } : rule,
      ),
    );
    const updated = this.recurringRules().find((rule) => rule.id === ruleId);
    if (updated) void this.persistRecurringRule(updated);
  }

  private async updatePersistedRecurringRule(
    ruleId: string,
    changes: Partial<Pick<RecurringRule, 'amountMinor' | 'status' | 'nextOccurrenceDate'>>,
  ): Promise<void> {
    const saved = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM recurring_rules WHERE id=?',
        [ruleId],
      );
      if (!row) throw new Error('This recurring schedule no longer exists.');
      const next = { ...(JSON.parse(row.payload) as RecurringRule), ...changes };
      await this.writeRecurringRule(tx, next);
      return next;
    });
    this.recurringRules.update((rules) => rules.map((rule) => (rule.id === ruleId ? saved : rule)));
  }
  async updatePaymentSource(
    updated: PaymentSource,
    confirmDuplicateVehicle = false,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const previous = this.paymentSources().find((source) => source.id === updated.id);
    if (!previous || previous.kind !== updated.kind)
      throw new Error('Choose an existing payment source of the same kind.');
    const bankIdentityChanged =
      updated.kind === 'DEBIT' &&
      (updated.lastDigits !== previous.lastDigits || updated.accountMask !== previous.accountMask);
    let rawIdentifier: string | undefined;
    if (bankIdentityChanged) {
      rawIdentifier =
        updated.accountMask !== previous.accountMask && updated.accountMask
          ? updated.accountMask
          : updated.lastDigits;
      if (rawIdentifier) {
        const identifier = parseBankAccountIdentifier(rawIdentifier);
        if (!identifier)
          throw new Error('Enter a masked identifier with at least three account digits.');
        const accountFingerprint =
          (await this.fingerprintBankAccount(rawIdentifier)) ??
          (identifier.mask === previous.accountMask &&
          identifier.suffix === previous.lastDigits?.slice(-3)
            ? previous.accountFingerprint
            : undefined);
        updated = {
          ...updated,
          lastDigits: identifier.suffix,
          accountMask: identifier.mask,
          accountFingerprint,
        };
      } else {
        updated = { ...updated, accountMask: undefined, accountFingerprint: undefined };
      }
    }
    if (!updated.nickname.trim() || updated.nickname.length > 80)
      throw new Error('Enter an account nickname of up to 80 characters.');
    if (updated.kind === 'DEBIT' && updated.lastDigits && !/^\d{3,5}$/.test(updated.lastDigits))
      throw new Error('Enter the last 3 to 5 account digits.');
    if (
      updated.kind === 'DEBIT' &&
      updated.ifscCode &&
      !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(updated.ifscCode)
    )
      throw new Error('Enter a valid 11-character IFSC code.');
    const changed = Object.keys(updated).filter(
      (key) => updated[key as keyof PaymentSource] !== previous[key as keyof PaymentSource],
    );
    if (
      updated.kind === 'FASTAG' &&
      changed.some((key) => key === 'vehicleNumber' || key === 'fastagId')
    ) {
      if (
        !/^[A-Z0-9]{5,16}$/.test((updated.vehicleNumber ?? '').replace(/[\s-]/g, '').toUpperCase())
      )
        throw new Error('Enter a vehicle registration to edit this FASTag wallet.');
      if (updated.fastagId !== undefined && !/^\d{1,32}$/.test(updated.fastagId))
        throw new Error('Enter a FASTag ID using up to 32 digits.');
    }
    if (!changed.length) return;
    if (
      isBankOrCash(updated) &&
      changed.some((key) =>
        [
          'balanceMinor',
          'balanceSnapshotMinor',
          'balanceCutoverAt',
          'balanceCutoverReason',
        ].includes(key),
      )
    )
      throw new Error('Use Set Current Balance to change a Bank/Cash balance.');
    if (
      updated.kind === 'MEAL' &&
      changed.some((key) =>
        [
          'balanceMinor',
          'balanceSnapshotMinor',
          'balanceCutoverAt',
          'balanceCutoverReason',
        ].includes(key),
      )
    )
      throw new Error('Use Set Current Balance to audit a meal-wallet balance change.');
    if (updated.kind === 'FASTAG' && changed.includes('balanceMinor'))
      throw new Error('Use Set verified balance to audit a FASTag balance change.');
    const sources = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      const current = stored.find((source) => source.id === updated.id);
      if (!current || current.kind !== updated.kind)
        throw new Error('This payment source is no longer available.');
      if (updated.kind === 'DEBIT' && updated.isPrimaryBank && !current.isPrimaryBank)
        throw new Error('Confirm a primary-bank switch using the dedicated selection action.');
      const merged = Object.fromEntries([
        ...Object.entries(current),
        ...changed.map((key) => [key, updated[key as keyof PaymentSource]]),
      ]) as unknown as PaymentSource;
      if (
        merged.kind === 'FASTAG' &&
        changed.some((key) => key === 'vehicleNumber' || key === 'fastagId')
      ) {
        const normalizedVehicle = (merged.vehicleNumber ?? '').replace(/[\s-]/g, '').toUpperCase();
        const duplicateVehicle = stored.some(
          (source) =>
            source.id !== merged.id &&
            source.kind === 'FASTAG' &&
            source.vehicleNumber?.replace(/[\s-]/g, '').toUpperCase() === normalizedVehicle,
        );
        if (duplicateVehicle && !confirmDuplicateVehicle)
          throw new Error(
            'Another FASTag uses this vehicle. Confirm both registrations are intentional.',
          );
        if (
          merged.fastagId &&
          stored.some(
            (source) =>
              source.id !== merged.id &&
              source.kind === 'FASTAG' &&
              source.fastagId === merged.fastagId,
          )
        )
          throw new Error('This FASTag ID is already registered.');
      }
      if (
        merged.kind === 'DEBIT' &&
        (current.lastDigits || merged.lastDigits) &&
        changed.includes('institution') &&
        (!merged.institution?.trim() || merged.institution.length > 80)
      )
        throw new Error('Enter a bank name of up to 80 characters.');
      const legacyFingerprint = bankIdentityChanged
        ? await legacyFingerprintCompleteBankAccount(rawIdentifier ?? '')
        : undefined;
      if (
        merged.kind === 'DEBIT' &&
        changed.some((key) =>
          ['institution', 'lastDigits', 'accountMask', 'accountFingerprint'].includes(key),
        )
      ) {
        const sameSuffix = stored.filter(
          (other) =>
            other.id !== merged.id &&
            other.kind === 'DEBIT' &&
            matchesBank(other.institution, merged.institution) &&
            other.lastDigits?.slice(-3) === merged.lastDigits?.slice(-3),
        );
        const duplicate = sameSuffix.find(
          (other) =>
            fingerprintsMatch(merged.accountFingerprint, other.accountFingerprint) ||
            fingerprintsMatch(legacyFingerprint, other.accountFingerprint),
        );
        if (duplicate) throw new Error('This complete bank account identity already exists.');
        const unresolved = sameSuffix.find(
          (other) =>
            !fingerprintsProveDistinct(merged.accountFingerprint, other.accountFingerprint) &&
            !fingerprintsProveDistinct(legacyFingerprint, other.accountFingerprint),
        );
        if (unresolved)
          throw new Error(
            unresolved.archived
              ? 'An archived bank account has this bank and suffix. Restore or identify it explicitly before changing this account.'
              : 'This bank and suffix already exist without proof of a different account. Confirm the full account number before proceeding.',
          );
      }
      if (changed.includes('balanceMinor')) {
        if (isBankOrCash(merged)) this.assertBalanceValue(merged, merged.balanceMinor ?? 0);
        merged.balanceCutoverAt = new Date().toISOString();
        merged.balanceSnapshotMinor = merged.balanceMinor;
        if (merged.kind === 'MEAL') merged.balanceCutoverReason = 'MANUAL';
      }
      const withUpdate = stored.map((source) => (source.id === merged.id ? merged : source));
      const realBanks = withUpdate.filter(
        (source) =>
          source.kind === 'DEBIT' &&
          !source.archived &&
          source.id !== 'source-debit' &&
          source.institution !== 'Primary bank',
      );
      const requestedPrimary = realBanks.find(
        (source) => source.id === merged.id && source.isPrimaryBank,
      );
      const previousPrimary = realBanks.find(
        (source) => source.id !== merged.id && source.isPrimaryBank,
      );
      const primaryId = requestedPrimary?.id ?? previousPrimary?.id ?? realBanks[0]?.id;
      const next = withUpdate.map((source) => {
        if (source.id === 'source-debit' && source.kind === 'DEBIT' && realBanks.length)
          return { ...source, archived: true, isPrimaryBank: false };
        if (source.kind === 'DEBIT' && source.institution !== 'Primary bank')
          return { ...source, isPrimaryBank: source.id === primaryId };
        return source;
      });
      await this.writeStoredSources(tx, next);
      if (merged.kind === 'FASTAG') {
        const [walletRow] = await tx.query<{ id: string; payload: string }>(
          "SELECT id,payload FROM consumer_wallets WHERE json_extract(payload,'$.fastagSourceId')=?",
          [merged.id],
        );
        if (walletRow) {
          const wallet = JSON.parse(walletRow.payload) as ConsumerWallet;
          const updatedWallet: ConsumerWallet = {
            ...wallet,
            nickname: merged.nickname,
            vehicleNumber: merged.vehicleNumber,
            fastagId: merged.fastagId,
            fastagBalanceCutoverAt: merged.balanceMinor
              ? (merged.balanceCutoverAt ??
                wallet.fastagBalanceCutoverAt ??
                new Date().toISOString())
              : undefined,
            archived: merged.archived,
            updatedAt: new Date().toISOString(),
          };
          await tx.run('UPDATE consumer_wallets SET archived=?,payload=?,updated_at=? WHERE id=?', [
            updatedWallet.archived ? 1 : 0,
            JSON.stringify(updatedWallet),
            updatedWallet.updatedAt,
            walletRow.id,
          ]);
        }
      }
      return next;
    });
    this.paymentSources.set(sources);
  }
  async setPrimaryBankAccount(sourceId: string): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const sources = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      const target = stored.find(
        (source) =>
          source.id === sourceId &&
          source.kind === 'DEBIT' &&
          !source.archived &&
          source.id !== 'source-debit' &&
          source.institution !== 'Primary bank',
      );
      if (!target) throw new Error('Choose an active bank account to set as primary.');
      const next = normalizePrimaryBankSources(
        stored.map((source) =>
          source.kind === 'DEBIT' &&
          source.id !== 'source-debit' &&
          source.institution !== 'Primary bank'
            ? { ...source, isPrimaryBank: !source.archived && source.id === sourceId }
            : source,
        ),
      );
      await this.writeStoredSources(tx, next);
      return next;
    });
    this.paymentSources.set(sources);
  }
  async addLoan(loan: LoanCommitment): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    await this.persistLoan(loan);
    this.loans.update((loans) => [loan, ...loans]);
  }
  async updateLoan(updated: LoanCommitment): Promise<void> {
    await this.changeActiveLoan(updated.id, (stored) => ({
      ...stored,
      startDate: updated.startDate,
      endDate: updated.endDate,
    }));
  }

  async cancelLoan(loanId: string): Promise<void> {
    await this.changeActiveLoan(loanId, (stored) => ({ ...stored, status: 'CANCELLED' }));
  }

  private async changeActiveLoan(
    loanId: string,
    change: (stored: LoanCommitment) => LoanCommitment,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('Database is not ready.');
    const updated = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM loan_commitments WHERE id=?',
        [loanId],
      );
      const stored = row ? (JSON.parse(row.payload) as LoanCommitment) : null;
      if (!stored || stored.status !== 'ACTIVE') throw new Error('This loan is no longer active.');
      const next = change(stored);
      await this.persistLoan(next, tx);
      return next;
    });
    this.loans.update((loans) => loans.map((loan) => (loan.id === loanId ? updated : loan)));
  }

  async deleteCard(cardId: string): Promise<void> {
    const card = this.cards().find((item) => item.id === cardId);
    if (!card) return;
    await this.updateCardAndWait({
      ...card,
      archived: true,
      deletedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  async recordPayment(cardId: string, amountMinor: number, label = 'Card payment'): Promise<void> {
    if (amountMinor <= 0) return;
    const card = this.cards().find((item) => item.id === cardId && !item.deletedAt);
    if (!card) throw new Error('Choose an existing credit card.');
    if (!Number.isSafeInteger(amountMinor)) throw new Error('Enter a valid payment amount.');
    const timestamp = new Date().toISOString();
    const key = JSON.stringify(['payment', cardId, amountMinor, label]);
    const draft = this.pendingTransactionDrafts.get(key) ?? {
      id: crypto.randomUUID(),
      cardId,
      type: 'PAYMENT' as const,
      amountMinor,
      currencyCode: card.currencyCode,
      transactionDate: indiaTodayIso(new Date(timestamp)),
      merchant: label,
      categoryId: 'payment',
      attachmentIds: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    await this.saveNewTransactionDraft(key, draft, cardId);
  }

  /** One atomic card payment plus its explicit bank deduction; never a second purchase. */
  async recordFundedPayment(
    cardId: string,
    amountMinor: number,
    label: string,
    fundingSourceId: string,
  ): Promise<void> {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      throw new Error('Enter a valid payment amount.');
    const card = this.cards().find((card) => card.id === cardId && !card.deletedAt);
    if (!card) throw new Error('Choose an existing credit card.');
    if (card.currencyCode !== 'INR')
      throw new Error('Bank-funded payments are supported only for INR credit cards.');
    const timestamp = new Date().toISOString();
    // Recorded now, so the payment is after any balance confirmed earlier.
    const recordedAt = new Date(timestamp);
    const payment: CardTransaction = {
      id: crypto.randomUUID(),
      cardId,
      type: 'PAYMENT',
      amountMinor,
      currencyCode: 'INR',
      transactionDate: indiaTodayIso(recordedAt),
      transactionTime: indiaTimeOfDay(recordedAt),
      merchant: label,
      categoryId: 'payment',
      attachmentIds: [],
      origin: 'MANUAL',
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const result = await this.database.atomic(async (tx) => {
      const [storedCard] = await tx.query<{ payload: string }>(
        'SELECT payload FROM credit_cards WHERE id=?',
        [cardId],
      );
      if (!storedCard || (JSON.parse(storedCard.payload) as CreditCard).currencyCode !== 'INR')
        throw new Error('Bank-funded payments are supported only for INR credit cards.');
      const settings = await this.readTrackingSettings(tx);
      if (!bankTrackingEnabled(settings) || !settings.askCardSettlementFunding)
        throw new Error('Turn on bank deduction for card payments in Settings first.');
      const sources = await this.readStoredSources(tx);
      const funding = sources.find((source) => source.id === fundingSourceId);
      if (!funding || funding.kind !== 'DEBIT' || !bankCashTracked(funding, settings))
        throw new Error('Choose a tracked bank account with a confirmed balance.');
      await this.upsertTransactionRow(tx, payment);
      const transfer = applyTransferEffects(
        sources,
        null,
        {
          id: crypto.randomUUID(),
          kind: 'CARD_SETTLEMENT',
          fromSourceId: funding.id,
          cardId,
          paymentTransactionId: payment.id,
          amountMinor,
          currencyCode: 'INR',
          transferDate: payment.transactionDate,
          transferTime: payment.transactionTime,
          balanceTiming: 'AFTER_BASELINE',
          description: label,
          origin: 'MANUAL',
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        settings,
        timestamp,
      );
      await this.writeTransferRow(tx, transfer);
      await this.writeStoredSources(tx, sources);
      return { transfer, sources };
    });
    this.transactions.update((items) => {
      const next = [payment, ...items];
      this.cacheTransactions(next);
      return next;
    });
    this.acceptCommittedTransfer(result.transfer, result.sources);
  }

  fundingFor(paymentTransactionId: string): SourceTransfer | undefined {
    return this.transfers().find((item) => item.paymentTransactionId === paymentTransactionId);
  }

  /**
   * Durable Add Cash / Record incoming money: the ledger row and balance commit together and
   * the UI is updated only afterwards. Saving the same id twice is rejected.
   */
  async recordSourceReceipt(input: {
    id: string;
    sourceId: string;
    amountMinor: number;
    transactionDate: string;
    transactionTime?: string;
    merchant: string;
    categoryId: string;
    balanceTiming?: BalanceTiming;
  }): Promise<CardTransaction> {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0)
      throw new Error('Enter a valid amount.');
    if (!validTransferDate(input.transactionDate, input.transactionTime))
      throw new Error('Enter a valid date and time.');
    const timestamp = new Date().toISOString();
    const result = await this.database.atomic(async (tx) => {
      const [existing] = await tx.query<{ id: string }>(
        'SELECT id FROM card_transactions WHERE id=?',
        [input.id],
      );
      if (existing) throw new Error('This entry was already saved.');
      const sources = await this.readStoredSources(tx);
      const settings = await this.readTrackingSettings(tx);
      const source = sources.find((item) => item.id === input.sourceId && !item.archived);
      if (!source || !isBankOrCash(source)) throw new Error('Choose a bank account or cash.');
      const [category] = await tx.query<{ applies_to: string }>(
        'SELECT applies_to FROM categories WHERE id=? AND archived=0',
        [input.categoryId],
      );
      if (!category || category.applies_to === 'EXPENSE')
        throw new Error('Choose a category that allows incoming money.');
      if (
        !input.balanceTiming &&
        needsBaselineConfirmation(source, settings, input.transactionDate, input.transactionTime)
      )
        throw new Error(TIMING_QUESTION);
      const transaction = applyBankCashTransaction(
        sources,
        null,
        {
          id: input.id,
          cardId: source.id,
          type: 'CREDIT',
          amountMinor: input.amountMinor,
          currencyCode: 'INR',
          transactionDate: input.transactionDate,
          transactionTime: input.transactionTime || undefined,
          merchant: input.merchant.trim().slice(0, 100) || undefined,
          categoryId: input.categoryId,
          origin: 'MANUAL',
          balanceTiming: input.balanceTiming,
          balanceTimingAt: input.balanceTiming ? timestamp : undefined,
          attachmentIds: [],
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        settings,
        timestamp,
      );
      await this.upsertTransactionRow(tx, transaction);
      await this.writeStoredSources(tx, sources);
      return { transaction, sources };
    });
    this.transactions.update((items) => {
      const next = [result.transaction, ...items.filter((item) => item.id !== input.id)];
      this.cacheTransactions(next);
      return next;
    });
    this.paymentSources.set(result.sources);
    return result.transaction;
  }

  /** SMS review and store writes publish only after the transfer and balances commit. */
  acceptCommittedTransfer(
    transfer: SourceTransfer | null,
    sources: readonly PaymentSource[],
  ): void {
    if (transfer)
      this.transfers.update((items) => [
        transfer,
        ...items.filter((item) => item.id !== transfer.id),
      ]);
    this.paymentSources.set(sources);
  }

  async enableBankCashTracking(balances: Readonly<Record<string, number | null>>): Promise<void> {
    await this.enableBalanceTracking('ALL', balances);
  }

  async enableBankTracking(balances: Readonly<Record<string, number | null>>): Promise<void> {
    await this.enableBalanceTracking('BANK', balances);
  }

  async enableCashTracking(balanceMinor: number): Promise<void> {
    const source = this.paymentSources().find((item) => item.kind === 'CASH' && !item.archived);
    if (!source) throw new Error('Cash source is unavailable.');
    await this.enableBalanceTracking('CASH', { [source.id]: balanceMinor });
  }

  private async enableBalanceTracking(
    scope: 'ALL' | 'BANK' | 'CASH',
    balances: Readonly<Record<string, number | null>>,
  ): Promise<void> {
    const now = new Date().toISOString();
    const result = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      const sources = stored.length ? stored : this.paymentSources().map((item) => ({ ...item }));
      const previous = await this.readTrackingSettings(tx);
      const adjustments: SourceBalanceAdjustment[] = [];
      const selected = sources.filter((source) =>
        scope === 'ALL'
          ? isBankOrCash(source)
          : scope === 'BANK'
            ? source.kind === 'DEBIT' &&
              !source.archived &&
              source.id !== 'source-debit' &&
              source.institution !== 'Primary bank'
            : source.kind === 'CASH' && !source.archived,
      );
      if (scope === 'BANK' && !selected.length)
        throw new Error('Add a bank account before initializing Bank/UPI tracking.');
      for (const source of selected) {
        const value = balances[source.id];
        // Unconfirmed balances stay unknown; the previous value is kept for reference only.
        if (value === null || value === undefined) {
          source.balanceCutoverAt = undefined;
          continue;
        }
        this.assertBalanceValue(source, value);
        const adjustment: SourceBalanceAdjustment = {
          id: crypto.randomUUID(),
          sourceId: source.id,
          reason: previous.activatedAt ? 'REBASE' : 'OPENING',
          previousMinor: source.balanceMinor,
          newMinor: value,
          correctionMinor: value - (source.balanceMinor ?? 0),
          createdAt: now,
        };
        await this.insertBalanceAdjustment(tx, adjustment);
        adjustments.push(adjustment);
        source.balanceMinor = value;
        source.balanceSnapshotMinor = value;
        source.balanceCutoverAt = now;
      }
      const bankEnabled = scope === 'CASH' ? bankTrackingEnabled(previous) : true;
      const cashEnabled = scope === 'BANK' ? cashTrackingEnabled(previous) : true;
      const settings: BankCashTrackingSettings = {
        enabled: bankEnabled || cashEnabled,
        bankEnabled,
        cashEnabled,
        askCardSettlementFunding: previous.askCardSettlementFunding,
        activatedAt: previous.activatedAt ?? now,
      };
      await this.writeTrackingSettings(tx, settings);
      await this.writeStoredSources(tx, sources);
      return { sources, settings, adjustments };
    });
    this.paymentSources.set(result.sources);
    this.bankCashTracking.set(result.settings);
    this.balanceAdjustments.update((items) => [...result.adjustments, ...items]);
  }

  /** Keeps balances, baselines and history; re-enabling requires a fresh balance confirmation. */
  async disableBankCashTracking(): Promise<void> {
    await this.disableBalanceTracking('ALL');
  }

  async disableBankTracking(): Promise<void> {
    await this.disableBalanceTracking('BANK');
  }

  async disableCashTracking(): Promise<void> {
    await this.disableBalanceTracking('CASH');
  }

  private async disableBalanceTracking(scope: 'ALL' | 'BANK' | 'CASH'): Promise<void> {
    const settings = await this.database.atomic(async (tx) => {
      const previous = await this.readTrackingSettings(tx);
      const bankEnabled = scope === 'CASH' ? bankTrackingEnabled(previous) : false;
      const cashEnabled = scope === 'BANK' ? cashTrackingEnabled(previous) : false;
      const next: BankCashTrackingSettings = {
        ...previous,
        enabled: bankEnabled || cashEnabled,
        bankEnabled,
        cashEnabled,
        disabledAt: bankEnabled || cashEnabled ? undefined : new Date().toISOString(),
      };
      await this.writeTrackingSettings(tx, next);
      return next;
    });
    this.bankCashTracking.set(settings);
  }

  async setCardSettlementFunding(enabled: boolean): Promise<void> {
    const settings = await this.database.atomic(async (tx) => {
      const previous = await this.readTrackingSettings(tx);
      if (enabled && !bankTrackingEnabled(previous))
        throw new Error('Turn on Bank/UPI balance tracking before enabling bank deductions.');
      const next = { ...previous, askCardSettlementFunding: enabled };
      await this.writeTrackingSettings(tx, next);
      return next;
    });
    this.bankCashTracking.set(settings);
  }

  /** Explicit, audited balance setting. It is never recorded as income or spending. */
  async setSourceBalance(sourceId: string, newMinor: number, note?: string): Promise<void> {
    const now = new Date().toISOString();
    const result = await this.database.atomic(async (tx) => {
      const settings = await this.readTrackingSettings(tx);
      const sources = await this.readStoredSources(tx);
      const source = sources.find((item) => item.id === sourceId);
      if (!source || source.archived || (!isBankOrCash(source) && source.kind !== 'MEAL'))
        throw new Error('Choose an account with a supported balance.');
      if (isBankOrCash(source) && !sourceBalanceTrackingEnabled(source, settings))
        throw new Error('Turn on balance tracking for this source first.');
      this.assertBalanceValue(source, newMinor);
      const tracked = bankCashTracked(source, settings) || hasWalletBaseline(source);
      const adjustment: SourceBalanceAdjustment = {
        id: crypto.randomUUID(),
        sourceId,
        reason: tracked ? 'CORRECTION' : 'OPENING',
        previousMinor: tracked ? source.balanceMinor : undefined,
        newMinor,
        correctionMinor: newMinor - (tracked ? (source.balanceMinor ?? 0) : 0),
        note: note?.trim().slice(0, 200) || undefined,
        createdAt: now,
      };
      await this.insertBalanceAdjustment(tx, adjustment);
      source.balanceMinor = newMinor;
      source.balanceSnapshotMinor = newMinor;
      source.balanceCutoverAt = now;
      if (source.kind === 'MEAL') {
        source.noLimit = false;
        source.balanceCutoverReason = 'MANUAL';
      }
      await this.writeStoredSources(tx, sources);
      return { sources, adjustment };
    });
    this.paymentSources.set(result.sources);
    this.balanceAdjustments.update((items) => [result.adjustment, ...items]);
  }

  /** Adds funds as an audited balance adjustment, without creating an income transaction. */
  async addSourceBalance(sourceId: string, amountMinor: number, note?: string): Promise<void> {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0)
      throw new Error('Enter a positive amount to add.');
    const now = new Date().toISOString();
    const result = await this.database.atomic(async (tx) => {
      const settings = await this.readTrackingSettings(tx);
      const sources = await this.readStoredSources(tx);
      const source = sources.find((item) => item.id === sourceId);
      if (!source || source.archived || (!isBankOrCash(source) && source.kind !== 'MEAL'))
        throw new Error('Choose an account with a supported balance.');
      if (
        (isBankOrCash(source) && !bankCashTracked(source, settings)) ||
        (source.kind === 'MEAL' && !hasWalletBaseline(source))
      )
        throw new Error('Set the current balance before adding money.');
      const current = source.balanceMinor ?? 0;
      const newMinor = current + amountMinor;
      this.assertBalanceValue(source, newMinor);
      const adjustment: SourceBalanceAdjustment = {
        id: crypto.randomUUID(),
        sourceId,
        reason: 'ADD',
        previousMinor: current,
        newMinor,
        correctionMinor: amountMinor,
        note: note?.trim().slice(0, 200) || undefined,
        createdAt: now,
      };
      await this.insertBalanceAdjustment(tx, adjustment);
      source.balanceMinor = newMinor;
      source.balanceSnapshotMinor = newMinor;
      source.balanceCutoverAt = now;
      if (source.kind === 'MEAL') source.balanceCutoverReason = 'MANUAL';
      await this.writeStoredSources(tx, sources);
      return { sources, adjustment };
    });
    this.paymentSources.set(result.sources);
    this.balanceAdjustments.update((items) => [result.adjustment, ...items]);
  }

  /** Explicit enrollment only; reading an SMS never creates a source. */
  async addBankAccount(input: {
    nickname?: string;
    institution: string;
    lastDigits?: string;
    accountIdentifier?: string;
    ifscCode?: string;
  }): Promise<PaymentSource> {
    const institution = input.institution.trim().slice(0, 80);
    const rawIdentifier = input.accountIdentifier ?? input.lastDigits ?? '';
    const identifier = parseBankAccountIdentifier(rawIdentifier);
    if (!institution) throw new Error('Enter the bank name.');
    if (!identifier)
      throw new Error('Enter a masked account identifier with at least three digits.');
    const ifscCode = input.ifscCode?.trim().toUpperCase() || undefined;
    if (ifscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifscCode))
      throw new Error('Enter a valid 11-character IFSC code.');
    const accountFingerprint = await this.fingerprintBankAccount(rawIdentifier);
    const legacyFingerprint = await legacyFingerprintCompleteBankAccount(rawIdentifier);
    const lastDigits = identifier.suffix;
    const bankName = bankDisplayName(institution) ?? institution;
    const nickname =
      input.nickname?.trim().slice(0, 80) || `${bankName} ${displayBankAccountSuffix(lastDigits)}`;
    const account: PaymentSource = {
      id: `bank-${crypto.randomUUID()}`,
      nickname,
      kind: 'DEBIT',
      institution,
      lastDigits,
      accountMask: identifier.mask,
      accountFingerprint,
      ifscCode,
      noLimit: true,
      autoLoad: false,
      archived: false,
    };
    const sources = await this.database.atomic(async (tx) => {
      const stored = await this.readStoredSources(tx);
      const current = stored.length ? stored : this.paymentSources().map((item) => ({ ...item }));
      const sameSuffix = current.filter(
        (item) =>
          item.kind === 'DEBIT' &&
          item.lastDigits?.slice(-3) === lastDigits &&
          matchesBank(item.institution, institution),
      );
      const duplicate = sameSuffix.find(
        (item) =>
          fingerprintsMatch(item.accountFingerprint, accountFingerprint) ||
          fingerprintsMatch(item.accountFingerprint, legacyFingerprint),
      );
      if (duplicate)
        throw new Error(
          duplicate.archived
            ? 'An archived bank account with this identity already exists. Restore it explicitly instead.'
            : 'This bank account is already enrolled.',
        );
      const unresolved = sameSuffix.find(
        (item) =>
          !fingerprintsProveDistinct(item.accountFingerprint, accountFingerprint) &&
          !fingerprintsProveDistinct(item.accountFingerprint, legacyFingerprint),
      );
      if (unresolved)
        throw new Error(
          unresolved.archived
            ? 'An archived bank account has this bank and suffix. Restore or identify it explicitly before creating another account.'
            : 'This bank account is already enrolled or its identity cannot be distinguished from the existing account. Confirm the full account number before proceeding.',
        );
      const currentPrimary =
        current.find(
          (item) =>
            item.kind === 'DEBIT' &&
            !item.archived &&
            item.id !== 'source-debit' &&
            item.institution !== 'Primary bank' &&
            item.isPrimaryBank,
        ) ??
        current.find(
          (item) =>
            item.kind === 'DEBIT' &&
            !item.archived &&
            item.id !== 'source-debit' &&
            item.institution !== 'Primary bank',
        );
      const primaryId = currentPrimary?.id ?? account.id;
      account.isPrimaryBank = primaryId === account.id;
      const normalized = current.map((item) =>
        item.id === 'source-debit' && item.kind === 'DEBIT'
          ? { ...item, archived: true, isPrimaryBank: false }
          : item.kind === 'DEBIT' && !item.archived && item.institution !== 'Primary bank'
            ? { ...item, isPrimaryBank: item.id === primaryId }
            : item,
      );
      const next = [...normalized, account];
      await this.writeStoredSources(tx, next);
      return next;
    });
    this.paymentSources.set(sources);
    return account;
  }

  /** Records or edits an own-account movement; both balances change in one SQLite transaction. */
  async saveTransfer(
    input: {
      id: string;
      fromSourceId: string;
      toSourceId?: string;
      amountMinor: number;
      transferDate: string;
      transferTime?: string;
      description?: string;
      balanceTiming?: BalanceTiming;
    },
    mode: 'CREATE' | 'UPDATE',
  ): Promise<SourceTransfer> {
    if (!validTransferDate(input.transferDate, input.transferTime))
      throw new Error('Enter a valid date and time.');
    const now = new Date().toISOString();
    const result = await this.database.atomic(async (tx) => {
      const settings = await this.readTrackingSettings(tx);
      const sources = await this.readStoredSources(tx);
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM source_transfers WHERE id=?',
        [input.id],
      );
      if (mode === 'CREATE' && row) throw new Error('This transfer was already saved.');
      if (mode === 'UPDATE' && !row) throw new Error('This transfer no longer exists.');
      const previous = row ? (JSON.parse(row.payload) as SourceTransfer) : null;
      if (previous && previous.kind === 'CARD_SETTLEMENT')
        throw new Error('Edit the card payment to change its bank deduction.');
      const loan = previous?.kind === 'LOAN_REPAYMENT';
      const from = sources.find((item) => item.id === input.fromSourceId);
      const to = loan ? undefined : sources.find((item) => item.id === input.toSourceId);
      if (!from || (!loan && !to)) throw new Error('Choose both accounts.');
      reverseTransferEffects(sources, previous, settings);
      const transfer = applyTransferEffects(
        sources,
        previous,
        {
          id: input.id,
          kind: loan ? 'LOAN_REPAYMENT' : transferKindFor(from, to),
          fromSourceId: from.id,
          toSourceId: to?.id,
          amountMinor: input.amountMinor,
          currencyCode: 'INR',
          transferDate: input.transferDate,
          transferTime: input.transferTime || undefined,
          description: input.description?.trim().slice(0, 100) || undefined,
          notes: previous?.notes,
          reference: previous?.reference,
          origin: previous?.origin ?? 'MANUAL',
          balanceTiming: input.balanceTiming ?? previous?.balanceTiming,
          balanceTimingAt: input.balanceTiming ? now : previous?.balanceTimingAt,
          paymentMethod: previous?.paymentMethod,
          paymentMethodDetail: previous?.paymentMethodDetail,
          paymentMethodCustom: previous?.paymentMethodCustom,
          smsAdditionalComment: previous?.smsAdditionalComment,
          createdAt: previous?.createdAt ?? now,
          updatedAt: now,
        },
        settings,
        now,
      );
      await this.writeTransferRow(tx, transfer);
      await this.writeStoredSources(tx, sources);
      return { transfer, sources };
    });
    this.acceptCommittedTransfer(result.transfer, result.sources);
    return result.transfer;
  }

  /** Reverses both recorded sides together. A card payment itself is kept. */
  async deleteTransfer(id: string): Promise<void> {
    const sources = await this.database.atomic(async (tx) => {
      const [row] = await tx.query<{ payload: string }>(
        'SELECT payload FROM source_transfers WHERE id=?',
        [id],
      );
      if (!row) throw new Error('This transfer no longer exists.');
      const settings = await this.readTrackingSettings(tx);
      const stored = await this.readStoredSources(tx);
      reverseTransferEffects(stored, JSON.parse(row.payload) as SourceTransfer, settings);
      await tx.run(
        "UPDATE sms_reconciliation SET target_id=NULL,decision=decision || '; TRANSFER_DELETED' WHERE target_id=?",
        [id],
      );
      await tx.run('DELETE FROM source_transfers WHERE id=?', [id]);
      await this.writeStoredSources(tx, stored);
      return stored;
    });
    this.transfers.update((items) => items.filter((item) => item.id !== id));
    this.paymentSources.set(sources);
  }

  private assertBalanceValue(source: PaymentSource, value: number): void {
    if (!Number.isSafeInteger(value) || (source.kind !== 'DEBIT' && value < 0))
      throw new Error(
        source.kind === 'CASH'
          ? 'Cash balance cannot be negative.'
          : source.kind === 'MEAL'
            ? 'Wallet balance cannot be negative.'
            : 'Enter a valid balance.',
      );
  }

  private async loadBankCashTracking(raw: string | undefined): Promise<void> {
    if (raw !== undefined) {
      const settings = parseBankCashTracking(raw);
      this.bankCashTracking.set(settings);
      try {
        const saved: unknown = JSON.parse(raw);
        if (
          saved &&
          typeof saved === 'object' &&
          (!Object.prototype.hasOwnProperty.call(saved, 'bankEnabled') ||
            !Object.prototype.hasOwnProperty.call(saved, 'cashEnabled'))
        )
          await this.database.atomic((tx) => this.writeTrackingSettings(tx, settings));
      } catch {
        this.bankCashTracking.set({ ...DEFAULT_BANK_CASH_TRACKING });
      }
      await this.loadBalanceAdjustments();
      return;
    }
    // Earlier versions tracked Bank/Cash per source. Keep those balances as a confirmed
    // baseline so older entries are never replayed, and keep their tracking on.
    const result = await this.database.atomic(async (tx) => {
      const [existing] = await tx.query<{ encrypted_value: string }>(
        'SELECT encrypted_value FROM app_preferences WHERE key=?',
        [BANK_CASH_TRACKING_KEY],
      );
      if (existing)
        return { settings: parseBankCashTracking(existing.encrypted_value), sources: null };
      const sources = await this.readStoredSources(tx);
      const legacy = sources.filter(
        (source) =>
          isBankOrCash(source) && !source.noLimit && Number.isSafeInteger(source.balanceMinor),
      );
      const now = new Date().toISOString();
      const settings: BankCashTrackingSettings = legacy.length
        ? {
            enabled: true,
            bankEnabled: true,
            cashEnabled: true,
            askCardSettlementFunding: false,
            activatedAt: now,
          }
        : { ...DEFAULT_BANK_CASH_TRACKING };
      for (const source of legacy) {
        await this.insertBalanceAdjustment(tx, {
          id: crypto.randomUUID(),
          sourceId: source.id,
          reason: 'MIGRATION',
          previousMinor: source.balanceMinor,
          newMinor: source.balanceMinor ?? 0,
          correctionMinor: 0,
          note: 'Existing tracked balance kept as the confirmed baseline.',
          createdAt: now,
        });
        source.balanceSnapshotMinor = source.balanceMinor;
        source.balanceCutoverAt = now;
      }
      await this.writeTrackingSettings(tx, settings);
      if (legacy.length) await this.writeStoredSources(tx, sources);
      return { settings, sources: legacy.length ? sources : null };
    });
    this.bankCashTracking.set(result.settings);
    if (result.sources) this.paymentSources.set(result.sources);
    await this.loadBalanceAdjustments();
  }

  private async loadTransfers(): Promise<void> {
    const rows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM source_transfers ORDER BY transfer_date DESC, created_at DESC',
    );
    this.transfers.set(
      rows.flatMap((row) => {
        try {
          return [JSON.parse(row.payload) as SourceTransfer];
        } catch {
          return [];
        }
      }),
    );
  }

  private async loadBalanceAdjustments(): Promise<void> {
    const rows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM source_balance_adjustments ORDER BY created_at DESC LIMIT 500',
    );
    this.balanceAdjustments.set(
      rows.flatMap((row) => {
        try {
          return [JSON.parse(row.payload) as SourceBalanceAdjustment];
        } catch {
          return [];
        }
      }),
    );
  }
  async archiveCard(cardId: string): Promise<void> {
    const card = this.cards().find((item) => item.id === cardId);
    if (card) {
      const timestamp = new Date().toISOString();
      await this.updateCardAndWait({
        ...card,
        archived: true,
        archivedAt: timestamp,
        updatedAt: timestamp,
      });
    }
  }

  async restoreCard(cardId: string): Promise<void> {
    const card = this.cards().find((item) => item.id === cardId);
    if (card)
      await this.updateCardAndWait({
        ...card,
        archived: false,
        archivedAt: undefined,
        updatedAt: new Date().toISOString(),
      });
  }

  async deleteAllData(): Promise<void> {
    await this.database.deleteAllData();
    this.walletReturnTransactionIds.clear();
    this.cards.set([]);
    this.transactions.set([]);
    this.paymentGroups.set([]);
    this.categories.set(CATEGORIES);
    this.categoryCatalog.set([]);
    this.categoryMigrationRecords.set([]);
    this.paymentSources.set(defaultPaymentSources());
    this.recurringRules.set([]);
    this.loans.set([]);
    this.emiPlans.set([]);
    this.emiInstallments.set([]);
    this.reconciledStatements.set([]);
    this.incomeHistory.set([]);
    this.monthlyIncomeMinor.set(0);
    this.monthlyBudgetMinor.set(0);
    this.budgetCycleStartDay.set(1);
    this.profileTitle.set('');
    this.profileName.set('');
    this.displayCountryCode.set('IN');
    this.displayCurrencyCode.set('INR');
    configureMoneyDisplay('IN', 'INR');
    this.emiMinimumMinor.set(250_000);
    this.spendHighlightThresholdMinor.set(400_000);
    this.highlightDashboardSpending.set(true);
    this.flashTransactionSourceId.set('');
    clearFlashSourcePreference();
    this.snoozedReminderCardIds.set([]);
    this.bankCashTracking.set({ ...DEFAULT_BANK_CASH_TRACKING });
    this.transfers.set([]);
    this.balanceAdjustments.set([]);
    writeCachedTransactions([]);
    for (const category of CATEGORIES) await this.persistCategory(category);
    await this.loadCategories();
    this.dataWasCleared = true;
    await this.upsertPreference('data_cleared', '1');
  }

  async retainRecentYears(years: number): Promise<number> {
    if (![3, 5, 7, 10].includes(years)) throw new Error('Choose a supported retention period.');
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - years);
    const cutoffIso = toIsoDate(cutoff);
    const mixedPaymentIds = new Set(
      this.paymentGroups()
        .filter((group) => group.walletMembers.length > 0)
        .flatMap((group) => group.memberIds),
    );
    const removedTransactions = this.transactions().filter(
      (transaction) =>
        transaction.transactionDate < cutoffIso && !mixedPaymentIds.has(transaction.id),
    );
    const removedIds = new Set(removedTransactions.map((transaction) => transaction.id));
    const balanceForwardByCard = new Map<string, number>();
    for (const transaction of removedTransactions) {
      if (!this.cards().some((card) => card.id === transaction.cardId)) continue;
      balanceForwardByCard.set(
        transaction.cardId,
        (balanceForwardByCard.get(transaction.cardId) ?? 0) + transactionEffect(transaction),
      );
    }
    const retainedTransactions = this.transactions().filter(
      (transaction) => !removedIds.has(transaction.id),
    );
    const removedPlanIds = new Set(
      this.emiPlans()
        .filter((plan) => removedIds.has(plan.transactionId))
        .map((plan) => plan.id),
    );

    await this.database.deleteDataOlderThan(cutoffIso);
    const timestamp = new Date().toISOString();
    const updatedCards = this.cards().map((card) => {
      const balanceForward = balanceForwardByCard.get(card.id);
      return balanceForward
        ? {
            ...card,
            openingBalanceMinor: card.openingBalanceMinor + balanceForward,
            updatedAt: timestamp,
          }
        : card;
    });
    this.cards.set(updatedCards);
    this.transactions.set(retainedTransactions);
    this.emiPlans.update((plans) => plans.filter((plan) => !removedPlanIds.has(plan.id)));
    this.emiInstallments.update((installments) =>
      installments.filter(
        (installment) => !installment.emiPlanId || !removedPlanIds.has(installment.emiPlanId),
      ),
    );
    this.incomeHistory.update((records) =>
      records.filter((record) => record.cycleEndDate >= cutoffIso),
    );
    this.cacheTransactions(retainedTransactions);
    for (const card of updatedCards.filter((card) => balanceForwardByCard.has(card.id))) {
      await this.persistCard(card);
    }
    return removedTransactions.length;
  }

  async addCategory(category: Category): Promise<void> {
    await this.saveCategory(category, false);
  }
  async updateCategory(category: Category): Promise<void> {
    await this.saveCategory(category, true);
  }
  async resetDefaultCategories(): Promise<void> {
    if (!this.database.ready()) throw new Error('Category storage is unavailable.');
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<{
        id: string;
        name: string;
      }>('SELECT id,name FROM categories');
      const states = await tx.query<CategoryCatalogEntry>('SELECT * FROM category_catalog_state');
      const planned = CATEGORY_REGISTRY.categories.map((definition) => {
        const state = states.find((row) => row.canonical_id === definition.id);
        const names = [definition.name, ...definition.aliases].map(normalizedCategoryName);
        const mapped = state?.category_id
          ? rows.find((row) => row.id === state.category_id)
          : undefined;
        const stableId = rows.find((row) => row.id === definition.id);
        const selected =
          mapped ??
          (stableId && names.includes(normalizedCategoryName(stableId.name))
            ? stableId
            : undefined);
        return { definition, names, selected, id: selected?.id ?? definition.id };
      });
      const plannedIds = new Set<string>();
      for (const item of planned) {
        if (plannedIds.has(item.id))
          throw new Error(
            'Category catalog mappings conflict. Resolve the category mapping before resetting.',
          );
        plannedIds.add(item.id);
        const nameConflict = rows.find(
          (row) => row.id !== item.id && item.names.includes(normalizedCategoryName(row.name)),
        );
        if (nameConflict)
          throw new Error(
            `Cannot restore ${item.definition.name}: a custom category uses its name or alias. Rename the custom category and retry.`,
          );
        if (!item.selected && rows.some((row) => row.id === item.id))
          throw new Error(
            `Cannot restore ${item.definition.name}: its stable category ID is occupied by a custom category.`,
          );
      }
      for (const item of planned) {
        const definition = item.definition;
        await tx.run(
          'INSERT INTO categories(id,name,icon,colour,applies_to,archived) VALUES(?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET name=excluded.name,icon=excluded.icon,colour=excluded.colour,applies_to=excluded.applies_to,archived=0',
          [item.id, definition.name, definition.icon, definition.colour, definition.appliesTo],
        );
        await tx.run(
          'INSERT INTO category_catalog_state(canonical_id,category_id,deleted) VALUES(?,?,0) ON CONFLICT(canonical_id) DO UPDATE SET category_id=excluded.category_id,deleted=0',
          [definition.id, item.id],
        );
      }
    });
    await this.loadCategories();
    await this.loadCategoryLimits();
  }
  private async saveCategory(category: Category, editing: boolean): Promise<void> {
    if (!this.database.ready()) throw new Error('Category storage is unavailable.');
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<{ id: string; name: string }>('SELECT id,name FROM categories');
      if (!editing && rows.some((row) => row.id === category.id))
        throw new Error('This category ID already exists.');
      const definition = categoryDefinition(category.name);
      if (definition) {
        const [mapping] = await tx.query<CategoryCatalogEntry>(
          'SELECT * FROM category_catalog_state WHERE canonical_id=?',
          [definition.id],
        );
        if (
          mapping?.category_id &&
          mapping.category_id !== category.id &&
          rows.some((row) => row.id === mapping.category_id)
        )
          throw new Error('A category for this built-in name already exists.');
      }
      const name =
        definition?.name ??
        (editing
          ? category.name.trim().replace(/\s+/gu, ' ')
          : formatNewCategoryName(category.name));
      if (!name || name.length > 40)
        throw new Error('Enter a category name of up to 40 characters.');
      if (
        rows.some(
          (row) =>
            row.id !== category.id &&
            (normalizedCategoryName(row.name) === normalizedCategoryName(name) ||
              (!!definition && categoryDefinition(row.name)?.id === definition.id)),
        )
      )
        throw new Error('A category with this name already exists.');
      if (editing && !rows.some((row) => row.id === category.id))
        throw new Error('This category no longer exists.');
      if (
        this.categoryProtected(category.id) &&
        (category.archived ||
          (category.id === 'other' && category.appliesTo !== 'BOTH') ||
          (category.id === 'payment' && category.appliesTo === 'EXPENSE'))
      )
        throw new Error('Essential categories must remain active and compatible.');
      await tx.run(
        'INSERT INTO categories(id,name,icon,colour,applies_to,archived) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,icon=excluded.icon,colour=excluded.colour,applies_to=excluded.applies_to,archived=excluded.archived',
        [
          category.id,
          name,
          category.icon,
          category.colour ?? null,
          category.appliesTo,
          category.archived ? 1 : 0,
        ],
      );
      if (definition)
        await tx.run(
          'INSERT INTO category_catalog_state(canonical_id,category_id,deleted) VALUES(?,?,0) ON CONFLICT(canonical_id) DO UPDATE SET category_id=excluded.category_id,deleted=0',
          [definition.id, category.id],
        );
    });
    await this.loadCategories();
    await this.loadCategoryLimits();
  }
  categoryProtected(id: string): boolean {
    return CATEGORY_REGISTRY.categories.some(
      (def) =>
        def.protected &&
        (def.id === id ||
          this.categoryCatalog().some(
            (row) => row.canonical_id === def.id && row.category_id === id,
          )),
    );
  }
  async deleteCategory(categoryId: string): Promise<boolean> {
    if (this.categoryProtected(categoryId)) return false;
    if (!this.database.ready()) throw new Error('Category storage is unavailable.');
    await this.database.atomic(async (tx) => {
      await deletePersistedCategory(tx, categoryId);
      const rules = await this.readCustomCategoryRules(tx);
      await this.writeCustomCategoryRules(
        tx,
        rules.map((rule) =>
          rule.categoryId === categoryId ? { ...rule, categoryId: 'other' } : rule,
        ),
      );
    });
    await this.loadCategories();
    await this.loadCustomCategoryRules();
    await this.loadCategoryLimits();
    await this.loadTransactions();
    await this.loadRecurringRules();
    return true;
  }

  private async readCustomCategoryRules(tx: DatabaseSession): Promise<CustomCategoryRule[]> {
    const [row] = await tx.query<{ encrypted_value: string }>(
      'SELECT encrypted_value FROM app_preferences WHERE key=?',
      [CATEGORY_RULES_KEY],
    );
    if (!row) return [];
    const value: unknown = JSON.parse(row.encrypted_value);
    if (!Array.isArray(value)) throw new Error('Category Rules data is invalid.');
    return value.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object') throw new Error('Category Rules data is invalid.');
      const rule = entry as Record<string, unknown>;
      if (
        typeof rule['id'] !== 'string' ||
        typeof rule['text'] !== 'string' ||
        typeof rule['categoryId'] !== 'string' ||
        !['MERCHANT', 'DESCRIPTION', 'EITHER'].includes(String(rule['field']))
      )
        throw new Error('Category Rules data is invalid.');
      return rule as unknown as CustomCategoryRule;
    });
  }

  private async writeCustomCategoryRules(
    tx: DatabaseSession,
    rules: readonly CustomCategoryRule[],
  ): Promise<void> {
    await tx.run(
      'INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value',
      [CATEGORY_RULES_KEY, JSON.stringify(rules)],
    );
  }

  async loadCustomCategoryRules(): Promise<void> {
    if (!this.database.ready()) return;
    const rules = await this.database.atomic(async (tx) => {
      const current = await this.readCustomCategoryRules(tx);
      const categories = await tx.query<{ id: string }>('SELECT id FROM categories');
      const ids = new Set(categories.map((category) => category.id));
      if (current.some((rule) => !ids.has(rule.categoryId)) && !ids.has('other'))
        throw new Error('Category integrity error: Other is missing.');
      const normalized = current.map((rule) =>
        ids.has(rule.categoryId) ? rule : { ...rule, categoryId: 'other' },
      );
      if (normalized.some((rule, index) => rule.categoryId !== current[index].categoryId))
        await this.writeCustomCategoryRules(tx, normalized);
      return normalized;
    });
    this.customCategoryRules.set(rules);
  }

  async saveCustomCategoryRule(rule: CustomCategoryRule): Promise<void> {
    const text = rule.text.trim().replace(/\s+/g, ' ');
    const normalized = merchantTokens(text);
    if (!normalized || text.length > 100)
      throw new Error('Enter matching text of up to 100 characters.');
    if (!rule.id || !['MERCHANT', 'DESCRIPTION', 'EITHER'].includes(rule.field))
      throw new Error('Choose a valid matching field.');
    const rules = await this.database.atomic(async (tx) => {
      const current = await this.readCustomCategoryRules(tx);
      if (
        current.some(
          (item) =>
            item.id !== rule.id &&
            item.field === rule.field &&
            merchantTokens(item.text) === normalized,
        )
      )
        throw new Error('A matching rule with this text already exists.');
      const [category] = await tx.query('SELECT id FROM categories WHERE id=?', [rule.categoryId]);
      if (!category) throw new Error('Choose an available category.');
      const next = [...current.filter((item) => item.id !== rule.id), { ...rule, text }];
      await this.writeCustomCategoryRules(tx, next);
      return next;
    });
    this.customCategoryRules.set(rules);
  }

  async deleteCustomCategoryRule(id: string): Promise<void> {
    const rules = await this.database.atomic(async (tx) => {
      const next = (await this.readCustomCategoryRules(tx)).filter((item) => item.id !== id);
      await this.writeCustomCategoryRules(tx, next);
      return next;
    });
    this.customCategoryRules.set(rules);
  }

  async setCategoryLimit(
    categoryId: string,
    limitMinor: number | undefined,
    showLimit: boolean,
  ): Promise<void> {
    this.categories.update((categories) =>
      categories.map((category) =>
        category.id === categoryId
          ? { ...category, monthlyLimitMinor: limitMinor, showLimit }
          : category,
      ),
    );
    if (!this.database.ready()) return;
    if (limitMinor === undefined) {
      await this.database.run('DELETE FROM category_limits WHERE category_id = ?', [categoryId]);
      return;
    }
    await this.database.run(
      `INSERT INTO category_limits (category_id, limit_minor, show_limit, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(category_id) DO UPDATE SET
         limit_minor = excluded.limit_minor,
         show_limit = excluded.show_limit,
         updated_at = excluded.updated_at`,
      [categoryId, limitMinor, showLimit ? 1 : 0, new Date().toISOString()],
    );
  }

  sourceName(sourceId: string): string {
    const card = this.cards().find((item) => item.id === sourceId);
    const source = this.paymentSources().find((item) => item.id === sourceId);
    return (
      (card ? `${card.nickname}${card.deletedAt ? ' (deleted card)' : ''}` : undefined) ??
      (source
        ? `${source.nickname}${source.lastDigits ? ` ${source.kind === 'DEBIT' ? displayBankAccountSuffix(source.lastDigits) : source.lastDigits}` : ''}`
        : undefined) ??
      'Unknown source'
    );
  }

  sourceDetail(sourceId: string): string {
    const card = this.cards().find((item) => item.id === sourceId);
    if (card)
      return `${card.nickname} •••• ${card.lastDigits} · ${card.issuerName}${card.deletedAt ? ' · Deleted card' : ''}`;
    const source = this.paymentSources().find((item) => item.id === sourceId);
    if (source?.kind === 'DEBIT' && source.lastDigits) return bankAccountLabel(source);
    return source
      ? `${source.nickname}${source.lastDigits ? ` · ${source.lastDigits}` : ''}${source.institution ? ` · ${source.institution}` : ''}`
      : 'Unknown source';
  }

  async materializeRecurringTransactions(asOf?: string, ruleId?: string): Promise<void> {
    if (!this.database.ready()) return;
    const result = await this.database.atomic(async (tx) => {
      const instant = new Date();
      const cutoff = asOf ?? currentLocalCalendar(instant).dateIso;
      const rules = (
        await tx.query<{ payload: string }>('SELECT payload FROM recurring_rules ORDER BY rowid')
      ).map((row) => JSON.parse(row.payload) as RecurringRule);
      const selected = ruleId ? rules.filter((rule) => rule.id === ruleId) : rules;
      if (
        !selected.some(
          (rule) =>
            rule.status === 'ACTIVE' &&
            !!rule.nextOccurrenceDate &&
            rule.nextOccurrenceDate <= cutoff,
        )
      )
        return null;
      const cards = (await tx.query<{ payload: string }>('SELECT payload FROM credit_cards')).map(
        (row) => JSON.parse(row.payload) as CreditCard,
      );
      const batch = this.recurringBatch(
        selected,
        await this.readTransactionRows(tx),
        cutoff,
        cards,
        instant.toISOString(),
      );
      if (!batch.changedRules.length && !batch.generated.length) return null;
      for (const transaction of batch.generated) await this.writeTransaction(tx, transaction);
      for (const rule of batch.changedRules) await this.writeRecurringRule(tx, rule);
      return {
        rules: batch.rules,
        ledger: await this.readTransactionRows(tx),
        wallets: await this.readStoredSources(tx),
        transactionId: batch.generated[0]?.id,
      };
    });
    if (result) {
      this.recurringRules.update((rules) => [
        ...result.rules,
        ...rules.filter((rule) => !result.rules.some((stored) => stored.id === rule.id)),
      ]);
      this.transactions.set(result.ledger);
      this.publishStoredBalances(result.wallets);
      if (result.transactionId) await this.refreshCommittedLedger(result.transactionId);
    }
    // Non-card recurrence retains its existing transient behavior pending separate approval.
    if (!ruleId) this.materializeNonCardRecurringTransactions(asOf ?? this.legacyNonCardCutoff);
  }

  private recurringBatch(
    rules: readonly RecurringRule[],
    ledger: readonly CardTransaction[],
    asOf: string,
    cards: readonly CreditCard[],
    nowStamp: string,
  ) {
    const generated: CardTransaction[] = [];
    const changedRules: RecurringRule[] = [];
    const nextRules = rules.map((rule) => {
      let next = rule.nextOccurrenceDate;
      let guard = 0;
      let occurrenceCount = ledger.filter((item) => item.recurringRuleId === rule.id).length;
      let status = rule.status;
      while (rule.status === 'ACTIVE' && next && next <= asOf && guard < 120) {
        if (rule.occurrenceLimit !== undefined && occurrenceCount >= rule.occurrenceLimit) {
          status = 'COMPLETED';
          next = undefined;
          break;
        }
        const occurrence = next;
        const exists = ledger.some(
          (item) => item.recurringRuleId === rule.id && item.generatedOccurrenceDate === occurrence,
        );
        if (!exists) {
          generated.push({
            id: crypto.randomUUID(),
            cardId: rule.cardId,
            addOnCardId: rule.addOnCardId,
            type: rule.transactionType ?? 'PURCHASE',
            amountMinor: rule.amountMinor,
            currencyCode: cards.find((card) => card.id === rule.cardId)!.currencyCode,
            transactionDate: occurrence,
            merchant: rule.title,
            categoryId: rule.categoryId,
            recurringRuleId: rule.id,
            generatedOccurrenceDate: occurrence,
            attachmentIds: [],
            createdAt: nowStamp,
            updatedAt: nowStamp,
          });
          occurrenceCount += 1;
        }
        if (rule.occurrenceLimit !== undefined && occurrenceCount >= rule.occurrenceLimit) {
          status = 'COMPLETED';
          next = undefined;
        } else {
          next = this.nextRecurringDate(rule, occurrence);
        }
        guard += 1;
      }
      if (next === rule.nextOccurrenceDate && status === rule.status) return rule;
      const updated = { ...rule, nextOccurrenceDate: next, status };
      changedRules.push(updated);
      return updated;
    });
    return { rules: nextRules, generated, changedRules };
  }

  private materializeNonCardRecurringTransactions(asOf: string): void {
    const generated: CardTransaction[] = [];
    const changedRules: RecurringRule[] = [];
    const nowStamp = new Date().toISOString();
    this.recurringRules.update((rules) =>
      rules.map((rule) => {
        if (this.cards().some((card) => card.id === rule.cardId)) return rule;
        let next = rule.nextOccurrenceDate;
        let guard = 0;
        let occurrenceCount = this.transactions().filter(
          (item) => item.recurringRuleId === rule.id,
        ).length;
        let status = rule.status;
        while (rule.status === 'ACTIVE' && next && next <= asOf && guard < 120) {
          if (rule.occurrenceLimit !== undefined && occurrenceCount >= rule.occurrenceLimit) {
            status = 'COMPLETED';
            next = undefined;
            break;
          }
          const occurrence = next;
          const exists = this.transactions().some(
            (item) =>
              item.recurringRuleId === rule.id && item.generatedOccurrenceDate === occurrence,
          );
          if (!exists) {
            generated.push({
              id: crypto.randomUUID(),
              cardId: rule.cardId,
              type: rule.transactionType ?? 'PURCHASE',
              amountMinor: rule.amountMinor,
              currencyCode: 'INR',
              transactionDate: occurrence,
              merchant: rule.title,
              categoryId: rule.categoryId,
              recurringRuleId: rule.id,
              generatedOccurrenceDate: occurrence,
              attachmentIds: [],
              createdAt: nowStamp,
              updatedAt: nowStamp,
            });
            occurrenceCount += 1;
          }
          if (rule.occurrenceLimit !== undefined && occurrenceCount >= rule.occurrenceLimit) {
            status = 'COMPLETED';
            next = undefined;
          } else {
            next = this.nextLegacyNonCardRecurringDate(rule, occurrence);
          }
          guard += 1;
        }
        if (next === rule.nextOccurrenceDate && status === rule.status) return rule;
        const updated = { ...rule, nextOccurrenceDate: next, status };
        changedRules.push(updated);
        return updated;
      }),
    );
    for (const rule of changedRules) void this.persistRecurringRule(rule);
    if (generated.length) {
      this.transactions.update((items) => {
        const next = [...generated, ...items];
        this.cacheTransactions(next);
        return next;
      });
      for (const transaction of generated) {
        this.adjustPaymentSourceBalance(transaction, 1);
        void this.persistTransaction(transaction);
      }
    }
  }

  private adjustPaymentSourceBalance(transaction: CardTransaction, direction: 1 | -1): void {
    const source = this.paymentSources().find((item) => item.id === transaction.cardId);
    // Bank/Cash balances are published only after their SQLite effect commits.
    if (!source || isBankOrCash(source) || source.noLimit || source.balanceMinor === undefined)
      return;
    if (!walletEffectApplies(source, transaction)) return;
    const balanceEffect = -transactionEffect(transaction) * direction;
    this.paymentSources.update((sources) =>
      sources.map((item) =>
        item.id === source.id
          ? { ...item, balanceMinor: (item.balanceMinor ?? 0) + balanceEffect }
          : item,
      ),
    );
  }

  private nextRecurringDate(rule: RecurringRule, occurrence: string): string {
    const date = new Date(`${occurrence}T12:00:00Z`);
    if (rule.frequency === 'WEEKLY') date.setUTCDate(date.getUTCDate() + 7);
    else if (rule.frequency === 'BIWEEKLY') date.setUTCDate(date.getUTCDate() + 14);
    else if (rule.frequency === 'DAILY') date.setUTCDate(date.getUTCDate() + 1);
    else if (rule.frequency === 'YEARLY') date.setUTCFullYear(date.getUTCFullYear() + 1);
    else {
      const months =
        rule.frequency === 'BIMONTHLY'
          ? 2
          : rule.frequency === 'QUARTERLY'
            ? 3
            : rule.frequency === 'HALF_YEARLY'
              ? 6
              : Math.max(1, rule.interval ?? 1);
      const anchorDay = Number(rule.startDate.slice(8, 10));
      date.setUTCDate(1);
      date.setUTCMonth(date.getUTCMonth() + months);
      date.setUTCDate(
        Math.min(
          anchorDay,
          new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(),
        ),
      );
    }
    return date.toISOString().slice(0, 10);
  }

  private nextLegacyNonCardRecurringDate(rule: RecurringRule, occurrence: string): string {
    // Non-card recurrence retains its existing calendar behavior pending separate approval.
    const date = new Date(`${occurrence}T12:00:00`);
    if (rule.frequency === 'WEEKLY') date.setDate(date.getDate() + 7);
    else if (rule.frequency === 'BIWEEKLY') date.setDate(date.getDate() + 14);
    else if (rule.frequency === 'DAILY') date.setDate(date.getDate() + 1);
    else if (rule.frequency === 'YEARLY') date.setFullYear(date.getFullYear() + 1);
    else {
      const months =
        rule.frequency === 'BIMONTHLY'
          ? 2
          : rule.frequency === 'QUARTERLY'
            ? 3
            : rule.frequency === 'HALF_YEARLY'
              ? 6
              : Math.max(1, rule.interval ?? 1);
      const anchorDay = Number(rule.startDate.slice(8, 10));
      date.setDate(1);
      date.setMonth(date.getMonth() + months);
      date.setDate(
        Math.min(anchorDay, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()),
      );
    }
    return date.toISOString().slice(0, 10);
  }

  private async loadCurrentIncome(): Promise<void> {
    const income = await this.findIncome(this.currentIncomePeriod().periodKey);
    if (!income) {
      this.monthlyIncomeMinor.set(0);
      await this.refreshIncomeHistory();
      return;
    }
    this.monthlyIncomeMinor.set(income.amountMinor);
    await this.refreshIncomeHistory();
  }

  private async loadCards(): Promise<void> {
    const rows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM credit_cards ORDER BY created_at',
    );
    if (rows.length) {
      const legacyCards: CreditCard[] = [];
      const cards = rows.flatMap((row) => {
        try {
          const restored = JSON.parse(row.payload) as CreditCard;
          const normalized = normalizeCardDueDateRule(restored);
          if (normalized !== restored) legacyCards.push(normalized);
          return [normalized];
        } catch {
          return [];
        }
      });
      if (cards.length) this.cards.set(cards);
      // Old backups stored a fixed day-of-month. Persist the equivalent number of
      // days after statement once so future backups use the current billing model.
      for (const card of legacyCards) await this.persistCard(card);
      return;
    }
    this.cards.set([]);
  }

  private async loadCategoryLimits(): Promise<void> {
    const rows = await this.database.query<
      {
        categoryId: string;
        limitMinor: number;
        showLimit: number;
      } & Record<string, unknown>
    >(
      `SELECT category_id AS categoryId, limit_minor AS limitMinor, show_limit AS showLimit
       FROM category_limits`,
    );
    const limits = new Map(rows.map((row) => [row.categoryId, row]));
    this.categories.update((categories) =>
      categories.map((category) => {
        const limit = limits.get(category.id);
        return limit
          ? {
              ...category,
              monthlyLimitMinor: limit.limitMinor,
              showLimit: Boolean(limit.showLimit),
            }
          : category;
      }),
    );
  }

  private async loadCategories(): Promise<void> {
    await this.database.atomic((tx) => reconcileCategoryCatalog(tx));
    const rows = await this.database.query<
      {
        id: string;
        name: string;
        icon: string;
        colour: string | null;
        appliesTo: Category['appliesTo'];
        archived: number;
      } & Record<string, unknown>
    >(
      `SELECT id, name, icon, colour, applies_to AS appliesTo, archived
       FROM categories ORDER BY name COLLATE NOCASE`,
    );
    this.categories.set(
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        icon: row.icon,
        colour: row.colour ?? undefined,
        appliesTo: row.appliesTo,
        archived: !!row.archived,
      })),
    );
    this.categoryCatalog.set(
      await this.database.query<CategoryCatalogEntry>('SELECT * FROM category_catalog_state'),
    );
    this.categoryMigrationRecords.set(
      await this.database.query<CategoryMigrationRecord>(
        'SELECT * FROM category_catalog_conflicts ORDER BY created_at',
      ),
    );
  }

  private async loadTransactions(): Promise<void> {
    await this.refreshPaymentGroups();
    const returnTransactions = await this.database.query<{ source_transaction_id: string }>(
      `SELECT source_transaction_id FROM consumer_wallet_events
       WHERE event_type='UPI_LITE_RETURN' AND source_transaction_id IS NOT NULL
       UNION
       SELECT existing_bank_transaction_id AS source_transaction_id
       FROM consumer_wallet_return_links WHERE existing_bank_transaction_id IS NOT NULL`,
    );
    this.walletReturnTransactionIds = new Set(
      returnTransactions.map((row) => row.source_transaction_id),
    );
    const rows = await this.database.readTransactionPayloads();
    if (!rows.length) {
      const [initialization] = await this.database.query<{ encrypted_value: string }>(
        'SELECT encrypted_value FROM app_preferences WHERE key=?',
        ['initial_data_state'],
      );
      // Preserve the old installed-cache fallback only for recognized legacy installations.
      // Never resurrect cache records after a restore/clear, or invent their missing sources.
      const sources = new Set([
        ...this.cards().map((card) => card.id),
        ...this.paymentSources().map((source) => source.id),
      ]);
      const cached = initialization?.encrypted_value === 'EXISTING' ? readCachedTransactions() : [];
      this.transactions.set((cached ?? []).filter((item) => sources.has(item.cardId)));
      return;
    }
    const transactions = rows.flatMap((row) => {
      try {
        return [JSON.parse(row.payload) as CardTransaction];
      } catch {
        return [];
      }
    });
    this.transactions.set(transactions);
    this.cacheTransactions(transactions);
  }

  private async loadRecurringRules(): Promise<void> {
    const rows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM recurring_rules ORDER BY rowid',
    );
    this.recurringRules.set(
      rows.flatMap((row) => {
        try {
          return [JSON.parse(row.payload) as RecurringRule];
        } catch {
          return [];
        }
      }),
    );
  }

  private async loadLoans(): Promise<void> {
    const rows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM loan_commitments ORDER BY rowid DESC',
    );
    this.loans.set(
      rows.flatMap((row) => {
        try {
          return [JSON.parse(row.payload) as LoanCommitment];
        } catch {
          return [];
        }
      }),
    );
  }

  private async loadEmiPlans(): Promise<void> {
    const planRows = await this.database.query<{ payload: string }>(
      'SELECT payload FROM emi_plans ORDER BY rowid DESC',
    );
    this.emiPlans.set(
      planRows.flatMap((row) => {
        try {
          return [JSON.parse(row.payload) as EmiPlan];
        } catch {
          return [];
        }
      }),
    );
    const installmentRows = await this.database.query<
      { id: string; emiPlanId: string; payload: string } & Record<string, unknown>
    >('SELECT id, emi_plan_id AS emiPlanId, payload FROM emi_installments ORDER BY statement_date');
    this.emiInstallments.set(
      installmentRows.flatMap((row) => {
        try {
          return [
            { ...JSON.parse(row.payload), id: row.id, emiPlanId: row.emiPlanId } as EmiInstallment,
          ];
        } catch {
          return [];
        }
      }),
    );
    for (const plan of this.emiPlans()) {
      const transaction = this.transactions().find((item) => item.id === plan.transactionId);
      if (!transaction || transaction.emiInstallmentNumber) continue;
      const installments = this.emiInstallments().filter((item) => item.emiPlanId === plan.id);
      if (!installments.length) continue;
      await this.saveEmiPlan(
        {
          ...plan,
          remainingPurchaseMinor: 0,
          originalTransactionDate: plan.originalTransactionDate ?? transaction.transactionDate,
          originalMerchant: plan.originalMerchant ?? transaction.merchant,
        },
        installments,
      );
    }
  }

  private cacheTransactions(transactions: readonly CardTransaction[]): void {
    writeCachedTransactions(transactions);
  }

  async saveApprovedWalletLoad(
    tx: DatabaseSession,
    transaction: CardTransaction,
    input: WalletLoadingDetails,
  ): Promise<void> {
    if (transaction.type !== 'PURCHASE' || transaction.paymentMethod !== 'WALLET_LOADING')
      throw new Error('An approved wallet load must be a wallet-loading purchase debit.');
    const [groupMember] = await tx.query<{ group_id: string }>(
      'SELECT group_id FROM transaction_split_members WHERE transaction_id=?',
      [transaction.id],
    );
    if (groupMember)
      throw new Error(
        'Unlink this purchase from its payment group before classifying it as Wallet Loading.',
      );
    const [existing] = await tx.query<{ id: string; payload: string }>(
      "SELECT id,payload FROM consumer_wallet_events WHERE event_type='FUNDED_LOAD' AND source_transaction_id=?",
      [transaction.id],
    );
    if (existing) {
      const load = JSON.parse(existing.payload) as ConsumerWalletEvent;
      if (
        load.walletId !== input.walletId ||
        (load.loadedAmountMinor ?? load.amountMinor) !== input.loadedAmountMinor ||
        load.debitAmountMinor !== transaction.amountMinor ||
        load.fundingSourceId !== transaction.cardId ||
        load.eventDate !== transaction.transactionDate ||
        (load.eventTime ?? '') !== (transaction.transactionTime ?? '')
      )
        throw new Error(
          'This source debit already funds a different wallet load. Review its original Wallet Loading details.',
        );
      return;
    }
    await this.saveWalletLoadEvent(tx, transaction, input, null, false);
  }

  async saveSmsFastagFunding(
    tx: DatabaseSession,
    transaction: CardTransaction,
    input: WalletLoadingDetails,
  ): Promise<{ transaction: CardTransaction; sources: PaymentSource[] }> {
    if (transaction.type !== 'PURCHASE' || transaction.paymentMethod !== 'WALLET_LOADING')
      throw new Error('FASTag funding requires an explicitly approved purchase debit.');
    const [recorded] = await tx.query<{ payload: string }>(
      "SELECT payload FROM consumer_wallet_events WHERE event_type='FUNDED_LOAD' AND source_transaction_id=?",
      [transaction.id],
    );
    if (recorded) {
      await this.saveApprovedWalletLoad(tx, transaction, input);
      return { transaction, sources: await this.readStoredSources(tx) };
    }
    const result = await this.writeTransaction(tx, transaction, true);
    await this.saveApprovedWalletLoad(tx, result.persisted, input);
    return { transaction: result.persisted, sources: result.wallets };
  }

  async canResumeWalletLoad(
    tx: DatabaseSession,
    walletId: string,
    sourceId: string,
    eventDate?: string,
    eventTime?: string,
  ): Promise<boolean> {
    try {
      await this.eligibleStoredWalletLoad(tx, walletId, sourceId, eventDate, eventTime);
      return true;
    } catch (error: unknown) {
      if (error instanceof WalletLoadEligibilityError) return false;
      throw error;
    }
  }

  private async eligibleStoredWalletLoad(
    tx: DatabaseSession,
    walletId: string,
    sourceId: string,
    eventDate?: string,
    eventTime?: string,
  ): Promise<WalletLoadingFundingKind> {
    const [feature] = await tx.query<{ encrypted_value: string }>(
      'SELECT encrypted_value FROM app_preferences WHERE key=?',
      ['consumer_wallets_feature_state'],
    );
    if (feature?.encrypted_value !== 'ENABLED')
      throw new WalletLoadEligibilityError(
        'Wallets is off. Enable Wallets before loading a consumer wallet.',
      );
    const [walletRow] = await tx.query<{
      archived: number;
      wallet_kind: ConsumerWallet['kind'];
      payload: string;
    }>('SELECT archived,wallet_kind,payload FROM consumer_wallets WHERE id=?', [walletId]);
    if (!walletRow || walletRow.archived !== 0)
      throw new WalletLoadEligibilityError('Choose an active registered consumer wallet.');
    const stored = JSON.parse(walletRow.payload) as ConsumerWallet;
    const wallet = { ...stored, kind: walletRow.wallet_kind ?? stored.kind ?? 'STANDARD' };
    const sources = await this.readStoredSources(tx);
    if (wallet.fastagSourceId) {
      const fastag = sources.find((item) => item.id === wallet.fastagSourceId);
      if (!fastag || fastag.kind !== 'FASTAG' || fastag.archived)
        throw new WalletLoadEligibilityError('Choose an active registered FASTag wallet.');
      if (wallet.fastagBalanceCutoverAt && eventDate) {
        const eventInstant = Date.parse(eventDate + 'T' + (eventTime ?? '00:00:00') + '+05:30');
        if (
          Number.isFinite(eventInstant) &&
          eventInstant < Date.parse(wallet.fastagBalanceCutoverAt)
        )
          throw new WalletLoadEligibilityError(
            'This FASTag load predates the verified balance baseline. Verify the current balance before applying an out-of-order load.',
          );
      }
    }
    const [cardRow] = await tx.query<{ payload: string }>(
      'SELECT payload FROM credit_cards WHERE id=?',
      [sourceId],
    );
    const card = cardRow ? (JSON.parse(cardRow.payload) as CreditCard) : undefined;
    const source = sources.find((item) => item.id === sourceId && !item.archived);
    if (card && (card.archived || card.deletedAt || card.currencyCode !== 'INR'))
      throw new WalletLoadEligibilityError(
        'Choose an active INR credit card to fund this wallet load.',
      );
    const fundingKind: WalletLoadingFundingKind = card
      ? 'CARD'
      : source?.kind === 'DEBIT'
        ? 'BANK_UPI'
        : source?.kind === 'MEAL'
          ? 'MEAL'
          : 'UNSUPPORTED';
    if (fundingKind === 'UNSUPPORTED')
      throw new WalletLoadEligibilityError(
        'Wallet Loading requires an active card, Bank/UPI or meal source.',
      );
    if (!eligibleWalletLoadingDestinations([wallet], fundingKind).length)
      throw new WalletLoadEligibilityError(
        fundingKind === 'MEAL'
          ? 'Choose a consumer wallet that allows meal coupon funding.'
          : 'UPI Lite can only be loaded from an active Bank/UPI account.',
      );
    return fundingKind;
  }

  private async saveWalletLoadEvent(
    tx: DatabaseSession,
    transaction: CardTransaction,
    input: WalletLoadingDetails,
    previous: ConsumerWalletEvent | null,
    classifyDifference = !previous || previous.feeMinor != null,
  ): Promise<void> {
    if (!Number.isSafeInteger(input.loadedAmountMinor) || input.loadedAmountMinor <= 0)
      throw new Error('Enter a positive wallet loaded amount.');
    const fundedAmountMinor = classifyDifference
      ? Math.min(input.loadedAmountMinor, transaction.amountMinor)
      : input.loadedAmountMinor;
    const promotionalMinor = classifyDifference
      ? Math.max(0, input.loadedAmountMinor - transaction.amountMinor)
      : 0;
    const promotionalEventId = `wallet-load-promo:${transaction.id}`;
    const fundingKind = await this.eligibleStoredWalletLoad(
      tx,
      input.walletId,
      transaction.cardId,
      transaction.transactionDate,
      transaction.transactionTime,
    );
    if (fundingKind === 'MEAL' && input.loadedAmountMinor !== transaction.amountMinor)
      throw new Error('Meal coupon wallet funding must equal the purchase amount.');
    if (transaction.currencyCode !== 'INR')
      throw new Error('Consumer wallet loads must be denominated in INR.');

    const [previousPromoRow] = await tx.query<{ id: string; payload: string }>(
      'SELECT id,payload FROM consumer_wallet_events WHERE id=?',
      [promotionalEventId],
    );
    const previousPromo = previousPromoRow
      ? (JSON.parse(previousPromoRow.payload) as ConsumerWalletEvent)
      : null;

    if (previous) {
      const [usedRow] = await tx.query<{ allocated: number }>(
        'SELECT COALESCE(SUM(allocated_minor),0) AS allocated FROM consumer_wallet_event_allocations WHERE credit_event_id=?',
        [previous.id],
      );
      const consumed = Number(usedRow?.allocated ?? 0);
      const [usedPromoRow] = previousPromo
        ? await tx.query<{ allocated: number }>(
            'SELECT COALESCE(SUM(allocated_minor),0) AS allocated FROM consumer_wallet_event_allocations WHERE credit_event_id=?',
            [previousPromo.id],
          )
        : [];
      const consumedPromo = Number(usedPromoRow?.allocated ?? 0);
      if (
        (consumed > 0 || consumedPromo > 0) &&
        (previous.walletId !== input.walletId ||
          (previous.loadedAmountMinor ?? previous.amountMinor) !== input.loadedAmountMinor ||
          previous.eventDate !== transaction.transactionDate ||
          previous.debitAmountMinor !== transaction.amountMinor ||
          previous.fundingSourceId !== transaction.cardId ||
          previous.fundingCategoryId !== transaction.categoryId)
      )
        throw new Error(
          'This wallet load has already been spent or returned; reverse linked wallet activity first.',
        );
    }

    const [balanceRow] = await tx.query<{ balance: number | null }>(
      'SELECT COALESCE(SUM(balance_delta_minor),0) AS balance FROM consumer_wallet_events WHERE wallet_id=?',
      [input.walletId],
    );
    const previousDelta = previous?.walletId === input.walletId ? previous.balanceDeltaMinor : 0;
    const previousPromoDelta =
      previousPromo?.walletId === input.walletId ? previousPromo.balanceDeltaMinor : 0;
    const nextBalance =
      Number(balanceRow?.balance ?? 0) -
      previousDelta -
      previousPromoDelta +
      fundedAmountMinor +
      promotionalMinor;
    if (!Number.isSafeInteger(nextBalance) || nextBalance < 0)
      throw new Error('Wallet balance would exceed the supported amount.');
    if (previous && previous.walletId !== input.walletId) {
      const [oldBalanceRow] = await tx.query<{ balance: number | null }>(
        'SELECT COALESCE(SUM(balance_delta_minor),0) AS balance FROM consumer_wallet_events WHERE wallet_id=?',
        [previous.walletId],
      );
      const oldBalance =
        Number(oldBalanceRow?.balance ?? 0) -
        previous.balanceDeltaMinor -
        (previousPromo?.walletId === previous.walletId ? previousPromo.balanceDeltaMinor : 0);
      if (!Number.isSafeInteger(oldBalance) || oldBalance < 0)
        throw new Error('The previous wallet balance cannot safely remove this load.');
    }

    const now = new Date().toISOString();
    const event: ConsumerWalletEvent = {
      id: previous?.id ?? crypto.randomUUID(),
      walletId: input.walletId,
      eventType: 'FUNDED_LOAD',
      eventDate: transaction.transactionDate,
      eventTime: transaction.transactionTime,
      amountMinor: fundedAmountMinor,
      balanceDeltaMinor: fundedAmountMinor,
      debitAmountMinor: transaction.amountMinor,
      loadedAmountMinor: input.loadedAmountMinor,
      feeMinor: classifyDifference ? transaction.amountMinor - fundedAmountMinor : undefined,
      fundingSourceKind: fundingKind === 'CARD' ? 'CARD' : fundingKind === 'MEAL' ? 'MEAL' : 'BANK',
      fundingSourceId: transaction.cardId,
      sourceTransactionId: transaction.id,
      fundingCategoryId: transaction.categoryId,
      merchant: transaction.merchant,
      notes: transaction.notes,
      paymentMethod:
        transaction.paymentMethod === 'WALLET_LOADING' ? undefined : transaction.paymentMethod,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    };
    await tx.run(
      `INSERT INTO consumer_wallet_events(id,wallet_id,event_type,event_date,event_time,amount_minor,balance_delta_minor,debit_amount_minor,loaded_amount_minor,fee_minor,funding_source_kind,funding_source_kind_v2,funding_source_id,source_transaction_id,funding_category_id,merchant,notes,payload,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET wallet_id=excluded.wallet_id,event_type=excluded.event_type,event_date=excluded.event_date,event_time=excluded.event_time,amount_minor=excluded.amount_minor,balance_delta_minor=excluded.balance_delta_minor,debit_amount_minor=excluded.debit_amount_minor,loaded_amount_minor=excluded.loaded_amount_minor,fee_minor=excluded.fee_minor,funding_source_kind=excluded.funding_source_kind,funding_source_kind_v2=excluded.funding_source_kind_v2,funding_source_id=excluded.funding_source_id,source_transaction_id=excluded.source_transaction_id,funding_category_id=excluded.funding_category_id,merchant=excluded.merchant,notes=excluded.notes,payload=excluded.payload,updated_at=excluded.updated_at`,
      [
        event.id,
        event.walletId,
        event.eventType,
        event.eventDate,
        event.eventTime ?? null,
        event.amountMinor,
        event.balanceDeltaMinor,
        event.debitAmountMinor ?? null,
        event.loadedAmountMinor ?? null,
        event.feeMinor ?? null,
        event.fundingSourceKind === 'MEAL' ? null : (event.fundingSourceKind ?? null),
        event.fundingSourceKind ?? null,
        event.fundingSourceId ?? null,
        event.sourceTransactionId ?? null,
        event.fundingCategoryId ?? null,
        event.merchant ?? null,
        event.notes ?? null,
        JSON.stringify(event),
        event.createdAt,
        event.updatedAt,
      ],
    );
    if (promotionalMinor > 0) {
      const promotional: ConsumerWalletEvent = {
        id: promotionalEventId,
        walletId: input.walletId,
        eventType: 'PROMOTIONAL_CREDIT',
        eventDate: transaction.transactionDate,
        eventTime: transaction.transactionTime,
        amountMinor: promotionalMinor,
        balanceDeltaMinor: promotionalMinor,
        sourceTransactionId: transaction.id,
        memo: 'Promotional FASTag or wallet bonus',
        createdAt: previousPromo?.createdAt ?? now,
        updatedAt: now,
      };
      await tx.run(
        `INSERT INTO consumer_wallet_events(id,wallet_id,event_type,event_date,event_time,amount_minor,balance_delta_minor,source_transaction_id,payload,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET wallet_id=excluded.wallet_id,event_date=excluded.event_date,event_time=excluded.event_time,amount_minor=excluded.amount_minor,balance_delta_minor=excluded.balance_delta_minor,source_transaction_id=excluded.source_transaction_id,payload=excluded.payload,updated_at=excluded.updated_at`,
        [
          promotional.id,
          promotional.walletId,
          promotional.eventType,
          promotional.eventDate,
          promotional.eventTime ?? null,
          promotional.amountMinor,
          promotional.balanceDeltaMinor,
          promotional.sourceTransactionId ?? null,
          JSON.stringify(promotional),
          promotional.createdAt,
          promotional.updatedAt,
        ],
      );
    } else if (previousPromo) {
      if (previousPromo.walletId !== input.walletId)
        throw new Error('Reverse the prior promotional credit before moving this wallet load.');
      const [usedPromoRow] = await tx.query<{ allocated: number }>(
        'SELECT COALESCE(SUM(allocated_minor),0) AS allocated FROM consumer_wallet_event_allocations WHERE credit_event_id=?',
        [previousPromo.id],
      );
      if (Number(usedPromoRow?.allocated ?? 0) > 0)
        throw new Error('This promotional wallet credit has already been spent.');
      await tx.run('DELETE FROM consumer_wallet_events WHERE id=?', [previousPromo.id]);
    }
    await assertChronologicalConsumerWalletLedger(tx, input.walletId);
    if (previous && previous.walletId !== input.walletId)
      await assertChronologicalConsumerWalletLedger(tx, previous.walletId);
  }

  private async persistTransaction(transaction: CardTransaction): Promise<void> {
    if (!this.database.ready()) return;
    const result = await this.database.atomic((tx) => this.writeTransaction(tx, transaction));
    this.publishStoredBalances(result.wallets);
    if (result.fundingChanged) await this.loadTransfers();
  }

  private async writeTransaction(
    tx: DatabaseSession,
    transaction: CardTransaction,
    allowWalletLoadEdit = false,
  ) {
    await this.assertTransactionNotWalletReturnLinked(tx, transaction.id);
    const [stored] = await tx.query<{ payload: string }>(
      'SELECT payload FROM card_transactions WHERE id = ?',
      [transaction.id],
    );
    const previous = stored ? (JSON.parse(stored.payload) as CardTransaction) : null;
    const [walletLoad] = await tx.query<{ id: string }>(
      "SELECT id FROM consumer_wallet_events WHERE event_type='FUNDED_LOAD' AND source_transaction_id=?",
      [transaction.id],
    );
    if (walletLoad && !allowWalletLoadEdit)
      throw new Error(
        'Edit this funding debit through Wallet Loading so its linked wallet credit can be validated atomically.',
      );
    const wallets = await this.readStoredSources(tx);
    const settings = await this.readTrackingSettings(tx);
    const now = new Date().toISOString();
    const metadataOnly =
      previous &&
      previous.cardId === transaction.cardId &&
      previous.amountMinor === transaction.amountMinor &&
      previous.transactionDate === transaction.transactionDate &&
      previous.transactionTime === transaction.transactionTime &&
      transactionEffect(previous) === transactionEffect(transaction) &&
      previous.sourceBalanceApplied === transaction.sourceBalanceApplied &&
      previous.balanceTiming === transaction.balanceTiming &&
      previous.balanceTimingAt === transaction.balanceTimingAt;
    let persisted: CardTransaction;
    if (metadataOnly)
      persisted = {
        ...transaction,
        balanceEffect: previous.balanceEffect,
        sourceBalanceApplied: previous.sourceBalanceApplied,
        balanceTiming: previous.balanceTiming,
        balanceTimingAt: previous.balanceTimingAt,
      };
    else {
      applyWalletTransaction(wallets, previous, -1);
      applyWalletTransaction(wallets, transaction, 1);
      reverseBalanceEffect(wallets, previous?.balanceEffect, settings);
      persisted = applyBankCashTransaction(wallets, previous, transaction, settings, now);
    }
    await this.upsertTransactionRow(tx, persisted);
    await tx.run('DELETE FROM transaction_links WHERE transaction_id = ?', [transaction.id]);
    if (
      transaction.relatedTransactionId &&
      (transaction.type === 'REFUND' || transaction.type === 'ADJUSTMENT')
    ) {
      await tx.run(
        `INSERT INTO transaction_links
         (transaction_id, related_transaction_id, relationship_type, created_at)
         VALUES (?, ?, ?, ?)`,
        [transaction.id, transaction.relatedTransactionId, transaction.type, transaction.createdAt],
      );
    }
    const fundingChanged = await this.syncCardFunding(tx, wallets, settings, persisted, now);
    if (wallets.length) await this.writeStoredSources(tx, wallets);
    return { wallets, fundingChanged, persisted };
  }

  private async assertTransactionNotWalletReturnLinked(
    tx: DatabaseSession,
    transactionId: string,
  ): Promise<void> {
    const [linkedReturn] = await tx.query<{ id: string }>(
      `SELECT id FROM consumer_wallet_events
       WHERE event_type='UPI_LITE_RETURN' AND source_transaction_id=?
       UNION ALL
       SELECT return_event_id AS id FROM consumer_wallet_return_links
       WHERE existing_bank_transaction_id=?
       LIMIT 1`,
      [transactionId, transactionId],
    );
    if (linkedReturn)
      throw new Error(
        'This Bank credit is linked to a UPI Lite return and cannot be changed independently.',
      );
  }

  private async upsertTransactionRow(
    tx: DatabaseSession,
    transaction: CardTransaction,
  ): Promise<void> {
    const creditCardId = this.cards().some((card) => card.id === transaction.cardId)
      ? transaction.cardId
      : null;
    await tx.run(
      `INSERT INTO card_transactions
       (id, card_id, category_id, type, amount_minor, currency_code, transaction_date, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         card_id = excluded.card_id,
         category_id = excluded.category_id,
         type = excluded.type,
         amount_minor = excluded.amount_minor,
         currency_code = excluded.currency_code,
         transaction_date = excluded.transaction_date,
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
      [
        transaction.id,
        creditCardId,
        transaction.categoryId,
        transaction.type,
        transaction.amountMinor,
        transaction.currencyCode,
        transaction.transactionDate,
        JSON.stringify(transaction),
        transaction.createdAt,
        transaction.updatedAt,
      ],
    );
  }

  /** Keeps a card payment's bank funding equal to the payment, or removes it if no longer a payment. */
  private async syncCardFunding(
    tx: DatabaseSession,
    sources: PaymentSource[],
    settings: BankCashTrackingSettings,
    payment: CardTransaction,
    now: string,
  ): Promise<boolean> {
    const [row] = await tx.query<{ payload: string }>(
      'SELECT payload FROM source_transfers WHERE payment_transaction_id = ?',
      [payment.id],
    );
    if (!row) return false;
    const funding = JSON.parse(row.payload) as SourceTransfer;
    reverseTransferEffects(sources, funding, settings);
    if (payment.type !== 'PAYMENT' || !this.cards().some((card) => card.id === payment.cardId)) {
      await tx.run('DELETE FROM source_transfers WHERE id = ?', [funding.id]);
      return true;
    }
    const next = applyTransferEffects(
      sources,
      funding,
      {
        ...funding,
        cardId: payment.cardId,
        amountMinor: payment.amountMinor,
        transferDate: payment.transactionDate,
        transferTime: payment.transactionTime,
        updatedAt: now,
      },
      settings,
      now,
      false,
    );
    await this.writeTransferRow(tx, next);
    return true;
  }

  private async readStoredSources(tx: DatabaseSession): Promise<PaymentSource[]> {
    const [row] = await tx.query<{ encrypted_value: string }>(
      `SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'`,
    );
    return row ? (JSON.parse(row.encrypted_value) as PaymentSource[]) : [];
  }

  private async writeStoredSources(
    tx: DatabaseSession,
    sources: readonly PaymentSource[],
  ): Promise<void> {
    await tx.run(
      `INSERT INTO app_preferences(key,encrypted_value) VALUES ('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
      [JSON.stringify(sources)],
    );
  }

  private async readTrackingSettings(tx: DatabaseSession): Promise<BankCashTrackingSettings> {
    const [row] = await tx.query<{ encrypted_value: string }>(
      'SELECT encrypted_value FROM app_preferences WHERE key=?',
      [BANK_CASH_TRACKING_KEY],
    );
    return parseBankCashTracking(row?.encrypted_value);
  }

  private async writeTrackingSettings(
    tx: DatabaseSession,
    settings: BankCashTrackingSettings,
  ): Promise<void> {
    await tx.run(
      `INSERT INTO app_preferences(key,encrypted_value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
      [BANK_CASH_TRACKING_KEY, JSON.stringify(settings)],
    );
  }

  private async writeTransferRow(tx: DatabaseSession, transfer: SourceTransfer): Promise<void> {
    await tx.run(
      `INSERT INTO source_transfers
       (id, kind, from_source_id, to_source_id, payment_transaction_id, amount_minor, transfer_date, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         kind = excluded.kind,
         from_source_id = excluded.from_source_id,
         to_source_id = excluded.to_source_id,
         amount_minor = excluded.amount_minor,
         transfer_date = excluded.transfer_date,
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
      [
        transfer.id,
        transfer.kind,
        transfer.fromSourceId,
        transfer.toSourceId ?? null,
        transfer.paymentTransactionId ?? null,
        transfer.amountMinor,
        transfer.transferDate,
        JSON.stringify(transfer),
        transfer.createdAt,
        transfer.updatedAt,
      ],
    );
  }

  private async insertBalanceAdjustment(
    tx: DatabaseSession,
    adjustment: SourceBalanceAdjustment,
  ): Promise<void> {
    await tx.run(
      `INSERT INTO source_balance_adjustments
       (id, source_id, reason, previous_minor, new_minor, correction_minor, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        adjustment.id,
        adjustment.sourceId,
        adjustment.reason,
        adjustment.previousMinor ?? null,
        adjustment.newMinor,
        adjustment.correctionMinor,
        JSON.stringify(adjustment),
        adjustment.createdAt,
      ],
    );
  }

  private publishStoredBalances(sources: readonly PaymentSource[]): void {
    this.paymentSources.update((items) =>
      items.map((item) => {
        const stored = sources.find((source) => source.id === item.id);
        return stored ? { ...item, balanceMinor: stored.balanceMinor } : item;
      }),
    );
  }

  private async removePersistedTransaction(id: string): Promise<void> {
    const result = await this.database.atomic((tx) => this.removeTransactionInSession(tx, id));
    this.publishStoredBalances(result.wallets);
    if (result.funding) await this.loadTransfers();
  }

  private async removeTransactionInSession(tx: DatabaseSession, id: string) {
    await this.assertTransactionNotWalletReturnLinked(tx, id);
    const [row] = await tx.query<{ payload: string }>(
      'SELECT payload FROM card_transactions WHERE id=?',
      [id],
    );
    const wallets = await this.readStoredSources(tx);
    const settings = await this.readTrackingSettings(tx);
    const previous = row ? (JSON.parse(row.payload) as CardTransaction) : null;
    const [walletLoad] = await tx.query<{ id: string; wallet_id: string }>(
      "SELECT id,wallet_id FROM consumer_wallet_events WHERE event_type='FUNDED_LOAD' AND source_transaction_id=?",
      [id],
    );
    const [walletPromo] = await tx.query<{ id: string; wallet_id: string }>(
      "SELECT id,wallet_id FROM consumer_wallet_events WHERE id=? AND event_type='PROMOTIONAL_CREDIT'",
      [`wallet-load-promo:${id}`],
    );
    if (walletLoad || walletPromo) {
      for (const credit of [walletLoad, walletPromo].filter(
        (item): item is { id: string; wallet_id: string } => !!item,
      )) {
        const [used] = await tx.query<{ allocated: number }>(
          'SELECT COALESCE(SUM(allocated_minor),0) AS allocated FROM consumer_wallet_event_allocations WHERE credit_event_id=?',
          [credit.id],
        );
        if (Number(used?.allocated ?? 0) > 0)
          throw new Error(
            'This wallet load has already been spent or returned; reverse linked wallet activity first.',
          );
      }
      if (walletLoad)
        await tx.run('DELETE FROM consumer_wallet_events WHERE id=?', [walletLoad.id]);
      if (walletPromo)
        await tx.run('DELETE FROM consumer_wallet_events WHERE id=?', [walletPromo.id]);
      for (const walletId of new Set(
        [walletLoad?.wallet_id, walletPromo?.wallet_id].filter(Boolean),
      ))
        await assertChronologicalConsumerWalletLedger(tx, walletId!);
    }
    applyWalletTransaction(wallets, previous, -1);
    reverseBalanceEffect(wallets, previous?.balanceEffect, settings);
    const [funding] = await tx.query<{ payload: string }>(
      'SELECT payload FROM source_transfers WHERE payment_transaction_id=?',
      [id],
    );
    if (funding) {
      reverseTransferEffects(wallets, JSON.parse(funding.payload) as SourceTransfer, settings);
      await tx.run('DELETE FROM source_transfers WHERE payment_transaction_id=?', [id]);
    }
    await detachPaymentGroup(tx, id);
    await tx.run('DELETE FROM card_transactions WHERE id=?', [id]);
    if (wallets.length) await this.writeStoredSources(tx, wallets);
    return { wallets, funding: !!funding };
  }

  private async persistRecurringRule(rule: RecurringRule): Promise<void> {
    if (!this.database.ready()) return;
    const creditCardId = this.cards().some((card) => card.id === rule.cardId) ? rule.cardId : null;
    if (!creditCardId) return;
    await this.database.atomic((tx) => this.writeRecurringRule(tx, rule));
  }

  private async writeRecurringRule(tx: DatabaseSession, rule: RecurringRule): Promise<void> {
    await tx.run(
      `INSERT INTO recurring_rules (id, card_id, next_occurrence_date, status, payload)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         next_occurrence_date = excluded.next_occurrence_date,
         status = excluded.status,
         payload = excluded.payload`,
      [rule.id, rule.cardId, rule.nextOccurrenceDate ?? null, rule.status, JSON.stringify(rule)],
    );
  }

  private async persistLoan(
    loan: LoanCommitment,
    session: Pick<DatabaseSession, 'run'> = this.database,
  ): Promise<void> {
    await session.run(
      `INSERT INTO loan_commitments (id, status, payload, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         payload = excluded.payload,
         updated_at = excluded.updated_at`,
      [loan.id, loan.status, JSON.stringify(loan), new Date().toISOString()],
    );
  }

  private async persistEmiPlan(
    tx: DatabaseSession,
    plan: EmiPlan,
    installments: readonly EmiInstallment[],
  ): Promise<void> {
    await tx.run(
      `INSERT INTO emi_plans (id, transaction_id, card_id, status, payload)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status = excluded.status, payload = excluded.payload`,
      [plan.id, plan.transactionId, plan.cardId, plan.status, JSON.stringify(plan)],
    );
    await tx.run('DELETE FROM emi_installments WHERE emi_plan_id = ?', [plan.id]);
    for (const installment of installments) {
      await tx.run(
        `INSERT INTO emi_installments
         (id, emi_plan_id, installment_number, statement_date, due_date,
          principal_minor, interest_minor, paid, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          installment.id,
          plan.id,
          installment.installmentNumber,
          installment.statementDate,
          installment.dueDate,
          installment.principalMinor,
          installment.interestMinor,
          installment.paid ? 1 : 0,
          JSON.stringify(installment),
        ],
      );
    }
  }

  private async persistCategory(category: Category): Promise<void> {
    if (!this.database.ready()) return;
    await this.database.run(
      `INSERT INTO categories (id, name, icon, colour, applies_to, archived)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         icon = excluded.icon,
         colour = excluded.colour,
         applies_to = excluded.applies_to,
         archived = excluded.archived`,
      [
        category.id,
        category.name,
        category.icon,
        category.colour ?? null,
        category.appliesTo,
        category.archived ? 1 : 0,
      ],
    );
  }

  private async persistCard(card: CreditCard): Promise<void> {
    if (!this.database.ready()) return;
    await this.database.atomic((tx) => this.writeCard(tx, card));
  }

  private async writeCard(tx: DatabaseSession, card: CreditCard): Promise<void> {
    await tx.run(
      `INSERT INTO credit_cards
       (id, nickname, issuer_name, last_digits, encrypted_full_number, network, payload, archived, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         nickname = excluded.nickname,
         issuer_name = excluded.issuer_name,
         last_digits = excluded.last_digits,
         encrypted_full_number = excluded.encrypted_full_number,
         network = excluded.network,
         payload = excluded.payload,
         archived = excluded.archived,
         updated_at = excluded.updated_at`,
      [
        card.id,
        card.nickname,
        card.issuerName,
        card.lastDigits,
        card.encryptedFullNumber ?? null,
        card.network,
        JSON.stringify(card),
        card.archived ? 1 : 0,
        card.createdAt,
        card.updatedAt,
      ],
    );
    await tx.run('DELETE FROM card_benefits WHERE card_id = ?', [card.id]);
    for (const benefit of card.benefits ?? []) {
      await tx.run(
        `INSERT INTO card_benefits (id, card_id, name, note, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [benefit.id, card.id, benefit.name, benefit.note ?? null, card.updatedAt],
      );
    }
    await tx.run('DELETE FROM card_important_links WHERE card_id = ?', [card.id]);
    for (const link of card.importantLinks ?? []) {
      await tx.run(
        `INSERT INTO card_important_links (id, card_id, label, url, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [link.id, card.id, link.label, link.url, card.updatedAt],
      );
    }
    await tx.run('DELETE FROM card_relationship_members WHERE card_id = ?', [card.id]);
    if (card.relationshipGroupId) {
      await tx.run(
        `INSERT INTO card_relationship_groups (id, name, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at`,
        [card.relationshipGroupId, card.relationshipGroupId, card.updatedAt],
      );
      await tx.run('INSERT INTO card_relationship_members (group_id, card_id) VALUES (?, ?)', [
        card.relationshipGroupId,
        card.id,
      ]);
    }
    await tx.run(
      `INSERT INTO card_secrets (card_id, encrypted_number, encrypted_cvv, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(card_id) DO UPDATE SET
         encrypted_number = excluded.encrypted_number,
         encrypted_cvv = excluded.encrypted_cvv,
         updated_at = excluded.updated_at`,
      [card.id, card.encryptedFullNumber ?? null, card.encryptedCvv ?? null, card.updatedAt],
    );
  }

  private async findIncome(
    periodKey: string,
    session: Pick<DatabaseSession, 'query'> = this.database,
  ): Promise<MonthlyIncomeRecord | null> {
    const rows = await session.query<MonthlyIncomeRecord & Record<string, unknown>>(
      `SELECT period_key AS periodKey,
              cycle_start_date AS cycleStartDate,
              cycle_end_date AS cycleEndDate,
              amount_minor AS amountMinor,
              updated_at AS updatedAt
       FROM monthly_income WHERE period_key = ?`,
      [periodKey],
    );
    return rows[0] ?? null;
  }

  private async refreshIncomeHistory(): Promise<void> {
    const rows = await this.database.query<MonthlyIncomeRecord & Record<string, unknown>>(
      `SELECT period_key AS periodKey,
              cycle_start_date AS cycleStartDate,
              cycle_end_date AS cycleEndDate,
              amount_minor AS amountMinor,
              updated_at AS updatedAt
       FROM monthly_income ORDER BY cycle_start_date DESC`,
    );
    this.incomeHistory.set(rows);
  }

  private async upsertPreference(
    key: string,
    value: string,
    session: Pick<DatabaseSession, 'run'> = this.database,
  ): Promise<void> {
    if (!this.database.ready()) throw new Error('SQLite storage is unavailable.');
    await session.run(
      `INSERT INTO app_preferences (key, encrypted_value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET encrypted_value = excluded.encrypted_value`,
      [key, value],
    );
  }

  private incomePeriodFor(date: Date, startDay: number) {
    const start = new Date(date.getFullYear(), date.getMonth(), startDay);
    if (date.getDate() < startDay) start.setMonth(start.getMonth() - 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, startDay - 1);
    return {
      periodKey: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
      cycleStartDate: this.localDate(start),
      cycleEndDate: this.localDate(end),
    };
  }

  private localDate(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
}

function readCachedTransactions(): readonly CardTransaction[] | null {
  try {
    const value = globalThis.localStorage?.getItem(TRANSACTION_CACHE_KEY);
    if (!value) return null;
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item: unknown): item is CardTransaction =>
            typeof item === 'object' &&
            item !== null &&
            'id' in item &&
            typeof item.id === 'string' &&
            'cardId' in item &&
            typeof item.cardId === 'string' &&
            'amountMinor' in item &&
            Number.isSafeInteger(item.amountMinor) &&
            'transactionDate' in item &&
            typeof item.transactionDate === 'string' &&
            'categoryId' in item &&
            typeof item.categoryId === 'string',
        )
      : null;
  } catch {
    return null;
  }
}
function writeCachedTransactions(transactions: readonly CardTransaction[]): void {
  try {
    const rows: string[] = [];
    let size = 2;
    for (const transaction of transactions) {
      const row = JSON.stringify(transaction);
      // localStorage is only a legacy fallback. Keep its transient serialization
      // within a small bound even when SQLite holds many large receipts.
      size += row.length + 1;
      if (size > 2 * 1024 * 1024) {
        globalThis.localStorage?.removeItem(TRANSACTION_CACHE_KEY);
        return;
      }
      rows.push(row);
    }
    globalThis.localStorage?.setItem(TRANSACTION_CACHE_KEY, '[' + rows.join(',') + ']');
  } catch {
    // The SQLite database remains the source of truth when browser storage is unavailable.
  }
}
