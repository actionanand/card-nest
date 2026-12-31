import { LoadingService, loadingOperation } from '../../core/services/loading.service';
import { DOCUMENT } from '@angular/common';
import { CommittedSaveRefreshError } from '../../core/services/committed-save-refresh-error';
import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  ADD_ON_RELATIONSHIPS,
  AddOnCardProfile,
  AddOnRelationship,
  CardBenefit,
  CardImportantLink,
  CardNetwork,
  CreditCard,
} from '../../core/models/domain';
import {
  daysBetween,
  estimatedGracePeriod,
  gracePeriodBreakdown,
  paymentDueDate,
  paymentWindowDays,
  statementDateFor,
  toIsoDate,
} from '../../core/services/billing-cycle';
import { CardNestStore } from '../../core/services/card-nest-store';
import { formatMoney, parseMoneyToMinor } from '../../core/services/money';
import { SensitiveCardDataService } from '../../core/services/sensitive-card-data.service';
import { SnackbarService } from '../../core/services/snackbar.service';
import { UiPreferencesService } from '../../core/services/ui-preferences.service';
import { CardNetworkLogo } from '../../shared/card-network-logo';
import { AppIcon } from '../../shared/app-icon';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';
import { DateFormatService } from '../../core/services/date-format.service';
import { CardExpiryService } from '../../core/services/card-expiry.service';
import { DeviceCalendarClock } from '../../core/services/device-date';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { ProfileModal } from '../../shared/profile-modal';

type PaymentMode = 'DUE' | 'OUTSTANDING' | 'CUSTOM';
type ArchiveAction = 'ARCHIVE' | 'RESTORE';
type AddOnProfileAction = 'ARCHIVE' | 'RESTORE' | 'DELETE';
const MAX_ADD_ON_PROFILES = 5;

interface CardFilterTotal {
  readonly label: string;
  readonly amount: number;
  readonly currencyCode: string;
  readonly count: number;
}

interface AddOnCardRow {
  readonly primaryCard: CreditCard;
  readonly profile: AddOnCardProfile;
}

