import { LoadingService, loadingOperation } from '../../core/services/loading.service';
import {
  AppDatePipe,
  DateFormatService,
  isCalendarDate,
} from '../../core/services/date-format.service';
import { AppDatePicker } from '../../shared/app-date-picker';
import { suggestCategory, categoryCompatible } from '../../core/services/category-matcher';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';
import { ProfileModal } from '../../shared/profile-modal';
import {
  defaultReviewFilters,
  SmsReviewFilters,
  INITIAL_MULTIPLE_KINDS,
  reviewFilters,
  SMS_REVIEW_SORT_ORDERS,
  SmsReviewSortOrder,
} from './sms-review-filters';
import {
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { debounceTime, Observable } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { SmsSwipe } from './sms-swipe';
import { AppIcon } from '../../shared/app-icon';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { SnackbarService } from '../../core/services/snackbar.service';
import { lockDocumentScroll } from '../../shared/document-scroll-lock';
import { CardNestStore } from '../../core/services/card-nest-store';
import { ConsumerWalletService } from '../../core/services/consumer-wallet.service';
import { eligibleWalletLoadingDestinations } from '../../core/services/wallet-loading';
import { indiaTodayIso } from '../../core/services/india-date';
import { parseMoneyToMinor, matchesTransactionType } from '../../core/services/money';
import {
  reviewSourceIdentity,
  reviewCardIdentity,
  reviewTransactionIdentity,
  reviewTransferIdentity,
  SmsReviewFilterRefreshError,
  SmsReviewReference,
  SmsReviewService,
} from './sms-review.service';
import { SmsTypePicker } from './sms-type-picker';
import { matchExisting, walletComparison } from './sms-matching';
import { SmsSplitProposal } from './sms-split-continuity';
import { SmsSplitSuggestion } from './sms-split-suggestion';
import { purchaseAnchor, purchaseTiming } from './sms-purchase-matching';
import { PurchaseReviewMatch, SmsPurchaseComparison } from './sms-purchase-comparison';
import {
  bankTrackingEnabled,
  bankCashTracked,
  isBankOrCash,
  needsBaselineConfirmation,
} from '../../core/services/source-balance';
import { BalanceTiming } from '../../core/models/domain';
import { displayBankAccountSuffix } from '../../core/services/bank-account-identifier';
import {
  paymentMethodDetailConfig as getPaymentMethodDetailConfig,
  paymentMethodsFor,
  SmsPaymentContext,
  validateSmsPaymentAnnotation,
} from './sms-payment-method-options';
import {
  SmsCandidate,
  SmsKind,
  ReconciliationChoice,
  PurchaseReviewDraft,
  eligibleSources,
  creatableSources,
  existingSuggestions,
  ledgerType,
  merchantTitle,
  normalizedIssuer,
  suspectEvidence,
  BankPurpose,
  accountSuffixMatches,
  bankDirection,
  bankDisplayName,
  bankExistingSuggestions,
  bankPurposes,
  defaultBankPurpose,
  isBankEvidence,
  matchingBankAccounts,
  matchingBankAccountCandidates,
  suggestedBankSources,
} from './sms-model';

const BANK_PURPOSE_LABELS: Record<BankPurpose, string> = {
  PURCHASE: 'Record Bank/UPI purchase',
  WALLET_LOADING: 'Load a consumer wallet',
  INCOME: 'Record incoming money',
  TRANSFER: 'Transfer between my own accounts',
  CARD_SETTLEMENT: 'Credit-card payment from this bank',
  LOAN_REPAYMENT: 'Loan / EMI repayment',
};

function isReviewEntry(info: unknown): boolean {
  return (
    typeof info === 'object' &&
    info !== null &&
    'smsReviewEntry' in info &&
    info.smsReviewEntry === true
  );
}

interface CandidateMenuPosition {
  readonly left: number;
  readonly top: number;
  readonly opensUp: boolean;
}

interface CandidateTimestamp {
  readonly datetime: string;
  readonly primaryLabel: string;
  readonly primaryValue: string;
  readonly secondary?: string;
}

const CANDIDATE_MENU_WIDTH = 240;
const CANDIDATE_MENU_ITEM_HEIGHT = 44;

@Component({
  selector: 'app-sms-sync',
  imports: [
    AppDatePipe,
    AppDatePicker,
    ConfirmationDialog,
    ProfileModal,
    SmsSplitSuggestion,
    ReactiveFormsModule,
    AppIcon,
    AppSelectPicker,
    SmsTypePicker,
    SmsSwipe,
    SmsPurchaseComparison,
  ],
  templateUrl: './sms-sync.html',
  styleUrl: './sms-sync.scss',
  host: {
    '(document:keydown.escape)': 'escape()',
    '(document:keydown)': 'trapFocus($event)',
    '(document:scroll)': 'closeCandidateMenu(false)',
    '(window:focus)': 'refreshAccess()',
    '(window:resize)': 'closeCandidateMenu(false)',
    '(window:cardnest:dataset-restored)': 'clearReviewSession()',
    '(window:cardnest:back)': 'androidBack($event)',
  },
})
export class SmsSyncPage {
  readonly foregroundWork = inject(LoadingService);
  readonly sync = inject(SmsReviewService);
  readonly store = inject(CardNestStore);
  readonly consumerWallets = inject(ConsumerWalletService);
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly requestedReviewId = this.route?.snapshot.queryParamMap.get('review') ?? '';
  private readonly snackbar = inject(SnackbarService);
  readonly android = Capacitor.getPlatform() === 'android';
  readonly readFilter = signal('UNREAD');
  readonly hideAlreadyAdded = signal(true);
  readonly swipeEnabled = computed(
    () => Capacitor.getPlatform() === 'android' && (this.store.smsSwipeActionsEnabled?.() ?? false),
  );
  readonly candidateMenuId = signal<string | null>(null);
  readonly candidateMenuPosition = signal<CandidateMenuPosition | null>(null);
  readonly activeCandidateMenu = computed(() => {
    const id = this.candidateMenuId();
    return id ? (this.visible().find((candidate) => candidate.id === id) ?? null) : null;
  });
  enableSwipeActions(): void {
    void this.run(() => this.store.setDurableUiPreference('sms_swipe_actions_enabled', true));
  }
  readonly confirmReadCount = signal<number | null>(null);
  readonly readDialog = viewChild<ElementRef<HTMLDialogElement>>('readDialog');
  readonly historyOptions: readonly AppSelectOption[] = [
    { value: '30', label: 'Last 30 days' },
    { value: '90', label: 'Last 90 days' },
    { value: '0', label: 'All available history' },
  ];
  readonly readOptions: readonly AppSelectOption[] = ['UNREAD', 'ALL', 'READ'].map((value) => ({
    value,
    label: value === 'ALL' ? 'All suggestions' : this.label(value),
  }));
  readonly sortOrder = signal<SmsReviewSortOrder>('RECEIVED_DESC');
  readonly sortOrderOptions: readonly AppSelectOption[] = [
    { value: 'RECEIVED_DESC', label: 'SMS received time — newest first' },
    { value: 'TRANSACTION_DESC', label: 'Transaction date — current behavior' },
  ];
  readonly kindOptions = computed<readonly AppSelectOption[]>(() => [
    { value: 'ALL', label: 'All types' },
    ...this.kinds.map((value) => ({ value, label: this.label(value) })),
  ]);
  readonly stateOptions: readonly AppSelectOption[] = [
    'ALL',
    'PENDING',
    'DEFERRED',
    'REJECTED',
    'IGNORED',
    'IMPORTED',
    'MATCHED_EXISTING',
    'ERROR',
  ].map((value) => ({ value, label: this.label(value) }));
  readonly categoryOptions = computed<readonly AppSelectOption[]>(() =>
    this.store
      .categories()
      .filter((category) => !category.archived)
      .map((category) => ({ value: category.id, label: category.name })),
  );
  sourceOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Select a source' },
      ...this.sources().map((source) => ({
        value: source.id,
        label: source.label,
        detail: source.suggested
          ? 'Suggested — verify before approval'
          : source.relevantIssuer
            ? 'Same issuer — choose manually'
            : undefined,
      })),
    ];
  }
  matchOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Create a new entry after approval' },
      ...this.matches().map((match) => ({ value: match.id, label: match.label })),
    ];
  }
  purchaseOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'No confirmed original purchase' },
      ...this.store
        .transactions()
        .filter(
          (item) => item.type === 'PURCHASE' && item.cardId === this.editor.controls.source.value,
        )
        .map((item) => ({
          value: item.id,
          label: item.merchant ?? 'Purchase',
          detail: `${this.dates.format(item.transactionDate)} · ${this.money(item.amountMinor)}`,
        })),
    ];
  }
  evidenceOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Select the verified existing record' },
      ...this.evidenceTargets().map((item) => ({ value: item.id, label: item.label })),
    ];
  }
  reconciliationOptions(): readonly AppSelectOption[] {
    const kind = this.selected()?.kind ?? '';
    return [
      {
        value: 'PENDING',
        label: 'Keep reconciliation pending',
        detail: 'Retain calculated balance',
      },
      {
        value: 'RETAIN_BALANCE',
        label: 'Historical wallet event',
        detail: 'Retain snapshot balance',
      },
      ...(kind.startsWith('PLUXEE')
        ? [
            {
              value: 'APPLY_EVENT',
              label: 'Apply event to current balance',
              detail: 'I verified this event has not yet affected the saved balance',
            },
          ]
        : []),
      ...(kind.startsWith('PLUXEE') || kind.startsWith('FASTAG')
        ? [
            { value: 'REPAIR_EXISTING', label: 'Repair existing top-up amount' },
            { value: 'ADJUST_BALANCE', label: 'Apply documented wallet balance adjustment' },
          ]
        : []),
      ...(kind === 'CARD_PAYMENT_RECEIVED'
        ? [{ value: 'FULLY_PAID', label: 'Explicitly settle a chosen statement' }]
        : []),
    ];
  }
  selectHistory(value: string): void {
    this.range.set(Number(value));
  }
  // Router `info` is transient: refresh, restored history and ordinary app launch
  // cannot replay the explicit link action and request permission on startup.
  private entryPermissionPending = isReviewEntry(inject(Router).currentNavigation()?.extras.info);
  readonly range = signal(30);
  readonly search = signal('');
  readonly kind = signal(defaultReviewFilters().kind);
  readonly typeMode = signal(defaultReviewFilters().mode);
  readonly multipleKinds = signal(defaultReviewFilters().kinds);
  readonly multipleInitialized = signal(defaultReviewFilters().multipleInitialized);
  changeTypeMode(mode: 'SINGLE' | 'MULTIPLE'): void {
    if (mode === 'MULTIPLE' && !this.multipleInitialized()) {
      this.multipleKinds.set([...INITIAL_MULTIPLE_KINDS]);
      this.multipleInitialized.set(true);
    }
    this.typeMode.set(mode);
  }
  readonly state = signal('PENDING');
  readonly sourceFilter = signal('');
  readonly from = signal('');
  readonly to = signal('');
  readonly filterDialogOpen = signal(false);
  readonly filterDraft = signal<SmsReviewFilters | null>(null);
  readonly filterDateError = signal('');
  readonly filterPersistenceError = signal('');
  readonly filterSaving = signal(false);
  readonly loading = signal(false);
  readonly notice = signal('');
  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.sync.total() / 200)));
  readonly scanLabel = computed(() =>
    this.sync.busy()
      ? 'Scanning…'
      : this.sync.status()?.more || this.sync.status()?.backgroundPending
        ? 'Resume scan'
        : 'Scan now',
  );
  readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('reviewDialog');
  readonly title = merchantTitle;
  private readonly usingDefaultTypes = computed(
    () =>
      this.typeMode() === 'MULTIPLE' &&
      this.multipleKinds().length === INITIAL_MULTIPLE_KINDS.length &&
      INITIAL_MULTIPLE_KINDS.every((kind) => this.multipleKinds().includes(kind)),
  );
  readonly filterChips = computed(() =>
    [
      { key: 'search', label: this.search() && `Search: ${this.search()}` },
      { key: 'source', label: this.sourceFilter() && `Source: ${this.sourceFilter()}` },
      ...(this.typeMode() === 'MULTIPLE'
        ? (this.usingDefaultTypes() ? [] : this.multipleKinds()).map((kind) => ({
            key: `type:${kind}`,
            label: this.label(kind),
          }))
        : [{ key: 'kind', label: this.kind() !== 'ALL' && this.label(this.kind()) }]),
      { key: 'state', label: this.state() !== 'ALL' && this.label(this.state()) },
      { key: 'from', label: this.from() && 'From ' + this.dates.format(this.from()) },
      { key: 'to', label: this.to() && 'To ' + this.dates.format(this.to()) },
      { key: 'read', label: this.readFilter() !== 'ALL' && this.label(this.readFilter()) },
    ].filter((chip) => chip.label),
  );
  readonly typeChips = computed(() =>
    this.filterChips().filter((chip) => chip.key.startsWith('type:') || chip.key === 'kind'),
  );
  checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }
  importableCandidate(candidate: SmsCandidate): boolean {
    return !!candidate.item && !!ledgerType(candidate.item);
  }
  removeFilter(key: string): void {
    if (key.startsWith('type:')) {
      this.multipleKinds.update((kinds) => kinds.filter((kind) => kind !== key.slice(5)));
      this.applyFilters();
      return;
    }
    const controls: Record<string, { set(value: string): void }> = {
      search: this.search,
      source: this.sourceFilter,
      kind: this.kind,
      state: this.state,
      from: this.from,
      to: this.to,
      read: this.readFilter,
    };
    controls[key]?.set(key === 'kind' || key === 'state' || key === 'read' ? 'ALL' : '');
    this.applyFilters();
  }
  readonly cardCategoryOverridden = signal(false);
  readonly bankCategoryOverridden = signal(false);
  chooseReviewCategory(value: string, bank = false): void {
    (bank ? this.bankCategoryOverridden : this.cardCategoryOverridden).set(true);
    (bank ? this.bankEditor : this.editor).controls.category.setValue(value);
  }
  suggestReviewCategory(): void {
    const candidate = this.selected();
    if (!candidate?.item || this.hydratingReview) return;
    if (['IMPORTED', 'MATCHED_EXISTING'].includes(candidate.state)) {
      const saved = this.store.transactions().find((row) => row.id === candidate.transactionId);
      if (saved)
        (isBankEvidence(candidate.item) ? this.bankEditor : this.editor).controls.category.setValue(
          saved.categoryId,
          { emitEvent: false },
        );
      return;
    }
    const bank = isBankEvidence(candidate.item);
    if ((bank ? this.bankCategoryOverridden : this.cardCategoryOverridden)()) return;
    const value = (bank ? this.bankEditor : this.editor).getRawValue();
    const target = value.splitTarget;
    const group = this.store
      .paymentGroups?.()
      .find((row) => row.id === target || row.memberIds.includes(target));
    const related = this.store.transactions().find((row) => row.id === (group?.anchorId ?? target));
    const bankPurpose = this.bankEditor.controls.purpose.value;
    const purpose = bank
      ? bankPurpose === 'INCOME'
        ? 'INCOME'
        : bankPurpose === 'CARD_SETTLEMENT'
          ? 'PAYMENT'
          : 'PURCHASE'
      : ['PLUXEE_TOPUP', 'FASTAG_TOPUP'].includes(candidate.kind)
        ? 'TOPUP'
        : (ledgerType(candidate.item) ?? 'PURCHASE');
    try {
      const category = suggestCategory(
        {
          purpose,
          merchant: bank
            ? this.bankEditor.controls.description.value
            : this.editor.controls.merchant.value,
          description: bank
            ? this.bankEditor.controls.description.value
            : this.editor.controls.smsAdditionalComment.value,
          ...(target ? { inheritedId: related?.categoryId ?? '' } : {}),
        },
        this.store.categories(),
        this.store.categoryCatalog?.() ?? [],
        undefined,
        this.store.customCategoryRules?.() ?? [],
      );
      (bank ? this.bankEditor : this.editor).controls.category.setValue(category, {
        emitEvent: false,
      });
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Category integrity error.');
    }
  }
  readonly restoreFiltersConfirmation = signal(false);
  readonly restoringFilters = signal(false);
  readonly retryRestoredFilterRefresh = signal(false);
  readonly retryFilterRefresh = signal(false);
  requestRestoreFilters(): void {
    if (!this.restoringFilters() && !this.filterSaving()) this.restoreFiltersConfirmation.set(true);
  }
  cancelRestoreFilters(): void {
    this.restoreFiltersConfirmation.set(false);
    queueMicrotask(() => document.getElementById('restore-default-review-filters')?.focus());
  }
  private currentReviewFilters(): SmsReviewFilters {
    return {
      state: this.state(),
      kind: this.kind(),
      search: this.search(),
      source: this.sourceFilter(),
      from: this.from(),
      to: this.to(),
      read: this.readFilter(),
      mode: this.typeMode(),
      kinds: [...this.multipleKinds()],
      multipleInitialized: this.multipleInitialized(),
      hideAlreadyAdded: this.hideAlreadyAdded(),
      sortOrder: this.sortOrder(),
    };
  }
  openFilterDialog(): void {
    if (this.filterSaving() || this.restoringFilters()) return;
    this.filterDraft.set(this.currentReviewFilters());
    this.filterDateError.set('');
    this.filterPersistenceError.set('');
    this.filterDialogOpen.set(true);
  }
  closeFilterDialog(persisted = false): void {
    if (this.filterSaving() && !persisted) return;
    this.filterDialogOpen.set(false);
    this.filterDraft.set(null);
    this.filterDateError.set('');
    this.filterPersistenceError.set('');
  }
  updateFilterDraft<K extends keyof SmsReviewFilters>(key: K, value: SmsReviewFilters[K]): void {
    this.filterDraft.update((draft) => (draft ? { ...draft, [key]: value } : draft));
    this.filterDateError.set('');
    this.filterPersistenceError.set('');
  }
  changeFilterDraftMode(mode: 'SINGLE' | 'MULTIPLE'): void {
    this.filterDraft.update((draft) => {
      if (!draft) return draft;
      return mode === 'MULTIPLE' && !draft.multipleInitialized
        ? { ...draft, mode, kinds: [...INITIAL_MULTIPLE_KINDS], multipleInitialized: true }
        : { ...draft, mode };
    });
    this.filterDateError.set('');
    this.filterPersistenceError.set('');
  }
  updateDraftSortOrder(value: string): void {
    if (SMS_REVIEW_SORT_ORDERS.includes(value as SmsReviewSortOrder)) {
      this.updateFilterDraft('sortOrder', value as SmsReviewSortOrder);
    }
  }
  @loadingOperation('Applying SMS filters…')
  async applyFilterDraft(): Promise<void> {
    const draft = this.filterDraft();
    if (!draft || this.filterSaving() || this.restoringFilters()) return;
    if (draft.from && draft.to && draft.from > draft.to) {
      this.filterDateError.set('The start date must be on or before the through date.');
      return;
    }
    this.filterSaving.set(true);
    this.filterPersistenceError.set('');
    this.retryFilterRefresh.set(false);
    try {
      await this.sync.filterReview(draft);
      this.setFilterSignals(draft);
      this.closeFilterDialog(true);
    } catch (error: unknown) {
      if (error instanceof SmsReviewFilterRefreshError && error.preferencesSaved) {
        this.setFilterSignals(draft);
        this.closeFilterDialog(true);
        this.retryFilterRefresh.set(true);
        this.notice.set('SMS Review filters were saved, but the inbox could not refresh.');
        this.snackbar.show(
          'Filter preferences saved. SMS Review could not refresh; retry the inbox refresh.',
          'WARNING',
        );
      } else {
        this.filterPersistenceError.set(
          error instanceof Error ? error.message : 'Filter preferences could not be saved.',
        );
      }
    } finally {
      this.filterSaving.set(false);
    }
  }
  private setFilterSignals(filters: SmsReviewFilters): void {
    this.search.set(filters.search);
    this.sourceFilter.set(filters.source);
    this.kind.set(filters.kind);
    this.typeMode.set(filters.mode);
    this.multipleKinds.set([...filters.kinds]);
    this.multipleInitialized.set(filters.multipleInitialized);
    this.state.set(filters.state);
    this.from.set(filters.from);
    this.to.set(filters.to);
    this.readFilter.set(filters.read);
    this.hideAlreadyAdded.set(filters.hideAlreadyAdded);
    this.sortOrder.set(filters.sortOrder);
  }
  @loadingOperation('Restoring SMS filters…')
  async confirmRestoreFilters(): Promise<void> {
    if (!this.restoreFiltersConfirmation() || this.restoringFilters() || this.filterSaving())
      return;
    this.restoringFilters.set(true);
    this.restoreFiltersConfirmation.set(false);
    this.retryRestoredFilterRefresh.set(false);
    this.retryFilterRefresh.set(false);
    const defaults = defaultReviewFilters();
    try {
      await this.sync.filterReview(defaults);
      this.setFilterSignals(defaults);
      this.snackbar.show('Default SMS Review filters restored.');
    } catch (error: unknown) {
      if (error instanceof SmsReviewFilterRefreshError && error.preferencesSaved) {
        this.setFilterSignals(defaults);
        this.retryRestoredFilterRefresh.set(true);
        this.notice.set('Default filters were saved. The SMS Review inbox could not refresh.');
        this.snackbar.show(
          'Default filters saved. SMS Review could not refresh; retry the inbox refresh.',
          'WARNING',
        );
      } else {
        this.error.set(error instanceof Error ? error.message : 'Filters could not be restored.');
      }
    } finally {
      this.restoringFilters.set(false);
      queueMicrotask(() => document.getElementById('restore-default-review-filters')?.focus());
    }
  }
  @loadingOperation('Refreshing SMS Review…')
  async retryReviewInboxRefresh(): Promise<void> {
    if (
      !(
        this.retryRestoredFilterRefresh() ||
        this.retryFilterRefresh() ||
        this.sync.walletHistoryRefreshNeeded()
      ) ||
      this.loading()
    )
      return;
    try {
      await this.run(() => this.sync.refresh());
      if (!this.error()) {
        this.retryRestoredFilterRefresh.set(false);
        this.retryFilterRefresh.set(false);
        this.notice.set('SMS Review inbox refreshed.');
      }
    } catch {
      // run() preserves the retry state and reports the refresh error.
    }
  }
  clearFilters(): void {
    this.search.set('');
    this.sourceFilter.set('');
    this.kind.set('ALL');
    this.typeMode.set('SINGLE');
    this.state.set('ALL');
    this.from.set('');
    this.to.set('');
    this.readFilter.set('ALL');
    this.applyFilters();
  }
  readonly selected = signal<SmsCandidate | null>(null);
  readonly reviewSuspended = signal(false);
  private reviewScroll = 0;
  private resumeGeneration = 0;
  private reviewSession = 0;
  readonly resumeFailed = signal(false);
  readonly resumePending = signal(false);
  private suspendedReferences: readonly SmsReviewReference[] = [];
  readonly invalidatedReviewFields = signal<readonly string[]>([]);
  readonly reviewAvailable = computed(
    () => this.sync.lock.foreground() && !this.sync.lock.locked() && !this.reviewSuspended(),
  );

  acceptChangedReviewTargets(): void {
    if (this.reviewAvailable()) this.invalidatedReviewFields.set([]);
  }

  private ownsReview(candidate: SmsCandidate, generation: number): boolean {
    return (
      this.selected() === candidate &&
      this.resumeGeneration === generation &&
      this.reviewAvailable()
    );
  }

  private canSubmitReview(): boolean {
    return this.reviewAvailable() && !this.saving() && !this.invalidatedReviewFields().length;
  }
  private availabilityRefresh = Promise.resolve(true);
  readonly splitProposal = signal<SmsSplitProposal | null>(null);
  splitSource(): string {
    return (this.bankItem() ? this.bankEditor : this.editor).controls.source.value;
  }
  splitSelection(): string {
    return (this.bankItem() ? this.bankEditor : this.editor).controls.splitTarget.value;
  }
  chooseSmsSplit(target: string): void {
    const proposal = this.splitProposal();
    if (!proposal || target !== proposal.targetId) return;
    const bank = !!this.bankItem();
    (bank ? this.bankEditor : this.editor).patchValue({
      existing: '',
      separate: false,
      splitTarget: target,
    });
    void this.savePurchaseChoice(bank);
  }
  private hydratingReview = false;
  private reviewRevision = 0;

  purchaseReviewActive(bank = false): boolean {
    return bank
      ? !!this.bankItem() &&
          ['PURCHASE', 'WALLET_LOADING'].includes(this.bankEditor.controls.purpose.value)
      : this.selected()?.kind === 'PURCHASE';
  }

  purchaseMatches(bank = false): readonly PurchaseReviewMatch[] {
    this.editorChanges();
    this.bankEditorChanges();
    const item = this.selected()?.item;
    if (!item) return [];
    const form = bank ? this.bankEditor : this.editor;
    const value = form.getRawValue();
    const ids = bank
      ? [
          ...bankExistingSuggestions(item, 'PURCHASE', value.source, this.store.transactions()),
          ...bankExistingSuggestions(
            item,
            'PURCHASE',
            value.source,
            this.store.transactions(),
            parseMoneyToMinor(value.amount) ?? -1,
            value.transactionDate,
          ),
        ].map((entry) => entry.id)
      : this.matches().map((entry) => entry.id);
    return this.store
      .transactions()
      .filter((entry) => ids.includes(entry.id))
      .map((entry) => {
        const editedTiming = purchaseTiming(item, entry, value.transactionDate);
        const timing = editedTiming ?? purchaseTiming(item, entry);
        const minutes =
          timing?.differenceMs === null || timing?.differenceMs === undefined
            ? null
            : Math.round(timing.differenceMs / 60000);
        return {
          id: entry.id,
          label: `${this.dates.format(entry.transactionDate)} · ${entry.transactionTime ? `${entry.transactionTime} IST (recorded)` : 'Time not recorded'} · ${entry.merchant ?? 'Purchase'} · ${this.money(entry.amountMinor)}`,
          source: this.store.sourceDetail(entry.cardId),
          reason:
            entry.amountMinor !== parseMoneyToMinor(value.amount)
              ? 'The original SMS amount matches this record. Restore the matching amount to link, or verify a separate purchase.'
              : !editedTiming && timing
                ? `Suggested from the original SMS event date ${this.dates.format(item.eventDate)}; the edited review date ${this.dates.format(value.transactionDate)} does not independently match. ${timing.reason}`
                : (timing?.reason ??
                  'The verified transaction reference matches. Timing differs; inspect the original event before linking.'),
          canMatch: entry.amountMinor === parseMoneyToMinor(value.amount),
          timeDifference:
            minutes === null
              ? ''
              : `${Math.floor(minutes / 60)}h ${minutes % 60}m apart${timing?.anchor.kind === 'SMS_RECEIVED_FALLBACK' ? ' from SMS receipt (approximate)' : ''}`,
        };
      });
  }

  purchaseTimingNote(bank = false): string {
    const item = this.selected()?.item;
    if (!item) return '';
    const anchor = purchaseAnchor(
      item,
      (bank ? this.bankEditor : this.editor).controls.transactionDate.value,
    );
    return anchor.kind === 'EXPLICIT_TRANSACTION_TIME'
      ? `SMS transaction time: ${this.dates.format(item.eventDate)} ${item.eventTime} IST.`
      : anchor.kind === 'REVIEW_DATE_ONLY'
        ? `Original SMS date ${this.dates.format(item.eventDate)} and edited review date ${this.dates.format(anchor.localDate)} are checked separately. No transaction time is assumed for the edited date.`
        : `SMS received: ${anchor.timestamp === null ? 'time unavailable' : this.formatInstant(new Date(anchor.timestamp)) + ' IST'}. This is approximate, not the purchase time. Original event date: ${this.dates.format(item.eventDate)}.${anchor.delayed ? ' Receipt was on a different local date; delivery-day purchases are excluded.' : ''}`;
  }

  choosePurchaseMatch(id: string, bank = false): void {
    if (!this.purchaseMatches(bank).some((entry) => entry.id === id && entry.canMatch !== false))
      return;
    if (!bank) this.chooseExisting(id);
    else this.bankEditor.patchValue({ existing: id, separate: false });
    void this.savePurchaseChoice(bank);
  }

  confirmSeparatePurchase(bank = false): void {
    (bank ? this.bankEditor : this.editor).patchValue({
      existing: '',
      separate: true,
      splitTarget: '',
    });
    void this.savePurchaseChoice(bank);
  }

  private async savePurchaseChoice(bank = false): Promise<boolean> {
    const candidate = this.selected();
    if (!candidate || this.hydratingReview || !this.reviewAvailable()) return false;
    const generation = this.resumeGeneration;
    const value = (bank ? this.bankEditor : this.editor).getRawValue();
    if (!candidate.item || !['PENDING', 'DEFERRED'].includes(candidate.state)) return false;
    const draft: PurchaseReviewDraft = {
      mode: bank ? 'BANK' : 'CARD',
      source: value.source,
      amount: value.amount,
      merchant: 'merchant' in value ? value.merchant : value.description,
      transactionDate: value.transactionDate,
      category: value.category,
      ...(bank && this.bankEditor.controls.purpose.value
        ? { bankPurpose: this.bankEditor.controls.purpose.value as BankPurpose }
        : {}),
      categoryOverridden: (bank ? this.bankCategoryOverridden : this.cardCategoryOverridden)(),
      existing: value.existing,
      separate: value.separate,
      splitTargetId: value.splitTarget || undefined,
      paymentMethod: value.paymentMethod,
      paymentMethodDetail: value.paymentMethodDetail,
      paymentMethodCustom: value.paymentMethodCustom,
      smsAdditionalComment: value.smsAdditionalComment,
    };
    try {
      await this.sync.savePurchaseReview(candidate.id, draft);
      return true;
    } catch {
      if (this.ownsReview(candidate, generation))
        this.error.set(
          'Review choice could not be saved. Keep this review open and retry before leaving.',
        );
      return false;
    }
  }

  private async restorePurchaseReview(candidate: SmsCandidate, revision: number): Promise<void> {
    try {
      const draft = await this.sync.loadPurchaseReview(candidate.id);
      if (
        !draft ||
        this.selected() !== candidate ||
        !this.reviewAvailable() ||
        this.reviewRevision !== revision
      )
        return;
      const bank = draft.mode === 'BANK';
      if (bank !== isBankEvidence(candidate.item)) return;

      let verifiedSplit = '';
      if (draft.splitTargetId) {
        const proposal = await this.sync.splitSuggestion(candidate, draft.source);
        if (
          this.selected() !== candidate ||
          !this.reviewAvailable() ||
          this.reviewRevision !== revision
        )
          return;
        if (
          proposal?.targetId === draft.splitTargetId &&
          draft.transactionDate === candidate.item?.eventDate &&
          parseMoneyToMinor(draft.amount) === candidate.item?.amountMinor
        )
          verifiedSplit = draft.splitTargetId;
        else
          this.notice.set(
            'The saved split choice needs a fresh continuity review. No grouping is selected.',
          );
      }
      this.hydratingReview = true;
      const {
        mode,
        merchant,
        splitTargetId,
        categoryOverridden,
        categoryUnavailable,
        bankPurpose,
        ...values
      } = draft;
      const purpose = bank
        ? (bankPurpose ?? this.bankEditor.controls.purpose.value) === 'INCOME'
          ? 'INCOME'
          : (bankPurpose ?? this.bankEditor.controls.purpose.value) === 'CARD_SETTLEMENT'
            ? 'PAYMENT'
            : 'PURCHASE'
        : ['PLUXEE_TOPUP', 'FASTAG_TOPUP'].includes(candidate.kind)
          ? 'TOPUP'
          : (ledgerType(candidate.item!) ?? 'PURCHASE');
      const saved = this.store
        .categories()
        .find((row) => row.id === draft.category && categoryCompatible(row, purpose));
      if (!saved || categoryUnavailable) {
        values.category = 'other';
        this.notice.update(
          (message) =>
            (message ? message + ' ' : '') +
            'The original category is unavailable. Other is selected; review it before approval.',
        );
      }
      (bank ? this.bankCategoryOverridden : this.cardCategoryOverridden).set(
        categoryOverridden ?? true,
      );
      const splitTarget = splitTargetId ? verifiedSplit : '';
      if (mode === 'BANK')
        this.bankEditor.patchValue({
          ...values,
          ...(bankPurpose ? { purpose: bankPurpose } : {}),
          description: merchant,
          splitTarget,
        });
      else {
        const inactive =
          this.store
            .cards()
            .some((card) => card.id === values.source && (card.archived || !!card.deletedAt)) ||
          this.store
            .paymentSources()
            .some((source) => source.id === values.source && source.archived);
        this.editor.patchValue({
          ...values,
          ...(inactive ? { source: '', existing: '' } : {}),
          merchant,
          splitTarget,
        });
      }
      const form = bank ? this.bankEditor : this.editor;
      if (
        draft.existing &&
        !this.purchaseMatches(bank).some(
          (entry) => entry.id === draft.existing && entry.canMatch !== false,
        )
      )
        form.patchValue({ existing: '', separate: false });
      this.hydratingReview = false;
    } catch {
      this.hydratingReview = false;
      this.error.set('Saved review choice could not be loaded. Verify this purchase again.');
    }
  }
  readonly related = signal<readonly SmsCandidate[]>([]);
  readonly error = signal('');
  readonly confirmBalance = signal(false);
  readonly saving = signal(false);
  readonly text = new FormControl('', {
    nonNullable: true,
    validators: [Validators.maxLength(16384)],
  });
  readonly editor = new FormGroup({
    source: new FormControl('', { nonNullable: true, validators: Validators.required }),
    amount: new FormControl('', { nonNullable: true, validators: Validators.required }),
    merchant: new FormControl('', { nonNullable: true, validators: Validators.maxLength(100) }),
    existing: new FormControl('', { nonNullable: true }),
    splitTarget: new FormControl('', { nonNullable: true }),
    reconciliation: new FormControl<ReconciliationChoice>('PENDING', {
      nonNullable: true,
    }),
    separate: new FormControl(false, { nonNullable: true }),
    statementDate: new FormControl('', { nonNullable: true }),
    statementDue: new FormControl('', { nonNullable: true }),
    transactionDate: new FormControl('', { nonNullable: true, validators: Validators.required }),
    category: new FormControl('other', { nonNullable: true, validators: Validators.required }),
    relatedPurchase: new FormControl('', { nonNullable: true }),
    funding: new FormControl('', { nonNullable: true }),
    fundingTiming: new FormControl<BalanceTiming | ''>('', { nonNullable: true }),
    paymentMethod: new FormControl('NONE', { nonNullable: true }),
    paymentMethodDetail: new FormControl('', { nonNullable: true }),
    paymentMethodCustom: new FormControl('', { nonNullable: true }),
    walletLoading: new FormControl(false, { nonNullable: true }),
    walletDestination: new FormControl('', { nonNullable: true }),
    walletLoadedAmount: new FormControl('', { nonNullable: true }),
    fastagFundingSource: new FormControl('', { nonNullable: true }),
    fastagDebitAmount: new FormControl('', { nonNullable: true }),
    fastagExistingFunding: new FormControl('', { nonNullable: true }),
    fastagIdentityConfirmed: new FormControl(false, { nonNullable: true }),
    smsAdditionalComment: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
  });
  private readonly editorChanges = toSignal(this.editor.valueChanges);
  fundingOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Do not deduct from a bank account' },
      ...this.store.cardSettlementFundingAccounts().map((source) => ({
        value: source.id,
        label: `${source.institution || 'Bank/UPI'} · ${source.nickname}${source.lastDigits ? ` · •••${source.lastDigits.slice(-3)}` : ''}`,
        detail: this.balanceDetail(source.id),
      })),
    ];
  }
  readonly kinds: readonly SmsKind[] = [
    'PURCHASE',
    'CARD_PAYMENT_RECEIVED',
    'PAYMENT_INITIATED',
    'CASHBACK',
    'REFUND',
    'PLUXEE_PURCHASE',
    'PLUXEE_TOPUP',
    'FASTAG_TOLL',
    'FASTAG_TOPUP',
    'LOAN_DEBIT',
    'BANK_TRANSFER',
    'BANK_DEBIT',
    'BANK_CREDIT',
    'STATEMENT',
    'PAYMENT_REMINDER',
    'LOAN_REMINDER',
    'SCHEDULED_CHARGE',
  ];
  readonly visible = this.sync.candidates;
  readonly possibleOnPage = computed(
    () =>
      this.visible().filter(
        (candidate) =>
          candidate.state === 'PENDING' &&
          !!candidate.item &&
          matchExisting(
            candidate.item,
            this.store.cards(),
            this.store.paymentSources(),
            this.store.transactions(),
          ).transactionIds.length > 0,
      ).length,
  );
  applyFilters(): void {
    if (this.restoringFilters()) return;
    void this.run(() =>
      this.sync.filterReview({
        state: this.state(),
        kind: this.kind(),
        mode: this.typeMode(),
        kinds: this.multipleKinds(),
        multipleInitialized: this.multipleInitialized(),
        search: this.search(),
        source: this.sourceFilter(),
        from: this.from(),
        to: this.to(),
        read: this.readFilter(),
        hideAlreadyAdded: this.hideAlreadyAdded(),
        sortOrder: this.sortOrder(),
      }),
    );
  }
  changeSortOrder(value: string): void {
    if (!SMS_REVIEW_SORT_ORDERS.includes(value as SmsReviewSortOrder)) return;
    this.sortOrder.set(value as SmsReviewSortOrder);
    this.applyFilters();
  }
  page(direction: number): void {
    void this.run(() => this.sync.turnPage(direction));
  }
  rejectPage(): void {
    void this.run(async () => {
      await this.sync.rejectBatch(this.visible());
      this.snackbar.show('Selected suggestions rejected.', 'INFO');
    });
  }
  readonly sources = computed(() => {
    const item = this.selected()?.item;
    if (!item) return [];
    const suggested = eligibleSources(item, this.store.cards(), this.store.paymentSources());
    const wallets = item.kind.startsWith('PLUXEE')
      ? 'MEAL'
      : item.kind.startsWith('FASTAG')
        ? 'FASTAG'
        : '';
    const available = wallets
      ? this.store.paymentSources().filter((source) => source.kind === wallets && !source.archived)
      : this.store.cards().filter((card) => !card.archived && !card.deletedAt);
    return available
      .map((source) => ({
        id: source.id,
        label: this.store.sourceDetail(source.id),
        suggested: suggested.includes(source.id),
        relevantIssuer:
          !!item.cardProduct &&
          'issuerName' in source &&
          normalizedIssuer(source.issuerName) === normalizedIssuer(item.issuer),
      }))
      .sort(
        (first, second) =>
          Number(second.suggested) - Number(first.suggested) ||
          Number(second.relevantIssuer) - Number(first.relevantIssuer),
      );
  });
  sourceLabel(candidate: SmsCandidate): string {
    this.editorChanges();
    this.bankEditorChanges();
    const smsDigits = candidate.item?.cardDigits;
    if (candidate.state === 'IMPORTED') return 'Added from SMS · Recorded transaction';
    if (candidate.state === 'MATCHED_EXISTING')
      return 'Already added · Matched to existing transaction';
    if (isBankEvidence(candidate.item)) {
      const matches = matchingBankAccountCandidates(candidate.item, this.store.paymentSources());
      const chosen =
        this.selected()?.id === candidate.id ? this.bankEditor.controls.source.value : '';
      if (chosen && (matches.length !== 1 || matches[0].id !== chosen))
        return `Manually selected bank source: ${this.store.sourceDetail(chosen)}. This selection is not automatic SMS identity verification; check the bank and account before approval.`;
      if (matches.length === 1 && !matches[0].archived)
        return this.store.sourceDetail(matches[0].id);
      if (matches.length === 1 && matches[0].archived)
        return `Archived account match · ${matches[0].institution ?? 'Bank'} · •••${matches[0].lastDigits?.slice(-3) ?? ''}. Restore or identify an active account explicitly.`;
      return matches.length > 1
        ? `Ambiguous · ${matches.length} matching accounts including archived accounts; choose an active account explicitly`
        : `${bankDisplayName(candidate.item.issuer) ?? 'Bank not identified'}${candidate.item.accountDigits ? ` · A/c ${displayBankAccountSuffix(candidate.item.accountDigits)}` : ''} · choose an account`;
    }
    const ids = candidate.item
      ? eligibleSources(candidate.item, this.store.cards(), this.store.paymentSources())
      : [];
    const selectedSource =
      this.selected()?.id === candidate.id ? this.editor.controls.source.value : '';
    if (selectedSource && (ids.length !== 1 || ids[0] !== selectedSource))
      return `Manually selected: ${this.store.sourceDetail(selectedSource)}. ${smsDigits ? 'Verify the SMS card details against this source.' : 'This SMS did not contain identifiable card digits. Verify before approval.'}`;
    if (ids.length === 1) {
      const card = this.store.cards().find((card) => card.id === ids[0]);
      const wallet = this.store.paymentSources().find((source) => source.id === ids[0]);
      if (card?.archived)
        return `Archived card identified: ${card.nickname}. Existing historical records can still be matched. Restore this card in Cards before creating a new entry.`;
      return `Source identified from SMS: ${card?.nickname ?? wallet?.nickname} ${card?.lastDigits || wallet?.lastDigits ? `••${card?.lastDigits ?? wallet?.lastDigits}` : ''}${card?.archived ? ' · archived' : ''}`;
    }
    return ids.length > 1
      ? `Ambiguous · ${ids.length} matching sources; choose one`
      : 'Unmatched · select a source';
  }
  readonly importable = computed(() => {
    const item = this.selected()?.item;
    return !!item && !!ledgerType(item);
  });
  readonly archivedHistoricalSources = computed(() => {
    const item = this.selected()?.item;
    if (!item) return [];
    const identified = eligibleSources(item, this.store.cards(), this.store.paymentSources());
    return this.store
      .cards()
      .filter((card) => card.archived && !card.deletedAt && identified.includes(card.id));
  });
  reviewArchivedRecords(sourceId: string): void {
    if (!this.archivedHistoricalSources().some((source) => source.id === sourceId)) return;
    this.editor.controls.source.setValue(sourceId);
    this.editor.controls.existing.setValue('');
    this.notice.set('Historical matching only. Restore this card before creating a new entry.');
  }
  readonly cardAnnotationsVisible = computed(() => {
    this.editorChanges();
    const item = this.selected()?.item;
    return (
      !!item &&
      ['PURCHASE', 'CARD_PAYMENT_RECEIVED', 'CASHBACK', 'REFUND'].includes(item.kind) &&
      !item.kind.startsWith('PLUXEE') &&
      !item.kind.startsWith('FASTAG') &&
      !!ledgerType(item)
    );
  });
  readonly cardPaymentMethods = paymentMethodsFor('CARD').map(({ value, label }) => ({
    value,
    label,
  }));
  readonly bankPaymentMethods = paymentMethodsFor('BANK').map(({ value, label }) => ({
    value,
    label,
  }));
  readonly bankEditor = new FormGroup({
    purpose: new FormControl<BankPurpose | ''>('', { nonNullable: true }),
    source: new FormControl('', { nonNullable: true }),
    amount: new FormControl('', { nonNullable: true }),
    description: new FormControl('', { nonNullable: true, validators: Validators.maxLength(100) }),
    transactionDate: new FormControl('', { nonNullable: true }),
    category: new FormControl('other', { nonNullable: true }),
    existing: new FormControl('', { nonNullable: true }),
    splitTarget: new FormControl('', { nonNullable: true }),
    counterparty: new FormControl('', { nonNullable: true }),
    existingTransfer: new FormControl('', { nonNullable: true }),
    card: new FormControl('', { nonNullable: true }),
    separate: new FormControl(false, { nonNullable: true }),
    timing: new FormControl<BalanceTiming | ''>('', { nonNullable: true }),
    paymentMethod: new FormControl('NONE', { nonNullable: true }),
    paymentMethodDetail: new FormControl('', { nonNullable: true }),
    paymentMethodCustom: new FormControl('', { nonNullable: true }),
    smsAdditionalComment: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
    walletDestination: new FormControl('', { nonNullable: true }),
    walletLoadedAmount: new FormControl('', { nonNullable: true }),
  });
  private readonly bankEditorChanges = toSignal(this.bankEditor.valueChanges);
  readonly walletLoadingApprovalKey = signal('');
  readonly fastagFundingApprovalKey = signal('');
  readonly bankItem = computed(() => {
    const item = this.selected()?.item;
    return isBankEvidence(item) ? item : null;
  });
  readonly bankReviewable = computed(() => {
    const item = this.bankItem();
    return !!item && bankPurposes(item, this.store.bankCashTracking()).length > 0;
  });
  readonly bankPurpose = computed(() => {
    this.bankEditorChanges();
    return this.bankEditor.controls.purpose.value;
  });
  walletLoadingOptions(mode: 'CARD' | 'BANK'): readonly AppSelectOption[] {
    const form = mode === 'CARD' ? this.editor : this.bankEditor;
    const sourceId = form.controls.source.value;
    const card = this.store.cards().find((item) => item.id === sourceId && !item.deletedAt);
    const isCardFunding = !!card && !card.archived && card.currencyCode === 'INR';
    const mealFunding = mode === 'CARD' && this.selected()?.item?.kind === 'PLUXEE_PURCHASE';
    return [
      { value: '', label: 'Choose destination wallet' },
      ...eligibleWalletLoadingDestinations(
        this.consumerWallets.activeLoadDestinations(),
        mealFunding ? 'MEAL' : isCardFunding ? 'CARD' : 'BANK_UPI',
      ).map((wallet) => ({
        value: wallet.id,
        label: wallet.nickname || wallet.customName || wallet.providerId,
        detail: `${wallet.fastagSourceId ? 'FASTag wallet' : wallet.kind === 'UPI_LITE' ? 'UPI Lite' : 'Consumer wallet'} · ${this.money(this.consumerWallets.balances().get(wallet.id) ?? 0)}`,
      })),
    ];
  }
  fastagFundingOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Choose a funding source' },
      ...this.store
        .cards()
        .filter((card) => !card.archived && !card.deletedAt && card.currencyCode === 'INR')
        .map((card) => ({
          value: card.id,
          label: `${card.nickname} · ${card.lastDigits}`,
          detail: 'Credit card',
        })),
      ...this.store
        .paymentSources()
        .filter((source) => source.kind === 'DEBIT' && !source.archived)
        .map((source) => ({
          value: source.id,
          label: `${source.institution || 'Bank/UPI'} · ${source.nickname}${source.lastDigits ? ` · ${source.lastDigits}` : ''}`,
          detail: 'Bank / UPI',
        })),
    ];
  }
  fastagExistingFundingOptions(): readonly AppSelectOption[] {
    const sourceId = this.editor.controls.fastagFundingSource.value;
    const debit = parseMoneyToMinor(this.editor.controls.fastagDebitAmount.value);
    const date = this.selected()?.item?.eventDate;
    if (!sourceId || !debit || !date) return [];
    const claimedDebits = this.sync.fastagCreditDebitIds();
    return this.store
      .transactions()
      .filter(
        (transaction) =>
          transaction.cardId === sourceId &&
          transaction.type === 'PURCHASE' &&
          transaction.amountMinor === debit &&
          transaction.currencyCode === 'INR' &&
          transaction.transactionDate === date,
      )
      .map((transaction) => ({
        value: transaction.id,
        disabled: claimedDebits.has(transaction.id),
        detail: claimedDebits.has(transaction.id) ? 'Already linked to a FASTag credit' : undefined,
        label: `${this.dates.format(transaction.transactionDate)} · ${transaction.merchant || transaction.type} · ${this.money(transaction.amountMinor)}`,
      }));
  }
  fastagFundingSummary(): string {
    const sourceId = this.editor.controls.fastagFundingSource.value;
    const debitMinor = parseMoneyToMinor(this.editor.controls.fastagDebitAmount.value);
    const item = this.selected()?.item;
    const fastag = this.store
      .paymentSources()
      .find((source) => source.id === this.editor.controls.source.value);
    const source =
      this.store.cards().find((card) => card.id === sourceId) ??
      this.store.paymentSources().find((paymentSource) => paymentSource.id === sourceId);
    if (!item || !fastag || !source || !debitMinor)
      return 'Choose a FASTag wallet, funding source and debit amount.';
    return `${this.store.sourceDetail(sourceId)} debit ${this.money(debitMinor)}; ${this.money(item.amountMinor)} credited to ${fastag.nickname}. ${this.editor.controls.fastagExistingFunding.value ? 'The existing debit will be linked; no duplicate debit will be created.' : 'A new debit will be created only after confirmation.'}`;
  }
  fastagFundingConfirmationKey(): string {
    const item = this.selected()?.item;
    const debitMinor = parseMoneyToMinor(this.editor.controls.fastagDebitAmount.value);
    const sourceId = this.editor.controls.fastagFundingSource.value;
    const walletId = this.editor.controls.source.value;
    return item && debitMinor && sourceId && walletId
      ? JSON.stringify([
          item.id,
          walletId,
          sourceId,
          debitMinor,
          item.eventDate,
          item.eventAt,
          this.editor.controls.fastagExistingFunding.value,
          this.editor.controls.fastagIdentityConfirmed.value,
          this.editor.controls.separate.value,
        ])
      : '';
  }
  fastagFundingApproved(): boolean {
    const key = this.fastagFundingConfirmationKey();
    return !!key && this.fastagFundingApprovalKey() === key;
  }
  fastagIdentityNeedsConfirmation(): boolean {
    const item = this.selected()?.item;
    const sourceId = this.editor.controls.source.value;
    if (!item || !sourceId || (!item.vehicleNumber && !item.fastagId)) return false;
    const matches = eligibleSources(item, this.store.cards(), this.store.paymentSources());
    return matches.length !== 1 || matches[0] !== sourceId;
  }
  fastagTollPossibleDuplicate(): boolean {
    const item = this.selected()?.item;
    if (!item || item.kind !== 'FASTAG_TOLL') return false;
    const sourceId = this.editor.controls.source.value;
    const wallet = this.consumerWallets
      .wallets()
      .find((candidate) => candidate.fastagSourceId === sourceId);
    if (!wallet) return false;
    const merchant = (item.merchant ?? '')
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
    if (!merchant) return false;
    return this.consumerWallets.events().some(
      (event) =>
        event.walletId === wallet.id &&
        event.eventType === 'PURCHASE' &&
        event.eventDate === item.eventDate &&
        event.amountMinor === item.amountMinor &&
        (item.reference
          ? event.reference === item.reference
          : item.eventTimeExplicit === true
            ? event.eventTime === item.eventTime
            : true) &&
        event.merchant
          ?.toLocaleLowerCase()
          .replace(/[^a-z0-9]+/g, ' ')
          .trim() === merchant,
    );
  }
  confirmFastagFunding(event: Event): void {
    this.fastagFundingApprovalKey.set(
      (event.target as HTMLInputElement).checked ? this.fastagFundingConfirmationKey() : '',
    );
  }
  canOfferWalletLoading(): boolean {
    return (
      this.consumerWallets.enabled() && this.consumerWallets.activeLoadDestinations().length > 0
    );
  }
  private walletLoadingFingerprint(mode: 'CARD' | 'BANK'): string {
    const form = mode === 'CARD' ? this.editor : this.bankEditor;
    const value = form.getRawValue();
    const sourceId = mode === 'CARD' ? value.source : value.source;
    const amountMinor = parseMoneyToMinor(value.amount);
    const loadedAmountMinor = parseMoneyToMinor(value.walletLoadedAmount);
    const item = this.selected()?.item;
    if (!item || !sourceId || !amountMinor || !loadedAmountMinor || !value.walletDestination)
      return '';
    return JSON.stringify([
      mode,
      item.id,
      sourceId,
      amountMinor,
      value.transactionDate,
      item.eventTimeExplicit ? item.eventTime : '',
      item.reference ?? '',
      value.walletDestination,
      loadedAmountMinor,
    ]);
  }
  walletLoadingApproved(mode: 'CARD' | 'BANK'): boolean {
    return (
      !!this.walletLoadingApprovalKey() &&
      this.walletLoadingApprovalKey() === this.walletLoadingFingerprint(mode)
    );
  }
  walletLoadingFormValid(mode: 'CARD' | 'BANK'): boolean {
    const form = mode === 'CARD' ? this.editor : this.bankEditor;
    const value = form.getRawValue();
    const debit = parseMoneyToMinor(value.amount);
    const loaded = parseMoneyToMinor(value.walletLoadedAmount);
    return (
      this.consumerWallets.enabled() &&
      this.walletLoadingOptions(mode).some(
        (wallet) => wallet.value === value.walletDestination && !!wallet.value,
      ) &&
      !!value.source &&
      !!debit &&
      !!loaded &&
      (mode !== 'CARD' || this.selected()?.item?.kind !== 'PLUXEE_PURCHASE' || loaded === debit) &&
      !!this.walletLoadingFingerprint(mode)
    );
  }
  confirmWalletLoading(mode: 'CARD' | 'BANK', event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.walletLoadingApprovalKey.set(checked ? this.walletLoadingFingerprint(mode) : '');
  }
  walletLoadingSummary(mode: 'CARD' | 'BANK'): string {
    const form = mode === 'CARD' ? this.editor : this.bankEditor;
    const value = form.getRawValue();
    const sourceId = value.source;
    const debitMinor = parseMoneyToMinor(value.amount);
    const loadedMinor = parseMoneyToMinor(value.walletLoadedAmount);
    const wallet = this.consumerWallets
      .wallets()
      .find((item) => item.id === value.walletDestination);
    if (!sourceId || !debitMinor || !loadedMinor || !wallet)
      return 'Complete the source, wallet and both amounts.';
    const item = this.selected()?.item;
    const eventTime = item?.eventTimeExplicit ? item.eventTime : 'time unavailable';
    const merchant =
      mode === 'CARD'
        ? this.editor.controls.merchant.value
        : this.bankEditor.controls.description.value;
    return `${this.store.sourceDetail(sourceId)} debit ${this.money(debitMinor)} on ${this.dates.format(value.transactionDate)} at ${eventTime}; ${this.money(loadedMinor)} credited to ${wallet.nickname || wallet.customName || wallet.providerId} (${wallet.fastagSourceId ? 'FASTag' : 'wallet'}). Merchant: ${merchant || 'not supplied'}. Reference: ${item?.reference || 'not supplied'}.`;
  }
  setCardWalletLoading(enabled: boolean): void {
    this.editor.controls.walletLoading.setValue(enabled);
    this.walletLoadingApprovalKey.set('');
    if (enabled && this.selected()?.item?.kind === 'PLUXEE_PURCHASE')
      this.editor.controls.walletLoadedAmount.setValue(this.editor.controls.amount.value);
    if (!enabled) {
      this.editor.controls.walletDestination.setValue('');
      this.editor.controls.walletLoadedAmount.setValue('');
    }
  }
  setCardWalletLoadingFromEvent(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.setCardWalletLoading(event.target.checked);
  }
  bankPurposeOptions(): readonly AppSelectOption[] {
    const item = this.bankItem();
    if (!item) return [];
    return [
      { value: '', label: 'Choose how to record this message' },
      ...bankPurposes(item, this.store.bankCashTracking())
        .filter((purpose) => purpose !== 'WALLET_LOADING' || this.canOfferWalletLoading())
        .map((purpose) => ({
          value: purpose,
          label: BANK_PURPOSE_LABELS[purpose],
        })),
    ];
  }
  paymentMethodDetailOptions(method: string): readonly AppSelectOption[] {
    return getPaymentMethodDetailConfig(method)?.options ?? [];
  }
  paymentMethodDetailLabel(method: string): string {
    return getPaymentMethodDetailConfig(method)?.label ?? 'Payment method detail';
  }
  paymentMethodNeedsDetail(method: string): boolean {
    return !!getPaymentMethodDetailConfig(method);
  }
  paymentMethodDetailConfig(method: string) {
    return getPaymentMethodDetailConfig(method);
  }
  setCardPaymentMethod(method: string): void {
    this.editor.controls.paymentMethod.setValue(method);
    this.editor.controls.paymentMethodDetail.setValue('');
    this.editor.controls.paymentMethodCustom.setValue('');
  }
  setCardPaymentMethodDetail(detail: string): void {
    this.editor.controls.paymentMethodDetail.setValue(detail);
    this.editor.controls.paymentMethodCustom.setValue('');
  }
  clearCardPresetForCustomApp(): void {
    this.editor.controls.paymentMethodDetail.setValue('');
  }
  setBankPaymentMethod(method: string): void {
    this.bankEditor.controls.paymentMethod.setValue(method);
    this.bankEditor.controls.paymentMethodDetail.setValue('');
    this.bankEditor.controls.paymentMethodCustom.setValue('');
  }
  setBankPaymentMethodDetail(detail: string): void {
    this.bankEditor.controls.paymentMethodDetail.setValue(detail);
    this.bankEditor.controls.paymentMethodCustom.setValue('');
  }
  clearBankPresetForCustomApp(): void {
    this.bankEditor.controls.paymentMethodDetail.setValue('');
  }
  private annotationFrom(
    form: typeof this.editor | typeof this.bankEditor,
    context: SmsPaymentContext,
  ) {
    const value = form.getRawValue();
    return validateSmsPaymentAnnotation(
      {
        paymentMethod: value.paymentMethod,
        paymentMethodDetail: value.paymentMethodDetail,
        paymentMethodCustom: value.paymentMethodCustom,
        smsAdditionalComment: value.smsAdditionalComment,
      },
      context,
    );
  }
  bankSourceOptions(): readonly AppSelectOption[] {
    const item = this.bankItem();
    const matchCandidates = item
      ? matchingBankAccountCandidates(item, this.store.paymentSources())
      : [];
    const matches = new Set(
      matchCandidates.filter((source) => !source.archived).map((source) => source.id),
    );
    const ambiguous = matchCandidates.length > 1;
    return [
      { value: '', label: 'Select the bank account' },
      ...this.store.bankAccounts().map((source) => ({
        value: source.id,
        label: `${source.institution || 'Bank/UPI'} · ${source.nickname}${source.lastDigits ? ` · •••${source.lastDigits.slice(-3)}` : ''}`,
        detail: ambiguous
          ? 'Ambiguous suffix — archived or active accounts also match; choose explicitly'
          : matches.has(source.id)
            ? 'Matches the message suffix — verify before approval'
            : this.balanceDetail(source.id),
      })),
    ];
  }
  bankCounterpartyOptions(): readonly AppSelectOption[] {
    const settings = this.store.bankCashTracking();
    const item = this.bankItem();
    return [
      { value: '', label: 'Select the other account you own' },
      ...this.store
        .activePaymentSources()
        .filter(
          (source) =>
            isBankOrCash(source) &&
            source.id !== this.bankEditor.controls.source.value &&
            bankCashTracked(source, settings),
        )
        .map((source) => ({
          value: source.id,
          label: `${source.institution || 'Bank/UPI'} · ${source.nickname}${source.lastDigits ? ` · •••${source.lastDigits.slice(-3)}` : ''}`,
          detail:
            item?.counterpartyAccountDigits &&
            accountSuffixMatches(source.lastDigits, item.counterpartyAccountDigits)
              ? 'Matches the other account in the message — confirm you own it'
              : this.balanceDetail(source.id),
        })),
    ];
  }
  bankMatchOptions(): readonly AppSelectOption[] {
    this.bankEditorChanges();
    const item = this.bankItem();
    const value = this.bankEditor.getRawValue();
    if (!item || !value.purpose) return [];
    const amount = parseMoneyToMinor(value.amount) ?? item.amountMinor;
    const date = value.transactionDate || item.eventDate;
    const entries =
      value.purpose === 'CARD_SETTLEMENT'
        ? this.store
            .transactions()
            .filter(
              (entry) =>
                entry.type === 'PAYMENT' &&
                entry.amountMinor === amount &&
                this.store.cards().some((card) => card.id === entry.cardId) &&
                !this.store.fundingFor(entry.id) &&
                Math.abs(Date.parse(entry.transactionDate) - Date.parse(date)) <= 3 * 86400000,
            )
        : value.purpose === 'PURCHASE' || value.purpose === 'INCOME'
          ? bankExistingSuggestions(
              item,
              value.purpose === 'PURCHASE' ? 'PURCHASE' : 'CREDIT',
              value.source,
              this.store.transactions(),
              amount,
              date,
            )
          : [];
    return [
      { value: '', label: 'Create a new entry' },
      ...entries.map((entry) => ({
        value: entry.id,
        label: `${this.dates.format(entry.transactionDate)} · ${entry.merchant ?? entry.type} · ${this.money(entry.amountMinor)}`,
        detail: this.store.sourceDetail(entry.cardId),
      })),
    ];
  }
  bankTransferOptions(): readonly AppSelectOption[] {
    this.bankEditorChanges();
    const item = this.bankItem();
    const value = this.bankEditor.getRawValue();
    if (!item || value.purpose !== 'TRANSFER' || !value.source || !value.counterparty) return [];
    const debit = bankDirection(item) === 'DEBIT';
    const from = debit ? value.source : value.counterparty;
    const to = debit ? value.counterparty : value.source;
    const amount = parseMoneyToMinor(value.amount) ?? item.amountMinor;
    const date = value.transactionDate || item.eventDate;
    return [
      { value: '', label: 'Record a new transfer' },
      ...this.store
        .transfers()
        .filter(
          (transfer) =>
            transfer.fromSourceId === from &&
            transfer.toSourceId === to &&
            transfer.amountMinor === amount &&
            !(transfer.reference && item.reference && transfer.reference !== item.reference) &&
            ((!!transfer.reference && transfer.reference === item.reference) ||
              Math.abs(Date.parse(transfer.transferDate) - Date.parse(date)) <= 3 * 86400000),
        )
        .map((transfer) => ({
          value: transfer.id,
          label: `${transfer.transferDate} · ${this.money(transfer.amountMinor)}`,
          detail: transfer.reference
            ? `Same movement? Reference ${transfer.reference}`
            : 'Same accounts and amount',
        })),
    ];
  }
  bankCardOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Select the credit card that was paid' },
      ...this.store.alphabeticalActiveCards().map((card) => ({
        value: card.id,
        label: card.nickname,
        detail: `${card.issuerName} · ${card.lastDigits}`,
      })),
    ];
  }
  bankIdentity(): string {
    const item = this.bankItem();
    if (!item) return '';
    const bank = bankDisplayName(item.issuer) ?? 'Bank not identified';
    const account = item.accountDigits
      ? `A/c ${displayBankAccountSuffix(item.accountDigits)}`
      : 'Account not identified';
    const direction = bankDirection(item);
    return `${bank} · ${account} · ${
      direction === 'DEBIT'
        ? 'Money out'
        : direction === 'CREDIT'
          ? 'Money in'
          : 'Direction unknown'
    }`;
  }
  needsEnrollment(): boolean {
    const item = this.bankItem();
    return !!item?.accountDigits && !matchingBankAccounts(item, this.store.paymentSources()).length;
  }
  /** Date-only message on a day a selected balance was confirmed: the user must answer. */
  bankTimingNeeded(): boolean {
    this.bankEditorChanges();
    const item = this.bankItem();
    const value = this.bankEditor.getRawValue();
    if (!item || !value.purpose) return false;
    const date = value.transactionDate || item.eventDate;
    const time =
      item.eventTimeExplicit === true && date === item.eventDate ? item.eventTime : undefined;
    const settings = this.store.bankCashTracking();
    return [value.source, value.purpose === 'TRANSFER' ? value.counterparty : '']
      .filter(Boolean)
      .some((id) =>
        needsBaselineConfirmation(
          this.store.paymentSources().find((source) => source.id === id),
          settings,
          date,
          time,
        ),
      );
  }
  fundingTimingNeeded(): boolean {
    const item = this.selected()?.item;
    const value = this.editor.getRawValue();
    if (!item || !value.funding) return false;
    const date = value.transactionDate || item.eventDate;
    return needsBaselineConfirmation(
      this.store.paymentSources().find((source) => source.id === value.funding),
      this.store.bankCashTracking(),
      date,
      item.eventTimeExplicit === true && date === item.eventDate ? item.eventTime : undefined,
    );
  }
  selectedBankUntracked(): boolean {
    this.bankEditorChanges();
    const source = this.store
      .paymentSources()
      .find((item) => item.id === this.bankEditor.controls.source.value);
    return (
      !!source &&
      bankTrackingEnabled(this.store.bankCashTracking()) &&
      !bankCashTracked(source, this.store.bankCashTracking())
    );
  }
  readonly bankBalanceTrackingEnabled = computed(() =>
    bankTrackingEnabled(this.store.bankCashTracking()),
  );
  private balanceDetail(sourceId: string): string {
    const source = this.store.paymentSources().find((item) => item.id === sourceId);
    return source && bankCashTracked(source, this.store.bankCashTracking())
      ? `Balance ${this.money(source.balanceMinor)}`
      : 'Balance not tracked';
  }
  accountIdentifierLabel(mask?: string, suffix?: string): string {
    return displayBankAccountSuffix(suffix);
  }
  async enrollFromMessage(): Promise<void> {
    const item = this.bankItem();
    const candidate = this.selected();
    if (!item?.accountDigits || !candidate || this.saving()) return;
    if (!(await this.savePurchaseChoice(true))) return;
    await this.router.navigate(['/bank-activity'], {
      queryParams: { discoverCandidate: candidate.id },
    });
  }
  approveBankEvent(event: Event): void {
    event.preventDefault();
    const candidate = this.selected();
    if (!candidate || !this.canSubmitReview()) return;
    const value = this.bankEditor.getRawValue();
    const amount = parseMoneyToMinor(value.amount);
    if (!value.purpose) {
      this.error.set('Choose how to record this bank message.');
      return;
    }
    if (!value.source || !amount) {
      this.error.set('Choose the bank account and enter a positive amount.');
      return;
    }
    let annotation;
    try {
      annotation = this.annotationFrom(this.bankEditor, 'BANK');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Choose a valid payment method.');
      return;
    }
    this.commitReview(candidate, 'Approving SMS…', async () => {
      await this.sync.approveBank(candidate, {
        purpose: value.purpose as BankPurpose,
        sourceId: value.source,
        amountMinor: amount,
        description: value.description,
        transactionDate: value.transactionDate,
        categoryId: value.category,
        categoryOverridden: this.bankCategoryOverridden(),
        existingId: value.existing || undefined,
        counterpartySourceId: value.counterparty || undefined,
        existingTransferId: value.existingTransfer || undefined,
        cardId: value.card || undefined,
        allowSeparate: value.separate,
        splitTargetId: value.splitTarget || undefined,
        baselineTiming: value.timing || undefined,
        walletLoading:
          value.purpose === 'WALLET_LOADING'
            ? {
                walletId: value.walletDestination,
                loadedAmountMinor: parseMoneyToMinor(value.walletLoadedAmount) ?? 0,
              }
            : undefined,
        walletLoadingApproved: this.walletLoadingApproved('BANK'),
        ...annotation,
      });
      return this.sync.notice() || 'Bank event approved and saved.';
    });
  }
  bankSubmitLabel(): string {
    const value = this.bankEditor.getRawValue();
    if (value.existing || value.existingTransfer) return 'Link existing record';
    return value.purpose ? BANK_PURPOSE_LABELS[value.purpose] : 'Choose a purpose';
  }
  bankDeductionNotice(): string {
    this.bankEditorChanges();
    const value = this.bankEditor.getRawValue();
    const amount = parseMoneyToMinor(value.amount);
    if (value.purpose !== 'CARD_SETTLEMENT' || !value.source || !amount) return '';
    return `${this.money(amount)} will be deducted once from ${this.store.sourceDetail(value.source)}. The card payment reduces its outstanding and is not counted as spending.`;
  }
  setBankPurpose(value: string): void {
    this.bankEditor.patchValue({
      purpose: value as BankPurpose | '',
      existing: '',
      existingTransfer: '',
    });
    this.walletLoadingApprovalKey.set('');
    if (value !== 'WALLET_LOADING') {
      this.bankEditor.controls.walletDestination.setValue('');
      this.bankEditor.controls.walletLoadedAmount.setValue('');
    }
  }
  matchReason(candidate: SmsCandidate): string {
    if (candidate.item && suspectEvidence(candidate.item))
      return 'Possible statement or scheduled-charge misclassification. Recheck the original SMS before adding. If already imported, inspect and explicitly correct the linked transaction in Activity; no automatic reversal is made.';
    if (candidate.state === 'IMPORTED')
      return 'Added after your approval. View the recorded transaction; this suggestion cannot be imported again.';
    if (candidate.state === 'MATCHED_EXISTING' && candidate.item && ledgerType(candidate.item)) {
      const target = this.store
        .transactions()
        .find((entry) => entry.id === candidate.transactionId);
      if (!target)
        return 'Linked record unavailable. The original review decision is retained; inspect Activity before recording anything again.';
      if (
        candidate.item &&
        (!matchesTransactionType(target, ledgerType(candidate.item)) ||
          target.amountMinor !== candidate.item.amountMinor ||
          target.transactionDate !== candidate.item.eventDate)
      )
        return 'The current ledger differs from the SMS evidence. The original review decision is retained; compare its current details in Activity.';
    }
    if (
      candidate.state === 'MATCHED_EXISTING' &&
      candidate.decision &&
      !candidate.decision.startsWith('AUTO_EXISTING:')
    )
      return 'Explicitly matched to an existing record. Your review decision and recorded financial details are retained.';
    if (candidate.decision) return candidate.decision.replace(/^AUTO_EXISTING: /, '');
    if (!candidate.item) return '';
    if (isBankEvidence(candidate.item))
      return 'Bank alert · review to choose how it is recorded. Nothing is added automatically.';
    const match = matchExisting(
      candidate.item,
      this.store.cards(),
      this.store.paymentSources(),
      this.store.transactions(),
    );
    return match.confidence === 'HIGH_CONFIDENCE_EXISTING'
      ? 'An existing transaction may already cover this SMS. Confirm its link before adding another entry.'
      : match.confidence === 'NO_MATCH'
        ? ''
        : match.reason;
  }
  viewExisting(candidate: SmsCandidate): void {
    if (candidate.transactionId)
      void this.router.navigate(['/transactions'], {
        queryParams: { edit: candidate.transactionId },
      });
  }
  chooseInbox(state: string): void {
    this.state.set(state);
    if (state === 'ALL') this.hideAlreadyAdded.set(false);
    this.readFilter.set('ALL');
    this.applyFilters();
  }
  reevaluate(): void {
    void this.run(async () => {
      const before = this.sync.matchedTotal();
      await this.sync.refresh();
      const count = Math.max(0, this.sync.matchedTotal() - before);
      this.snackbar.show(
        `${count} already-recorded events linked. No transaction amounts or balances changed.`,
      );
    });
  }
  reparseSaved(): void {
    void this.run(async () => {
      await this.sync.recheckSaved();
      this.snackbar.show(this.sync.notice(), 'INFO', 6000);
    });
  }
  cleanEvidence(): void {
    void this.run(async () => {
      const count = await this.sync.cleanCompletedEvidence();
      this.snackbar.show(
        `${count} dismissed evidence payloads older than 90 days cleared. Deduplication history retained.`,
        'INFO',
        6000,
      );
    });
  }
  private readonly router = inject(Router);
  walletInfo(): ReturnType<typeof walletComparison> {
    const candidate = this.selected();
    const item = candidate?.item;
    const source = this.store
      .paymentSources()
      .find((source) => source.id === this.editor.controls.source.value);
    const amount = parseMoneyToMinor(this.editor.controls.amount.value);
    const date = this.editor.controls.transactionDate.value;
    const comparison =
      item && source
        ? walletComparison(
            { ...item, amountMinor: amount ?? item.amountMinor, eventDate: date || item.eventDate },
            source,
            this.store.transactions(),
            candidate?.transactionId ?? this.editor.controls.existing.value,
            this.store.paymentSources(),
          )
        : null;
    if (comparison && item && (amount !== item.amountMinor || date !== item.eventDate))
      return {
        ...comparison,
        canAdjust: false,
        automaticRepair: false,
        explanation: 'Restore the SMS amount and event date before using its reported balance.',
      };
    const choice = this.editor.controls.reconciliation.value;
    if (comparison && (choice === 'RETAIN_BALANCE' || choice === 'APPLY_EVENT')) {
      const expectedAfter =
        comparison.current +
        (choice === 'APPLY_EVENT' && !comparison.alreadyRecorded ? comparison.eventDelta : 0);
      return {
        ...comparison,
        expected: expectedAfter,
        expectedAfter,
        difference: comparison.reported - expectedAfter,
        canAdjust: false,
        automaticRepair: false,
        explanation:
          choice === 'RETAIN_BALANCE'
            ? 'You confirmed the event is already included. Approval will retain the saved balance.'
            : 'You confirmed the event has not affected funds. Approval will apply its amount once.',
      };
    }
    return comparison;
  }
  useReportedBalance(event: Event): void {
    if (event.target instanceof HTMLInputElement)
      this.editor.controls.reconciliation.setValue(
        event.target.checked ? 'ADJUST_BALANCE' : 'PENDING',
      );
  }
  updateMatchedBalance(): void {
    const candidate = this.selected();
    if (!candidate || !this.confirmBalance() || this.saving()) return;
    this.saving.set(true);
    void this.run(async () => {
      try {
        await this.sync.adjustMatchedBalance(candidate);
        this.confirmBalance.set(false);
        this.snackbar.show('Wallet balance updated from the verified SMS snapshot.');
      } finally {
        this.saving.set(false);
      }
    });
  }
  readonly accessTitle = computed(() => {
    if (this.sync.requestingPermission()) return 'Requesting permission';
    if (this.sync.changingSync()) return 'Updating sync…';
    const status = this.sync.status();
    if (!status) return 'Checking SMS access';
    if (status.permission === 'granted') return status.enabled ? 'Sync on' : 'Sync off';
    const labels: Record<string, string> = {
      'not requested': 'Not requested',
      denied: 'Denied',
      unavailable: 'Permission unavailable or restricted',
      revoked: 'Revoked after a previous grant',
      requesting: 'Requesting permission',
    };
    return labels[status.permission] ?? 'SMS access unavailable';
  });
  constructor() {
    const destroyRef = inject(DestroyRef);
    this.editor.valueChanges.pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
      this.walletLoadingApprovalKey.set('');
      this.fastagFundingApprovalKey.set('');
    });
    this.editor.controls.amount.valueChanges
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((value) => {
        if (
          this.selected()?.item?.kind === 'PLUXEE_PURCHASE' &&
          this.editor.controls.walletLoading.value
        )
          this.editor.controls.walletLoadedAmount.setValue(value, { emitEvent: false });
      });
    this.bankEditor.valueChanges
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe(() => this.walletLoadingApprovalKey.set(''));
    let restoredRequestedReview = false;
    effect(() => {
      if (!this.requestedReviewId || restoredRequestedReview) return;
      const candidate = this.sync.candidates().find((row) => row.id === this.requestedReviewId);
      if (!candidate) return;
      restoredRequestedReview = true;
      this.open(candidate);
    });
    effect((cleanup) => {
      this.editorChanges();
      this.bankEditorChanges();
      const candidate = this.selected();
      const item = candidate?.item;
      this.store.transactions();
      const available = this.reviewAvailable();
      const bank = !!this.bankItem();
      const form = bank ? this.bankEditor : this.editor;
      const value = form.getRawValue();
      this.splitProposal.set(null);
      if (
        !available ||
        !candidate ||
        !item ||
        !['PENDING', 'DEFERRED'].includes(candidate.state) ||
        !value.source ||
        value.transactionDate !== item.eventDate ||
        parseMoneyToMinor(value.amount) !== item.amountMinor ||
        (bank
          ? this.bankPurpose() !== 'PURCHASE'
          : !['PURCHASE', 'PLUXEE_PURCHASE'].includes(item.kind))
      )
        return;
      let retired = false;
      cleanup(() => {
        retired = true;
      });
      const generation = this.resumeGeneration;
      const current = () =>
        !retired &&
        this.ownsReview(candidate, generation) &&
        form.controls.source.value === value.source &&
        form.controls.amount.value === value.amount &&
        form.controls.transactionDate.value === value.transactionDate &&
        (!bank || this.bankEditor.controls.purpose.value === 'PURCHASE');
      void this.sync
        .splitSuggestion(candidate, value.source)
        .then((proposal) => {
          if (current()) this.splitProposal.set(proposal);
        })
        .catch(() => {
          if (current()) this.splitProposal.set(null);
        });
    });
    for (const [mode, form] of [
      ['CARD', this.editor],
      ['BANK', this.bankEditor],
    ] as const) {
      let identity = '';
      let wasPurchase = false;
      const changes: Observable<unknown> = form.valueChanges;
      changes.pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
        if (!this.hydratingReview) this.suggestReviewCategory();
        const value = form.getRawValue();
        const key = [
          value.source,
          value.amount,
          value.transactionDate,
          'purpose' in value ? value.purpose : '',
        ].join('|');
        const purchase = this.purchaseReviewActive(mode === 'BANK') || !!value.splitTarget;
        if (!this.hydratingReview && (purchase || wasPurchase) && key !== identity) {
          form.controls.existing.setValue('', { emitEvent: false });
          form.controls.separate.setValue(false, { emitEvent: false });
          form.controls.splitTarget.setValue('', { emitEvent: false });
        }
        identity = key;
        wasPurchase = purchase;
        if (!this.hydratingReview) this.reviewRevision++;
      });
      changes.pipe(debounceTime(250), takeUntilDestroyed(destroyRef)).subscribe(() => {
        void this.savePurchaseChoice(mode === 'BANK');
      });
      form.controls.existing.valueChanges.pipe(takeUntilDestroyed(destroyRef)).subscribe((id) => {
        if (id) form.controls.splitTarget.setValue('', { emitEvent: false });
      });
      form.controls.separate.valueChanges
        .pipe(takeUntilDestroyed(destroyRef))
        .subscribe((separate) => {
          if (separate) form.controls.splitTarget.setValue('', { emitEvent: false });
        });
    }
    inject(DestroyRef).onDestroy(() => {
      this.sync.candidates.set([]);
      this.clearReviewSession();
      this.text.reset();
    });
    effect((cleanup) => {
      const dialog = this.readDialog()?.nativeElement;
      if (!dialog) return;
      const releaseScroll = lockDocumentScroll();
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      cleanup(() => {
        releaseScroll();
        if (typeof dialog.close === 'function') dialog.close();
        const trigger = document.getElementById('mark-all-read') as HTMLButtonElement | null;
        if (trigger && !trigger.disabled) trigger.focus();
        else document.getElementById('sms-inbox-title')?.focus();
      });
    });
    effect((cleanup) => {
      const dialog = this.dialog()?.nativeElement;
      if (!dialog || !this.selected()) return;
      const releaseScroll = lockDocumentScroll();
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      queueMicrotask(() => {
        if (!dialog.isConnected) return;
        dialog.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
        dialog.scrollTop = this.reviewScroll;
      });
      cleanup(() => {
        releaseScroll();
        if (typeof dialog.close === 'function') dialog.close();
      });
    });
    effect(() => {
      const available = !this.sync.lock.locked() && this.sync.lock.foreground();
      if (available)
        untracked(() => {
          this.availabilityRefresh = this.refreshAvailableReview();
        });
      else {
        untracked(() => {
          const active = this.selected();
          if (active && !this.reviewSuspended()) {
            this.reviewScroll = this.dialog()?.nativeElement.scrollTop ?? 0;
            this.reviewRevision++;
            this.resumeGeneration++;
            this.suspendedReferences = this.reviewReferences(active);
            this.reviewSuspended.set(true);
            this.confirmBalance.set(false);
            this.walletLoadingApprovalKey.set('');
            this.fastagFundingApprovalKey.set('');
          }
        });
        this.confirmReadCount.set(null);
        this.sync.candidates.set([]);
        this.text.reset();
      }
    });
    effect(() => {
      const available = !this.sync.lock.locked() && this.sync.lock.foreground();
      const candidate = this.selected();
      if (!available || !candidate || !this.reviewSuspended() || this.saving()) return;
      untracked(() => void this.resumeReview(candidate, ++this.resumeGeneration));
    });
  }
  private readonly destroyRef = inject(DestroyRef);

  private refreshAvailableReview(): Promise<boolean> {
    return this.run(async () => {
      const filters = reviewFilters(await this.sync.loadReviewFilters());
      this.search.set(filters.search);
      this.sourceFilter.set(filters.source);
      this.kind.set(filters.kind);
      this.typeMode.set(filters.mode);
      this.multipleKinds.set(filters.kinds);
      this.multipleInitialized.set(filters.multipleInitialized);
      this.state.set(filters.state);
      this.from.set(filters.from);
      this.to.set(filters.to);
      this.readFilter.set(filters.read);
      this.hideAlreadyAdded.set(filters.hideAlreadyAdded);
      this.sortOrder.set(filters.sortOrder);
      if (this.entryPermissionPending) {
        this.entryPermissionPending = false;
        await this.sync.enterFromReview(this.range());
      }
      if (this.reviewSuspended()) await this.sync.refresh();
      else
        await this.foregroundWork.run(
          'Loading SMS Review…',
          () => this.sync.refresh(),
          this.destroyRef,
        );
    });
  }

  retrySuspendedReview(): void {
    const candidate = this.selected();
    if (
      !candidate ||
      !this.reviewSuspended() ||
      this.resumePending() ||
      this.sync.lock.locked() ||
      !this.sync.lock.foreground()
    )
      return;
    this.availabilityRefresh = this.refreshAvailableReview();
    void this.resumeReview(candidate, ++this.resumeGeneration);
  }

  discardSuspendedReview(): void {
    if (this.reviewSuspended() && !this.sync.lock.locked() && this.sync.lock.foreground())
      this.clearReviewSession();
  }

  private reviewReferences(candidate: SmsCandidate): readonly SmsReviewReference[] {
    const card = this.editor.getRawValue();
    const bank = this.bankEditor.getRawValue();
    const bankReview = isBankEvidence(candidate.item);
    const sources = bankReview
      ? { source: bank.source, card: bank.card, counterparty: bank.counterparty }
      : {
          source: card.source,
          funding: card.funding,
          fastagFundingSource: card.fastagFundingSource,
        };
    const references: SmsReviewReference[] = [];
    const transactionVersion = (id: string) =>
      reviewTransactionIdentity(this.store.transactions().find((row) => row.id === id));
    for (const [field, id] of Object.entries(sources)) {
      if (!id) continue;
      const card = this.store.cards().find((row) => row.id === id);
      const source = this.store.paymentSources().find((row) => row.id === id);
      references.push({
        field,
        id,
        kind: 'source',
        version: source
          ? reviewSourceIdentity(source)
          : card
            ? reviewCardIdentity(card)
            : undefined,
      });
    }

    const { walletDestination, splitTarget, source, existing } = bankReview ? bank : card;
    if (walletDestination)
      references.push({
        field: 'walletDestination',
        id: walletDestination,
        kind: 'wallet',
        sourceId: source,
        transactionDate: (bankReview ? bank : card).transactionDate,
      });
    if (splitTarget)
      references.push({ field: 'splitTarget', id: splitTarget, kind: 'split', sourceId: source });
    if (existing) {
      const settlement = bankReview && bank.purpose === 'CARD_SETTLEMENT';
      references.push({
        field: 'existing',
        id: existing,
        kind: 'transaction',
        sourceId: settlement ? bank.card || undefined : source,
        version: transactionVersion(existing),
        ...(settlement
          ? { transactionType: 'PAYMENT', unlinked: 'BANK_PAYMENT' }
          : bankReview
            ? { unlinked: 'BANK' }
            : {}),
      });
    }
    if (bankReview && bank.existingTransfer) {
      const transfer = this.store.transfers().find((row) => row.id === bank.existingTransfer);
      references.push({
        field: 'existingTransfer',
        id: bank.existingTransfer,
        kind: 'transfer',
        version: reviewTransferIdentity(transfer),
        amountMinor: parseMoneyToMinor(bank.amount) ?? undefined,
      });
    }
    if (!bankReview && card.relatedPurchase) {
      references.push({
        field: 'relatedPurchase',
        id: card.relatedPurchase,
        kind: 'transaction',
        sourceId: source,
        transactionType: 'PURCHASE',
        version: transactionVersion(card.relatedPurchase),
      });
    }
    if (!bankReview && card.fastagExistingFunding) {
      references.push({
        field: 'fastagExistingFunding',
        id: card.fastagExistingFunding,
        kind: 'transaction',
        sourceId: card.fastagFundingSource,
        version: transactionVersion(card.fastagExistingFunding),
        transactionType: 'PURCHASE',
        unlinked: 'FASTAG',
        amountMinor: parseMoneyToMinor(card.fastagDebitAmount) ?? undefined,
        transactionDate: candidate.item?.eventDate,
      });
    }
    const [evidenceKind, ...parts] = this.evidenceTarget.value.split(':');
    const evidenceId = parts.join(':');
    const amountMinor = candidate.item?.amountMinor;
    if (evidenceKind === 'TRANSACTION') {
      references.push({
        field: 'evidenceTarget',
        id: evidenceId,
        kind: 'transaction',
        version: transactionVersion(evidenceId),
        transactionType: 'PAYMENT',
        amountMinor,
      });
    } else if (evidenceKind === 'INSTALLMENT') {
      const installment = this.store.emiInstallments().find((row) => row.id === evidenceId);
      references.push({
        field: 'evidenceTarget',
        id: evidenceId,
        kind: 'installment',
        version: installment?.dueDate,
        amountMinor,
      });
    } else if (evidenceKind === 'LOAN') {
      const loan = this.store.loans().find((row) => row.id === evidenceId);
      references.push({
        field: 'evidenceTarget',
        id: evidenceId,
        kind: 'loan',
        version: loan?.status,
        amountMinor,
      });
    }
    return references;
  }

  private async resumeReview(candidate: SmsCandidate, generation: number): Promise<void> {
    const ownsResume = () =>
      this.resumeGeneration === generation &&
      this.selected() === candidate &&
      !this.sync.lock.locked() &&
      this.sync.lock.foreground();
    this.resumePending.set(true);
    this.resumeFailed.set(false);
    try {
      const refreshed = await this.availabilityRefresh;
      if (!ownsResume()) return;
      if (!refreshed) {
        this.resumeFailed.set(true);
        return;
      }
      const invalid = await this.sync.validateResumedReview(candidate, this.suspendedReferences);
      if (!ownsResume()) return;
      if (invalid === null) {
        this.clearReviewSession();
        this.notice.set('The saved SMS changed. Open the current item to review it again.');
        return;
      }
      if (invalid.length) {
        const getControl = (field: string) =>
          isBankEvidence(candidate.item) ? this.bankEditor.get(field) : this.editor.get(field);
        this.hydratingReview = true;
        try {
          for (const field of invalid) {
            const control = field === 'evidenceTarget' ? this.evidenceTarget : getControl(field);
            control?.setValue('');
          }
        } finally {
          this.hydratingReview = false;
        }
        this.invalidatedReviewFields.set([
          ...new Set([...this.invalidatedReviewFields(), ...invalid]),
        ]);
      }
      this.reviewSuspended.set(false);
      this.loadRelated(candidate);
    } catch {
      if (!ownsResume()) return;
      this.resumeFailed.set(true);
    } finally {
      if (this.resumeGeneration === generation) this.resumePending.set(false);
    }
  }

  private loadRelated(candidate: SmsCandidate): void {
    const generation = this.resumeGeneration;
    void this.sync
      .relatedFor(candidate)
      .then((related) => {
        if (this.ownsReview(candidate, generation)) this.related.set(related);
      })
      .catch(() => {
        if (this.ownsReview(candidate, generation)) this.related.set([]);
      });
  }

  clearReviewSession(): void {
    this.resumeGeneration++;
    this.reviewSession++;
    this.reviewRevision++;
    this.resumeFailed.set(false);
    this.resumePending.set(false);
    this.selected.set(null);
    this.reviewSuspended.set(false);
    this.reviewScroll = 0;
    this.suspendedReferences = [];
    this.invalidatedReviewFields.set([]);
    this.related.set([]);
    this.editor.reset();
    this.bankEditor.reset();
    this.evidenceTarget.reset();
    this.confirmBalance.set(false);
    this.walletLoadingApprovalKey.set('');
    this.fastagFundingApprovalKey.set('');
  }

  androidBack(event: Event): void {
    if (document.querySelector('app-select-picker dialog[open], app-date-picker .date-backdrop'))
      return;
    if (this.restoreFiltersConfirmation()) {
      event.preventDefault();
      this.cancelRestoreFilters();
      return;
    }
    if (this.candidateMenuId()) {
      event.preventDefault();
      this.closeCandidateMenu();
      return;
    }
    if (this.confirmReadCount() !== null) {
      event.preventDefault();
      this.confirmReadCount.set(null);
      return;
    }
    if (this.selected()) {
      event.preventDefault();
      this.closeEditor();
    }
  }
  trapFocus(event: KeyboardEvent): void {
    if (document.querySelector('app-select-picker dialog[open], app-date-picker .date-backdrop'))
      return;
    if (event.key !== 'Tab') return;
    const dialog = this.dialog()?.nativeElement;
    if (!dialog) return;
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, a[href], [tabindex="0"]',
      ),
    ].filter((control) => control.getClientRects().length > 0);
    const first = controls[0];
    const last = controls.at(-1);
    if (!first || !last) return;
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement?.id === 'sms-review-heading')
    ) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }
  setRange(event: Event): void {
    this.range.set(Number(this.value(event)));
  }
  money(value: number | undefined): string {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(
      (value ?? 0) / 100,
    );
  }
  date(value: number): string {
    return value
      ? this.dates.formatDateTime(new Date(value), { timeStyle: 'medium' })
      : 'Not completed';
  }
  dateTime(value: string): string {
    return Number.isFinite(Date.parse(value))
      ? this.dates.formatDateTime(new Date(value))
      : 'Date unavailable';
  }
  reviewTimestamp(candidate: SmsCandidate): CandidateTimestamp {
    const item = candidate.item;
    if (!item)
      return {
        datetime: candidate.eventAt,
        primaryLabel: 'Date and time',
        primaryValue: this.dateTime(candidate.eventAt),
      };

    const pasted = item.providerId === 'paste';
    const receivedAt = this.validInstant(item.receivedAt);
    const fallbackInstant = this.validInstant(item.eventAt);
    if (item.dateFallback) {
      const source = receivedAt ?? fallbackInstant;
      return {
        datetime: source?.toISOString() ?? item.eventAt,
        primaryLabel: 'Date and time',
        primaryValue: source ? this.formatInstant(source) : this.dateTime(item.eventAt),
        secondary: pasted
          ? 'Based on paste processing time'
          : 'Based on SMS received date and time',
      };
    }

    const date = this.calendarDateText(item.eventDate);
    if (item.eventTimeExplicit === true) {
      const time = this.wallTimeText(item.eventTime) ?? this.timeFromInstant(fallbackInstant);
      return {
        datetime: item.eventAt,
        primaryLabel: 'Transaction',
        primaryValue: time ? `${date} · ${time}` : date,
      };
    }

    let secondary: string | undefined;
    if (receivedAt) {
      const receiptLabel = pasted ? 'Processed at' : 'SMS received';
      const receiptDate = indiaTodayIso(receivedAt);
      const receiptValue =
        pasted || receiptDate !== item.eventDate
          ? this.formatInstant(receivedAt)
          : this.timeFromInstant(receivedAt);
      if (receiptValue) secondary = `${receiptLabel}: ${receiptValue}`;
    }
    return {
      datetime: item.eventDate,
      primaryLabel: 'Transaction date',
      primaryValue: date,
      secondary,
    };
  }
  label(value: string): string {
    return value
      .toLowerCase()
      .replaceAll('_', ' ')
      .replace(/^./, (letter) => letter.toUpperCase());
  }
  private validInstant(value: unknown): Date | undefined {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 8.64e15)
      return undefined;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date : undefined;
  }
  private readonly dates = inject(DateFormatService);
  private calendarDateText(value: string): string {
    return isCalendarDate(value) ? this.dates.format(value) : 'Date unavailable';
  }
  private formatInstant(value: Date): string {
    return this.dates.formatDateTime(value, { locale: 'en-US', timeZone: 'Asia/Kolkata' });
  }
  private timeFromInstant(value: Date | undefined): string | undefined {
    return value?.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'Asia/Kolkata',
    });
  }
  private wallTimeText(value: string | undefined): string | undefined {
    const match = /^(\d{1,2}):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?$/.exec(value ?? '');
    if (!match) return undefined;
    const date = new Date(Date.UTC(2000, 0, 1, Number(match[1]), Number(match[2])));
    return date.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
    });
  }
  private foregroundRequests = 0;
  async run(work: () => Promise<void>, ownsResult = () => true): Promise<boolean> {
    this.error.set('');
    this.foregroundRequests++;
    this.loading.set(true);
    try {
      await work();
      return true;
    } catch (error: unknown) {
      if (ownsResult() && this.sync.lock.foreground() && !this.sync.lock.locked()) {
        this.error.set(
          error instanceof Error ? error.message : 'The operation could not be verified.',
        );
        this.snackbar.show(this.error(), 'WARNING');
      }
      return false;
    } finally {
      this.loading.set(--this.foregroundRequests > 0);
    }
  }
  enable(): void {
    void this.run(() => this.sync.enable(this.range()));
  }
  toggleSync(event: Event): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    // Reflect confirmed native state, including a denied/failed request returning OFF.
    input.checked = this.sync.syncEnabled();
    if (enabled) this.enable();
    else this.disable();
  }
  refreshAccess(): void {
    if (!this.sync.lock.locked() && this.sync.lock.foreground())
      void this.run(() => this.sync.refreshAccess());
  }
  openSettings(): void {
    void this.run(() => this.sync.openSettings());
  }
  scan(rescanHistory = false): void {
    void this.run(() => this.sync.scan(rescanHistory));
  }
  disable(): void {
    void this.run(() => this.sync.disable());
  }
  cancel(): void {
    void this.run(() => this.sync.cancel());
  }
  paste(): void {
    void this.run(async () => {
      await this.sync.paste(this.text.value);
      this.text.reset();
    });
  }
  open(candidate: SmsCandidate): void {
    if (this.reviewSuspended()) return;
    this.reviewSession++;
    this.resumeGeneration++;
    this.reviewRevision++;
    this.invalidatedReviewFields.set([]);
    this.hydratingReview = true;
    this.cardCategoryOverridden.set(false);
    this.bankCategoryOverridden.set(false);
    this.confirmBalance.set(false);
    this.error.set('');
    this.notice.set('');
    this.reviewScroll = 0;
    this.reviewSuspended.set(false);
    this.selected.set(candidate);
    this.related.set([]);
    this.loadRelated(candidate);
    this.evidenceTarget.reset();
    if (isBankEvidence(candidate.item)) {
      const item = candidate.item;
      const settings = this.store.bankCashTracking();
      const sources = suggestedBankSources(item, this.store.paymentSources(), settings);
      const primaryBankId = this.store.bankAccounts().find((source) => source.isPrimaryBank)?.id;
      const purpose = defaultBankPurpose(item, settings);
      this.bankEditor.reset({
        purpose,
        source: sources.length === 1 ? sources[0] : (primaryBankId ?? ''),
        amount: String(item.amountMinor / 100),
        description: item.merchant ? merchantTitle(item, candidate.kind) : '',
        transactionDate: item.eventDate,
        category: 'other',
        existing: '',
        splitTarget: '',
        counterparty: '',
        existingTransfer: '',
        card: '',
        separate: false,
        timing: '',
        paymentMethod: 'NONE',
        paymentMethodDetail: '',
        paymentMethodCustom: '',
        smsAdditionalComment: '',
      });
    }
    this.editor.reset({
      source: candidate.item
        ? (() => {
            const identified = eligibleSources(
              candidate.item,
              this.store.cards(),
              this.store.paymentSources(),
            );
            const ids = creatableSources(
              candidate.item,
              this.store.cards(),
              this.store.paymentSources(),
            );
            return (
              (['IMPORTED', 'MATCHED_EXISTING'].includes(candidate.state)
                ? this.store.transactions().find((entry) => entry.id === candidate.transactionId)
                    ?.cardId
                : undefined) ?? (identified.length === 1 && ids.length === 1 ? ids[0] : '')
            );
          })()
        : '',
      amount: String((candidate.item?.amountMinor ?? 0) / 100),
      merchant: merchantTitle(candidate.item, candidate.kind),
      existing: '',
      splitTarget: '',
      reconciliation: 'PENDING',
      separate: false,
      statementDate: '',
      statementDue: '',
      transactionDate: candidate.item?.eventDate ?? '',
      category: 'other',
      relatedPurchase: '',
      funding: '',
      fundingTiming: '',
      paymentMethod: candidate.item?.paymentChannel === 'UPI' ? 'UPI' : 'NONE',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: '',
    });
    this.editor.controls.fastagFundingSource.setValue('');
    this.editor.controls.fastagDebitAmount.setValue('');
    this.editor.controls.fastagExistingFunding.setValue('');
    this.editor.controls.fastagIdentityConfirmed.setValue(false);
    this.fastagFundingApprovalKey.set('');
    this.hydratingReview = false;
    this.suggestReviewCategory();
    const revision = this.reviewRevision;
    if (!!(candidate.item && ledgerType(candidate.item)) || isBankEvidence(candidate.item))
      void this.restorePurchaseReview(candidate, revision);
    queueMicrotask(() => document.getElementById('sms-review-heading')?.focus());
  }
  closeEditor(): void {
    if (this.saving()) return;
    const id = this.selected()?.id;
    if (!id) return;
    void this.savePurchaseChoice(!!this.bankItem());
    this.clearReviewSession();
    queueMicrotask(() =>
      (
        document.getElementById(`review-${id}`) ?? document.getElementById('sms-inbox-title')
      )?.focus(),
    );
  }
  matches(): readonly { id: string; label: string }[] {
    this.editorChanges();
    const item = this.selected()?.item;
    if (item?.kind === 'PURCHASE' && this.editor.controls.source.value)
      return [
        ...new Map(
          [
            ...existingSuggestions(
              item,
              this.editor.controls.source.value,
              this.store.transactions(),
            ),
            ...existingSuggestions(
              item,
              this.editor.controls.source.value,
              this.store.transactions(),
              parseMoneyToMinor(this.editor.controls.amount.value) ?? -1,
              this.editor.controls.transactionDate.value,
            ),
          ].map((entry) => [entry.id, entry]),
        ).values(),
      ].map((entry) => ({ id: entry.id, label: entry.merchant ?? entry.type }));
    if (this.editor.controls.reconciliation.value === 'REPAIR_EXISTING')
      return this.store
        .transactions()
        .filter((t) => t.cardId === this.editor.controls.source.value && t.type === 'CREDIT')
        .map((t) => ({
          id: t.id,
          label: `${this.dates.format(t.transactionDate)} · ${t.merchant ?? t.type} · ${this.money(t.amountMinor)}`,
        }));
    if (item && !this.editor.controls.source.value) {
      const ids = matchExisting(
        item,
        this.store.cards(),
        this.store.paymentSources(),
        this.store.transactions(),
      ).transactionIds;
      return ids
        .flatMap((id) => this.store.transactions().filter((entry) => entry.id === id))
        .map((entry) => ({
          id: entry.id,
          label: `${this.dates.format(entry.transactionDate)} · ${entry.merchant ?? entry.type} · ${this.money(entry.amountMinor)} · ${this.store.sourceDetail(entry.cardId)}`,
        }));
    }
    return item
      ? [
          ...new Map(
            [
              ...existingSuggestions(
                item,
                this.editor.controls.source.value,
                this.store.transactions(),
              ),
              ...existingSuggestions(
                {
                  ...item,
                  amountMinor:
                    parseMoneyToMinor(this.editor.controls.amount.value) ?? item.amountMinor,
                  eventDate: this.editor.controls.transactionDate.value,
                },
                this.editor.controls.source.value,
                this.store.transactions(),
              ),
            ].map((transaction) => [transaction.id, transaction]),
          ).values(),
        ].map((t) => ({
          id: t.id,
          label: `${this.dates.format(t.transactionDate)} · ${t.merchant ?? t.type} · ${this.money(t.amountMinor)}`,
        }))
      : [];
  }
  chooseExisting(id: string): void {
    const entry = this.store.transactions().find((entry) => entry.id === id);
    if (!entry) return;
    this.editor.controls.source.setValue(entry.cardId);
    this.editor.controls.existing.setValue(entry.id);
    this.editor.controls.separate.setValue(false);
  }
  decide(candidate: SmsCandidate, state: 'REJECTED' | 'DEFERRED' | 'IGNORED' | 'PENDING'): void {
    if (this.saving() || !this.reviewAvailable()) return;
    const label =
      state === 'DEFERRED'
        ? 'Saving SMS for later…'
        : state === 'REJECTED'
          ? 'Rejecting SMS…'
          : 'Updating SMS review…';
    this.commitReview(candidate, label, async () => {
      if (state === 'DEFERRED' && this.selected() === candidate)
        await this.savePurchaseChoice(!!this.bankItem());
      const outcome = await this.sync.decide(candidate, state, candidate.state);
      if (outcome === 'unchanged')
        throw new Error(
          'The SMS was already updated. Review its current status before trying again.',
        );
      if (outcome === 'committed-refresh-failed')
        return 'The SMS decision was saved. Refresh the inbox to see it.';
      return state === 'DEFERRED'
        ? 'Suggestion saved for later.'
        : state === 'PENDING'
          ? 'Suggestion reopened.'
          : 'Suggestion ' + this.label(state).toLowerCase() + '.';
    });
  }

  private commitReview(
    candidate: SmsCandidate,
    label: string,
    commit: () => Promise<string>,
  ): void {
    if (this.saving()) return;
    const session = this.reviewSession;
    const ownsResult = () => this.reviewSession === session;
    this.saving.set(true);
    void this.run(
      () =>
        this.foregroundWork.run(label, async () => {
          try {
            const message = await commit();
            if (!ownsResult()) return;
            if (this.selected()?.id === candidate.id) this.clearReviewSession();
            if (this.sync.lock.foreground() && !this.sync.lock.locked()) {
              this.notice.set(message);
              this.snackbar.show(message);
            }
          } finally {
            this.saving.set(false);
          }
        }),
      ownsResult,
    );
  }

  approve(event: Event): void {
    event.preventDefault();
    const candidate = this.selected();
    if (!candidate || !this.canSubmitReview()) return;
    const value = this.editor.getRawValue();
    if (candidate.kind === 'FASTAG_TOPUP') {
      const debitAmountMinor = parseMoneyToMinor(value.fastagDebitAmount);
      if (!value.source || !value.fastagFundingSource || !debitAmountMinor) {
        this.error.set('Select the FASTag, funding source and positive debit amount.');
        return;
      }
      if (!this.fastagFundingApproved()) {
        this.error.set('Review and explicitly confirm the FASTag funding details.');
        return;
      }
      this.commitReview(candidate, 'Approving SMS…', async () => {
        await this.sync.approveFastagTopup(
          candidate,
          value.source,
          value.fastagFundingSource,
          debitAmountMinor,
          this.fastagFundingApproved(),
          value.fastagExistingFunding || undefined,
          value.fastagIdentityConfirmed,
          value.separate,
        );
        return this.sync.notice() || 'FASTag top-up approved and saved.';
      });
      return;
    }
    const amount = parseMoneyToMinor(value.amount);
    const statementDue = parseMoneyToMinor(value.statementDue);
    if (value.reconciliation === 'FULLY_PAID' && statementDue === null) {
      this.error.set('Enter a valid original statement due amount.');
      return;
    }
    if (!this.editor.valid || !amount) {
      this.error.set('Choose a source and enter a positive amount.');
      return;
    }
    if (
      value.walletLoading &&
      (!this.walletLoadingFormValid('CARD') || !this.walletLoadingApproved('CARD'))
    ) {
      this.error.set('Review and explicitly approve the Wallet Loading summary before saving.');
      return;
    }
    let annotation;
    try {
      annotation = this.annotationFrom(this.editor, 'CARD');
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Choose a valid payment method.');
      return;
    }
    this.commitReview(candidate, 'Approving SMS…', async () => {
      await this.sync.approve(
        candidate,
        value.source,
        amount,
        value.merchant,
        value.existing,
        value.reconciliation,
        value.separate,
        value.statementDate,
        statementDue ?? 0,
        {
          transactionDate: value.transactionDate,
          categoryId: value.category,
          categoryOverridden: this.cardCategoryOverridden(),
          relatedTransactionId: value.relatedPurchase || undefined,
          fundingSourceId: value.funding || undefined,
          fundingTiming: value.fundingTiming || undefined,
          splitTargetId: value.splitTarget || undefined,
          walletLoading: value.walletLoading
            ? {
                walletId: value.walletDestination,
                loadedAmountMinor: parseMoneyToMinor(value.walletLoadedAmount) ?? 0,
              }
            : undefined,
          walletLoadingApproved: value.walletLoading ? this.walletLoadingApproved('CARD') : false,
          fastagIdentityConfirmed: value.fastagIdentityConfirmed,
          ...annotation,
        },
      );
      return this.sync.notice() || 'Transaction approved and saved.';
    });
  }
  readonly evidenceTarget = new FormControl('', { nonNullable: true });
  escape(): void {
    if (document.querySelector('app-select-picker dialog[open], app-date-picker .date-backdrop'))
      return;
    if (this.restoreFiltersConfirmation()) this.cancelRestoreFilters();
    else if (this.candidateMenuId()) this.closeCandidateMenu();
    else if (this.confirmReadCount() !== null) this.confirmReadCount.set(null);
    else this.closeEditor();
  }
  toggleCandidateMenu(id: string, event: MouseEvent): void {
    event.stopPropagation();
    if (this.candidateMenuId() === id) this.closeCandidateMenu(false);
    else {
      const trigger = event.currentTarget;
      if (!(trigger instanceof HTMLElement)) return;
      const rect = trigger.getBoundingClientRect();
      const candidate = this.visible().find((item) => item.id === id);
      const itemCount =
        candidate &&
        (candidate.state === 'MATCHED_EXISTING' || candidate.state === 'IMPORTED') &&
        candidate.transactionId
          ? 3
          : 2;
      const menuHeight = itemCount * CANDIDATE_MENU_ITEM_HEIGHT + 10;
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = document.documentElement.clientHeight || window.innerHeight;
      const sideGap = 8;
      const menuWidth = Math.min(CANDIDATE_MENU_WIDTH, Math.max(0, viewportWidth - sideGap * 2));
      const spaceBelow = viewportHeight - rect.bottom - sideGap;
      const opensUp = spaceBelow < menuHeight && rect.top > spaceBelow;
      this.candidateMenuPosition.set({
        left: Math.min(
          Math.max(sideGap, rect.right - menuWidth),
          viewportWidth - menuWidth - sideGap,
        ),
        top: opensUp
          ? Math.max(sideGap, rect.top - menuHeight - 4)
          : Math.min(viewportHeight - sideGap, rect.bottom + 4),
        opensUp,
      });
      this.candidateMenuId.set(id);
      queueMicrotask(() =>
        document.querySelector<HTMLElement>(`#candidate-menu-${id} [role='menuitem']`)?.focus(),
      );
    }
  }
  closeCandidateMenu(restoreFocus = true): void {
    const id = this.candidateMenuId();
    if (!id) return;
    this.candidateMenuId.set(null);
    this.candidateMenuPosition.set(null);
    if (restoreFocus)
      queueMicrotask(() => document.getElementById(`candidate-menu-trigger-${id}`)?.focus());
  }
  reviewFromMenu(candidate: SmsCandidate): void {
    this.closeCandidateMenu(false);
    this.swipeReview(candidate);
  }
  viewExistingFromMenu(candidate: SmsCandidate): void {
    this.closeCandidateMenu(false);
    this.viewExisting(candidate);
  }
  markReadFromMenu(candidate: SmsCandidate): void {
    this.closeCandidateMenu(false);
    this.markRead(candidate);
  }
  markRead(candidate: SmsCandidate): void {
    void this.run(async () => {
      await this.sync.markRead(candidate.id, !candidate.readAt);
      this.snackbar.show(candidate.readAt ? 'Marked as unread' : 'Marked as read', 'INFO', 5000, {
        label: 'Undo',
        run: () => {
          void this.run(() => this.sync.markRead(candidate.id, !!candidate.readAt));
        },
      });
    });
  }
  swipeReview(candidate: SmsCandidate): void {
    if (
      (candidate.state === 'MATCHED_EXISTING' || candidate.state === 'IMPORTED') &&
      candidate.transactionId
    )
      this.viewExisting(candidate);
    else this.open(candidate);
  }
  swipeRead(candidate: SmsCandidate): void {
    if (this.loading()) return;
    void this.run(async () => {
      const dismissal = await this.sync.dismiss(candidate.id);
      if (!dismissal) return;
      this.snackbar.show('SMS suggestion dismissed', 'INFO', 7000, {
        label: 'Undo',
        run: () => {
          void this.run(() => this.sync.undoDismissal(dismissal));
        },
      });
    });
  }
  requestMarkAllRead(): void {
    if (this.loading() || this.sync.markingRead()) return;
    void this.run(async () => {
      await this.sync.refresh();
      const count = this.sync.unreadTotal();
      if (!count) this.snackbar.show('No unread suggestions.', 'INFO');
      else this.confirmReadCount.set(count);
    });
  }
  confirmMarkAllRead(): void {
    if (this.confirmReadCount() === null || this.sync.markingRead()) return;
    this.confirmReadCount.set(null);
    void this.run(async () => {
      const count = await this.sync.markAllRead();
      this.snackbar.show(
        `${count} saved SMS suggestion${count === 1 ? '' : 's'} marked as read.`,
        'INFO',
      );
    });
  }
  evidenceTargets(): readonly { id: string; label: string }[] {
    return [
      ...this.store
        .transactions()
        .filter((t) => t.type === 'PAYMENT')
        .map((t) => ({
          id: `TRANSACTION:${t.id}`,
          label: `Existing payment · ${this.store.sourceDetail(t.cardId)} · ${this.dates.format(t.transactionDate)} · ${this.money(t.amountMinor)}`,
        })),
      ...this.store
        .emiInstallments()
        .filter((i) => !i.paid && i.id)
        .map((i) => ({
          id: `INSTALLMENT:${i.id}`,
          label: `EMI ${i.installmentNumber} · ${this.dates.format(i.dueDate)} · ${this.money(i.totalMinor)}`,
        })),
      ...this.store.loans().map((loan) => ({
        id: `LOAN:${loan.id}`,
        label: `Loan · ${loan.name} · ${this.money(loan.installmentMinor)}`,
      })),
    ];
  }
  confirmEvidence(): void {
    const candidate = this.selected();
    const [kind, ...ids] = this.evidenceTarget.value.split(':');
    if (
      !candidate ||
      !this.canSubmitReview() ||
      !['TRANSACTION', 'INSTALLMENT', 'LOAN'].includes(kind)
    )
      return;
    this.commitReview(candidate, 'Confirming SMS evidence…', async () => {
      await this.sync.reconcileEvidence(
        candidate,
        ids.join(':'),
        kind as 'TRANSACTION' | 'INSTALLMENT' | 'LOAN',
      );
      return 'Existing payment or EMI match confirmed.';
    });
  }
}
