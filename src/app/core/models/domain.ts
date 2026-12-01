export type Money = number;

export type CardNetwork =
  | 'VISA'
  | 'MASTERCARD'
  | 'RUPAY'
  | 'AMERICAN_EXPRESS'
  | 'DISCOVER'
  | 'DINERS_CLUB'
  | 'JCB'
  | 'UNIONPAY'
  | 'OTHER';

export type TransactionType =
  'PURCHASE' | 'CREDIT' | 'CASHBACK' | 'REFUND' | 'PAYMENT' | 'FEE' | 'INTEREST' | 'ADJUSTMENT';

export interface AnnualFeeDetails {
  amountMinor: Money;
  taxMinor?: Money;
  renewalMonth: number;
  renewalDay: number;
  frequencyMonths: number;
  waiverThresholdMinor?: Money;
  waiverPeriod?: 'ANNIVERSARY' | 'CALENDAR' | 'FINANCIAL' | 'CUSTOM';
  notes?: string;
}

export interface CardImportantLink {
  id: string;
  label: string;
  url: string;
}

export interface CardBenefit {
  id: string;
  name: string;
  note?: string;
}

export const ADD_ON_RELATIONSHIPS = [
  'Wife',
  'Parent',
  'Child',
  'Grandparent',
  'Grandchild',
  'Sibling',
  'Other',
] as const;

export type AddOnRelationship = (typeof ADD_ON_RELATIONSHIPS)[number];