@Component({
  selector: 'app-cards-page',
  imports: [
    ReactiveFormsModule,
    CardNetworkLogo,
    RouterLink,
    AppIcon,
    ConfirmationDialog,
    AppSelectPicker,
    ProfileModal,
  ],
  templateUrl: './cards.html',
  styleUrl: './cards.scss',
  host: {
    '(document:keydown.escape)': 'closeForm()',
    '(document:click)': 'closeMenuFromOutside($event)',
  },
})
export class CardsPage {
  readonly foregroundWork = inject(LoadingService);
  readonly store = inject(CardNestStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly secrets = inject(SensitiveCardDataService);
  private readonly snackbar = inject(SnackbarService);
  private readonly document = inject(DOCUMENT);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly dates = inject(DateFormatService);
  private readonly cardExpiry = inject(CardExpiryService);
  private readonly calendarClock = inject(DeviceCalendarClock);
  private readonly uiPreferences = inject(UiPreferencesService);
  private readonly requestedEditId = this.route.snapshot.queryParamMap.get('edit');
  private requestedEditHandled = false;
  readonly showForm = signal(this.route.snapshot.queryParamMap.get('add') === 'true');
  readonly editingId = signal<string | null>(null);
  readonly selectedCardId = signal<string | null>(this.route.snapshot.queryParamMap.get('open'));
  readonly showAddOnCards = signal(false);
  readonly showArchivedAddOn = signal(false);
  readonly addOnProfileName = signal('');
  readonly addOnProfileDigits = signal('');
  readonly addOnProfileRelationship = signal<AddOnRelationship | ''>('');
  readonly addOnProfileNetwork = signal<CardNetwork>('VISA');
  readonly editingAddOnProfileId = signal<string | null>(null);
  readonly editingAddOnCardId = signal<string | null>(null);
  readonly addOnProfileFormOpen = signal(false);
  readonly addOnEditingCard = computed(
    () => this.store.cards().find((card) => card.id === this.editingAddOnCardId()) ?? null,
  );
  readonly addOnProfileError = signal<string | null>(null);
  readonly showArchived = signal(false);
  readonly actionMenuId = signal<string | null>(null);
  readonly actionMenuOpensUp = signal(false);
  readonly deleteCandidate = signal<CreditCard | null>(null);
  readonly archiveCandidate = signal<{ card: CreditCard; action: ArchiveAction } | null>(null);
  readonly addOnAction = signal<{
    card: CreditCard;
    profile: AddOnCardProfile;
    action: AddOnProfileAction;
  } | null>(null);
  readonly addOnActionSaving = signal(false);
  readonly addOnActionError = signal<string | null>(null);
  readonly addOnRenewalCandidate = signal<{ card: CreditCard; profile: AddOnCardProfile } | null>(
    null,
  );
  readonly pendingAddOnRestore = signal<{ cardId: string; profileId: string } | null>(null);
  readonly paymentCard = signal<CreditCard | null>(null);
  readonly paymentMode = signal<PaymentMode>('CUSTOM');
  readonly paymentAmount = signal('');
  readonly paymentError = signal<string | null>(null);
  readonly paymentConfirmationOpen = signal(false);
  readonly paymentFundingSourceId = signal('');
  readonly paymentSaving = signal(false);
  readonly paymentFundingOptions = computed<readonly AppSelectOption[]>(() => [
    { value: '', label: 'Do not deduct from a bank account' },
    ...this.store.cardSettlementFundingAccounts().map((source) => ({
      value: source.id,
      label: this.store.sourceDetail(source.id),
      detail: `Balance ${this.money(source.balanceMinor ?? 0, 'INR')}`,
    })),
  ]);
  paymentFundingLabel(): string {
    const id = this.paymentFundingSourceId();
    return id ? this.store.sourceDetail(id) : '';
  }
  readonly search = signal('');
  readonly formError = signal<string | null>(null);
  readonly draftBenefits = signal<readonly CardBenefit[]>([]);
  readonly descriptionEditorHtml = signal<SafeHtml>(this.richHtml(''));
  readonly benefitEditorHtml = signal<SafeHtml>(this.richHtml(''));
  readonly richTextColour = signal('#28684e');
  readonly richHighlightColour = signal('#fff0a8');
  readonly colourPalette = signal<{
    control: 'notes' | 'benefitNote';
    command: 'foreColor' | 'hiliteColor';
  } | null>(null);
  readonly paletteDraft = signal('#28684e');
  readonly customPaletteOpen = signal(false);
  readonly paletteHue = signal(150);
  readonly paletteSaturation = signal(62);
  readonly paletteBrightness = signal(41);
  readonly paletteColours = [
    '#14261e',
    '#28684e',
    '#4fa27d',
    '#4f86c6',
    '#6d7f99',
    '#8c6bb1',
    '#cf6075',
    '#df7865',
    '#e3a64f',
    '#c9a52f',
    '#fff0a8',
    '#ffffff',
  ];
  readonly expandedBenefitId = signal<string | null>(null);
  readonly revealedCardId = signal<string | null>(null);
  readonly revealedNumber = signal('');
  readonly revealedCvv = signal('');
  readonly cardFilter = this.uiPreferences.cardsFilter;
  readonly cardSort = this.uiPreferences.cardsSort;
  readonly dueBillGeneratedOnly = this.uiPreferences.cardsDueBillGeneratedOnly;
  readonly helpOpen = signal(false);
  private readonly linkGroupPalette = [
    '#e5484d',
    '#f5a524',
    '#3e63dd',
    '#8e4ec6',
    '#e93d82',
    '#12a594',
    '#d6409f',
    '#5746af',
    '#0091ff',
    '#f76808',
    '#30a46c',
    '#aa5b00',
  ];
  readonly linkGroupColours = computed(() => {
    const ids = [
      ...new Set(
        this.store
          .cards()
          .filter((card) => !card.deletedAt && card.relationshipGroupId)
          .map((card) => card.relationshipGroupId as string),
      ),
    ].sort();
    const map = new Map<string, string>();
    ids.forEach((id, index) =>
      map.set(id, this.linkGroupPalette[index % this.linkGroupPalette.length]),
    );
    return map;
  });
  private readonly richTextRanges = new Map<'notes' | 'benefitNote', Range>();
  readonly visibleCards = computed(() =>
    this.store
      .cards()
      .filter((card) => !card.deletedAt)
      .filter((card) => (this.showArchived() ? card.archived : !card.archived))
      .filter((card) => this.matchesFilter(card))
      .filter((card) => this.matchesSearch(card))
      .sort((a, b) => this.compareCards(a, b)),
  );
  readonly activeCardTotal = computed(
    () => this.store.cards().filter((card) => !card.deletedAt && !card.archived).length,
  );
  readonly archivedCardTotal = computed(
    () => this.store.cards().filter((card) => !card.deletedAt && card.archived).length,
  );
  readonly addOnProfileTotal = computed(() =>
    this.store.cards().reduce((total, card) => total + (card.addOnProfiles?.length ?? 0), 0),
  );
  readonly visibleAddOnProfiles = computed<readonly AddOnCardRow[]>(() => {
    const term = this.search().trim().toLocaleLowerCase();
    return this.store
      .cards()
      .flatMap((primaryCard) =>
        (primaryCard.addOnProfiles ?? []).map((profile) => ({ primaryCard, profile })),
      )
      .filter(
        ({ primaryCard, profile }) =>
          !term ||
          primaryCard.nickname.toLocaleLowerCase().includes(term) ||
          profile.name.toLocaleLowerCase().includes(term) ||
          (profile.relationship ?? 'Other').toLocaleLowerCase().includes(term) ||
          (profile.network ?? primaryCard.network)
            .replaceAll('_', ' ')
            .toLocaleLowerCase()
            .includes(term) ||
          !!profile.lastDigits?.includes(term),
      )
      .sort(
        (left, right) =>
          left.primaryCard.nickname.localeCompare(right.primaryCard.nickname) ||
          left.profile.name.localeCompare(right.profile.name),
      );
  });
  readonly activeAddOnProfiles = computed(() =>
    this.visibleAddOnProfiles().filter(({ profile }) => !profile.archived && !profile.deletedAt),
  );
  readonly archivedAddOnProfiles = computed(() =>
    this.visibleAddOnProfiles().filter(({ profile }) => profile.archived || !!profile.deletedAt),
  );
  readonly filteredActiveCardCount = computed(
    () =>
      this.store
        .cards()
        .filter((card) => !card.deletedAt && !card.archived)
        .filter((card) => this.matchesFilter(card))
        .filter((card) => this.matchesSearch(card)).length,
  );
  readonly filteredArchivedCardCount = computed(
    () =>
      this.store
        .cards()
        .filter((card) => !card.deletedAt && card.archived)
        .filter((card) => this.matchesFilter(card))
        .filter((card) => this.matchesSearch(card)).length,
  );
  readonly cardFilterTotal = computed<CardFilterTotal | null>(() => {
    const filter = this.cardFilter();
    if (this.showArchived() || this.showAddOnCards() || (filter !== 'DUE' && filter !== 'FEE'))
      return null;

    const cards = this.visibleCards();
    if (filter === 'DUE') {
      const payableCards = cards.filter((card) => this.dueAmount(card) > 0);
      return {
        label: 'Total statement due',
        amount: payableCards.reduce((total, card) => total + this.dueAmount(card), 0),
        currencyCode: payableCards[0]?.currencyCode ?? cards[0]?.currencyCode ?? 'INR',
        count: payableCards.length,
      };
    }

    const feeCards = cards.filter((card) => card.annualFeeEnabled && card.annualFee);
    return {
      label: 'Total annual fees',
      amount: feeCards.reduce((total, card) => total + (card.annualFee?.amountMinor ?? 0), 0),
      currencyCode: feeCards[0]?.currencyCode ?? cards[0]?.currencyCode ?? 'INR',
      count: feeCards.length,
    };
  });
  readonly selectedCard = computed(
    () => this.store.cards().find((card) => card.id === this.selectedCardId()) ?? null,
  );
  readonly editingCard = computed(
    () => this.store.cards().find((card) => card.id === this.editingId()) ?? null,
  );
  readonly networks: readonly { value: CardNetwork; label: string }[] = [
    { value: 'VISA', label: 'Visa' },
    { value: 'MASTERCARD', label: 'Mastercard' },
    { value: 'RUPAY', label: 'RuPay' },
    { value: 'AMERICAN_EXPRESS', label: 'American Express' },
    { value: 'DISCOVER', label: 'Discover' },
    { value: 'DINERS_CLUB', label: 'Diners Club' },
    { value: 'JCB', label: 'JCB' },
    { value: 'UNIONPAY', label: 'UnionPay' },
    { value: 'OTHER', label: 'Other' },
  ];
  readonly months = Array.from({ length: 12 }, (_, index) => index + 1);
  readonly years = Array.from(
    { length: 2100 - new Date().getFullYear() + 1 },
    (_, index) => new Date().getFullYear() + index,
  );
  readonly days = Array.from({ length: 31 }, (_, index) => index + 1);
  readonly networkOptions: readonly AppSelectOption[] = this.networks;
  readonly addOnRelationshipOptions: readonly AppSelectOption[] = [
    { value: '', label: 'Choose relationship' },
    ...ADD_ON_RELATIONSHIPS.map((relationship) => ({ value: relationship, label: relationship })),
  ];
  readonly addOnNetworkOptions: readonly AppSelectOption[] = this.networkOptions;
  readonly globalNetworkOptions: readonly AppSelectOption[] = [
    { value: 'SAME', label: 'Same as card network' },
    ...this.networks,
  ];
  readonly expiryMonthOptions: readonly AppSelectOption[] = [
    { value: '', label: 'Month' },
    ...this.months.map((month) => ({ value: String(month), label: this.twoDigit(month) })),
  ];
  readonly expiryYearOptions: readonly AppSelectOption[] = [
    { value: '', label: 'Year' },
    ...this.years.map((year) => ({ value: String(year), label: String(year) })),
  ];
  readonly statementDayOptions: readonly AppSelectOption[] = this.days.map((day) => ({
    value: String(day),
    label: `Day ${day}`,
  }));
  readonly cardFilterOptions: readonly AppSelectOption[] = [
    { value: 'ALL', label: 'All cards' },
    { value: 'DUE', label: 'Incoming payment due' },
    { value: 'GRACE', label: 'Longest grace period' },
    { value: 'FEE', label: 'Annual fee due' },
    { value: 'EXPIRING', label: 'Expiring soon' },
  ];
  readonly dueScopeOptions: readonly AppSelectOption[] = [
    { value: 'GENERATED', label: 'Bill generated only' },
    { value: 'ALL', label: 'All with a balance' },
  ];
  readonly dueSortOptions: readonly AppSelectOption[] = [
    { value: 'DUE_SOON', label: 'Nearest due first' },
    { value: 'NAME', label: 'Card name (A–Z)' },
  ];
  readonly graceSortOptions: readonly AppSelectOption[] = [
    { value: 'GRACE_LONGEST', label: 'Longest grace first' },
    { value: 'NAME', label: 'Card name (A–Z)' },
  ];
  readonly renewalMonthOptions: readonly AppSelectOption[] = this.months.map((month) => ({
    value: String(month),
    label: String(month),
  }));
  readonly renewalDayOptions: readonly AppSelectOption[] = this.days.map((day) => ({
    value: String(day),
    label: String(day),
  }));
  readonly waiverPeriodOptions: readonly AppSelectOption[] = [
    { value: 'ANNIVERSARY', label: 'Card anniversary' },
    { value: 'CALENDAR', label: 'Calendar year' },
    { value: 'FINANCIAL', label: 'Financial year' },
    { value: 'CUSTOM', label: 'Custom issuer period' },
  ];
  readonly form = new FormGroup({
    nickname: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(40)],
    }),
    issuerName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(80)],
    }),
    lastDigits: new FormControl('', {
      nonNullable: true,
    }),
    network: new FormControl<CardNetwork>('VISA', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    globalNetwork: new FormControl<'SAME' | CardNetwork>('SAME', { nonNullable: true }),
    isVirtual: new FormControl(false, { nonNullable: true }),
    subtype: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(60)] }),
    cardholderName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
    fullNumber: new FormControl('', { nonNullable: true }),
    cvv: new FormControl('', { nonNullable: true }),
    expiryMonth: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(1),
      Validators.max(12),
    ]),
    expiryYear: new FormControl<number | null>(null, [
      Validators.required,
      Validators.min(1900),
      Validators.max(2100),
    ]),
    statementDay: new FormControl(15, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(31)],
    }),
    excludeStatementDayTransactions: new FormControl(true, { nonNullable: true }),
    daysAfterStatement: new FormControl(20, {
      nonNullable: true,
      validators: [Validators.required, Validators.min(1), Validators.max(60)],
    }),
    creditLimit: new FormControl('', { nonNullable: true }),
    annualFeeEnabled: new FormControl(false, { nonNullable: true }),
    annualFeeAmount: new FormControl('', { nonNullable: true }),
    renewalMonth: new FormControl(1, { nonNullable: true }),
    renewalDay: new FormControl(1, { nonNullable: true }),
    waiverThreshold: new FormControl('', { nonNullable: true }),
    waiverPeriod: new FormControl<'ANNIVERSARY' | 'CALENDAR' | 'FINANCIAL' | 'CUSTOM'>(
      'ANNIVERSARY',
      {
        nonNullable: true,
      },
    ),
    notes: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(5000)] }),
    emergencyPhones: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(300), Validators.pattern(/^[+\d\s(),-]*$/)],
    }),
    supportEmails: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(500)],
    }),
    importantLinks: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(1000)],
    }),
    benefitName: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(40)] }),
    benefitNote: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(1500)],
    }),
    relationshipGroup: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
  });

  setNetwork(value: string): void {
    this.form.controls.network.setValue(value as CardNetwork);
    this.form.controls.network.markAsDirty();
    this.networkChanged();
  }

  setGlobalNetwork(value: string): void {
    this.form.controls.globalNetwork.setValue(value as 'SAME' | CardNetwork);
    this.form.controls.globalNetwork.markAsDirty();
  }

  setExpiryMonth(value: string): void {
    this.form.controls.expiryMonth.setValue(value ? Number(value) : null);
    this.form.controls.expiryMonth.markAsDirty();
    this.form.controls.expiryMonth.markAsTouched();
  }

  setExpiryYear(value: string): void {
    this.form.controls.expiryYear.setValue(value ? Number(value) : null);
    this.form.controls.expiryYear.markAsDirty();
    this.form.controls.expiryYear.markAsTouched();
  }

  setStatementDay(value: string): void {
    this.form.controls.statementDay.setValue(Number(value));
    this.form.controls.statementDay.markAsDirty();
  }

  setRelationshipGroup(value: string): void {
    this.form.controls.relationshipGroup.setValue(value);
    this.form.controls.relationshipGroup.markAsDirty();
  }

  relationshipOptions(): readonly AppSelectOption[] {
    return [
      { value: '', label: 'Not linked' },
      ...this.linkableCards().map((card) => ({
        value: card.id,
        label: card.nickname,
        detail: `${card.lastDigits} · ${card.network.replace('_', ' ')}${card.archived ? ' · Archived' : ''}`,
      })),
    ];
  }

  setRenewalMonth(value: string): void {
    this.form.controls.renewalMonth.setValue(Number(value));
    this.form.controls.renewalMonth.markAsDirty();
  }

  setRenewalDay(value: string): void {
    this.form.controls.renewalDay.setValue(Number(value));
    this.form.controls.renewalDay.markAsDirty();
  }

  setWaiverPeriod(value: string): void {
    this.form.controls.waiverPeriod.setValue(
      value as 'ANNIVERSARY' | 'CALENDAR' | 'FINANCIAL' | 'CUSTOM',
    );
    this.form.controls.waiverPeriod.markAsDirty();
  }

  constructor() {
    effect(() => {
      if (!this.requestedEditId || this.requestedEditHandled) return;
      const card = this.store.cards().find((item) => item.id === this.requestedEditId);
      if (!card) return;
      this.requestedEditHandled = true;
      queueMicrotask(() => this.edit(card));
    });
  }

  money(value: number, currency: string): string {
    return formatMoney(value, currency);
  }
  twoDigit(value: number): string {
    return value.toString().padStart(2, '0');
  }
  grace(card: CreditCard): number {
    return estimatedGracePeriod(card);
  }
  graceLabel(card: CreditCard): string {
    const grace = gracePeriodBreakdown(card);
    return `${grace.totalDays} days (${grace.statementDays} + ${grace.paymentDays})`;
  }
  dueTone(days: number): string {
    if (days < 0) return 'overdue';
    if (days <= 3) return 'urgent';
    if (days <= 8) return 'soon';
    return 'comfortable';
  }
  /** Contextual chip for the active card-view filter (due countdown, grace days, or expiry). */
  filterChip(card: CreditCard): { label: string; tone: string } | null {
    if (card.archived) return null;
    const filter = this.cardFilter();
    if (filter === 'DUE') {
      const due = this.store.cardBillingDue(card.id);
      const days = this.cardDueDays(card);
      return due.amountMinor > 0
        ? {
            label: this.uiPreferences.dueLabel(days, due.dueDates),
            tone: days === null ? 'comfortable' : this.dueTone(days),
          }
        : { label: 'No due', tone: 'comfortable' };
    }
    if (filter === 'GRACE') {
      const grace = this.grace(card);
      return { label: `${grace} ${grace === 1 ? 'day' : 'days'} grace`, tone: 'grace' };
    }
    if (filter === 'EXPIRING') return this.expiryChip(card);
    return null;
  }
  private expiryChip(card: CreditCard): { label: string; tone: string } | null {
    if (!card.expiryMonth || !card.expiryYear) return null;
    const expiry = this.cardExpiry.date(card.expiryYear, card.expiryMonth);
    const days = daysBetween(new Date(), expiry);
    const tone = days < 0 ? 'overdue' : days <= 30 ? 'urgent' : days <= 90 ? 'soon' : 'comfortable';
    const label =
      days < 0
        ? 'Expired'
        : days <= 45
          ? `${days} ${days === 1 ? 'day' : 'days'} left`
          : `${Math.round(days / 30)} months left`;
    return { label, tone };
  }
  /** A stable colour for the card's linked-card group, or null when the card is standalone. */
  linkGroupColour(card: CreditCard): string | null {
    return card.relationshipGroupId
      ? (this.linkGroupColours().get(card.relationshipGroupId) ?? null)
      : null;
  }
  utilisation(card: CreditCard): number {
    return card.creditLimitMinor
      ? Math.max(0, Math.round((this.store.cardOutstanding(card.id) / card.creditLimitMinor) * 100))
      : 0;
  }
  expiry(card: CreditCard): string {
    return card.expiryMonth && card.expiryYear
      ? `${String(card.expiryMonth).padStart(2, '0')}/${String(card.expiryYear).slice(-2)}`
      : 'Not set';
  }
  private calendarDate(): Date {
    return new Date(this.calendarClock.calendar().dateIso + 'T00:00:00');
  }
  nextStatement(card: CreditCard): Date {
    return statementDateFor(this.calendarDate(), card.statementDay);
  }
  currentStatement(card: CreditCard): Date | null {
    const billed = this.store.cardBillingDue(card.id);
    if (!billed.amountMinor) return this.nextStatement(card);
    return billed.statementDate ? new Date(billed.statementDate + 'T00:00:00') : null;
  }
  billIsDue(card: CreditCard): boolean {
    return this.dueAmount(card) > 0;
  }

  private cardDueDays(card: CreditCard): number | null {
    const due = this.store.cardBillingDue(card.id);
    return due.dueDate
      ? daysBetween(new Date(due.calendarDate + 'T00:00:00'), new Date(due.dueDate + 'T00:00:00'))
      : null;
  }

  dueStatusLabel(card: CreditCard): string {
    return this.uiPreferences.dueLabel(
      this.cardDueDays(card),
      this.store.cardBillingDue(card.id).dueDates,
    );
  }

  dueDateLabel(card: CreditCard): string {
    const due = this.store.cardBillingDue(card.id);
    if (!due.amountMinor) return this.date(paymentDueDate(this.nextStatement(card), card));
    return (
      due.dueDates.map((date) => this.dates.format(date)).join(' · ') || 'Check card statement'
    );
  }
  statementCountdown(card: CreditCard): string {
    if (this.billIsDue(card)) {
      const statement = this.currentStatement(card);
      return statement
        ? 'Bill generated on ' + this.date(statement)
        : 'Billed balance across statements';
    }
    const days = Math.max(0, daysBetween(new Date(), this.nextStatement(card)));
    return days === 0
      ? 'Bill generates today'
      : `Bill generates in ${days} ${days === 1 ? 'day' : 'days'}`;
  }
  date(value: Date | null): string {
    return value ? this.dates.format(value) : 'Multiple statements';
  }
  dueAmount(card: CreditCard): number {
    return this.store.cardDueAmount(card.id);
  }
  availableCredit(card: CreditCard): number {
    return Math.max(0, (card.creditLimitMinor ?? 0) - this.store.cardOutstanding(card.id));
  }
  paymentStatus(card: CreditCard): string {
    const value = this.store.cardOutstanding(card.id);
    return value < 0
      ? 'Advance credit'
      : value === 0
        ? 'Fully paid'
        : (this.cardDueDays(card) ?? 0) < 0
          ? 'Overdue'
          : 'Payment pending';
  }
  isAmex(): boolean {
    return this.form.controls.network.value === 'AMERICAN_EXPRESS';
  }
  digitsLabel(): string {
    return this.isAmex() ? 'Last five digits' : 'Last four digits';
  }
  updateSearch(event: Event): void {
    this.search.set((event.target as HTMLInputElement).value);
  }
  digitsOnly(event: Event, control: 'lastDigits' | 'cvv'): void {
    const input = event.target as HTMLInputElement;
    const limit = control === 'lastDigits' ? (this.isAmex() ? 5 : 4) : this.isAmex() ? 4 : 3;
    const value = input.value.replace(/\D/g, '').slice(0, limit);
    input.value = value;
    this.form.controls[control].setValue(value);
    if (control === 'lastDigits') this.form.controls.fullNumber.setErrors(null);
  }
  formatCardNumberInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const digits = input.value.replace(/\D/g, '').slice(0, this.isAmex() ? 15 : 16);
    const formatted = this.formatCardNumber(digits, this.form.controls.network.value);
    input.value = formatted;
    this.form.controls.fullNumber.setValue(formatted);
    const expectedLength = this.isAmex() ? 15 : 16;
    if (digits.length === expectedLength) {
      const finalDigitCount = this.isAmex() ? 5 : 4;
      this.form.controls.lastDigits.setValue(digits.slice(-finalDigitCount));
      this.form.controls.lastDigits.setErrors(null);
    }
    this.form.controls.fullNumber.setErrors(null);
    this.formError.set(null);
  }
  formatCardNumber(value: string, network: CardNetwork): string {
    const digits = value.replace(/\D/g, '');
    const groups = network === 'AMERICAN_EXPRESS' ? [4, 6, 5] : [4, 4, 4, 4];
    const parts: string[] = [];
    let offset = 0;
    for (const size of groups) {
      const part = digits.slice(offset, offset + size);
      if (part) parts.push(part);
      offset += size;
    }
    return parts.join('-');
  }

  selectCard(card: CreditCard): void {
    this.actionMenuId.set(null);
    this.hideRevealedSecrets();
    this.expandedBenefitId.set(null);
    this.selectedCardId.set(this.selectedCardId() === card.id ? null : card.id);
  }
  showCardArchive(archived: boolean): void {
    this.showArchived.set(archived);
    this.showAddOnCards.set(false);
    this.selectedCardId.set(null);
    this.hideRevealedSecrets();
    this.expandedBenefitId.set(null);
  }
  showAddOnProfileTab(): void {
    this.showArchived.set(false);
    this.showAddOnCards.set(true);
    this.showArchivedAddOn.set(false);
    this.selectedCardId.set(null);
    this.hideRevealedSecrets();
    this.expandedBenefitId.set(null);
  }
  addOnCardsEnabled(card: CreditCard): boolean {
    return card.addOnCardsEnabled ?? !!card.addOnProfiles?.length;
  }
  addOnProfileCount(card: CreditCard): number {
    return (card.addOnProfiles ?? []).filter((profile) => !profile.deletedAt).length;
  }
  primaryExpiryCurrentOrLater(card: CreditCard): boolean {
    if (!card.expiryMonth || !card.expiryYear) return false;
    const currentMonth = this.calendarClock.calendar().dateIso.slice(0, 7);
    return `${card.expiryYear}-${String(card.expiryMonth).padStart(2, '0')}` >= currentMonth;
  }
  primaryCardExpiryPassed(card: CreditCard): boolean {
    return !!card.expiryMonth && !!card.expiryYear && !this.primaryExpiryCurrentOrLater(card);
  }
  @loadingOperation('Saving Add-On card preference…')
  async setAddOnCardsEnabled(card: CreditCard, event: Event): Promise<void> {
    if (card.archived || card.deletedAt) return;
    const enabled = (event.target as HTMLInputElement).checked;
    const timestamp = new Date().toISOString();
    try {
      await this.store.updateCardAndWait({
        ...card,
        addOnCardsEnabled: enabled,
        updatedAt: timestamp,
      });
    } catch (error: unknown) {
      (event.target as HTMLInputElement).checked = this.addOnCardsEnabled(card);
      this.snackbar.show(
        error instanceof Error ? error.message : 'Unable to update the card.',
        'WARNING',
      );
      return;
    }
    if (!enabled && this.editingAddOnCardId() === card.id) this.cancelAddOnProfileEdit();
  }
  addOnRelationship(profile: AddOnCardProfile): string {
    return profile.relationship ?? 'Other';
  }
  addOnNetwork(card: CreditCard, profile: AddOnCardProfile): string {
    return (profile.network ?? card.network).replaceAll('_', ' ');
  }
  viewAddOnTransactions(row: AddOnCardRow): void {
    this.actionMenuId.set(null);
    void this.router.navigate(['/transactions'], {
      queryParams: { source: `add-on:${row.profile.id}` },
    });
  }
  toggleAddOnActionMenu(event: MouseEvent, row: AddOnCardRow): void {
    this.toggleActionMenu(event, `addon:${row.profile.id}`);
  }
  openAdd(): void {
    this.showArchived.set(false);
    this.showAddOnCards.set(false);
    this.editingId.set(null);
    this.resetForm();
    this.draftBenefits.set([]);
    this.descriptionEditorHtml.set(this.richHtml(''));
    this.benefitEditorHtml.set(this.richHtml(''));
    this.showForm.set(true);
  }
  editAddOnProfile(card: CreditCard, profile: AddOnCardProfile): void {
    if (card.archived || card.deletedAt || profile.archived || profile.deletedAt) return;
    this.editingAddOnCardId.set(card.id);
    this.addOnProfileFormOpen.set(true);
    this.editingAddOnProfileId.set(profile.id);
    this.addOnProfileName.set(profile.name);
    this.addOnProfileDigits.set(profile.lastDigits ?? '');
    this.addOnProfileRelationship.set(profile.relationship ?? 'Other');
    this.addOnProfileNetwork.set(profile.network ?? card.network);
    this.addOnProfileError.set(null);
  }
  cancelAddOnProfileEdit(): void {
    if (this.addOnActionSaving()) return;
    this.addOnProfileFormOpen.set(false);
    this.editingAddOnCardId.set(null);
    this.editingAddOnProfileId.set(null);
    this.addOnProfileName.set('');
    this.addOnProfileDigits.set('');
    this.addOnProfileRelationship.set('');
    this.addOnProfileNetwork.set('VISA');
    this.addOnProfileError.set(null);
  }
  @loadingOperation('Saving Add-On card…')
  async saveAddOnProfile(card: CreditCard): Promise<void> {
    const name = this.addOnProfileName().trim();
    const enteredDigits = this.addOnProfileDigits().trim();
    const lastDigits = enteredDigits.replace(/\D/g, '');
    const relationship = this.addOnProfileRelationship();
    const profiles = card.addOnProfiles ?? [];
    const editingId = this.editingAddOnProfileId();
    const existing = profiles.find((profile) => profile.id === editingId);
    if (card.archived || card.deletedAt) {
      this.addOnProfileError.set('Restore the primary card before changing profiles.');
      return;
    }
    if (
      !this.addOnCardsEnabled(card) ||
      name.length < 1 ||
      name.length > 50 ||
      !relationship ||
      (enteredDigits !== '' && !/^\d{4}$/.test(lastDigits))
    ) {
      this.addOnProfileError.set(
        !this.addOnCardsEnabled(card)
          ? 'Enable Add-On cards before adding or editing profiles.'
          : 'Choose a relationship, enter a cardholder name, and enter exactly four digits if provided.',
      );
      return;
    }
    if (editingId && (!existing || this.editingAddOnCardId() !== card.id)) {
      this.addOnProfileError.set('This Add-On profile is no longer available.');
      return;
    }
    if (!editingId && profiles.filter((item) => !item.deletedAt).length >= MAX_ADD_ON_PROFILES) {
      this.addOnProfileError.set(
        `A primary card can have up to ${MAX_ADD_ON_PROFILES} Add-On profiles.`,
      );
      return;
    }
    const timestamp = new Date().toISOString();
    const profile: AddOnCardProfile = existing
      ? {
          ...existing,
          name,
          relationship,
          network: this.addOnProfileNetwork() || card.network,
          lastDigits: lastDigits || undefined,
          updatedAt: timestamp,
        }
      : {
          id: crypto.randomUUID(),
          name,
          relationship,
          network: this.addOnProfileNetwork() || card.network,
          lastDigits: lastDigits || undefined,
          archived: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
    try {
      await this.store.updateCardAndWait({
        ...card,
        addOnProfiles: existing
          ? profiles.map((item) => (item.id === profile.id ? profile : item))
          : [...profiles, profile],
        updatedAt: timestamp,
      });
    } catch (error: unknown) {
      this.addOnProfileError.set(
        error instanceof Error ? error.message : 'Unable to save the Add-On card.',
      );
      return;
    }
    this.cancelAddOnProfileEdit();
    this.snackbar.show(existing ? 'Add-On profile updated.' : 'Add-On profile added.');
  }
  openAddOnProfile(card: CreditCard): void {
    if (!this.addOnCardsEnabled(card) || card.archived || card.deletedAt) return;
    this.editingAddOnCardId.set(card.id);
    this.editingAddOnProfileId.set(null);
    this.addOnProfileName.set('');
    this.addOnProfileDigits.set('');
    this.addOnProfileRelationship.set('');
    this.addOnProfileNetwork.set(card.network);
    this.addOnProfileError.set(null);
    this.addOnProfileFormOpen.set(true);
  }
  setAddOnProfileRelationship(value: string): void {
    if (value === '') {
      this.addOnProfileRelationship.set('');
      return;
    }
    if (ADD_ON_RELATIONSHIPS.includes(value as AddOnRelationship))
      this.addOnProfileRelationship.set(value as AddOnRelationship);
  }
  setAddOnProfileNetwork(value: string): void {
    if (this.networks.some((network) => network.value === value))
      this.addOnProfileNetwork.set(value as CardNetwork);
  }
  setAddOnProfileDigits(value: string): void {
    this.addOnProfileDigits.set(value.replace(/\D/g, '').slice(0, 4));
  }
  requestAddOnProfileAction(
    card: CreditCard,
    profile: AddOnCardProfile,
    action: AddOnProfileAction,
  ): void {
    if (card.deletedAt || profile.deletedAt) return;
    this.actionMenuId.set(null);
    if (action === 'ARCHIVE' && (card.archived || profile.archived)) return;
    if (action === 'RESTORE' && !profile.archived) return;
    if (action === 'RESTORE' && !card.archived && !this.primaryExpiryCurrentOrLater(card)) {
      this.addOnRenewalCandidate.set({ card, profile });
      return;
    }
    this.addOnActionError.set(null);
    this.addOnAction.set({ card, profile, action });
  }
  cancelAddOnAction(): void {
    if (this.addOnActionSaving()) return;
    this.addOnAction.set(null);
    this.addOnActionError.set(null);
  }
  @loadingOperation('Updating add-on card…')
  async confirmAddOnAction(): Promise<void> {
    const candidate = this.addOnAction();
    if (!candidate || this.addOnActionSaving()) return;
    if (candidate.action === 'RESTORE') {
      if (candidate.card.archived || candidate.card.deletedAt) {
        this.addOnActionError.set(
          'Restore the primary card explicitly before restoring this Add-On profile.',
        );
        return;
      }
      if (!this.primaryExpiryCurrentOrLater(candidate.card)) {
        this.addOnAction.set(null);
        this.addOnRenewalCandidate.set(candidate);
        return;
      }
    }
    this.addOnActionSaving.set(true);
    this.addOnActionError.set(null);
    try {
      if (candidate.action === 'DELETE') {
        await this.store.deleteAddOnProfile(candidate.card.id, candidate.profile.id);
        this.snackbar.show(
          'Add-On profile removed. Existing transactions and the primary card were kept.',
        );
      } else {
        await this.store.setAddOnProfileArchived(
          candidate.card.id,
          candidate.profile.id,
          candidate.action === 'ARCHIVE',
        );
        this.snackbar.show(
          candidate.action === 'ARCHIVE' ? 'Add-On profile archived.' : 'Add-On profile restored.',
        );
      }
      this.addOnAction.set(null);
      if (!this.addOnProfileTotal()) this.showAddOnCards.set(false);
    } catch (error: unknown) {
      this.addOnActionError.set(
        error instanceof Error ? error.message : 'Add-On profile could not be updated.',
      );
    } finally {
      this.addOnActionSaving.set(false);
    }
  }
  cancelAddOnRenewal(): void {
    this.addOnRenewalCandidate.set(null);
    this.pendingAddOnRestore.set(null);
  }
  beginAddOnExpiryRenewal(): void {
    const candidate = this.addOnRenewalCandidate();
    if (!candidate || candidate.card.archived || candidate.card.deletedAt) return;
    this.pendingAddOnRestore.set({ cardId: candidate.card.id, profileId: candidate.profile.id });
    this.addOnRenewalCandidate.set(null);
    this.edit(candidate.card);
  }
  edit(card: CreditCard): void {
    if (card.archived) return;
    this.showArchived.set(false);
    this.showAddOnCards.set(false);
    const linkedCard = this.relatedCardFor(card);
    this.editingId.set(card.id);
    this.form.reset({
      nickname: card.nickname,
      issuerName: card.issuerName,
      lastDigits: card.lastDigits,
      network: card.network,
      globalNetwork: card.globalNetwork ?? 'SAME',
      isVirtual: card.isVirtual ?? false,
      subtype: card.subtype ?? '',
      cardholderName: card.cardholderName ?? '',
      fullNumber: '',
      cvv: '',
      expiryMonth: card.expiryMonth ?? null,
      expiryYear: card.expiryYear ?? null,
      statementDay: card.statementDay,
      excludeStatementDayTransactions: card.excludeStatementDayTransactions !== false,
      daysAfterStatement: paymentWindowDays(card),
      creditLimit: card.creditLimitMinor === undefined ? '' : String(card.creditLimitMinor / 100),
      annualFeeEnabled: card.annualFeeEnabled,
      annualFeeAmount: card.annualFee ? String(card.annualFee.amountMinor / 100) : '',
      renewalMonth: card.annualFee?.renewalMonth ?? 1,
      renewalDay: card.annualFee?.renewalDay ?? 1,
      waiverThreshold: card.annualFee?.waiverThresholdMinor
        ? String(card.annualFee.waiverThresholdMinor / 100)
        : '',
      waiverPeriod: card.annualFee?.waiverPeriod ?? 'ANNIVERSARY',
      notes: card.notes ?? '',
      emergencyPhones: card.emergencyPhones.join(', '),
      supportEmails: card.supportEmails.join(', '),
      importantLinks: (card.importantLinks ?? [])
        .map((link) => `${link.label} | ${link.url}`)
        .join('\n'),
      benefitName: '',
      benefitNote: '',
      relationshipGroup: linkedCard?.id ?? '',
    });
    this.draftBenefits.set(card.benefits ?? []);
    this.descriptionEditorHtml.set(this.richHtml(card.notes ?? ''));
    this.benefitEditorHtml.set(this.richHtml(''));
    this.showForm.set(true);
    globalThis.scrollTo?.({ top: 0, behavior: 'smooth' });
  }
  closeForm(): void {
    if (this.actionMenuId()) {
      this.actionMenuId.set(null);
      return;
    }
    if (this.addOnProfileFormOpen()) {
      this.cancelAddOnProfileEdit();
      return;
    }
    if (this.addOnAction()) {
      this.cancelAddOnAction();
      return;
    }
    if (this.deleteCandidate()) {
      this.deleteCandidate.set(null);
      return;
    }
    if (this.archiveCandidate()) {
      this.archiveCandidate.set(null);
      return;
    }
    if (this.paymentConfirmationOpen()) {
      this.paymentConfirmationOpen.set(false);
      return;
    }
    if (this.paymentCard()) {
      this.paymentCard.set(null);
      return;
    }
    this.pendingAddOnRestore.set(null);
    this.showForm.set(false);
    this.editingId.set(null);
    this.resetForm();
    this.formError.set(null);
  }
  networkChanged(): void {
    this.form.controls.lastDigits.setValue('');
    this.form.controls.lastDigits.markAsUntouched();
    const fullNumber = this.form.controls.fullNumber.value;
    if (fullNumber) {
      const digits = fullNumber.replace(/\D/g, '').slice(0, this.isAmex() ? 15 : 16);
      this.form.controls.fullNumber.setValue(
        this.formatCardNumber(digits, this.form.controls.network.value),
      );
      if (digits.length === (this.isAmex() ? 15 : 16)) {
        this.form.controls.lastDigits.setValue(digits.slice(this.isAmex() ? -5 : -4));
      }
    }
    this.form.controls.fullNumber.setErrors(null);
  }

  issuerChanged(): void {
    const selectedCardId = this.form.controls.relationshipGroup.value;
    if (!selectedCardId) return;
    const selectedCard = this.store.cards().find((card) => card.id === selectedCardId);
    if (
      !selectedCard ||
      this.normaliseIssuer(selectedCard.issuerName) !==
        this.normaliseIssuer(this.form.controls.issuerName.value)
    ) {
      this.form.controls.relationshipGroup.setValue('');
    }
  }

  linkableCards(): readonly CreditCard[] {
    const issuer = this.normaliseIssuer(this.form.controls.issuerName.value);
    if (!issuer) return [];
    return this.store
      .cards()
      .filter(
        (card) =>
          !card.deletedAt &&
          card.id !== this.editingId() &&
          this.normaliseIssuer(card.issuerName) === issuer,
      )
      .sort((left, right) => left.nickname.localeCompare(right.nickname));
  }

  addBenefit(): void {
    const name = this.form.controls.benefitName.value.trim();
    const note = this.sanitizedRichText(this.form.controls.benefitNote.value);
    if (!name) return;
    const existing = this.draftBenefits().find(
      (benefit) => benefit.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (existing) {
      this.form.controls.benefitName.setErrors({ duplicate: true });
      return;
    }
    this.draftBenefits.update((benefits) => [
      ...benefits,
      { id: crypto.randomUUID(), name, note: this.hasRichText(note) ? note : undefined },
    ]);
    this.form.controls.benefitName.reset('');
    this.form.controls.benefitNote.reset('');
    this.benefitEditorHtml.set(this.richHtml(''));
  }

  removeBenefit(benefitId: string): void {
    this.draftBenefits.update((benefits) => benefits.filter((benefit) => benefit.id !== benefitId));
  }

  @loadingOperation('Saving card…')
  async save(): Promise<void> {
    this.formError.set(null);
    this.form.markAllAsTouched();
    const value = this.form.getRawValue();
    const existing = this.store.cards().find((card) => card.id === this.editingId());
    const expectedDigits = value.network === 'AMERICAN_EXPRESS' ? 5 : 4;
    const fullNumber = value.fullNumber.replace(/\D/g, '');
    const lastDigits = fullNumber ? fullNumber.slice(-expectedDigits) : value.lastDigits;
    this.form.controls.lastDigits.setValue(lastDigits);
    this.form.controls.lastDigits.setErrors(null);
    if (!new RegExp(`^\\d{${expectedDigits}}$`).test(lastDigits)) {
      this.form.controls.lastDigits.setErrors({ cardDigits: true });
    }
    const parsedCreditLimit = value.creditLimit ? parseMoneyToMinor(value.creditLimit) : undefined;
    const annualFeeAmount = value.annualFeeAmount
      ? parseMoneyToMinor(value.annualFeeAmount)
      : undefined;
    const waiverThreshold = value.waiverThreshold
      ? parseMoneyToMinor(value.waiverThreshold)
      : undefined;
    if (parsedCreditLimit === null || (parsedCreditLimit !== undefined && parsedCreditLimit <= 0))
      this.form.controls.creditLimit.setErrors({ money: true });
    if (value.annualFeeEnabled && (!annualFeeAmount || annualFeeAmount < 1))
      this.form.controls.annualFeeAmount.setErrors({ money: true });
    if (waiverThreshold === null || (waiverThreshold !== undefined && waiverThreshold <= 0))
      this.form.controls.waiverThreshold.setErrors({ money: true });
    const cvv = value.cvv.replace(/\D/g, '');
    const validFullNumber = value.network === 'AMERICAN_EXPRESS' ? /^\d{15}$/ : /^\d{16}$/;
    const validCvv = value.network === 'AMERICAN_EXPRESS' ? /^\d{4}$/ : /^\d{3}$/;
    this.form.controls.fullNumber.setErrors(null);
    if (fullNumber) {
      if (!validFullNumber.test(fullNumber)) {
        this.form.controls.fullNumber.setErrors({ cardLength: true });
      } else if (!this.passesLuhn(fullNumber)) {
        this.form.controls.fullNumber.setErrors({ cardChecksum: true });
      }
    }
    if (cvv && !validCvv.test(cvv)) this.form.controls.cvv.setErrors({ cvv: true });
    const expiryIncomplete = (value.expiryMonth === null) !== (value.expiryYear === null);
    const expiryDate =
      value.expiryMonth && value.expiryYear
        ? this.cardExpiry.date(value.expiryYear, value.expiryMonth)
        : null;
    const currentMonth = this.calendarClock.calendar().dateIso.slice(0, 7);
    const expiryMonth =
      value.expiryMonth && value.expiryYear
        ? `${value.expiryYear}-${String(value.expiryMonth).padStart(2, '0')}`
        : '';
    const expiryPassed = !!expiryDate && expiryMonth < currentMonth;
    if (expiryIncomplete || (expiryPassed && (!existing || !!this.pendingAddOnRestore()))) {
      this.form.controls.expiryMonth.setErrors({ expiry: true });
      this.form.controls.expiryYear.setErrors({ expiry: true });
    }
    const invalidEmails = this.splitValues(value.supportEmails).some(
      (email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    );
    if (invalidEmails) this.form.controls.supportEmails.setErrors({ email: true });
    const importantLinks = this.parseImportantLinks(value.importantLinks);
    if (importantLinks === null) this.form.controls.importantLinks.setErrors({ links: true });
    const linkedCard = value.relationshipGroup
      ? this.store.cards().find((card) => card.id === value.relationshipGroup)
      : undefined;
    if (
      value.relationshipGroup &&
      (!linkedCard ||
        linkedCard.id === this.editingId() ||
        this.normaliseIssuer(linkedCard.issuerName) !== this.normaliseIssuer(value.issuerName))
    ) {
      this.form.controls.relationshipGroup.setErrors({ issuerMismatch: true });
    }
    if (this.form.invalid || parsedCreditLimit === null || waiverThreshold === null) {
      this.formError.set('Check the fields marked in red before saving the card.');
      queueMicrotask(() =>
        globalThis.document
          ?.querySelector<HTMLElement>('.card-form')
          ?.scrollTo({ top: 0, behavior: 'smooth' }),
      );
      return;
    }
    const timestamp = new Date().toISOString();
    const relationshipGroupId = linkedCard
      ? (linkedCard.relationshipGroupId ?? existing?.relationshipGroupId ?? crypto.randomUUID())
      : undefined;
    const card: CreditCard = {
      ...existing,
      id: existing?.id ?? crypto.randomUUID(),
      nickname: value.nickname.trim(),
      issuerName: value.issuerName.trim(),
      lastDigits,
      encryptedFullNumber: fullNumber
        ? await this.secrets.encrypt(fullNumber)
        : existing?.encryptedFullNumber,
      encryptedCvv: cvv ? await this.secrets.encrypt(cvv) : existing?.encryptedCvv,
      network: value.network,
      globalNetwork:
        value.globalNetwork === 'SAME' || value.globalNetwork === value.network
          ? undefined
          : value.globalNetwork,
      isVirtual: value.isVirtual,
      subtype: value.subtype.trim() || undefined,
      cardholderName: value.cardholderName.trim() || undefined,
      benefits: this.draftBenefits().map((benefit) => ({
        ...benefit,
        note:
          benefit.note && this.hasRichText(benefit.note)
            ? this.sanitizedRichText(benefit.note)
            : undefined,
      })),
      importantLinks: importantLinks ?? [],
      relationshipGroupId,
      theme: existing?.theme ?? (this.store.cards().length % 2 ? 'teal' : 'indigo'),
      expiryMonth: value.expiryMonth ?? undefined,
      expiryYear: value.expiryYear ?? undefined,
      statementDay: value.statementDay,
      excludeStatementDayTransactions: value.excludeStatementDayTransactions,
      dueDateMode: 'DAYS_AFTER_STATEMENT',
      paymentDueDay: undefined,
      daysAfterStatement: value.daysAfterStatement,
      adjustDueDateOnWeekend: existing?.adjustDueDateOnWeekend ?? true,
      creditLimitMinor: parsedCreditLimit,
      currencyCode: existing?.currencyCode ?? 'INR',
      openingBalanceMinor: existing?.openingBalanceMinor ?? 0,
      remindToSettle: existing?.remindToSettle ?? true,
      annualFeeEnabled: value.annualFeeEnabled,
      annualFee:
        value.annualFeeEnabled && annualFeeAmount
          ? {
              amountMinor: annualFeeAmount,
              renewalMonth: value.renewalMonth,
              renewalDay: value.renewalDay,
              frequencyMonths: 12,
              waiverThresholdMinor: waiverThreshold,
              waiverPeriod: value.waiverPeriod,
            }
          : undefined,
      emergencyPhones: this.splitValues(value.emergencyPhones),
      supportEmails: this.splitValues(value.supportEmails),
      notes: this.hasRichText(value.notes) ? this.sanitizedRichText(value.notes) : undefined,
      archived: existing?.archived ?? false,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    const updatedLinkedCard =
      linkedCard && linkedCard.relationshipGroupId !== relationshipGroupId
        ? { ...linkedCard, relationshipGroupId, updatedAt: timestamp }
        : undefined;
    const pendingRestore = this.pendingAddOnRestore();
    if (pendingRestore?.cardId === card.id) {
      if (!this.primaryExpiryCurrentOrLater(card)) {
        this.formError.set(
          'Set a primary-card expiry in the current month or later before restoring the Add-On card.',
        );
        return;
      }
      try {
        await this.store.updateCardAndWait(card, updatedLinkedCard);
      } catch (error: unknown) {
        this.formError.set(
          error instanceof Error ? error.message : 'Primary card expiry could not be saved.',
        );
        return;
      }
      this.pendingAddOnRestore.set(null);
      this.showForm.set(false);
      this.editingId.set(null);
      this.resetForm();
      this.formError.set(null);
      const profile = card.addOnProfiles?.find((item) => item.id === pendingRestore.profileId);
      if (profile) this.requestAddOnProfileAction(card, profile, 'RESTORE');
      this.snackbar.show('Primary card expiry updated. Confirm Add-On restoration separately.');
      return;
    }
    try {
      await this.store.updateCardAndWait(card, updatedLinkedCard);
    } catch (error: unknown) {
      this.formError.set(error instanceof Error ? error.message : 'The card could not be saved.');
      return;
    }
    this.snackbar.show(existing ? `${card.nickname} updated.` : `${card.nickname} added.`);
    this.selectedCardId.set(card.id);
    this.closeForm();
  }

  cutoff(card: CreditCard): string {
    return toIsoDate(this.nextStatement(card));
  }
  toggleActionMenu(event: MouseEvent, cardId: string): void {
    event.stopPropagation();
    if (this.actionMenuId() === cardId) {
      this.actionMenuId.set(null);
      return;
    }
    this.actionMenuId.set(cardId);
    if (!(event.currentTarget instanceof HTMLElement)) return;
    const trigger = event.currentTarget;
    requestAnimationFrame(() => {
      const menu = trigger.parentElement?.querySelector<HTMLElement>('.action-menu');
      if (!menu) return;
      const triggerRect = trigger.getBoundingClientRect();
      const spaceBelow = globalThis.innerHeight - triggerRect.bottom;
      this.actionMenuOpensUp.set(
        spaceBelow < menu.offsetHeight + 8 && triggerRect.top > spaceBelow,
      );
    });
  }
  closeMenuFromOutside(event: Event): void {
    if (!(event.target instanceof Element) || !event.target.closest('[data-action-menu]')) {
      this.actionMenuId.set(null);
    }
  }
  showTransactions(cardId: string): void {
    this.actionMenuId.set(null);
    void this.router.navigate(['/transactions'], { queryParams: { source: cardId } });
  }
  openPayment(card: CreditCard, mode: PaymentMode): void {
    if (card.archived) return;
    const outstanding = Math.max(0, this.store.cardOutstanding(card.id));
    const amount = mode === 'DUE' ? this.dueAmount(card) : outstanding;
    if (amount <= 0) return;
    this.paymentCard.set(card);
    this.paymentMode.set(mode);
    this.paymentAmount.set(String(amount / 100));
    this.paymentFundingSourceId.set('');
    this.paymentError.set(null);
    this.actionMenuId.set(null);
  }
  reviewPayment(event: Event): void {
    event.preventDefault();
    const amount = parseMoneyToMinor(this.paymentAmount());
    if (!amount || amount <= 0) {
      this.paymentError.set('Enter a valid payment amount.');
      return;
    }
    this.paymentError.set(null);
    this.paymentConfirmationOpen.set(true);
  }
  paymentMinor(): number {
    return parseMoneyToMinor(this.paymentAmount()) ?? 0;
  }
  @loadingOperation('Recording card payment…')
  async confirmPayment(): Promise<void> {
    const card = this.paymentCard();
    const amount = parseMoneyToMinor(this.paymentAmount());
    if (!card || !amount || this.paymentSaving()) return;
    const label =
      this.paymentMode() === 'DUE'
        ? 'Due amount paid'
        : this.paymentMode() === 'OUTSTANDING'
          ? 'Outstanding paid'
          : 'Card payment';
    const funding = this.paymentFundingSourceId();
    this.paymentSaving.set(true);
    let refreshWarning: string | null = null;
    try {
      if (funding) {
        await this.store.recordFundedPayment(card.id, amount, label, funding);
      } else await this.store.recordPayment(card.id, amount, label);
    } catch (error: unknown) {
      if (error instanceof CommittedSaveRefreshError) refreshWarning = error.message;
      else {
        this.paymentConfirmationOpen.set(false);
        this.paymentError.set(
          error instanceof Error ? error.message : 'The payment could not be saved.',
        );
        return;
      }
    } finally {
      this.paymentSaving.set(false);
    }
    this.paymentConfirmationOpen.set(false);
    this.paymentCard.set(null);
    this.snackbar.show(
      refreshWarning ??
        (funding
          ? `${this.money(amount, card.currencyCode)} payment recorded and deducted from ${this.store.sourceDetail(funding)}.`
          : `${this.money(amount, card.currencyCode)} payment recorded.`),
      refreshWarning ? 'WARNING' : 'SUCCESS',
    );
  }
  delete(card: CreditCard): void {
    this.deleteCandidate.set(card);
    this.actionMenuId.set(null);
  }
  @loadingOperation('Deleting card…')
  async confirmDelete(): Promise<void> {
    const card = this.deleteCandidate();
    if (!card) return;
    try {
      await this.store.deleteCard(card.id);
    } catch (error: unknown) {
      this.snackbar.show(
        error instanceof Error ? error.message : 'Unable to delete the card.',
        'WARNING',
      );
      return;
    }
    this.deleteCandidate.set(null);
    this.actionMenuId.set(null);
    this.selectedCardId.set(null);
    this.snackbar.show(`${card.nickname} deleted.`, 'WARNING');
  }
  linkedCardsFor(card: CreditCard): readonly CreditCard[] {
    if (!card.relationshipGroupId) return [];
    return this.store
      .cards()
      .filter(
        (candidate) =>
          !candidate.deletedAt &&
          candidate.id !== card.id &&
          candidate.relationshipGroupId === card.relationshipGroupId,
      );
  }
  linkedAccountCards(card: CreditCard): readonly CreditCard[] {
    return [card, ...this.linkedCardsFor(card)].sort((left, right) =>
      left.nickname.localeCompare(right.nickname, undefined, { sensitivity: 'base' }),
    );
  }
  linkedAccountDue(card: CreditCard): number {
    return this.linkedAccountCards(card).reduce(
      (total, linkedCard) => total + this.dueAmount(linkedCard),
      0,
    );
  }
  linkedAccountOutstanding(card: CreditCard): number {
    return this.linkedAccountCards(card).reduce(
      (total, linkedCard) => total + Math.max(0, this.store.cardOutstanding(linkedCard.id)),
      0,
    );
  }
  requestArchive(card: CreditCard): void {
    this.archiveCandidate.set({ card, action: card.archived ? 'RESTORE' : 'ARCHIVE' });
    this.actionMenuId.set(null);
  }
  @loadingOperation('Updating card status…')
  async confirmArchive(): Promise<void> {
    const candidate = this.archiveCandidate();
    if (!candidate) return;
    try {
      if (candidate.action === 'RESTORE') {
        await this.store.restoreCard(candidate.card.id);
        this.snackbar.show(`${candidate.card.nickname} restored.`);
      } else {
        await this.store.archiveCard(candidate.card.id);
        this.snackbar.show(`${candidate.card.nickname} archived.`, 'INFO');
      }
    } catch (error: unknown) {
      this.snackbar.show(
        error instanceof Error ? error.message : 'Unable to update the card status.',
        'WARNING',
      );
      return;
    }
    this.archiveCandidate.set(null);
  }
  archivedDate(card: CreditCard): string {
    return card.archivedAt ? this.date(new Date(card.archivedAt)) : 'Date unavailable';
  }
  archivedBillingInfo(card: CreditCard): string {
    const dueWindow = paymentWindowDays(card);
    return `Bill generation day ${card.statementDay} · payment due ${dueWindow} ${
      dueWindow === 1 ? 'day' : 'days'
    } after statement`;
  }
  annualFeeInfo(card: CreditCard): string {
    if (!card.annualFeeEnabled || !card.annualFee) return 'No annual fee recorded';
    const fee = card.annualFee;
    const renewalDate = new Date(2000, fee.renewalMonth - 1, fee.renewalDay).toLocaleDateString(
      'en-IN',
      {
        day: 'numeric',
        month: 'short',
      },
    );
    const waiver = fee.waiverThresholdMinor
      ? ` · waiver target ${this.money(fee.waiverThresholdMinor, card.currencyCode)}`
      : '';
    return `${this.money(fee.amountMinor, card.currencyCode)} · renews ${renewalDate}${waiver}`;
  }
  waiverDeadline(card: CreditCard): Date | null {
    const fee = card.annualFee;
    if (!fee?.waiverThresholdMinor) return null;
    const now = new Date();
    if (fee.waiverPeriod === 'CALENDAR') return new Date(now.getFullYear(), 11, 31);
    if (fee.waiverPeriod === 'FINANCIAL') {
      return now.getMonth() < 3
        ? new Date(now.getFullYear(), 2, 31)
        : new Date(now.getFullYear() + 1, 2, 31);
    }
    const thisYear = new Date(now.getFullYear(), fee.renewalMonth - 1, fee.renewalDay);
    return thisYear >= now
      ? thisYear
      : new Date(now.getFullYear() + 1, fee.renewalMonth - 1, fee.renewalDay);
  }
  waiverSpent(card: CreditCard): number {
    const deadline = this.waiverDeadline(card);
    if (!deadline) return 0;
    const start = new Date(deadline);
    start.setFullYear(start.getFullYear() - 1);
    const startDate = toIsoDate(start);
    const now = new Date();
    const endDate = toIsoDate(now < deadline ? now : deadline);
    return Math.max(
      0,
      this.store
        .transactions()
        .filter(
          (item) =>
            item.cardId === card.id &&
            ['PURCHASE', 'REFUND', 'CASHBACK'].includes(item.type) &&
            item.transactionDate > startDate &&
            item.transactionDate <= endDate,
        )
        .reduce(
          (sum, item) => sum + (item.type === 'PURCHASE' ? item.amountMinor : -item.amountMinor),
          0,
        ),
    );
  }
  waiverRemaining(card: CreditCard): number {
    return Math.max(0, (card.annualFee?.waiverThresholdMinor ?? 0) - this.waiverSpent(card));
  }
  waiverProgress(card: CreditCard): number {
    const threshold = card.annualFee?.waiverThresholdMinor ?? 0;
    return threshold ? Math.min(100, Math.round((this.waiverSpent(card) / threshold) * 100)) : 0;
  }
  async revealSecrets(card: CreditCard): Promise<void> {
    if (this.revealedCardId() === card.id) {
      this.hideRevealedSecrets();
      return;
    }
    try {
      const [number, cvv] = await Promise.all([
        card.encryptedFullNumber ? this.secrets.decrypt(card.encryptedFullNumber) : '',
        card.encryptedCvv ? this.secrets.decrypt(card.encryptedCvv) : '',
      ]);
      this.revealedNumber.set(this.formatCardNumber(number, card.network));
      this.revealedCvv.set(cvv);
      this.revealedCardId.set(card.id);
    } catch {
      this.snackbar.show('The protected card details could not be revealed.', 'WARNING');
    }
  }
  toggleBenefitDetails(benefitId: string): void {
    this.expandedBenefitId.set(this.expandedBenefitId() === benefitId ? null : benefitId);
  }
  updateRichText(event: Event, control: 'notes' | 'benefitNote'): void {
    const value = (event.currentTarget as HTMLElement).innerHTML;
    this.form.controls[control].setValue(value);
    this.form.controls[control].markAsDirty();
  }
  markRichTextDirty(control: 'notes' | 'benefitNote'): void {
    this.form.controls[control].markAsDirty();
  }
  formatRichText(control: 'notes' | 'benefitNote', command: string, value?: string): void {
    this.document.execCommand(command, false, value);
    const selection = this.document.defaultView?.getSelection();
    const selectedNode = selection?.anchorNode;
    const selectedElement =
      selectedNode instanceof Element ? selectedNode : selectedNode?.parentElement;
    const editor = selectedElement?.closest<HTMLElement>('[contenteditable="true"]');
    if (editor) this.form.controls[control].setValue(editor.innerHTML);
    this.form.controls[control].markAsDirty();
  }
  applyRichTextColour(
    event: Event,
    control: 'notes' | 'benefitNote',
    command: 'foreColor' | 'hiliteColor',
  ): void {
    const selection = this.document.defaultView?.getSelection();
    const range = this.richTextRanges.get(control);
    if (selection && range) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    this.formatRichText(control, command, (event.target as HTMLInputElement).value);
  }
  applySavedRichTextColour(
    control: 'notes' | 'benefitNote',
    command: 'foreColor' | 'hiliteColor',
    value: string,
  ): void {
    const selection = this.document.defaultView?.getSelection();
    const range = this.richTextRanges.get(control);
    if (selection && range) {
      selection.removeAllRanges();
      selection.addRange(range);
    }
    this.formatRichText(control, command, value);
  }
  openColourPalette(control: 'notes' | 'benefitNote', command: 'foreColor' | 'hiliteColor'): void {
    this.paletteDraft.set(
      command === 'foreColor' ? this.richTextColour() : this.richHighlightColour(),
    );
    this.customPaletteOpen.set(false);
    this.colourPalette.set({ control, command });
  }
  confirmColourPalette(): void {
    const palette = this.colourPalette();
    if (!palette) return;
    if (palette.command === 'foreColor') this.richTextColour.set(this.paletteDraft());
    else this.richHighlightColour.set(this.paletteDraft());
    this.applySavedRichTextColour(palette.control, palette.command, this.paletteDraft());
    this.colourPalette.set(null);
    this.customPaletteOpen.set(false);
  }
  isPaletteColourValid(): boolean {
    return /^#[0-9a-f]{6}$/i.test(this.paletteDraft());
  }
  paletteChannel(index: 0 | 1 | 2): number {
    if (!this.isPaletteColourValid()) return 0;
    return Number.parseInt(this.paletteDraft().slice(1 + index * 2, 3 + index * 2), 16);
  }
  updatePaletteChannel(index: 0 | 1 | 2, event: Event): void {
    const channels: [number, number, number] = [
      this.paletteChannel(0),
      this.paletteChannel(1),
      this.paletteChannel(2),
    ];
    channels[index] = Number((event.target as HTMLInputElement).value);
    this.paletteDraft.set(
      `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`,
    );
    this.syncPickerFromHex();
  }
  openCustomPalette(): void {
    this.syncPickerFromHex();
    this.customPaletteOpen.set(true);
  }
  updatePaletteHue(event: Event): void {
    this.paletteHue.set(Number((event.target as HTMLInputElement).value));
    this.syncHexFromPicker();
  }
  updateSpectrum(event: PointerEvent): void {
    if (event.type === 'pointermove' && event.buttons !== 1) return;
    const target = event.currentTarget as HTMLElement;
    if (event.type === 'pointerdown') target.setPointerCapture(event.pointerId);
    const bounds = target.getBoundingClientRect();
    const saturation = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const brightness = Math.max(0, Math.min(1, 1 - (event.clientY - bounds.top) / bounds.height));
    this.paletteSaturation.set(Math.round(saturation * 100));
    this.paletteBrightness.set(Math.round(brightness * 100));
    this.syncHexFromPicker();
  }
  closeColourPaletteFromBackdrop(event: Event): void {
    if (event.target === event.currentTarget) this.colourPalette.set(null);
  }
  closeCustomPaletteFromBackdrop(event: Event): void {
    if (event.target === event.currentTarget) this.customPaletteOpen.set(false);
  }
  adjustSpectrumWithKeyboard(event: KeyboardEvent): void {
    const step = event.shiftKey ? 10 : 2;
    if (event.key === 'ArrowLeft') {
      this.paletteSaturation.update((value) => Math.max(0, value - step));
    } else if (event.key === 'ArrowRight') {
      this.paletteSaturation.update((value) => Math.min(100, value + step));
    } else if (event.key === 'ArrowDown') {
      this.paletteBrightness.update((value) => Math.max(0, value - step));
    } else if (event.key === 'ArrowUp') {
      this.paletteBrightness.update((value) => Math.min(100, value + step));
    } else {
      return;
    }
    event.preventDefault();
    this.syncHexFromPicker();
  }
  private syncPickerFromHex(): void {
    if (!this.isPaletteColourValid()) return;
    const red = this.paletteChannel(0) / 255;
    const green = this.paletteChannel(1) / 255;
    const blue = this.paletteChannel(2) / 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const delta = max - min;
    let hue = 0;
    if (delta) {
      if (max === red) hue = 60 * (((green - blue) / delta) % 6);
      else if (max === green) hue = 60 * ((blue - red) / delta + 2);
      else hue = 60 * ((red - green) / delta + 4);
    }
    this.paletteHue.set(Math.round((hue + 360) % 360));
    this.paletteSaturation.set(Math.round((max ? delta / max : 0) * 100));
    this.paletteBrightness.set(Math.round(max * 100));
  }
  private syncHexFromPicker(): void {
    const hue = this.paletteHue();
    const saturation = this.paletteSaturation() / 100;
    const brightness = this.paletteBrightness() / 100;
    const chroma = brightness * saturation;
    const section = hue / 60;
    const secondary = chroma * (1 - Math.abs((section % 2) - 1));
    const offset = brightness - chroma;
    const [red, green, blue] =
      section < 1
        ? [chroma, secondary, 0]
        : section < 2
          ? [secondary, chroma, 0]
          : section < 3
            ? [0, chroma, secondary]
            : section < 4
              ? [0, secondary, chroma]
              : section < 5
                ? [secondary, 0, chroma]
                : [chroma, 0, secondary];
    this.paletteDraft.set(
      `#${[red, green, blue]
        .map((channel) =>
          Math.round((channel + offset) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`,
    );
  }
  rememberRichTextSelection(control: 'notes' | 'benefitNote'): void {
    const selection = this.document.defaultView?.getSelection();
    if (selection?.rangeCount)
      this.richTextRanges.set(control, selection.getRangeAt(0).cloneRange());
  }
  richHtml(value: string): SafeHtml {
    return this.sanitizer.bypassSecurityTrustHtml(this.sanitizedRichText(value));
  }
  updateCardFilter(value: string): void {
    this.uiPreferences.setCardsFilter(value);
    if (value === 'DUE') {
      this.uiPreferences.setCardsDueBillGeneratedOnly(true);
      this.uiPreferences.setCardsSort('DUE_SOON');
    } else if (value === 'GRACE') {
      this.uiPreferences.setCardsSort('GRACE_LONGEST');
    } else {
      this.uiPreferences.setCardsSort('NAME');
    }
  }
  updateCardSort(value: string): void {
    this.uiPreferences.setCardsSort(value);
  }
  updateDueScope(value: string): void {
    this.uiPreferences.setCardsDueBillGeneratedOnly(value === 'GENERATED');
  }
  private compareCards(a: CreditCard, b: CreditCard): number {
    const sort = this.cardSort();
    if (sort === 'DUE_SOON') {
      const diff = (this.cardDueDays(a) ?? Infinity) - (this.cardDueDays(b) ?? Infinity);
      if (diff !== 0) return diff;
    } else if (sort === 'GRACE_LONGEST') {
      const diff = this.grace(b) - this.grace(a);
      if (diff !== 0) return diff;
    }
    return a.nickname.localeCompare(b.nickname, undefined, { sensitivity: 'base' });
  }
  private matchesFilter(card: CreditCard): boolean {
    if (this.showArchived()) return true;
    const filter = this.cardFilter();
    if (filter === 'ALL' || filter === 'GRACE') return true;
    if (filter === 'DUE') {
      return this.dueBillGeneratedOnly()
        ? this.billIsDue(card)
        : this.store.cardOutstanding(card.id) > 0;
    }
    if (filter === 'FEE') return Boolean(card.annualFeeEnabled && card.annualFee);
    if (!card.expiryMonth || !card.expiryYear) return false;
    const expiry = this.cardExpiry.date(card.expiryYear, card.expiryMonth);
    return expiry.getTime() - Date.now() <= 1000 * 60 * 60 * 24 * 120;
  }
  private matchesSearch(card: CreditCard): boolean {
    const term = this.search().trim().toLocaleLowerCase();
    return (
      !term ||
      card.nickname.toLocaleLowerCase().includes(term) ||
      card.issuerName.toLocaleLowerCase().includes(term) ||
      card.network.replaceAll('_', ' ').toLocaleLowerCase().includes(term) ||
      card.subtype?.toLocaleLowerCase().includes(term) ||
      card.lastDigits.includes(term) ||
      !!card.addOnProfiles?.some(
        (profile) =>
          profile.name.toLocaleLowerCase().includes(term) || !!profile.lastDigits?.includes(term),
      )
    );
  }
  private splitValues(value: string): readonly string[] {
    return value
      .split(/[,\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  private hideRevealedSecrets(): void {
    this.revealedCardId.set(null);
    this.revealedNumber.set('');
    this.revealedCvv.set('');
  }
  private sanitizedRichText(value: string): string {
    const container = this.document.createElement('div');
    container.innerHTML = value;
    const allowedTags = new Set([
      'B',
      'STRONG',
      'I',
      'EM',
      'S',
      'STRIKE',
      'UL',
      'OL',
      'LI',
      'P',
      'DIV',
      'BR',
      'SPAN',
      'MARK',
      'FONT',
    ]);
    for (const element of Array.from(container.querySelectorAll('*'))) {
      if (!allowedTags.has(element.tagName)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }
      const colour = this.safeRichColour((element as HTMLElement).style.color);
      const background = this.safeRichColour((element as HTMLElement).style.backgroundColor);
      const fontColour = this.safeRichColour(element.getAttribute('color') ?? '');
      for (const attribute of Array.from(element.attributes))
        element.removeAttribute(attribute.name);
      if (element instanceof HTMLElement) {
        if (colour) element.style.color = colour;
        if (background) element.style.backgroundColor = background;
      }
      if (element.tagName === 'FONT' && fontColour) element.setAttribute('color', fontColour);
    }
    return container.innerHTML.trim();
  }
  private hasRichText(value: string): boolean {
    const sanitized = this.sanitizedRichText(value);
    const text = sanitized
      .replace(/<br\s*\/?\s*>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, '')
      .trim();
    return Boolean(text);
  }
  private safeRichColour(value: string): string {
    const colour = value.trim();
    return /^(#[\da-f]{3,8}|rgba?\([\d\s.,%/]+\))$/i.test(colour) ? colour : '';
  }
  private relatedCardFor(card: CreditCard): CreditCard | undefined {
    if (!card.relationshipGroupId) return undefined;
    const issuer = this.normaliseIssuer(card.issuerName);
    return this.store
      .cards()
      .find(
        (candidate) =>
          !candidate.deletedAt &&
          candidate.id !== card.id &&
          candidate.relationshipGroupId === card.relationshipGroupId &&
          this.normaliseIssuer(candidate.issuerName) === issuer,
      );
  }
  private normaliseIssuer(value: string): string {
    return value
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]/g, '');
  }
  private passesLuhn(value: string): boolean {
    let sum = 0;
    let double = false;
    for (let index = value.length - 1; index >= 0; index -= 1) {
      let digit = Number(value[index]);
      if (double) {
        digit *= 2;
        if (digit > 9) digit -= 9;
      }
      sum += digit;
      double = !double;
    }
    return sum % 10 === 0;
  }
  private resetForm(): void {
    this.colourPalette.set(null);
    this.form.reset({
      network: 'VISA',
      globalNetwork: 'SAME',
      isVirtual: false,
      subtype: '',
      cardholderName: '',
      fullNumber: '',
      cvv: '',
      statementDay: 15,
      excludeStatementDayTransactions: true,
      daysAfterStatement: 20,
      nickname: '',
      issuerName: '',
      lastDigits: '',
      creditLimit: '',
      expiryMonth: null,
      expiryYear: null,
      annualFeeEnabled: false,
      annualFeeAmount: '',
      renewalMonth: 1,
      renewalDay: 1,
      waiverThreshold: '',
      waiverPeriod: 'ANNIVERSARY',
      notes: '',
      emergencyPhones: '',
      supportEmails: '',
      importantLinks: '',
      benefitName: '',
      benefitNote: '',
      relationshipGroup: '',
    });
    this.descriptionEditorHtml.set(this.richHtml(''));
    this.benefitEditorHtml.set(this.richHtml(''));
  }

  private parseImportantLinks(value: string): readonly CardImportantLink[] | null {
    const links: CardImportantLink[] = [];
    for (const line of value
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean)) {
      const [labelPart, urlPart] = line.includes('|')
        ? line.split('|', 2).map((item) => item.trim())
        : ['', line];
      try {
        const parsed = new URL(urlPart);
        if (!['http:', 'https:'].includes(parsed.protocol)) return null;
        links.push({
          id: crypto.randomUUID(),
          label: labelPart || parsed.hostname,
          url: parsed.toString(),
        });
      } catch {
        return null;
      }
    }
    return links;
  }
}