export interface AddOnCardProfile {
  id: string;
  name: string;
  relationship?: AddOnRelationship;
  network?: CardNetwork;
  lastDigits?: string;
  archived: boolean;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreditCard {
  id: string;
  nickname: string;
  issuerName: string;
  /** Last 5 digits for American Express; last 4 digits for every other network. */
  lastDigits: string;
  encryptedFullNumber?: string;
  encryptedCvv?: string;
  cardholderName?: string;
  network: CardNetwork;
  /** Optional international acceptance network printed on the card, when different. */
  globalNetwork?: CardNetwork;
  /** True when the issuer provides this as a non-physical/e-credit card. */
  isVirtual?: boolean;
  customNetwork?: string;
  subtype?: string;
  benefits?: readonly CardBenefit[];
  importantLinks?: readonly CardImportantLink[];
  addOnCardsEnabled?: boolean;
  addOnProfiles?: readonly AddOnCardProfile[];
  relationshipGroupId?: string;
  theme: string;
  expiryMonth?: number;
  expiryYear?: number;
  statementDay: number;
  /** Undefined is treated as true for cards restored from older backups. */
  excludeStatementDayTransactions?: boolean;
  dueDateMode: 'FIXED_DAY' | 'DAYS_AFTER_STATEMENT';
  paymentDueDay?: number;
  daysAfterStatement?: number;
  adjustDueDateOnWeekend: boolean;
  creditLimitMinor?: Money;
  currencyCode: string;
  openingBalanceMinor: Money;
  remindToSettle: boolean;
  annualFeeEnabled: boolean;
  annualFee?: AnnualFeeDetails;
  emergencyPhones: readonly string[];
  supportEmails: readonly string[];
  notes?: string;
  archived: boolean;
  archivedAt?: string;
  deletedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CardTransaction {
  id: string;
  cardId: string;
  addOnCardId?: string;
  type: TransactionType;
  adjustmentDirection?: 'INCREASE' | 'DECREASE';
  adjustmentPurpose?: 'SPLIT_PAYMENT' | 'LEGACY_MANUAL' | 'BALANCE_RECONCILIATION';
  amountMinor: Money;
  currencyCode: string;
  originalAmountMinor?: Money;
  originalCurrencyCode?: string;
  foreignFeeMinor?: Money;
  transactionDate: string;
  transactionTime?: string;
  /** Optional verified network reference, used only as supporting reconciliation evidence. */
  reference?: string;
  merchant?: string;
  categoryId: string;
  notes?: string;
  relatedTransactionId?: string;
  taxIncluded?: boolean;
  taxMinor?: Money;
  splitGroupId?: string;
  splitOriginalAmountMinor?: Money;
  recurringRuleId?: string;
  generatedOccurrenceDate?: string;
  attachmentIds: readonly string[];
  emiPlanId?: string;
  emiInstallmentNumber?: number;
  emiTenureMonths?: number;
  emiOriginalAmountMinor?: Money;
  emiCancelled?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Historical SMS rows can be recorded without replaying a balance already in the cutover snapshot. */
  sourceBalanceApplied?: boolean;
  /** Originating bank identity for Bank/UPI entries; never a full account number. */
  bankName?: string;
  accountSuffix?: string;
  origin?: 'SMS' | 'MANUAL';
  /** Exact Bank/Cash balance change applied by this entry, so edits and deletes reverse it once. */
  balanceEffect?: AppliedBalanceEffect;
  /** User's answer for an untimed entry on the balance-confirmation day. */
  balanceTiming?: BalanceTiming;
  /** When `balanceTiming` was answered; an answer older than the current balance is stale. */
  balanceTimingAt?: string;
  paymentMethod?: TransactionPaymentMethod;
  paymentMethodDetail?: SmsPaymentMethodDetail;
  paymentMethodCustom?: string;
  smsAdditionalComment?: string;
}

/** A relationship only: its total is never posted to the financial ledger. */
export interface PaymentGroup {
  id: string;
  kind: 'DIVISION' | 'PAYMENTS';
  anchorId: string | null;
  title: string;
  currency: string;
  billTotalMinor: number | null;
  createdAt: string;
  updatedAt: string;
  memberIds: readonly string[];
  walletMembers: readonly ConsumerWalletSplitMember[];
}

export type BalanceTiming = 'AFTER_BASELINE' | 'INCLUDED_IN_BASELINE';

export type SmsPaymentMethod =
  'NONE' | 'UPI' | 'UPI_GLOBAL' | 'CARD' | 'CARD_TAP' | 'NEFT' | 'CHEQUE' | 'SWIFT_WIRE';

export type TransactionPaymentMethod = SmsPaymentMethod | 'WALLET_LOADING';

export interface WalletLoadingDetails {
  readonly walletId: string;
  readonly loadedAmountMinor: Money;
}

export type SmsPaymentMethodDetail =
  | 'BHIM_APP'
  | 'GPAY'
  | 'PHONEPE'
  | 'KIWI'
  | 'SLICE'
  | 'CRED'
  | 'AMAZON'
  | 'PAYTM'
  | 'PAYZAPP'
  | 'BHUTAN'
  | 'CAMBODIA'
  | 'FRANCE'
  | 'GREECE'
  | 'MALDIVES'
  | 'MAURITIUS'
  | 'NEPAL'
  | 'QATAR'
  | 'SINGAPORE'
  | 'SRI_LANKA'
  | 'UAE'
  | 'MAGNETIC_STRIPE'
  | 'EMV_CHIP'
  | 'KEYED_IN'
  | 'ONLINE'
  | 'ATM_WITHDRAWAL'
  | 'INTERNATIONAL'
  | 'INTERNATIONAL_ATM'
  | 'INTERNATIONAL_ONLINE'
  | 'TAP_CARD'
  | 'TAP_WATCH'
  | 'TAP_GPAY'
  | 'TAP_APPLE'
  | 'TAP_SAMSUNG'
  | 'TAP_PAYTM'
  | 'TAP_CRED'
  | 'TAP_IMOBILE'
  | 'TAP_PAYZAPP'
  | 'TAP_RING';

export interface AppliedBalanceEffect {
  sourceId: string;
  deltaMinor: Money;
  appliedAt: string;
}

export type SourceTransferKind =
  'TRANSFER' | 'CASH_WITHDRAWAL' | 'CASH_DEPOSIT' | 'CARD_SETTLEMENT' | 'LOAN_REPAYMENT';

/** One logical movement between owned sources, or bank funding for a card/loan repayment. */
export interface SourceTransfer {
  id: string;
  kind: SourceTransferKind;
  fromSourceId: string;
  toSourceId?: string;
  cardId?: string;
  paymentTransactionId?: string;
  amountMinor: Money;
  currencyCode: string;
  transferDate: string;
  transferTime?: string;
  description?: string;
  notes?: string;
  reference?: string;
  origin: 'SMS' | 'MANUAL';
  effects?: readonly AppliedBalanceEffect[];
  balanceTiming?: BalanceTiming;
  balanceTimingAt?: string;
  paymentMethod?: SmsPaymentMethod;
  paymentMethodDetail?: SmsPaymentMethodDetail;
  paymentMethodCustom?: string;
  smsAdditionalComment?: string;
  createdAt: string;
  updatedAt: string;
}

/** Audit record for an explicit balance setting; never income or spending. */
export interface SourceBalanceAdjustment {
  id: string;
  sourceId: string;
  reason: 'OPENING' | 'ADD' | 'CORRECTION' | 'REBASE' | 'MIGRATION' | 'SMS_RECONCILIATION';
  previousMinor?: Money;
  newMinor: Money;
  correctionMinor: Money;
  note?: string;
  createdAt: string;
}

export interface BankCashTrackingSettings {
  enabled: boolean;
  bankEnabled?: boolean;
  cashEnabled?: boolean;
  askCardSettlementFunding: boolean;
  activatedAt?: string;
  disabledAt?: string;
}

export type PaymentSourceKind = 'CASH' | 'DEBIT' | 'MEAL' | 'FASTAG';

export interface PaymentSource {
  id: string;
  nickname: string;
  kind: PaymentSourceKind;
  institution?: string;
  lastDigits?: string;
  /** Masked display identifier only; complete account numbers are never persisted here. */
  accountMask?: string;
  /** One-way fingerprint used only to distinguish same-bank accounts with matching suffixes. */
  accountFingerprint?: string;
  ifscCode?: string;
  isPrimaryBank?: boolean;
  noLimit: boolean;
  balanceMinor?: Money;
  loadAmountMinor?: Money;
  loadDay?: number;
  autoLoad: boolean;
  lastLoadedPeriod?: string;
  vehicleNumber?: string;
  fastagId?: string;
  fastagPasses?: readonly FastagPass[];
  balanceCutoverAt?: string;
  balanceSnapshotMinor?: Money;
  balanceCutoverReason?: 'MANUAL' | 'SMS_RECONCILIATION';
  /** First verified SMS repair. Never overwritten; it is the one-time idempotency marker. */
  balanceReconciliation?: WalletBalanceReconciliation;
  /** Most recent verified SMS reconciliation; identifies the current balance anchor. */
  latestBalanceReconciliation?: WalletBalanceReconciliation;
  archived: boolean;
}

export interface FastagPass {
  readonly id: string;
  readonly name: string;
  readonly amountMinor: Money;
  readonly startDate: string;
  readonly endDate: string;
  readonly durationDays?: number;
  readonly totalCrossings: number;
  readonly usedCrossings: number;
  readonly notes?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ConsumerWalletKind = 'STANDARD' | 'UPI_LITE';

export interface ConsumerWallet {
  readonly id: string;
  readonly providerId: string;
  readonly kind: ConsumerWalletKind;
  readonly customName?: string;
  readonly nickname?: string;
  readonly allowMealCouponFunding?: boolean;
  readonly fastagSourceId?: string;
  readonly vehicleNumber?: string;
  readonly fastagId?: string;
  readonly fastagBalanceCutoverAt?: string;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ConsumerWalletEventType =
  | 'FUNDED_LOAD'
  | 'PURCHASE'
  | 'MANUAL_CREDIT'
  | 'PROMOTIONAL_CREDIT'
  | 'BALANCE_CORRECTION'
  | 'UPI_LITE_RETURN'
  | 'REFUND'
  | 'REVERSAL'
  | 'UNKNOWN_BALANCE';

export interface ConsumerWalletEvent {
  readonly id: string;
  readonly walletId: string;
  readonly eventType: ConsumerWalletEventType;
  readonly eventDate: string;
  readonly eventTime?: string;
  readonly amountMinor: Money;
  readonly balanceDeltaMinor: Money;
  /** Full card/bank debit for a funded load; wallet credit remains amountMinor. */
  readonly debitAmountMinor?: Money;
  readonly loadedAmountMinor?: Money;
  readonly feeMinor?: Money;
  readonly fundingSourceKind?: 'CARD' | 'BANK' | 'MEAL';
  readonly fundingSourceId?: string;
  /** Soft link: retention may remove the transaction while this audit record remains. */
  readonly sourceTransactionId?: string;
  readonly returnSourceId?: string;
  readonly reversalOfEventId?: string;
  readonly fundingCategoryId?: string;
  readonly categoryId?: string;
  readonly merchant?: string;
  readonly memo?: string;
  readonly notes?: string;
  readonly attachmentIds?: readonly string[];
  readonly reference?: string;
  readonly refundReason?: string;
  readonly paymentMethod?: SmsPaymentMethod;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ConsumerWalletActivityClassification =
  | 'SPENDING_ALREADY_COUNTED'
  | 'BALANCE_CREDIT_ONLY'
  | 'BALANCE_ADJUSTMENT'
  | 'RETURN_TO_BANK'
  | 'CANCELLATION';

export type FinancialActivity =
  | {
      readonly kind: 'CARD_TRANSACTION';
      readonly key: string;
      readonly date: string;
      readonly transaction: CardTransaction;
      readonly classification: 'CARD_OR_BANK_LEDGER';
    }
  | {
      readonly kind: 'CONSUMER_WALLET_EVENT';
      readonly key: string;
      readonly date: string;
      readonly event: ConsumerWalletEvent;
      readonly classification: ConsumerWalletActivityClassification;
      readonly consolidatedExpenseContributionMinor: 0;
    };

/** FIFO provenance consumed by a wallet debit; not a card payment-group relationship. */
export interface ConsumerWalletEventAllocation {
  readonly id: string;
  readonly debitEventId: string;
  readonly creditEventId: string;
  readonly allocatedMinor: Money;
  readonly expenseReversalMinor: Money;
  readonly createdAt: string;
}

export interface ConsumerWalletReturnLink {
  readonly returnEventId: string;
  readonly walletId: string;
  readonly bankSourceId: string;
  readonly existingBankTransactionId?: string;
  readonly balanceEffect?: AppliedBalanceEffect;
  readonly reference?: string;
  readonly note?: string;
  readonly createdAt: string;
}

export interface ConsumerWalletCreditProvenance {
  readonly creditEventId: string;
  readonly sourceCreditEventId: string;
  readonly allocatedMinor: Money;
  readonly createdAt: string;
}

export interface ConsumerWalletCreditProvenanceSegment {
  readonly id: string;
  readonly creditEventId: string;
  readonly segmentOrder: number;
  readonly rootCreditEventId: string;
  readonly sourcePurchaseEventId: string;
  readonly amountMinor: Money;
  readonly createdAt: string;
}

export interface ConsumerWalletExpenseReversal {
  readonly returnEventId: string;
  readonly creditEventId: string;
  readonly fundedLoadEventId: string;
  readonly reversedMinor: Money;
  readonly createdAt: string;
}

export interface ConsumerWalletSplitMember {
  readonly groupId: string;
  readonly walletEventId: string;
  readonly memberKind: 'WALLET_PURCHASE' | 'WALLET_REFUND';
  readonly memberOrder: number;
  readonly createdAt: string;
}

export interface WalletBalanceReconciliation {
  candidateId: string;
  transactionId: string;
  eventAt: string;
  eventAmountMinor: Money;
  eventType: 'TOPUP' | 'PURCHASE';
  savedBalanceMinor: Money;
  predictedBalanceMinor: Money;
  reportedBalanceMinor: Money;
  correctionMinor: Money;
  recordedAt: string;
}

export interface MonthlyIncomeRecord {
  periodKey: string;
  cycleStartDate: string;
  cycleEndDate: string;
  amountMinor: Money;
  updatedAt: string;
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  colour?: string;
  appliesTo: 'EXPENSE' | 'CREDIT' | 'BOTH';
  archived: boolean;
  monthlyLimitMinor?: Money;
  showLimit?: boolean;
}

export interface CardStatement {
  id: string;
  cardId: string;
  cycleStartDate: string;
  cycleEndDate: string;
  statementDate: string;
  dueDate: string;
  calculatedAmountMinor: Money;
  bankStatementAmountMinor?: Money;
  minimumAmountDueMinor?: Money;
  totalPaidMinor: Money;
  status: 'UPCOMING' | 'PENDING' | 'PARTIALLY_PAID' | 'MINIMUM_PAID' | 'FULLY_PAID' | 'OVERDUE';
  notes?: string;
  reconciledPaymentId?: string;
  reconciledPaymentAmountMinor?: Money;
}

export interface RecurringRule {
  id: string;
  cardId: string;
  addOnCardId?: string;
  title: string;
  amountMinor: Money;
  categoryId: string;
  transactionType?: TransactionType;
  frequency:
    | 'DAILY'
    | 'WEEKLY'
    | 'BIWEEKLY'
    | 'MONTHLY'
    | 'BIMONTHLY'
    | 'QUARTERLY'
    | 'HALF_YEARLY'
    | 'YEARLY'
    | 'CUSTOM';
  interval?: number;
  startDate: string;
  endDate?: string;
  occurrenceLimit?: number;
  nextOccurrenceDate?: string;
  status: 'ACTIVE' | 'PAUSED' | 'COMPLETED';
}

export interface LoanCommitment {
  id: string;
  name: string;
  lender?: string;
  principalMinor: Money;
  installmentMinor: Money;
  debitDay: number;
  startDate: string;
  endDate: string;
  status: 'ACTIVE' | 'CANCELLED' | 'COMPLETED';
  notes?: string;
  /** Undefined is treated as false for commitments created before ownership tracking. */
  forFriendsOrRelatives?: boolean;
}

export interface EmiPlan {
  id: string;
  transactionId: string;
  cardId: string;
  convertedAmountMinor: Money;
  remainingPurchaseMinor: Money;
  tenureMonths: number;
  annualRateBasisPoints: number;
  interestType: 'NO_COST' | 'STANDARD' | 'LOW_INTEREST' | 'CUSTOM';
  processingFeeMinor: Money;
  taxMinor: Money;
  startDate: string;
  status: 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'CANCELLED';
  originalTransactionDate?: string;
  originalMerchant?: string;
  closedAt?: string;
  notes?: string;
  /** Undefined is treated as false for plans created before ownership tracking. */
  forFriendsOrRelatives?: boolean;
}

export interface EmiInstallment {
  id?: string;
  emiPlanId?: string;
  installmentNumber: number;
  statementDate: string;
  dueDate: string;
  principalMinor: Money;
  interestMinor: Money;
  totalMinor: Money;
  remainingPrincipalMinor: Money;
  paid: boolean;
}

export interface AppPreferences {
  setupComplete: boolean;
  currencyCode: string;
  dateFormat:
    'DD-MM-YYYY' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD' | 'MMM-DD-YYYY' | 'DD-MMM-YYYY';
  theme: 'LIGHT' | 'DARK' | 'SYSTEM';
  reminderDaysBefore: number;
  monthlyBudgetMinor?: Money;
  budgetCycleStartDay: number;
  autoLockMinutes: number;
}

export interface DashboardSnapshot {
  outstandingMinor: Money;
  statementDueMinor: Money;
  unbilledMinor: Money;
  availableCreditMinor: Money;
  monthlySpendMinor: Money;
  walletSpendingMinor: Money;
  remainingBudgetMinor?: Money;
  utilisationPercent: number;
}
