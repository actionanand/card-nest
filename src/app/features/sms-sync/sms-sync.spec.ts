import { LoadingService } from '../../core/services/loading.service';
import { TestBed } from '@angular/core/testing';
import { computed, signal } from '@angular/core';
import { SmsSyncPage } from './sms-sync';
import {
  reviewTransactionIdentity,
  SmsReviewFilterRefreshError,
  SmsReviewReference,
  SmsReviewService,
} from './sms-review.service';
import { CardNestStore } from '../../core/services/card-nest-store';
import { PurchaseReviewDraft, ScanStatus, SmsCandidate } from './sms-model';
import axe from 'axe-core';
import {
  CardTransaction,
  Category,
  ConsumerWallet,
  CreditCard,
  PaymentSource,
} from '../../core/models/domain';
import { Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import { AppSelectPicker } from '../../shared/app-select-picker';
import { SnackbarService } from '../../core/services/snackbar.service';
import { defaultReviewFilters } from './sms-review-filters';
import { Capacitor } from '@capacitor/core';
import { ConsumerWalletService } from '../../core/services/consumer-wallet.service';

const demoCard: CreditCard = {
  id: 'demo-card',
  nickname: 'Synthetic daily',
  issuerName: 'HDFC Bank',
  lastDigits: '4321',
  network: 'VISA',
  currencyCode: 'INR',
  theme: 'green',
  statementDay: 1,
  dueDateMode: 'DAYS_AFTER_STATEMENT',
  daysAfterStatement: 20,
  adjustDueDateOnWeekend: false,
  openingBalanceMinor: 0,
  remindToSettle: false,
  annualFeeEnabled: false,
  emergencyPhones: [],
  supportEmails: [],
  archived: false,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const consumerWalletEnabled = signal(false);
const consumerWalletList = signal<readonly ConsumerWallet[]>([]);
const consumerWalletService = {
  enabled: consumerWalletEnabled,
  wallets: consumerWalletList,
  activeWallets: computed(() => consumerWalletList().filter((wallet) => !wallet.archived)),
  activeLoadDestinations: computed(() => consumerWalletList().filter((wallet) => !wallet.archived)),
  balances: computed(() => new Map(consumerWalletList().map((wallet) => [wallet.id, 0]))),
};
const demoCandidate = (): SmsCandidate => ({
  id: 'a'.repeat(64),
  state: 'PENDING',
  kind: 'PURCHASE',
  eventAt: '2026-10-18T12:00:00Z',
  item: {
    id: 'a'.repeat(64),
    providerId: 'demo',
    parserVersion: 3,
    kind: 'PURCHASE',
    amountMinor: 10000,
    currency: 'INR',
    eventDate: '2026-10-18',
    eventAt: '2026-10-18T12:00:00Z',
    receivedAt: 1,
    dateFallback: false,
    evidence: 'Synthetic',
    cardDigits: '4321',
  },
});

describe('SMS review privacy and explicit approval UI', () => {
  it('limits Pluxee funding to opted-in non-FASTag wallets and requires confirmation', async () => {
    consumerWalletEnabled.set(true);
    consumerWalletList.set([
      {
        id: 'eligible',
        providerId: 'milk-basket',
        kind: 'STANDARD',
        allowMealCouponFunding: true,
        archived: false,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'ordinary',
        providerId: 'amazon-pay',
        kind: 'STANDARD',
        archived: false,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'tag',
        providerId: 'fastag',
        kind: 'STANDARD',
        fastagSourceId: 'tag',
        allowMealCouponFunding: true,
        archived: false,
        createdAt: '',
        updatedAt: '',
      },
    ]);
    const candidate = demoCandidate();
    candidate.kind = 'PLUXEE_PURCHASE';
    candidate.item = {
      ...candidate.item!,
      kind: 'PLUXEE_PURCHASE',
      issuer: 'Pluxee',
      cardDigits: '8472',
    };
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    page.editor.controls.source.setValue('meal-source');
    expect(page.walletLoadingOptions('CARD').map((option) => option.value)).toEqual([
      '',
      'eligible',
    ]);
    page.setCardWalletLoading(true);
    page.editor.controls.walletDestination.setValue('eligible');
    fixture.detectChanges();
    const walletLoading = fixture.nativeElement.querySelector(
      '.wallet-loading-review',
    ) as HTMLElement;
    expect(walletLoading.textContent).toContain('This Pluxee debit funded a food purchase wallet');
    expect(walletLoading.textContent).toContain('Food purchase wallet destination');
    expect(walletLoading.textContent).toContain(
      'I confirm this Pluxee debit funded the selected food purchase wallet.',
    );
    expect(walletLoading.textContent).not.toContain('FASTag');
    expect(page.walletLoadingFormValid('CARD')).toBe(true);
    expect(page.walletLoadingApproved('CARD')).toBe(false);
    page.editor.controls.amount.setValue('125');
    expect(page.editor.controls.walletLoadedAmount.value).toBe('125');
    fixture.destroy();
  });
  it('prefills the UPI channel from card SMS evidence', async () => {
    store.cards.set([demoCard]);
    const candidate = demoCandidate();
    candidate.item = { ...candidate.item!, paymentChannel: 'UPI' };
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.open(candidate);
    expect(fixture.componentInstance.editor.controls.paymentMethod.value).toBe('UPI');
    fixture.destroy();
  });
  it('uses the edited bank description for built-in category matching', () => {
    store.categories.set([
      { id: 'other', name: 'Other', icon: 'category', archived: false, appliesTo: 'BOTH' },
      {
        id: 'groceries',
        name: 'Groceries',
        icon: 'groceries',
        archived: false,
        appliesTo: 'EXPENSE',
      },
      { id: 'dining', name: 'Dining', icon: 'restaurant', archived: false, appliesTo: 'EXPENSE' },
    ]);
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      direction: 'DEBIT',
      purposeHint: 'PURCHASE',
      merchant: 'Swiggy',
    };
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    page.open(candidate);
    page.bankEditor.controls.description.setValue('Blinkit');
    page.suggestReviewCategory();
    expect(page.bankEditor.controls.category.value).toBe('groceries');
    fixture.destroy();
  });
  it('requires explicit Wallet Loading approval and resets it after a financial detail changes', async () => {
    store.cards.set([demoCard]);
    consumerWalletEnabled.set(true);
    consumerWalletList.set([
      {
        id: 'amazon-wallet',
        providerId: 'amazon',
        kind: 'STANDARD',
        archived: false,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
    const candidate = demoCandidate();
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    page.setCardWalletLoading(true);
    page.editor.controls.source.setValue(demoCard.id);
    page.editor.controls.amount.setValue('100');
    page.editor.controls.transactionDate.setValue(candidate.item!.eventDate);
    page.editor.controls.walletDestination.setValue('amazon-wallet');
    page.editor.controls.walletLoadedAmount.setValue('80');
    fixture.detectChanges();

    expect(page.walletLoadingFormValid('CARD')).toBe(true);
    expect(page.walletLoadingApproved('CARD')).toBe(false);
    const confirmation = fixture.nativeElement.querySelectorAll(
      '.wallet-loading-review input[type="checkbox"]',
    )[1] as HTMLInputElement;
    confirmation.click();
    fixture.detectChanges();
    expect(page.walletLoadingApproved('CARD')).toBe(true);
    expect(fixture.nativeElement.textContent).not.toMatch(/included fee|promotional credit/i);
    expect(page.walletLoadingSummary('CARD')).toContain('100');
    expect(page.walletLoadingSummary('CARD')).toContain('80');

    page.editor.controls.walletLoadedAmount.setValue('75');
    fixture.detectChanges();
    expect(page.walletLoadingApproved('CARD')).toBe(false);
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.destroy();
  }, 30000);
  it('offers eligible cards and Bank/UPI for a FASTag credit without inventing its debit', async () => {
    const card = { ...demoCard, currencyCode: 'INR' as const };
    const wallet: PaymentSource = {
      id: 'fastag',
      kind: 'FASTAG',
      nickname: 'Synthetic FASTag',
      fastagId: '99900000000001',
      archived: false,
      noLimit: false,
      autoLoad: false,
    };
    const bank: PaymentSource = {
      id: 'bank',
      kind: 'DEBIT',
      nickname: 'Synthetic bank',
      archived: false,
      noLimit: true,
      autoLoad: false,
    };
    store.cards.set([
      card,
      { ...card, id: 'foreign', currencyCode: 'USD' },
      { ...card, id: 'archived', archived: true },
    ]);
    store.paymentSources.set([bank, wallet]);
    const original = demoCandidate();
    const candidate: SmsCandidate = {
      ...original,
      kind: 'FASTAG_TOPUP',
      item: {
        ...original.item!,
        kind: 'FASTAG_TOPUP',
        fastagId: wallet.fastagId,
        amountMinor: 30000,
      },
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    fixture.detectChanges();

    expect(page.editor.controls.source.value).toBe(wallet.id);
    expect(page.editor.controls.fastagFundingSource.value).toBe('');
    expect(page.editor.controls.fastagDebitAmount.value).toBe('');
    expect(page.fastagFundingOptions().map(({ value }) => value)).toEqual(['', card.id, bank.id]);
    page.editor.patchValue({ fastagFundingSource: card.id, fastagDebitAmount: '293.91' });
    expect(page.fastagFundingSummary()).toContain('293.91');
    expect(page.fastagFundingSummary()).toContain('300');
    expect(page.fastagFundingSummary()).not.toMatch(/fee|promotional/i);
    expect(page.fastagFundingApproved()).toBe(false);
    const priorDebit: CardTransaction = {
      id: 'already-linked-debit',
      cardId: card.id,
      type: 'PURCHASE',
      currencyCode: 'INR',
      transactionDate: candidate.item!.eventDate,
      amountMinor: 29391,
      categoryId: 'other',
      merchant: 'Synthetic top-up',
      paymentMethod: 'WALLET_LOADING',
      attachmentIds: [],
      createdAt: candidate.eventAt,
      updatedAt: candidate.eventAt,
    };
    store.transactions.set([priorDebit, { ...priorDebit, id: 'available-debit' }]);
    sync.fastagCreditDebitIds.set(new Set([priorDebit.id]));
    fixture.detectChanges();
    expect(page.fastagExistingFundingOptions()).toMatchObject([
      { value: priorDebit.id, disabled: true, detail: 'Already linked to a FASTag credit' },
      { value: 'available-debit', disabled: false },
    ]);
    expect(fixture.nativeElement.textContent).toContain('I verified this is a separate debit');
    fixture.destroy();
  });

  it('offers a PIXEL issuer match as a manual choice without preselecting even the only HDFC card', async () => {
    const hdfc = { ...demoCard, issuerName: 'HDFC Bank', nickname: 'Synthetic PIXEL' };
    store.cards.set([{ ...demoCard, id: 'other-card', issuerName: 'RBL Bank' }, hdfc]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    for (const [index, amountMinor] of [72682, 48082, 45800].entries()) {
      const original = demoCandidate();
      const id = String(index + 1).repeat(64);
      const candidate: SmsCandidate = {
        ...original,
        id,
        item: {
          ...original.item!,
          id,
          amountMinor,
          issuer: 'HDFC',
          cardProduct: 'PIXEL Card',
          cardDigits: undefined,
        },
      };
      page.open(candidate);
      expect(page.editor.controls.source.value).toBe('');
      expect(page.sourceOptions()[1]).toMatchObject({
        value: hdfc.id,
        detail: 'Same issuer — choose manually',
      });
      page.editor.controls.source.setValue(hdfc.id);
      expect(page.sourceLabel(candidate)).toContain('Manually selected');
    }
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('offers Wallet Loading explicitly for Bank debit SMS without preselecting it', async () => {
    consumerWalletEnabled.set(true);
    consumerWalletList.set([
      {
        id: 'amazon-wallet',
        providerId: 'amazon',
        kind: 'STANDARD',
        archived: false,
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
    const bank: PaymentSource = {
      id: 'wallet-bank',
      nickname: 'Everyday',
      institution: 'ICICI Bank',
      kind: 'DEBIT',
      lastDigits: '1234',
      noLimit: true,
      autoLoad: false,
      archived: false,
    };
    store.paymentSources.set([bank]);
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      issuer: 'ICICI Bank',
      accountDigits: '1234',
      direction: 'DEBIT',
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    fixture.detectChanges();

    expect(page.bankPurposeOptions().map((option) => option.value)).toContain('WALLET_LOADING');
    expect(page.bankEditor.controls.purpose.value).toBe('PURCHASE');
    page.setBankPurpose('WALLET_LOADING');
    fixture.detectChanges();
    expect(page.purchaseReviewActive(true)).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Confirm wallet funding details');
    expect(sync.approveBank).not.toHaveBeenCalled();
    fixture.destroy();
  });
  it('offers refresh-only retry after a committed wallet load refresh is pending', async () => {
    sync.walletHistoryRefreshNeeded.set(true);
    sync.refresh.mockImplementation(async () => {
      sync.walletHistoryRefreshNeeded.set(false);
    });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('Retry wallet and inbox refresh'),
    ) as HTMLButtonElement | undefined;
    expect(button).toBeDefined();
    button!.click();
    await fixture.whenStable();
    expect(sync.refresh).toHaveBeenCalled();
    expect(sync.approve).not.toHaveBeenCalled();
    expect(sync.approveBank).not.toHaveBeenCalled();
    expect(sync.walletHistoryRefreshNeeded()).toBe(false);
    fixture.destroy();
  }, 30000);
  it('keeps Restore defaults beside Android Enable swipe and retains the enabled hint', async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const row = fixture.nativeElement.querySelector('.review-preference-actions') as HTMLElement;
    expect(row.classList.contains('single-action')).toBe(false);
    expect([...row.querySelectorAll('button')].map((button) => button.textContent?.trim())).toEqual(
      ['Restore defaults', 'Enable swipe'],
    );
    expect(row.querySelector('#restore-default-review-filters')?.getAttribute('aria-label')).toBe(
      'Restore default review filters',
    );
    swipePreference.set(true);
    fixture.detectChanges();
    expect(row.querySelectorAll('button')).toHaveLength(1);
    expect(row.textContent).toContain('Swipe right to review and add');
    fixture.destroy();
  });
  it('defaults unmatched Bank/UPI review to the primary account without approving it', async () => {
    const primary: PaymentSource = {
      id: 'primary-bank',
      nickname: 'Everyday',
      institution: 'ICICI Bank',
      kind: 'DEBIT',
      lastDigits: '123',
      isPrimaryBank: true,
      noLimit: true,
      autoLoad: false,
      archived: false,
    };
    const other: PaymentSource = {
      ...primary,
      id: 'other-bank',
      nickname: 'Reserve',
      institution: 'HDFC Bank',
      lastDigits: '456',
      isPrimaryBank: false,
    };
    paymentSources.set([primary, other]);
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      issuer: undefined,
      accountDigits: undefined,
      direction: 'DEBIT',
      purposeHint: 'PURCHASE',
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.open(candidate);
    fixture.detectChanges();

    expect(page.bankEditor.controls.source.value).toBe(primary.id);
    expect(fixture.nativeElement.textContent).toContain('Pay from: Bank/UPI');
    expect(sync.approveBank).not.toHaveBeenCalled();
    expect(page.bankSourceOptions().map((option) => option.value)).toEqual([
      '',
      primary.id,
      other.id,
    ]);
    fixture.destroy();
  });
  it('restores a bank repayment draft using its saved purpose before checking category compatibility', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    store.categories.set([
      { id: 'other', name: 'Other', icon: 'category', appliesTo: 'BOTH', archived: false },
      {
        id: 'payment',
        name: 'Card Payment',
        icon: 'payments',
        appliesTo: 'CREDIT',
        archived: false,
      },
    ]);
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      direction: 'DEBIT',
      accountDigits: '417',
    };
    sync.loadPurchaseReview.mockResolvedValueOnce({
      mode: 'BANK',
      bankPurpose: 'CARD_SETTLEMENT',
      source: 'source-debit',
      amount: '10',
      merchant: 'Card settlement',
      transactionDate: candidate.item.eventDate,
      category: 'payment',
      categoryOverridden: true,
      existing: '',
      separate: false,
      paymentMethod: 'NONE',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: '',
    });
    page.open(candidate);
    await fixture.whenStable();
    expect(page.bankEditor.controls.purpose.value).toBe('CARD_SETTLEMENT');
    expect(page.bankEditor.controls.category.value).toBe('payment');
    expect(page.notice()).not.toContain('category is unavailable');
    page.bankEditor.controls.description.setValue('Repayment');
    expect(page.bankEditor.controls.category.value).toBe('payment');
  });
  it('confirms restoration of every canonical filter, preserves Cancel and Clear, and guards double confirmation', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.search.set('old');
    page.sourceFilter.set('source');
    page.state.set('ALL');
    page.kind.set('PURCHASE');
    page.from.set('2026-01-01');
    page.to.set('2026-02-01');
    page.readFilter.set('ALL');
    page.hideAlreadyAdded.set(false);
    page.typeMode.set('MULTIPLE');
    page.multipleKinds.set(['PURCHASE', 'BANK_DEBIT']);
    page.multipleInitialized.set(true);
    page.sortOrder.set('TRANSACTION_DESC');
    sync.reviewPage.set(3);
    sync.filterReview.mockClear();
    const button = fixture.nativeElement.querySelector(
      '#restore-default-review-filters',
    ) as HTMLButtonElement;
    button.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-confirmation-dialog').textContent).toContain(
      'Restore default filters?',
    );
    const before = page.search();
    page.cancelRestoreFilters();
    expect(page.search()).toBe(before);
    expect(sync.filterReview).not.toHaveBeenCalled();
    let release!: () => void;
    sync.filterReview.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      sync.reviewPage.set(0);
    });
    page.requestRestoreFilters();
    const first = page.confirmRestoreFilters();
    const second = page.confirmRestoreFilters();
    expect(sync.filterReview).toHaveBeenCalledTimes(1);
    expect(page.search()).toBe('old');
    release();
    await Promise.all([first, second]);
    fixture.detectChanges();
    expect(sync.filterReview).toHaveBeenLastCalledWith(defaultReviewFilters());
    expect({
      state: page.state(),
      kind: page.kind(),
      search: page.search(),
      source: page.sourceFilter(),
      from: page.from(),
      to: page.to(),
      read: page.readFilter(),
      mode: page.typeMode(),
      kinds: page.multipleKinds(),
      multipleInitialized: page.multipleInitialized(),
      hideAlreadyAdded: page.hideAlreadyAdded(),
      sortOrder: page.sortOrder(),
    }).toEqual(defaultReviewFilters());
    expect(sync.reviewPage()).toBe(0);
    page.clearFilters();
    expect(page.state()).toBe('ALL');
    expect(page.readFilter()).toBe('ALL');
    expect(sync.approve).not.toHaveBeenCalled();
    expect(sync.approveBank).not.toHaveBeenCalled();
  });
  it('does not announce success or change filter signals when restoring defaults fails', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.search.set('keep');
    const toast = vi.spyOn(TestBed.inject(SnackbarService), 'show');
    sync.filterReview.mockRejectedValueOnce(new Error('Synthetic SQLite failure'));
    page.requestRestoreFilters();
    await page.confirmRestoreFilters();
    expect(page.error()).toContain('Synthetic SQLite failure');
    expect(page.search()).toBe('keep');
    expect(page.restoringFilters()).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
  it('reflects saved default filters after refresh failure and exposes a retry without changing decisions', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.search.set('previous search');
    page.sourceFilter.set('previous source');
    page.state.set('DEFERRED');
    page.readFilter.set('READ');
    page.sortOrder.set('TRANSACTION_DESC');
    const toast = vi.spyOn(TestBed.inject(SnackbarService), 'show');
    sync.filterReview.mockRejectedValueOnce(
      new SmsReviewFilterRefreshError(new Error('Synthetic inbox refresh failure')),
    );

    page.requestRestoreFilters();
    await page.confirmRestoreFilters();
    expect({
      search: page.search(),
      source: page.sourceFilter(),
      kind: page.kind(),
      mode: page.typeMode(),
      kinds: page.multipleKinds(),
      multipleInitialized: page.multipleInitialized(),
      state: page.state(),
      from: page.from(),
      to: page.to(),
      read: page.readFilter(),
      hideAlreadyAdded: page.hideAlreadyAdded(),
      sortOrder: page.sortOrder(),
    }).toEqual(defaultReviewFilters());
    expect(page.retryRestoredFilterRefresh()).toBe(true);
    expect(page.notice()).toContain('Default filters were saved');
    expect(toast).toHaveBeenCalledWith(
      'Default filters saved. SMS Review could not refresh; retry the inbox refresh.',
      'WARNING',
    );
    expect(toast).not.toHaveBeenCalledWith('Default SMS Review filters restored.');
    expect(sync.approve).not.toHaveBeenCalled();
    expect(sync.approveBank).not.toHaveBeenCalled();

    await page.retryReviewInboxRefresh();
    expect(sync.refresh).toHaveBeenCalled();
    expect(page.retryRestoredFilterRefresh()).toBe(false);
    expect(page.notice()).toBe('SMS Review inbox refreshed.');
    fixture.destroy();
  });
  it('shares merchant rules across review forms and preserves an explicit category and draft override', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    store.categories.set([
      { id: 'other', name: 'Other', icon: 'category', appliesTo: 'BOTH', archived: false },
      { id: 'dining', name: 'Dining', icon: 'restaurant', appliesTo: 'BOTH', archived: false },
      { id: 'shopping', name: 'Shopping', icon: 'category', appliesTo: 'BOTH', archived: false },
    ]);
    const candidate = demoCandidate();
    candidate.item!.merchant = 'Swiggy';
    page.open(candidate);
    expect(page.editor.controls.category.value).toBe('dining');
    page.chooseReviewCategory('shopping');
    page.editor.controls.merchant.setValue('Zomato');
    expect(page.editor.controls.category.value).toBe('shopping');
    page.confirmSeparatePurchase();
    await fixture.whenStable();
    expect(sync.savePurchaseReview).toHaveBeenLastCalledWith(
      candidate.id,
      expect.objectContaining({ category: 'shopping', categoryOverridden: true }),
    );
    sync.loadPurchaseReview.mockResolvedValueOnce({
      mode: 'CARD',
      source: 'demo-card',
      amount: '10',
      merchant: 'Swiggy',
      transactionDate: candidate.item!.eventDate,
      category: 'shopping',
      categoryOverridden: true,
      existing: '',
      separate: false,
      paymentMethod: 'NONE',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: '',
    });
    page.open(candidate);
    await fixture.whenStable();
    expect(page.editor.controls.category.value).toBe('shopping');
    page.editor.controls.merchant.setValue('Swiggy Instamart');
    expect(page.editor.controls.category.value).toBe('shopping');
    sync.loadPurchaseReview.mockResolvedValueOnce({
      mode: 'CARD',
      source: 'demo-card',
      amount: '10',
      merchant: 'Swiggy',
      transactionDate: candidate.item!.eventDate,
      category: 'deleted',
      categoryOverridden: true,
      existing: '',
      separate: false,
      paymentMethod: 'NONE',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: '',
    });
    page.open(candidate);
    await fixture.whenStable();
    expect(page.editor.controls.category.value).toBe('other');
    expect(page.notice()).toContain('original category is unavailable');
  });
  const locked = signal(false);
  const foreground = signal(true);
  const candidates = signal<readonly SmsCandidate[]>([]);
  const status = signal<ScanStatus | null>(null);
  const requestingPermission = signal(false);
  const changingSync = signal(false);
  const navigation = signal<{ extras: { info?: unknown; state?: Record<string, unknown> } } | null>(
    null,
  );
  const routerNavigate = vi.fn().mockResolvedValue(true);
  const swipePreference = signal(false);
  const setDurableUiPreference = vi.fn().mockResolvedValue(undefined);
  const sync = {
    fastagCreditDebitIds: signal<ReadonlySet<string>>(new Set()),
    lock: { locked, foreground },
    candidates,
    status,
    requestingPermission,
    changingSync,
    syncEnabled: computed(() => status()?.permission === 'granted' && status()?.enabled === true),
    canScan: computed(
      () =>
        status()?.permission === 'granted' && status()?.enabled === true && !requestingPermission(),
    ),
    busy: signal(false),
    reconciling: signal(false),
    verificationFailed: signal(false),
    walletHistoryRefreshNeeded: signal(false),
    error: signal(''),
    duplicates: signal(0),
    total: signal(0),
    savedTotal: signal(0),
    pendingTotal: signal(0),
    matchedTotal: signal(0),
    importedTotal: signal(0),
    unreadTotal: signal(0),
    markingRead: signal(false),
    markRead: vi.fn().mockResolvedValue(undefined),
    markAllRead: vi.fn().mockResolvedValue(401),
    notice: signal(''),
    reviewPage: signal(0),
    refresh: vi.fn().mockResolvedValue(undefined),
    approve: vi.fn(),
    decide: vi.fn().mockResolvedValue('committed'),
    relatedFor: vi.fn().mockResolvedValue([]),
    validateResumedReview: vi.fn().mockResolvedValue([]),
    enable: vi.fn(),
    refreshAccess: vi.fn().mockResolvedValue(undefined),
    openSettings: vi.fn().mockResolvedValue(undefined),
    filterReview: vi.fn().mockResolvedValue(undefined),
    loadReviewFilters: vi.fn().mockImplementation(async () => defaultReviewFilters()),
    enterFromReview: vi.fn().mockResolvedValue(undefined),
    dismiss: vi.fn(),
    undoDismissal: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    scan: vi.fn().mockResolvedValue(undefined),
    turnPage: vi.fn().mockResolvedValue(undefined),
    approveBank: vi.fn().mockResolvedValue(undefined),
    loadPurchaseReview: vi.fn<() => Promise<PurchaseReviewDraft | null>>().mockResolvedValue(null),
    savePurchaseReview: vi.fn().mockResolvedValue(undefined),
    splitSuggestion: vi.fn().mockResolvedValue(null),
  };
  const bankCashTracking = signal({ enabled: false, askCardSettlementFunding: false });
  const paymentSources = signal<readonly PaymentSource[]>([]);
  const store = {
    cards: signal<readonly CreditCard[]>([]),
    paymentSources,
    categories: signal<readonly Category[]>([]),
    transactions: signal<readonly CardTransaction[]>([]),
    loans: signal([]),
    emiInstallments: signal([]),
    smsSwipeActionsEnabled: swipePreference,
    setDurableUiPreference,
    sourceDetail: () => 'DEMO',
    bankCashTracking,
    bankAccounts: computed(() => paymentSources().filter((source) => source.kind === 'DEBIT')),
    activePaymentSources: computed(() => paymentSources()),
    alphabeticalActiveCards: signal<CreditCard[]>([]),
    cardSettlementFundingAccounts: signal([]),
    transfers: signal([]),
    fundingFor: () => undefined,
    addBankAccount: vi.fn(),
  };
  it('shows a seven-second dismissal Undo and keeps visible row actions together', async () => {
    const candidate = demoCandidate();
    candidates.set([candidate]);
    const dismissal = {
      id: candidate.id,
      token: 'synthetic',
      at: 'synthetic',
      expires: Date.now() + 7000,
      previous: {},
    };
    sync.dismiss.mockResolvedValue(dismissal);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    const show = vi.spyOn(TestBed.inject(SnackbarService), 'show');
    fixture.componentInstance.swipeRead(candidate);
    await fixture.whenStable();
    await vi.waitFor(() => expect(show).toHaveBeenCalled());
    expect(sync.dismiss).toHaveBeenCalledWith(candidate.id);
    expect(show).toHaveBeenCalledWith(
      'SMS suggestion dismissed',
      'INFO',
      7000,
      expect.objectContaining({ label: 'Undo' }),
    );
    TestBed.inject(SnackbarService).runAction();
    await fixture.whenStable();
    expect(sync.undoDismissal).toHaveBeenCalledWith(dismissal);
    const buttons = fixture.nativeElement.querySelectorAll('.row-actions button');
    expect(buttons.length).toBe(2);
    expect(buttons[0].textContent).toContain('Review & add');
    expect(buttons[1].textContent).toContain('Mark read');
  });
  beforeEach(() => {
    sync.splitSuggestion.mockReset().mockResolvedValue(null);
    sync.loadPurchaseReview.mockReset().mockResolvedValue(null);
    sync.savePurchaseReview.mockClear();
    locked.set(false);
    foreground.set(true);
    candidates.set([]);
    status.set(null);
    requestingPermission.set(false);
    changingSync.set(false);
    navigation.set(null);
    sync.busy.set(false);
    sync.reconciling.set(false);
    sync.verificationFailed.set(false);
    sync.fastagCreditDebitIds.set(new Set());
    sync.walletHistoryRefreshNeeded.set(false);
    sync.total.set(0);
    sync.reviewPage.set(0);
    sync.unreadTotal.set(0);
    sync.markingRead.set(false);
    store.cards.set([]);
    store.paymentSources.set([]);
    store.categories.set([
      { id: 'other', name: 'Other', icon: 'category', archived: false, appliesTo: 'BOTH' },
    ]);
    bankCashTracking.set({ enabled: false, askCardSettlementFunding: false });
    store.transactions.set([]);
    consumerWalletEnabled.set(false);
    consumerWalletList.set([]);
    store.loans.set([]);
    store.emiInstallments.set([]);
    swipePreference.set(false);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    vi.clearAllMocks();
    sync.loadReviewFilters.mockImplementation(async () => defaultReviewFilters());
    TestBed.configureTestingModule({
      imports: [SmsSyncPage],
      providers: [
        { provide: Router, useValue: { currentNavigation: navigation, navigate: routerNavigate } },
        { provide: SmsReviewService, useValue: sync },
        {
          provide: CardNestStore,
          useValue: store,
        },
        { provide: ConsumerWalletService, useValue: consumerWalletService },
      ],
    });
  });
  it('keeps Add to split payment distinct from duplicate matching and separate-purchase choices without posting money', async () => {
    store.cards.set([demoCard]);
    const first: CardTransaction = {
      id: 'first-split-payment',
      cardId: 'meal',
      type: 'PURCHASE',
      amountMinor: 20000,
      currencyCode: 'INR',
      transactionDate: '2026-10-18',
      merchant: 'Local Market',
      categoryId: 'other',
      attachmentIds: [],
      createdAt: 'before',
      updatedAt: 'before',
    };
    store.transactions.set([
      first,
      { ...first, id: 'duplicate-candidate', cardId: demoCard.id, amountMinor: 10000 },
    ]);
    const proposal = {
      targetId: first.id,
      previousCandidateId: 'previous-sms',
      previousTransactionId: first.id,
      approximate: true,
      reason: 'Consecutive financial alerts; receipt timing is approximate.',
    };
    sync.splitSuggestion.mockResolvedValue(proposal);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(demoCandidate());
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-sms-split-suggestion')?.textContent).toContain(
      'Add to split payment',
    );
    const calls = sync.approve.mock.calls.length;
    page.chooseSmsSplit(first.id);
    expect(page.editor.getRawValue()).toMatchObject({
      existing: '',
      separate: false,
      splitTarget: first.id,
    });
    expect(sync.savePurchaseReview).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ splitTargetId: first.id }),
    );
    page.confirmSeparatePurchase();
    expect(page.editor.getRawValue()).toMatchObject({
      existing: '',
      separate: true,
      splitTarget: '',
    });
    page.chooseSmsSplit(first.id);
    page.chooseExisting('duplicate-candidate');
    expect(page.editor.getRawValue()).toMatchObject({
      existing: 'duplicate-candidate',
      separate: false,
      splitTarget: '',
    });
    expect(sync.approve.mock.calls.length).toBe(calls);
    expect(store.transactions()).toHaveLength(2);
  });
  it('explains whether a duplicate suggestion came from the original SMS date instead of the edited review date', async () => {
    store.cards.set([demoCard]);
    const candidate = demoCandidate();
    store.transactions.set([
      {
        id: 'original-date',
        cardId: demoCard.id,
        type: 'PURCHASE',
        amountMinor: 10000,
        currencyCode: 'INR',
        transactionDate: candidate.item!.eventDate,
        categoryId: 'other',
        attachmentIds: [],
        createdAt: 'before',
        updatedAt: 'before',
      },
    ]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    page.editor.controls.transactionDate.setValue('2026-10-20');
    expect(page.purchaseMatches()[0].reason).toContain('original SMS event date 18-10-2026');
    expect(page.purchaseMatches()[0].reason).toContain('edited review date 20-10-2026');
    expect(page.purchaseTimingNote()).toContain('checked separately');
  });
  it('shows visible match and separate choices without opening reconciliation, preserves edits and only records a choice', async () => {
    store.cards.set([demoCard]);
    const candidate = demoCandidate();
    store.transactions.set([
      {
        id: 'earlier',
        cardId: demoCard.id,
        type: 'PURCHASE',
        amountMinor: 10000,
        currencyCode: 'INR',
        transactionDate: '2026-10-18',
        merchant: 'Earlier shop',
        categoryId: 'other',
        attachmentIds: [],
        createdAt: 'before',
        updatedAt: 'before',
      },
    ]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    store.categories.update((categories) => [
      ...categories,
      {
        id: 'groceries',
        name: 'Pantry Staples',
        icon: 'category',
        archived: false,
        appliesTo: 'BOTH',
      },
    ]);
    page.open(candidate);
    page.editor.patchValue({
      merchant: 'Milk',
      category: 'groceries',
      smsAdditionalComment: 'Second visit',
      paymentMethod: 'CARD',
    });
    page.chooseReviewCategory('groceries');
    fixture.detectChanges();
    const panel = fixture.nativeElement.querySelector('app-sms-purchase-comparison') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.closest('details')).toBeNull();
    expect(panel.textContent).toContain('Time not recorded');
    expect(panel.textContent).toContain('Earlier shop');
    const approve = sync.approve.mock.calls.length;
    (panel.querySelector('button') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(page.editor.controls.existing.value).toBe('earlier');
    expect(panel.querySelector('[aria-pressed="true"]')?.textContent).toContain(
      'Match earlier entry',
    );
    Array.from(panel.querySelectorAll('button'))
      .find((button) => button.textContent?.includes('Confirm separate'))!
      .click();
    fixture.detectChanges();
    expect(page.editor.getRawValue()).toMatchObject({
      existing: '',
      separate: true,
      merchant: 'Milk',
      category: 'groceries',
      smsAdditionalComment: 'Second visit',
      paymentMethod: 'CARD',
    });
    expect(sync.approve.mock.calls.length).toBe(approve);
    expect(store.transactions()).toHaveLength(1);
    expect(panel.textContent).toContain('Confirmed separate purchase');
    expect(sync.savePurchaseReview).toHaveBeenLastCalledWith(
      candidate.id,
      expect.objectContaining({ separate: true, merchant: 'Milk' }),
    );
  });
  it('invalidates a purchase choice on source, amount or date edits and distinguishes a manually selected card', async () => {
    store.cards.set([demoCard]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const candidate = demoCandidate();
    candidate.item!.cardDigits = undefined;
    page.open(candidate);
    page.editor.controls.source.setValue(demoCard.id);
    expect(page.sourceLabel(candidate)).toContain('Manually selected:');
    expect(page.sourceLabel(candidate)).toContain('did not contain identifiable card digits');
    for (const update of [
      { amount: '101' },
      { transactionDate: '2026-10-19' },
      { source: 'different-card' },
    ]) {
      page.confirmSeparatePurchase();
      page.editor.patchValue(update);
      expect(page.editor.controls.separate.value).toBe(false);
      expect(page.editor.controls.existing.value).toBe('');
    }
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-sms-purchase-comparison')).toBeNull();
  });
  it('restores a saved separate choice and edited review fields after reopening', async () => {
    store.cards.set([demoCard]);
    sync.loadPurchaseReview.mockResolvedValueOnce({
      mode: 'CARD',
      source: demoCard.id,
      amount: '100',
      merchant: 'Saved milk',
      transactionDate: '2026-10-18',
      category: 'groceries',
      existing: '',
      separate: true,
      paymentMethod: 'CARD',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: 'Second visit',
    });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.open(demoCandidate());
    await fixture.whenStable();
    expect(fixture.componentInstance.editor.getRawValue()).toMatchObject({
      merchant: 'Saved milk',
      separate: true,
      smsAdditionalComment: 'Second visit',
    });
  });
  it('clears a saved split choice when the original financial sequence can no longer be established', async () => {
    store.cards.set([demoCard]);
    sync.loadPurchaseReview.mockResolvedValueOnce({
      mode: 'CARD',
      source: demoCard.id,
      amount: '100',
      merchant: 'Saved purchase',
      transactionDate: '2026-10-18',
      category: 'other',
      existing: '',
      separate: false,
      splitTargetId: 'stale-group',
      paymentMethod: 'NONE',
      paymentMethodDetail: '',
      paymentMethodCustom: '',
      smsAdditionalComment: '',
    });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.open(demoCandidate());
    await fixture.whenStable();
    expect(fixture.componentInstance.editor.controls.splitTarget.value).toBe('');
    expect(fixture.componentInstance.editor.controls.merchant.value).toBe('Saved purchase');
    expect(fixture.componentInstance.notice()).toContain('fresh continuity review');
  });
  it('uses compact icon-labelled swipe actions and keeps explicit row buttons when swipe is off', async () => {
    candidates.set([demoCandidate()]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const candidate = fixture.nativeElement.querySelector('.candidate') as HTMLElement;
    expect(candidate.querySelectorAll('.row-actions button')).toHaveLength(2);
    expect(candidate.querySelector('.candidate-menu-trigger')).toBeNull();
  });
  it.each(['light', 'dark'])(
    'spaces swipe actions and announces finite review loading in %s mode',
    async (theme) => {
      document.documentElement.setAttribute('data-theme', theme);
      const fixture = TestBed.createComponent(SmsSyncPage);
      fixture.detectChanges();
      await fixture.whenStable();
      sync.reconciling.set(true);
      fixture.detectChanges();
      const status = fixture.nativeElement.querySelector('.review-loading-status') as HTMLElement;
      const actions = fixture.nativeElement.querySelector(
        '.review-preference-actions',
      ) as HTMLElement;
      expect(status.getAttribute('role')).toBe('status');
      expect(status.getAttribute('aria-live')).toBe('polite');
      expect(status.textContent).toContain('Loading review items…');
      expect(status.textContent).toContain('Checking saved transactions and SMS links…');
      expect(status.querySelector('.review-loading-spinner')?.getAttribute('aria-hidden')).toBe(
        'true',
      );
      expect(actions.querySelector('#restore-default-review-filters')).not.toBeNull();
      expect(actions.querySelector('[aria-label="Enable SMS Review swipe actions"]')).toBeNull();
      expect(actions.contains(status)).toBe(false);
      const audit = await axe.run(status, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
        rules: { 'color-contrast': { enabled: false } },
      });
      expect(audit.violations).toEqual([]);
      candidates.set([demoCandidate()]);
      sync.reconciling.set(false);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.review-loading-spinner')).toBeNull();
      expect(fixture.nativeElement.querySelector('.candidate')).not.toBeNull();
      document.documentElement.removeAttribute('data-theme');
    },
    30_000,
  );
  it('preselects a suffix-free Pluxee wallet and merchant-based Dining, with an available-category fallback', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    const actualStore = TestBed.inject(CardNestStore);
    actualStore.paymentSources.set([
      {
        id: 'synthetic-meal',
        kind: 'MEAL',
        nickname: 'Synthetic meal',
        institution: 'Sodexo',
        noLimit: false,
        autoLoad: false,
        archived: false,
        balanceMinor: 10000,
      },
    ]);
    actualStore.categories.set([
      { id: 'dining', name: 'Dining', icon: 'restaurant', archived: false, appliesTo: 'BOTH' },
      { id: 'other', name: 'Other', icon: 'category', archived: false, appliesTo: 'BOTH' },
    ]);
    const original = demoCandidate();
    const candidate: SmsCandidate = {
      ...original,
      kind: 'PLUXEE_PURCHASE',
      item: {
        ...original.item!,
        merchant: 'Zomato',
        kind: 'PLUXEE_PURCHASE',
        issuer: 'Pluxee',
        cardDigits: undefined,
      },
    };
    fixture.componentInstance.open(candidate);
    expect(fixture.componentInstance.editor.controls.source.value).toBe('synthetic-meal');
    expect(fixture.componentInstance.editor.controls.category.value).toBe('dining');
    actualStore.categories.update((categories) =>
      categories.filter((category) => category.id !== 'dining'),
    );
    fixture.componentInstance.open(candidate);
    expect(fixture.componentInstance.editor.controls.category.value).toBe('other');
    fixture.componentInstance.open({
      ...candidate,
      kind: 'PLUXEE_TOPUP',
      item: { ...candidate.item!, kind: 'PLUXEE_TOPUP' },
    });
    expect(fixture.componentInstance.editor.controls.category.value).toBe('other');
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.detectChanges();
    await fixture.whenStable();
  });
  it('compacts Android swipe cards into an accessible actions menu with semantic SVG swipe panels', async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    swipePreference.set(true);
    const candidate = demoCandidate();
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('.candidate') as HTMLElement;
    expect(card.querySelector('.row-actions')).toBeNull();
    expect(card.querySelector('.candidate-menu-trigger')).not.toBeNull();
    expect(card.querySelector('.swipe-review-hint app-icon svg')).not.toBeNull();
    expect(card.querySelector('.swipe-read-hint app-icon svg')).not.toBeNull();
    expect(card.querySelector('.swipe-review-hint')?.textContent).toContain('Review');
    expect(card.querySelector('.swipe-read-hint')?.textContent).toContain('Dismiss');
    expect(card.textContent).not.toMatch(/[←→➜]/);
    const trigger = card.querySelector('.candidate-menu-trigger') as HTMLButtonElement;
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = fixture.nativeElement.querySelector('[role=menu]') as HTMLElement;
    expect(card.contains(menu)).toBe(false);
    expect(menu.classList).toContain('candidate-menu-overlay');
    expect(fixture.nativeElement.querySelector('.review-panel')?.classList).toContain(
      'candidate-menu-open',
    );
    expect(menu.querySelectorAll('[role=menuitem]')).toHaveLength(2);
    expect(menu.textContent).toContain('Review & add');
    expect(menu.textContent).toContain('Mark read');
    expect(card.classList).toContain('candidate-menu-owner');
    trigger.click();
    fixture.detectChanges();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(fixture.nativeElement.querySelector('[role=menu]')).toBeNull();
    trigger.click();
    fixture.detectChanges();
    const reopenedMenu = fixture.nativeElement.querySelector('[role=menu]') as HTMLElement;
    (reopenedMenu.querySelector('[role=menuitem]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selected()?.id).toBe(candidate.id);
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.componentInstance.closeEditor();
    fixture.detectChanges();
    trigger.click();
    fixture.detectChanges();
    fixture.componentInstance.escape();
    await fixture.whenStable();
    expect(fixture.componentInstance.candidateMenuId()).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fixture.nativeElement.remove();
  });
  it('keeps matched cards reachable through the compact menu without offering enabled dismissal', async () => {
    vi.mocked(Capacitor.getPlatform).mockReturnValue('android');
    swipePreference.set(true);
    const candidate = {
      ...demoCandidate(),
      state: 'MATCHED_EXISTING' as const,
      transactionId: 'tx',
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const card = fixture.nativeElement.querySelector('.candidate') as HTMLElement;
    expect(card.querySelector('.swipe-read-hint')?.classList).toContain('swipe-action-disabled');
    (card.querySelector('.candidate-menu-trigger') as HTMLButtonElement).click();
    fixture.detectChanges();
    const menu = fixture.nativeElement.querySelector('[role=menu]') as HTMLElement;
    expect(menu.textContent).toContain('View transaction');
    expect(menu.textContent).toContain('Review details');
    expect(menu.textContent).toContain('Mark read');
  });
  it('restores applied SQLite filters into the controls without saving them again or approving', async () => {
    sync.loadReviewFilters.mockResolvedValueOnce({
      state: 'DEFERRED',
      kind: 'REFUND',
      search: 'Synthetic shop',
      source: '54321',
      from: '2026-01-01',
      to: '2026-02-28',
      read: 'READ',
    });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.search()).toBe('Synthetic shop');
    expect(fixture.componentInstance.sourceFilter()).toBe('54321');
    expect(fixture.componentInstance.kind()).toBe('REFUND');
    expect(fixture.componentInstance.state()).toBe('DEFERRED');
    expect(fixture.componentInstance.readFilter()).toBe('READ');
    expect(fixture.componentInstance.from()).toBe('2026-01-01');
    expect(fixture.componentInstance.to()).toBe('2026-02-28');
    expect(sync.filterReview).not.toHaveBeenCalled();
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.componentInstance.search.set('Unapplied edit');
    expect(sync.filterReview).not.toHaveBeenCalled();
    fixture.componentInstance.applyFilters();
    await fixture.whenStable();
    expect(sync.filterReview).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'Unapplied edit' }),
    );
  });
  it('offers exactly two custom sort choices and changing order preserves active filters', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    expect(page.sortOrder()).toBe('RECEIVED_DESC');
    expect(page.sortOrderOptions.map((option) => option.value)).toEqual([
      'RECEIVED_DESC',
      'TRANSACTION_DESC',
    ]);
    expect(fixture.nativeElement.querySelector('select')).toBeNull();

    page.search.set('Synthetic merchant');
    page.sourceFilter.set('4321');
    page.state.set('DEFERRED');
    page.readFilter.set('READ');
    page.from.set('2026-10-01');
    page.to.set('2026-10-31');
    page.changeSortOrder('TRANSACTION_DESC');
    await fixture.whenStable();
    expect(sync.filterReview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: 'Synthetic merchant',
        source: '4321',
        state: 'DEFERRED',
        read: 'READ',
        from: '2026-10-01',
        to: '2026-10-31',
        sortOrder: 'TRANSACTION_DESC',
      }),
    );
  });
  it('keeps SMS filter edits in a draft until Apply and discards them on Cancel', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    vi.mocked(sync.filterReview).mockClear();

    page.openFilterDialog();
    page.updateFilterDraft('state', 'DEFERRED');
    page.updateFilterDraft('source', '54321');
    expect(page.state()).toBe('PENDING');
    expect(page.sourceFilter()).toBe('');
    page.closeFilterDialog();
    expect(page.filterDraft()).toBeNull();
    expect(page.state()).toBe('PENDING');
    expect(page.sourceFilter()).toBe('');
    expect(sync.filterReview).not.toHaveBeenCalled();

    page.openFilterDialog();
    page.updateFilterDraft('state', 'DEFERRED');
    page.updateFilterDraft('source', '54321');
    page.updateFilterDraft('from', '2026-03-02');
    page.updateFilterDraft('to', '2026-03-01');
    await page.applyFilterDraft();
    expect(page.filterDateError()).toBe('The start date must be on or before the through date.');
    expect(page.state()).toBe('PENDING');
    expect(sync.filterReview).not.toHaveBeenCalled();

    page.updateFilterDraft('to', '2026-03-03');
    await page.applyFilterDraft();
    await fixture.whenStable();
    expect(page.filterDraft()).toBeNull();
    expect(page.state()).toBe('DEFERRED');
    expect(page.sourceFilter()).toBe('54321');
    expect(sync.filterReview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        state: 'DEFERRED',
        source: '54321',
        from: '2026-03-02',
        to: '2026-03-03',
      }),
    );
    fixture.destroy();
  });
  it('keeps unapplied SMS filters visible and retryable when saving preferences fails', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    sync.filterReview
      .mockClear()
      .mockRejectedValueOnce(new Error('Synthetic preference write failure'));

    page.openFilterDialog();
    page.updateFilterDraft('state', 'DEFERRED');
    await page.applyFilterDraft();

    expect(sync.filterReview).toHaveBeenCalledOnce();
    expect(page.state()).toBe('PENDING');
    expect(page.filterDraft()?.state).toBe('DEFERRED');
    expect(page.filterDialogOpen()).toBe(true);
    expect(page.filterSaving()).toBe(false);
    expect(page.filterPersistenceError()).toBe('Synthetic preference write failure');
    fixture.destroy();
  });
  it('applies saved SMS filters and offers retry when the inbox refresh fails afterward', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    sync.filterReview
      .mockClear()
      .mockRejectedValueOnce(
        new SmsReviewFilterRefreshError(new Error('Synthetic inbox query failure')),
      );
    sync.refresh.mockClear().mockResolvedValue(undefined);

    page.openFilterDialog();
    page.updateFilterDraft('state', 'DEFERRED');
    await page.applyFilterDraft();

    expect(page.state()).toBe('DEFERRED');
    expect(page.filterDialogOpen()).toBe(false);
    expect(page.retryFilterRefresh()).toBe(true);
    expect(page.notice()).toContain('filters were saved');
    await page.retryReviewInboxRefresh();
    expect(sync.refresh).toHaveBeenCalledOnce();
    expect(page.retryFilterRefresh()).toBe(false);
    fixture.destroy();
  });
  it('prevents duplicate SMS filter Apply while the preference write is pending', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    let finish!: () => void;
    sync.filterReview
      .mockClear()
      .mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));

    page.openFilterDialog();
    page.updateFilterDraft('state', 'DEFERRED');
    const applying = page.applyFilterDraft();
    await page.applyFilterDraft();
    page.closeFilterDialog();
    expect(sync.filterReview).toHaveBeenCalledOnce();
    expect(page.filterSaving()).toBe(true);
    expect(page.filterDialogOpen()).toBe(true);
    finish();
    await applying;
    expect(page.filterSaving()).toBe(false);
    expect(page.state()).toBe('DEFERRED');
    expect(page.filterDialogOpen()).toBe(false);
    fixture.destroy();
  });
  it('distinguishes transaction time, SMS receipt time, receipt-date fallback, and paste processing time', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const base = demoCandidate();

    const explicit = page.reviewTimestamp({
      ...base,
      item: {
        ...base.item!,
        eventDate: '2026-10-25',
        eventAt: '2026-10-25T16:55:00.000Z',
        eventTime: '22:25:00',
        eventTimeExplicit: true,
        dateFallback: false,
      },
    });
    expect(explicit).toMatchObject({
      primaryLabel: 'Transaction',
      primaryValue: '25-10-2026 · 10:25 PM',
    });
    expect(explicit).not.toHaveProperty('secondary');
    expect(explicit.primaryValue).not.toContain('12:00 AM');

    const dateOnlyCandidate = {
      ...base,
      item: {
        ...base.item!,
        eventDate: '2026-10-26',
        eventAt: '2026-10-26T00:00:00.000Z',
        eventTime: '00:00:00',
        eventTimeExplicit: false,
        receivedAt: Date.parse('2026-10-26T17:37:00.000Z'),
        dateFallback: false,
      },
    };
    const dateOnlySameDay = page.reviewTimestamp(dateOnlyCandidate);
    expect(dateOnlySameDay).toMatchObject({
      primaryLabel: 'Transaction date',
      primaryValue: '26-10-2026',
      secondary: 'SMS received: 11:07 PM',
    });
    candidates.set([dateOnlyCandidate]);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.candidate-timestamp')?.textContent).toContain(
      'SMS received: 11:07 PM',
    );

    const dateOnlyNextDay = page.reviewTimestamp({
      ...base,
      item: {
        ...base.item!,
        eventDate: '2026-10-25',
        eventAt: '2026-10-25T00:00:00.000Z',
        eventTime: '00:00:00',
        eventTimeExplicit: false,
        receivedAt: Date.parse('2026-10-26T21:00:00.000Z'),
        dateFallback: false,
      },
    });
    expect(dateOnlyNextDay.primaryLabel).toBe('Transaction date');
    expect(dateOnlyNextDay.secondary).toContain('SMS received: 27-10-2026');
    expect(dateOnlyNextDay.secondary).toContain('2:30 AM');

    const invalidReceivedAt = page.reviewTimestamp({
      ...base,
      item: {
        ...base.item!,
        eventDate: '2026-10-26',
        eventAt: '2026-10-26T00:00:00.000Z',
        eventTime: '00:00:00',
        eventTimeExplicit: false,
        receivedAt: -1,
        dateFallback: false,
      },
    });
    expect(invalidReceivedAt.primaryLabel).toBe('Transaction date');
    expect(invalidReceivedAt.secondary).toBeUndefined();

    const receiptFallback = page.reviewTimestamp({
      ...base,
      item: {
        ...base.item!,
        eventDate: '2026-10-27',
        eventAt: '2026-10-26T21:00:00.000Z',
        eventTime: '02:30:00',
        eventTimeExplicit: false,
        receivedAt: Date.parse('2026-10-26T21:00:00.000Z'),
        dateFallback: true,
      },
    });
    expect(receiptFallback).toMatchObject({
      primaryLabel: 'Date and time',
      secondary: 'Based on SMS received date and time',
    });
    expect(receiptFallback.primaryValue).toContain('27-10-2026');
    expect(receiptFallback.primaryValue).toContain('2:30 AM');

    const pastedFallback = page.reviewTimestamp({
      ...base,
      item: {
        ...base.item!,
        providerId: 'paste',
        eventDate: '2026-10-27',
        eventAt: '2026-10-26T21:00:00.000Z',
        eventTime: '02:30:00',
        eventTimeExplicit: false,
        receivedAt: Date.parse('2026-10-26T21:00:00.000Z'),
        dateFallback: true,
      },
    });
    expect(pastedFallback.secondary).toBe('Based on paste processing time');
    expect(pastedFallback.secondary).not.toContain('SMS received');
  });
  it('does not request permission or approve money when the page opens', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    expect(sync.enable).not.toHaveBeenCalled();
    expect(sync.approve).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Nothing changes your transactions');
  });
  it('initializes Multiple once, preserves custom selections across mode changes, removes chips and saves them', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.kind.set('REFUND');
    page.changeTypeMode('MULTIPLE');
    expect(page.multipleKinds()).toEqual(defaultReviewFilters().kinds);
    page.multipleKinds.set(['REFUND', 'CASHBACK']);
    page.changeTypeMode('SINGLE');
    expect(page.kind()).toBe('REFUND');
    page.changeTypeMode('MULTIPLE');
    expect(page.multipleKinds()).toEqual(['REFUND', 'CASHBACK']);
    page.removeFilter('type:REFUND');
    await fixture.whenStable();
    expect(sync.filterReview).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'MULTIPLE', kinds: ['CASHBACK'], multipleInitialized: true }),
    );
  });
  it('shows OR only between type chips, selected inbox semantics and an accessible bottom-sheet picker', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.changeTypeMode('MULTIPLE');
    page.multipleKinds.set(['PURCHASE', 'CASHBACK']);
    page.openFilterDialog();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('.type-chips .or-separator')).toHaveLength(1);
    expect(root.querySelector('.type-chips')?.textContent).not.toContain('(OR)');
    expect(root.querySelector('.inbox-tabs button[aria-pressed="true"]')?.textContent).toContain(
      'Needs review',
    );
    root.querySelector<HTMLButtonElement>('app-sms-type-picker > button')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(root.querySelector('app-sms-type-picker dialog[open]')?.textContent).toContain(
      'Select transaction types',
    );
    const picker = root.querySelector('app-sms-type-picker dialog')!;
    picker.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
    expect(root.querySelector('app-sms-type-picker dialog')).toBeNull();
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('blocks a legacy deadline-only purchase and releases transient evidence on modal close', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const candidate = demoCandidate();
    candidate.item!.parserVersion = 1;
    candidate.item!.dueDate = candidate.item!.eventDate;
    fixture.componentInstance.open(candidate);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button[type="submit"]')).toBeNull();
    expect(fixture.componentInstance.matchReason(candidate)).toContain('Recheck the original SMS');
    fixture.componentInstance.closeEditor();
    expect(fixture.componentInstance.related()).toEqual([]);
    expect(fixture.componentInstance.selected()).toBeNull();
  });
  it('hides pending work and disables Scan for denied access even with legacy pending fields', () => {
    status.set({
      permission: 'denied',
      enabled: true,
      more: true,
      backgroundPending: true,
      cursorDate: 42,
      cursorId: 17,
      completedAt: 0,
      pages: 0,
      scanned: 0,
      found: 0,
      error: '',
      settingsRecommended: true,
    });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('Background catch-up is pending');
    const buttons = [...fixture.nativeElement.querySelectorAll('button')] as HTMLButtonElement[];
    expect(buttons.find((b) => b.textContent?.includes('Resume scan'))?.disabled).toBe(true);
    buttons.find((b) => b.textContent?.includes('Open app settings'))?.click();
    expect(sync.openSettings).toHaveBeenCalledOnce();
  });
  it('disables repeated Enable taps while requesting and shows the actual request state', () => {
    requestingPermission.set(true);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    expect(
      (fixture.nativeElement.querySelector('[role=switch]') as HTMLInputElement).disabled,
    ).toBe(true);
    expect(fixture.nativeElement.textContent).toContain(
      "Waiting for Android's SMS permission response.",
    );
  });
  it('only explicit transient SMS Review navigation invokes first-entry handling', async () => {
    navigation.set({ extras: { info: { smsReviewEntry: true } } });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sync.enterFromReview).toHaveBeenCalledExactlyOnceWith(30);
    foreground.set(false);
    fixture.detectChanges();
    foreground.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sync.enterFromReview).toHaveBeenCalledOnce();
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('persisted browser state cannot replay a permission request on restart', async () => {
    navigation.set({ extras: { state: { smsReviewEntry: true } } });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sync.enterFromReview).not.toHaveBeenCalled();
    expect(sync.enable).not.toHaveBeenCalled();
  });
  const grantedStatus = (enabled: boolean): ScanStatus => ({
    permission: 'granted',
    enabled,
    cursorDate: 42,
    cursorId: 17,
    completedAt: 0,
    pages: 2,
    scanned: 200,
    found: 10,
    more: false,
    error: '',
  });
  it('keeps granted-but-disabled sync OFF and Scan disabled; denial cannot leave an optimistic ON switch', async () => {
    status.set(grantedStatus(false));
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('[role=switch]') as HTMLInputElement;
    expect(input.checked).toBe(false);
    const scan = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ].find((button) => button.textContent?.includes('Scan now'))!;
    expect(scan.disabled).toBe(true);
    input.checked = true;
    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sync.enable).toHaveBeenCalledWith(30);
    expect(input.checked).toBe(false);
    status.set(grantedStatus(true));
    fixture.detectChanges();
    expect(input.checked).toBe(true);
    expect(scan.disabled).toBe(false);
    input.checked = false;
    input.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(sync.disable).toHaveBeenCalledOnce();
    status.set(grantedStatus(false));
    fixture.detectChanges();
    expect(input.checked).toBe(false);
    expect(scan.disabled).toBe(true);
  });
  it('keeps Cancel functional and prevents a repeated Scan during discovery', async () => {
    status.set(grantedStatus(true));
    sync.busy.set(true);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    const buttons = [
      ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
    ];
    expect(buttons.find((button) => button.textContent?.includes('Scanning…'))?.disabled).toBe(
      true,
    );
    buttons.find((button) => button.textContent?.includes('Cancel scan'))?.click();
    await fixture.whenStable();
    expect(sync.cancel).toHaveBeenCalledOnce();
    expect(sync.scan).not.toHaveBeenCalled();
  });
  it('shows balanced pagination only for multiple pages and respects both boundaries', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.pagination')).toBeNull();
    sync.total.set(401);
    fixture.detectChanges();
    const previous = fixture.nativeElement.querySelector(
      '[aria-label="Previous page"]',
    ) as HTMLButtonElement;
    const next = fixture.nativeElement.querySelector(
      '[aria-label="Next page"]',
    ) as HTMLButtonElement;
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(fixture.nativeElement.textContent).toContain('Page 1 of 3');
    next.click();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    expect(sync.turnPage).toHaveBeenCalledWith(1);
    sync.reviewPage.set(2);
    fixture.detectChanges();
    expect(previous.disabled).toBe(false);
    expect(next.disabled).toBe(true);
    previous.click();
    await fixture.whenStable();
    expect(sync.turnPage).toHaveBeenCalledWith(-1);
    sync.total.set(1);
    sync.reviewPage.set(0);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.pagination')).toBeNull();
  });
  it('refreshes permission on settings return without requesting or enabling', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    fixture.componentInstance.refreshAccess();
    expect(sync.refreshAccess).toHaveBeenCalledOnce();
    expect(sync.enable).not.toHaveBeenCalled();
  });
  it('removes all sensitive review content when locked or backgrounded', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    fixture.componentInstance.text.setValue('Synthetic private pasted message');
    locked.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Unlock CardNest');
    expect(fixture.nativeElement.querySelector('textarea')).toBeNull();
    expect(fixture.componentInstance.text.value).toBe('');
  });
  it.each([false, true])(
    'retains edited review fields after app switching with lock %s',
    async (withLock) => {
      const fixture = TestBed.createComponent(SmsSyncPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      const candidate = demoCandidate();
      page.open(candidate);
      page.editor.patchValue({ merchant: 'Synthetic edited merchant', amount: '42.21' });
      fixture.detectChanges();
      foreground.set(false);
      locked.set(withLock);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.review-dialog')).toBeNull();
      foreground.set(true);
      fixture.detectChanges();
      if (withLock) {
        expect(fixture.nativeElement.querySelector('.review-dialog')).toBeNull();
        locked.set(false);
        fixture.detectChanges();
      }
      await fixture.whenStable();
      fixture.detectChanges();
      await vi.waitFor(() =>
        expect(sync.validateResumedReview).toHaveBeenCalledWith(candidate, expect.any(Array)),
      );
      await vi.waitFor(() => expect(page.reviewSuspended()).toBe(false));
      fixture.detectChanges();
      expect(page.editor.controls.merchant.value).toBe('Synthetic edited merchant');
      expect(page.editor.controls.amount.value).toBe('42.21');
      expect(fixture.nativeElement.querySelector('.review-dialog')).not.toBeNull();
      page.closeEditor();
      expect(page.selected()).toBeNull();
      expect(sync.approve).not.toHaveBeenCalled();
      fixture.destroy();
    },
  );
  it('retires suggestions from an earlier foreground session and retains edited values', async () => {
    let resolveRelated!: (candidates: SmsCandidate[]) => void;
    let resolveSplit!: (proposal: null) => void;
    const lateRelated = new Promise<SmsCandidate[]>((resolve) => {
      resolveRelated = resolve;
    });
    const lateSplit = new Promise<null>((resolve) => {
      resolveSplit = resolve;
    });
    const latest = { ...demoCandidate(), id: 'latest-related' };
    sync.relatedFor.mockResolvedValue([latest]).mockReturnValueOnce(lateRelated);
    sync.splitSuggestion.mockReturnValueOnce(lateSplit);
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    const candidate = demoCandidate();
    page.open(candidate);
    page.editor.controls.source.setValue('synthetic-card');
    fixture.detectChanges();
    expect(sync.splitSuggestion).toHaveBeenCalled();
    page.editor.controls.splitTarget.setValue('reviewed-split-target');
    page.editor.controls.merchant.setValue('Synthetic edited merchant');
    foreground.set(false);
    fixture.detectChanges();
    foreground.set(true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.related()).toEqual([latest]));
    resolveRelated([{ ...candidate, id: 'retired-related' }]);
    resolveSplit(null);
    await fixture.whenStable();
    expect(page.related()).toEqual([latest]);
    expect(page.editor.controls.splitTarget.value).toBe('reviewed-split-target');
    expect(page.editor.controls.merchant.value).toBe('Synthetic edited merchant');
    sync.relatedFor.mockResolvedValue([]);
    fixture.destroy();
  });

  it.each([false, true])(
    'rechecks a related purchase after authorized resume when its amount changed=%s',
    async (changed) => {
      const fixture = TestBed.createComponent(SmsSyncPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const page = fixture.componentInstance;
      const store = TestBed.inject(CardNestStore);
      const purchase: CardTransaction = {
        id: 'synthetic-related-purchase',
        cardId: demoCard.id,
        type: 'PURCHASE',
        amountMinor: 16000,
        currencyCode: 'INR',
        transactionDate: '2026-10-17',
        categoryId: 'other',
        attachmentIds: [],
        createdAt: '2026-10-17T10:00:00Z',
        updatedAt: '2026-10-17T10:00:00Z',
      };
      const original = demoCandidate();
      const refund: SmsCandidate = {
        ...original,
        kind: 'REFUND',
        item: { ...original.item!, kind: 'REFUND' },
      };
      store.transactions.set([purchase]);
      sync.validateResumedReview.mockImplementationOnce(
        async (_candidate, references: readonly SmsReviewReference[]) =>
          references.flatMap((reference) =>
            reference.field === 'relatedPurchase' &&
            reference.version !== reviewTransactionIdentity(store.transactions()[0])
              ? [reference.field]
              : [],
          ),
      );
      page.open(refund);
      page.editor.patchValue({
        source: demoCard.id,
        relatedPurchase: purchase.id,
        merchant: 'Synthetic edited merchant',
        amount: '42.21',
        smsAdditionalComment: 'Keep this draft note',
      });
      fixture.detectChanges();
      expect(page.editor.controls.relatedPurchase.value).toBe(purchase.id);
      foreground.set(false);
      locked.set(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.review-dialog')).toBeNull();
      store.transactions.set([
        {
          ...purchase,
          amountMinor: changed ? 17000 : purchase.amountMinor,
          updatedAt: '2026-10-18T10:00:00Z',
        },
      ]);
      foreground.set(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.review-dialog')).toBeNull();
      locked.set(false);
      fixture.detectChanges();
      await vi.waitFor(() => expect(page.reviewSuspended()).toBe(false));
      expect(page.editor.getRawValue()).toMatchObject({
        source: demoCard.id,
        relatedPurchase: changed ? '' : purchase.id,
        merchant: 'Synthetic edited merchant',
        amount: '42.21',
        smsAdditionalComment: 'Keep this draft note',
      });
      fixture.destroy();
    },
  );

  it('blocks direct approval after a target is invalidated while preserving unaffected draft values', async () => {
    sync.validateResumedReview.mockResolvedValueOnce(['existing']);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(demoCandidate());
    page.editor.controls.merchant.setValue('Keep this edited merchant');
    page.editor.controls.existing.setValue('synthetic-removed-transaction');
    fixture.detectChanges();
    foreground.set(false);
    fixture.detectChanges();
    foreground.set(true);
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.invalidatedReviewFields()).toEqual(['existing']));
    expect(page.editor.controls.existing.value).toBe('');
    expect(page.editor.controls.merchant.value).toBe('Keep this edited merchant');
    page.approve(new SubmitEvent('submit', { cancelable: true }));
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('discards an invalidated candidate instead of restoring stale review details', async () => {
    sync.validateResumedReview.mockResolvedValueOnce(null);
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    page.open(demoCandidate());
    fixture.detectChanges();
    foreground.set(false);
    fixture.detectChanges();
    foreground.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await vi.waitFor(() => expect(page.selected()).toBeNull());
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('saved SMS changed');
    fixture.destroy();
  });
  it.each(['validation', 'refresh'] as const)(
    'keeps an edited draft when resume %s fails and restores it on retry',
    async (failure) => {
      const fixture = TestBed.createComponent(SmsSyncPage);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      page.open(demoCandidate());
      page.editor.patchValue({ merchant: 'Synthetic edited merchant', amount: '29.75' });
      fixture.detectChanges();
      foreground.set(false);
      fixture.detectChanges();
      if (failure === 'refresh')
        sync.refresh.mockRejectedValueOnce(new Error('temporary refresh error'));
      else sync.validateResumedReview.mockRejectedValueOnce(new Error('temporary read error'));
      locked.set(true);
      foreground.set(true);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.review-dialog')).toBeNull();
      locked.set(false);
      fixture.detectChanges();
      await vi.waitFor(() => expect(page.resumeFailed()).toBe(true));
      expect(page.reviewSuspended()).toBe(true);
      expect(page.editor.controls.amount.value).toBe('29.75');
      page.approve(new Event('submit'));
      expect(sync.approve).not.toHaveBeenCalled();
      fixture.detectChanges();
      const retry = [
        ...(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>),
      ].find((button) => button.textContent?.trim() === 'Retry review');
      retry?.click();
      await vi.waitFor(() => expect(page.reviewSuspended()).toBe(false));
      expect(page.editor.controls.merchant.value).toBe('Synthetic edited merchant');
      fixture.destroy();
    },
  );

  it.each(['DEFERRED', 'REJECTED'] as const)(
    'owns a delayed %s decision without closing the newer popup',
    async (state) => {
      const fixture = TestBed.createComponent(SmsSyncPage);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      const candidate = demoCandidate();
      page.open(candidate);
      let finish!: (outcome: string) => void;
      sync.decide.mockReturnValueOnce(
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
      );
      page.decide(candidate, state);
      page.decide(candidate, 'REJECTED');
      const loader = TestBed.inject(LoadingService);
      expect(loader.active()).toBe(true);
      await vi.waitFor(() => expect(sync.decide).toHaveBeenCalledTimes(1));
      const newer = { ...candidate, id: 'synthetic-new-review' };
      page.open(newer);
      finish('committed');
      await vi.waitFor(() => expect(loader.active()).toBe(false));
      expect(page.selected()).toBe(newer);
      expect(page.notice()).toBe('');
      fixture.destroy();
    },
  );

  it('guards a delayed approval, releases the loader on failure, and allows a known-safe retry', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    store.cards.set([demoCard]);
    page.open(demoCandidate());
    page.editor.controls.source.setValue(demoCard.id);
    let fail!: (error: Error) => void;
    sync.approve.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
    );
    page.approve(new Event('submit'));
    page.approve(new Event('submit'));
    const loader = TestBed.inject(LoadingService);
    expect(loader.message()).toBe('Approving SMS…');
    expect(sync.approve).toHaveBeenCalledTimes(1);
    fail(new Error('Synthetic rolled-back write'));
    await vi.waitFor(() => expect(page.error()).toContain('rolled-back'));
    expect(loader.active()).toBe(false);
    expect(page.selected()).not.toBeNull();
    sync.approve.mockResolvedValueOnce(undefined);
    page.approve(new Event('submit'));
    await vi.waitFor(() => expect(page.selected()).toBeNull());
    expect(sync.approve).toHaveBeenCalledTimes(2);
    fixture.destroy();
  });

  it('does not reopen or resubmit an approval that completes while backgrounded', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    const candidate = demoCandidate();
    store.cards.set([demoCard]);
    page.open(candidate);
    page.editor.controls.source.setValue(demoCard.id);
    let complete!: () => void;
    sync.approve.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    page.approve(new Event('submit'));
    expect(sync.approve).toHaveBeenCalledOnce();
    foreground.set(false);
    fixture.detectChanges();
    complete();
    await vi.waitFor(() => expect(page.saving()).toBe(false));
    foreground.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.selected()).toBeNull();
    expect(sync.validateResumedReview).not.toHaveBeenCalled();
    expect(sync.approve).toHaveBeenCalledOnce();
    fixture.destroy();
  });

  it('keeps approval disabled until a source and valid amount are selected', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    fixture.componentInstance.open({
      id: 'a'.repeat(64),
      state: 'PENDING',
      kind: 'PURCHASE',
      eventAt: '2026-10-18T12:00:00Z',
      item: {
        id: 'a'.repeat(64),
        providerId: '1',
        parserVersion: 3,
        kind: 'PURCHASE',
        amountMinor: 100,
        currency: 'INR',
        eventDate: '2026-10-18',
        eventAt: '2026-10-18T12:00:00Z',
        receivedAt: 1,
        dateFallback: false,
        evidence: 'Synthetic evidence',
      },
    });
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      'button[type="submit"]',
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('opens a modal immediately and preselects one reliable card without approving', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    TestBed.inject(CardNestStore).cards.set([demoCard]);
    fixture.detectChanges();
    fixture.componentInstance.open(demoCandidate());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('dialog[open]')).not.toBeNull();
    expect(fixture.componentInstance.editor.controls.source.value).toBe(demoCard.id);
    expect(fixture.nativeElement.textContent).toContain('Synthetic daily');
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overflow).toBe('hidden');
    expect(sync.approve).not.toHaveBeenCalled();
    fixture.componentInstance.closeEditor();
    fixture.detectChanges();
    expect(document.body.style.overflow).not.toBe('hidden');
    expect(document.documentElement.style.overflow).not.toBe('hidden');
  });
  it('requires explicit source selection when same-suffix cards are ambiguous', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    TestBed.inject(CardNestStore).cards.set([
      demoCard,
      { ...demoCard, id: 'second', nickname: 'Synthetic second' },
    ]);
    fixture.detectChanges();
    fixture.componentInstance.open(demoCandidate());
    fixture.detectChanges();
    expect(fixture.componentInstance.editor.controls.source.value).toBe('');
    expect(fixture.nativeElement.querySelector('dialog').textContent).toContain('Ambiguous');
    expect(
      (fixture.nativeElement.querySelector('button[type=submit]') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
  it('excludes archived and deleted cards without substituting a same-suffix active card', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    const archived = {
      ...demoCard,
      id: 'archived-card',
      archived: true,
      archivedAt: '2026-10-19T00:00:00Z',
    };
    store.cards.set([archived, { ...demoCard, id: 'deleted-card', deletedAt: '2026-10-19' }]);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.open(demoCandidate());
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.sources()).toEqual([]);
    expect(page.editor.controls.source.value).toBe('');
    expect(fixture.nativeElement.textContent).toContain('Restore the card');
    page.reviewArchivedRecords(archived.id);
    expect(page.editor.controls.source.value).toBe(archived.id);
    store.cards.set([archived, demoCard]);
    page.open(demoCandidate());
    expect(page.sources().map((source) => source.id)).toEqual([demoCard.id]);
    expect(page.editor.controls.source.value).toBe('');
    store.cards.set([{ ...archived, archived: false }, demoCard]);
    expect(page.sources().map((source) => source.id)).toEqual([archived.id, demoCard.id]);
    fixture.destroy();
  });
  it.each(['PLUXEE_PURCHASE', 'FASTAG_TOLL'] as const)(
    'excludes archived wallets for new %s entries',
    async (kind) => {
      const fixture = TestBed.createComponent(SmsSyncPage);
      const wallet: PaymentSource = {
        id: 'archived-wallet',
        kind: kind === 'PLUXEE_PURCHASE' ? 'MEAL' : 'FASTAG',
        nickname: 'Pluxee',
        institution: 'Pluxee',
        lastDigits: '4321',
        vehicleNumber: 'KA01AB1234',
        archived: true,
        noLimit: false,
        autoLoad: false,
      };
      paymentSources.set([wallet]);
      const candidate = demoCandidate();
      candidate.kind = kind;
      candidate.item = {
        ...candidate.item!,
        kind,
        issuer: kind === 'PLUXEE_PURCHASE' ? 'Pluxee' : undefined,
        vehicleNumber: 'KA01AB1234',
      };
      fixture.detectChanges();
      fixture.componentInstance.open(candidate);
      await fixture.whenStable();
      expect(fixture.componentInstance.sources()).toEqual([]);
      expect(fixture.componentInstance.editor.controls.source.value).toBe('');
      fixture.destroy();
    },
  );
  it('returns focus to the triggering review button and consumes Android Back', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    candidates.set([demoCandidate()]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    document.body.appendChild(element);
    const trigger = element.querySelector<HTMLButtonElement>('button[id^="review-"]')!;
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement?.id).toBe('sms-review-heading');
    const buttons = [
      ...element.querySelectorAll<HTMLButtonElement>('dialog button:not([disabled])'),
    ];
    for (const button of buttons)
      vi.spyOn(button, 'getClientRects').mockReturnValue([
        new DOMRect(0, 0, 44, 44),
      ] as unknown as DOMRectList);
    buttons.at(-1)!.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    buttons.at(-1)!.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(buttons[0]);
    buttons[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
    );
    expect(document.activeElement).toBe(buttons.at(-1));
    const back = new Event('cardnest:back', { cancelable: true });
    window.dispatchEvent(back);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(back.defaultPrevented).toBe(true);
    expect(element.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    element.remove();
  });
  it('shows approval failures inside the open dialog and success only after approval resolves', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    TestBed.inject(CardNestStore).cards.set([demoCard]);
    fixture.detectChanges();
    fixture.componentInstance.open(demoCandidate());
    fixture.detectChanges();
    sync.approve.mockRejectedValueOnce(new Error('Possible existing transaction. Match it.'));
    fixture.componentInstance.approve(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog [role=alert]').textContent).toContain(
      'Match it',
    );
    expect(fixture.componentInstance.selected()).not.toBeNull();
    sync.approve.mockResolvedValueOnce(undefined);
    fixture.componentInstance.approve(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('approved and saved');
  });
  it('cannot add evidence-only messages or already imported items', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    const candidate = demoCandidate();
    candidate.kind = 'STATEMENT';
    candidate.item!.kind = 'STATEMENT';
    fixture.componentInstance.open(candidate);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog button[type=submit]')).toBeNull();
    expect(fixture.nativeElement.querySelector('dialog').textContent).toContain('evidence only');
    const imported = demoCandidate();
    imported.state = 'IMPORTED';
    imported.decision = 'PENDING'; // Balance reconciliation choice is not the financial review state.
    fixture.componentInstance.open(imported);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('dialog button[type=submit]')).toBeNull();
    expect(sync.approve).not.toHaveBeenCalled();
    expect(fixture.componentInstance.sourceLabel(imported)).toContain('Recorded transaction');
    expect(fixture.componentInstance.matchReason(imported)).not.toContain('PENDING');
  });
  it('applies and clears filter chips including the original event-date range', () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    expect(page.state()).toBe('PENDING');
    page.from.set('2026-10-01');
    page.search.set('DEMO');
    page.applyFilters();
    expect(sync.filterReview).toHaveBeenLastCalledWith(
      expect.objectContaining({ from: '2026-10-01', search: 'DEMO' }),
    );
    page.removeFilter('from');
    expect(page.from()).toBe('');
    page.removeFilter('read');
    expect(page.readFilter()).toBe('ALL');
    page.clearFilters();
    expect(page.filterChips()).toEqual([]);
    expect(sync.filterReview).toHaveBeenLastCalledWith({
      ...defaultReviewFilters(),
      mode: 'SINGLE',
      from: '',
      to: '',
      state: 'ALL',
      kind: 'ALL',
      source: '',
      search: '',
      read: 'ALL',
    });
  });
  it('confirms the actual unread count before bulk marking and shows success only after persistence', async () => {
    sync.unreadTotal.set(401);
    sync.markAllRead.mockImplementationOnce(async () => {
      sync.unreadTotal.set(0);
      return 401;
    });
    const snackbar = vi.spyOn(TestBed.inject(SnackbarService), 'show');
    const fixture = TestBed.createComponent(SmsSyncPage);
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    fixture.componentInstance.requestMarkAllRead();
    await vi.waitFor(() => expect(fixture.componentInstance.confirmReadCount()).toBe(401));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.read-confirmation').textContent).toContain(
      '401 saved SMS suggestions',
    );
    expect(sync.markAllRead).not.toHaveBeenCalled();
    fixture.componentInstance.confirmMarkAllRead();
    await fixture.whenStable();
    expect(sync.markAllRead).toHaveBeenCalledOnce();
    expect(sync.approve).not.toHaveBeenCalled();
    expect(snackbar).toHaveBeenCalledWith('401 saved SMS suggestions marked as read.', 'INFO');
    fixture.detectChanges();
    expect(document.activeElement?.id).toBe('sms-inbox-title');
    element.remove();
  });
  it('keeps bulk read in the review header and disables its button for empty/read or busy inboxes', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(fixture.componentInstance.loading()).toBe(false));
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector(
      '.review-heading #mark-all-read',
    ) as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(true);
    const refreshes = sync.refresh.mock.calls.length;
    button.click();
    expect(sync.refresh).toHaveBeenCalledTimes(refreshes);
    expect(fixture.componentInstance.confirmReadCount()).toBeNull();
    sync.unreadTotal.set(3);
    fixture.detectChanges();
    expect(button.disabled).toBe(false);
    sync.markingRead.set(true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
    expect(sync.markAllRead).not.toHaveBeenCalled();
  });
  it('renders compact filter bodies with icon-pack close controls and keeps filter removal functional', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.changeTypeMode('SINGLE');
    fixture.componentInstance.kind.set('PURCHASE');
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'button[aria-label="Remove Purchase filter"]',
    ) as HTMLButtonElement;
    expect(chip.querySelector('.chip-body .chip-label')?.textContent).toBe('Purchase');
    expect(chip.querySelector('app-icon svg')).not.toBeNull();
    chip.click();
    await fixture.whenStable();
    expect(sync.filterReview).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'ALL' }));
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('presents missing sources and evidence-only limitations as structured notices without bypassing approval', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.open(demoCandidate());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.source-notice strong')?.textContent).toBe(
      'Add a source first',
    );
    expect(fixture.nativeElement.querySelector('.source-notice app-icon svg')).not.toBeNull();
    const statement = demoCandidate();
    statement.kind = 'STATEMENT';
    statement.item!.kind = 'STATEMENT';
    fixture.componentInstance.open(statement);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('aside[aria-label="Evidence only"] strong')?.textContent,
    ).toBe('Evidence only');
    expect(fixture.nativeElement.querySelector('dialog button[type=submit]')).toBeNull();
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('shows a warning snackbar on failed read persistence and does not show success', async () => {
    sync.markRead.mockRejectedValueOnce(new Error('Synthetic read write failed'));
    const snackbar = vi.spyOn(TestBed.inject(SnackbarService), 'show');
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    fixture.componentInstance.markRead(demoCandidate());
    await fixture.whenStable();
    await vi.waitFor(() =>
      expect(snackbar).toHaveBeenCalledWith('Synthetic read write failed', 'WARNING'),
    );
    expect(sync.approve).not.toHaveBeenCalled();
  });
  it('uses reactive custom pickers for SMS editors and leaves the review open when a nested picker handles Back', async () => {
    const fixture = TestBed.createComponent(SmsSyncPage);
    TestBed.inject(CardNestStore).cards.set([demoCard]);
    TestBed.inject(CardNestStore).categories.set([
      { id: 'other', name: 'Other', icon: 'category', appliesTo: 'BOTH', archived: false },
    ]);
    fixture.detectChanges();
    fixture.componentInstance.open(demoCandidate());
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('select,datalist')).toBeNull();
    const source = fixture.debugElement
      .queryAll(By.directive(AppSelectPicker))
      .map((element) => element.componentInstance as AppSelectPicker)
      .find((picker) => picker.label() === 'Choose source (required)')!;
    source.show();
    fixture.detectChanges();
    const event = new Event('cardnest:back', { cancelable: true });
    window.dispatchEvent(event);
    fixture.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(source.open()).toBe(false);
    expect(fixture.componentInstance.selected()?.id).toBe(demoCandidate().id);
    source.select(demoCard.id);
    fixture.detectChanges();
    expect(fixture.componentInstance.editor.controls.source.value).toBe(demoCard.id);
    expect(fixture.componentInstance.editor.controls.source.touched).toBe(true);
  });
  it.each(['light', 'dark'])(
    'passes AXE WCAG rules available in jsdom in %s mode',
    async (theme) => {
      document.documentElement.setAttribute('data-theme', theme);
      const fixture = TestBed.createComponent(SmsSyncPage);
      fixture.detectChanges();
      await fixture.whenStable();
      const empty = await axe.run(fixture.nativeElement as HTMLElement, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
        rules: { 'color-contrast': { enabled: false } },
      });
      expect(empty.violations).toEqual([]);
      fixture.componentInstance.open({
        id: 'a'.repeat(64),
        state: 'PENDING',
        kind: 'PURCHASE',
        eventAt: '2026-10-18T12:00:00Z',
        item: {
          id: 'a'.repeat(64),
          providerId: '1',
          parserVersion: 3,
          kind: 'PURCHASE',
          amountMinor: 100,
          currency: 'INR',
          eventDate: '2026-10-18',
          eventAt: '2026-10-18T12:00:00Z',
          receivedAt: 1,
          dateFallback: false,
          evidence: 'Synthetic evidence',
        },
      });
      fixture.detectChanges();
      await fixture.whenStable();
      const editor = await axe.run(fixture.nativeElement as HTMLElement, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
        rules: { 'color-contrast': { enabled: false } },
      });
      expect(editor.violations).toEqual([]);
      // jsdom cannot evaluate rendered colour contrast. A real WebView AXE pass remains a release gate.
      document.documentElement.removeAttribute('data-theme');
    },
    // Two real AXE audits can exceed Vitest's 5s default during native/R8 builds.
    // Keep every rule/assertion and allow the awaited audit to finish before the next theme.
    30_000,
  );
  it('reviews a Bank/UPI debit as a purchase with tracking off, without guessing a tracked account', async () => {
    paymentSources.set([
      {
        id: 'source-debit',
        nickname: 'Bank / UPI',
        kind: 'DEBIT',
        institution: 'Primary bank',
        noLimit: true,
        autoLoad: false,
        archived: false,
      },
    ]);
    store.categories.set([
      {
        id: 'meat-dairy',
        name: 'Meat & Dairy',
        icon: 'groceries',
        appliesTo: 'BOTH',
        archived: false,
      },
      { id: 'other', name: 'Other', icon: 'other', appliesTo: 'BOTH', archived: false },
    ]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const bank = demoCandidate();
    bank.kind = 'BANK_DEBIT';
    bank.item = {
      ...bank.item!,
      kind: 'BANK_DEBIT',
      direction: 'DEBIT',
      purposeHint: 'PURCHASE',
      cardDigits: undefined,
      accountDigits: '417',
      issuer: 'ICICI',
      merchant: 'HILL FARM MEATS',
      amountMinor: 45000,
    };
    fixture.componentInstance.open(bank);
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector('dialog') as HTMLElement;
    expect(dialog.textContent).toContain('ICICI Bank');
    expect(dialog.textContent).toContain('Record Bank/UPI purchase');
    expect(dialog.querySelector('aside[aria-label="Evidence only"]')).toBeNull();
    const page = fixture.componentInstance;
    expect(page.bankEditor.getRawValue()).toMatchObject({
      purpose: 'PURCHASE',
      source: 'source-debit',
      description: 'HILL FARM MEATS',
      category: 'meat-dairy',
    });
    store.transactions.set([
      {
        id: 'bank-earlier',
        cardId: 'source-debit',
        type: 'PURCHASE',
        amountMinor: 45000,
        currencyCode: 'INR',
        transactionDate: bank.item.eventDate,
        merchant: 'Earlier bank purchase',
        categoryId: 'other',
        attachmentIds: [],
        createdAt: 'before',
        updatedAt: 'before',
      },
    ]);
    fixture.detectChanges();
    const comparison = dialog.querySelector('app-sms-purchase-comparison') as HTMLElement;
    expect(comparison.textContent).toContain('Earlier bank purchase');
    page.choosePurchaseMatch('bank-earlier', true);
    expect(page.bankEditor.controls.existing.value).toBe('bank-earlier');
    page.confirmSeparatePurchase(true);
    expect(page.bankEditor.getRawValue()).toMatchObject({
      existing: '',
      separate: true,
      description: 'HILL FARM MEATS',
      category: 'meat-dairy',
    });
    page.approveBankEvent(new Event('submit'));
    await fixture.whenStable();
    expect(sync.approveBank).toHaveBeenCalledWith(
      bank,
      expect.objectContaining({
        purpose: 'PURCHASE',
        sourceId: 'source-debit',
        amountMinor: 45000,
        categoryId: 'meat-dairy',
        allowSeparate: true,
      }),
    );
    expect(sync.approve).not.toHaveBeenCalled();
    bankCashTracking.set({ enabled: true, askCardSettlementFunding: false });
    page.open(bank);
    expect(page.bankEditor.controls.source.value).toBe('');
    const credit = demoCandidate();
    credit.kind = 'BANK_CREDIT';
    credit.item = {
      ...bank.item,
      kind: 'BANK_CREDIT',
      direction: 'CREDIT',
      purposeHint: 'INCOMING',
    };
    page.open(credit);
    expect(page.bankEditor.controls.purpose.value).toBe('');
  });
  it('saves the same SMS review draft before opening Find Banks for identity enrollment', async () => {
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      direction: 'DEBIT',
      accountDigits: '765',
      accountMask: '432•••••765',
      issuer: 'ICICI Bank',
    };
    const fixture = TestBed.createComponent(SmsSyncPage);
    const page = fixture.componentInstance;
    page.open(candidate);
    await fixture.whenStable();

    await page.enrollFromMessage();

    expect(sync.savePurchaseReview).toHaveBeenCalledWith(
      candidate.id,
      expect.objectContaining({ mode: 'BANK', transactionDate: candidate.item.eventDate }),
    );
    expect(routerNavigate).toHaveBeenCalledWith(['/bank-activity'], {
      queryParams: { discoverCandidate: candidate.id },
    });
    fixture.destroy();
  });

  it('keeps a CRED repayment visible in SMS Review when bank tracking is off', async () => {
    paymentSources.set([
      {
        id: 'hsbc-2006',
        nickname: 'Fictional HSBC account',
        institution: 'HSBC Bank',
        kind: 'DEBIT',
        lastDigits: '2006',
        noLimit: false,
        autoLoad: false,
        archived: false,
      },
    ]);
    bankCashTracking.set({ enabled: false, askCardSettlementFunding: false });
    const candidate: SmsCandidate = {
      ...demoCandidate(),
      id: 'c'.repeat(64),
      kind: 'PAYMENT_INITIATED',
      item: {
        ...demoCandidate().item!,
        id: 'c'.repeat(64),
        kind: 'PAYMENT_INITIATED',
        issuer: 'HSBC',
        accountDigits: '2006',
        direction: 'DEBIT',
        purposeHint: 'CARD_REPAYMENT',
        merchant: 'CRED Club',
        amountMinor: 652066,
      },
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.candidate')?.textContent).toContain('CRED Club');
    fixture.componentInstance.open(candidate);
    fixture.detectChanges();
    expect(fixture.componentInstance.bankIdentity()).toContain('HSBC');
    expect(fixture.componentInstance.bankReviewable()).toBe(false);
    expect(fixture.nativeElement.querySelector('.bank-review')).toBeNull();
    const controls = fixture.nativeElement.querySelector('.evidence-match-controls') as HTMLElement;
    expect(controls.querySelector('app-select-picker')).not.toBeNull();
    expect(controls.querySelector(':scope > button')?.textContent).toContain(
      'Confirm Payment / EMI match',
    );
    expect(getComputedStyle(controls).display).toBe('grid');
    expect(getComputedStyle(controls).gap).toBe('0.875rem');
    expect(fixture.nativeElement.textContent).toContain(
      'enable Bank/Cash tracking and Ask to deduct bank balance for credit-card payments in Settings',
    );
    expect(sync.approveBank).not.toHaveBeenCalled();
  });

  it('requires explicit card-settlement purpose and card selection when tracking is enabled', async () => {
    const bank: PaymentSource = {
      id: 'hsbc-2006',
      nickname: 'Fictional HSBC account',
      institution: 'HSBC Bank',
      kind: 'DEBIT',
      lastDigits: '2006',
      balanceMinor: 2_000_000,
      balanceCutoverAt: '2026-10-25T00:00:00.000Z',
      noLimit: false,
      autoLoad: false,
      archived: false,
    };
    const hsbcCard = { ...demoCard, issuerName: 'HSBC Bank', lastDigits: '0379' };
    paymentSources.set([bank]);
    store.cards.set([hsbcCard]);
    store.alphabeticalActiveCards.set([hsbcCard]);
    bankCashTracking.set({ enabled: true, askCardSettlementFunding: true });
    const candidate: SmsCandidate = {
      ...demoCandidate(),
      id: 'd'.repeat(64),
      kind: 'PAYMENT_INITIATED',
      item: {
        ...demoCandidate().item!,
        id: 'd'.repeat(64),
        kind: 'PAYMENT_INITIATED',
        eventDate: '2026-10-26',
        issuer: 'HSBC',
        accountDigits: '2006',
        direction: 'DEBIT',
        purposeHint: 'CARD_REPAYMENT',
        merchant: 'CRED Club',
        amountMinor: 652066,
        eventTimeExplicit: false,
      },
    };
    candidates.set([candidate]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(candidate);
    fixture.detectChanges();
    expect(page.bankReviewable()).toBe(true);
    expect(
      fixture.nativeElement.querySelector(
        '.reconciliation .evidence-match-controls app-select-picker',
      ),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('.reconciliation .evidence-match-controls > button')
        ?.disabled,
    ).toBe(true);
    expect(page.bankEditor.controls.purpose.value).toBe('');
    expect(page.bankPurposeOptions().map((option) => option.value)).toContain('CARD_SETTLEMENT');
    expect(page.bankEditor.controls.source.value).toBe(bank.id);
    page.setBankPurpose('CARD_SETTLEMENT');
    expect(page.bankCardOptions().map((option) => option.value)).toContain(hsbcCard.id);

    page.bankEditor.controls.card.setValue(hsbcCard.id);
    expect(page.bankDeductionNotice()).toContain('will be deducted once');
    expect(sync.approveBank).not.toHaveBeenCalled();
    page.approveBankEvent(new Event('submit'));
    await fixture.whenStable();
    expect(sync.approveBank).toHaveBeenCalledWith(
      candidate,
      expect.objectContaining({
        purpose: 'CARD_SETTLEMENT',
        sourceId: bank.id,
        cardId: hsbcCard.id,
        amountMinor: 652066,
      }),
    );
  });

  it('uses the configured card picker, keeps comments across method changes and resets a new SMS', async () => {
    store.cards.set([demoCard]);
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const page = fixture.componentInstance;
    page.open(demoCandidate());
    fixture.detectChanges();
    expect(page.cardAnnotationsVisible()).toBe(true);
    expect(page.editor.controls.paymentMethod.value).toBe('NONE');
    page.editor.controls.source.setValue('');
    fixture.detectChanges();
    expect(page.cardAnnotationsVisible()).toBe(true);
    expect(page.editor.controls.source.valid).toBe(false);
    page.editor.controls.source.setValue(demoCard.id);
    expect(page.cardPaymentMethods.map((item) => item.label)).toEqual([
      'None',
      'UPI',
      'UPI Global',
      'Card',
      'Card tap',
    ]);
    expect(fixture.nativeElement.querySelectorAll('.sms-additional-comment textarea')).toHaveLength(
      1,
    );
    expect(fixture.nativeElement.querySelector('dialog select')).toBeNull();

    page.setCardPaymentMethod('UPI');
    page.editor.controls.paymentMethodDetail.setValue('BHIM_APP');
    page.clearCardPresetForCustomApp();
    page.editor.controls.paymentMethodCustom.setValue('Custom Wallet');
    expect(page.editor.controls.paymentMethodDetail.value).toBe('');
    page.setCardPaymentMethodDetail('GPAY');
    expect(page.editor.controls.paymentMethodCustom.value).toBe('');
    page.editor.controls.paymentMethodCustom.setValue('Custom Wallet');
    page.clearCardPresetForCustomApp();
    page.editor.controls.smsAdditionalComment.setValue('Keep this comment');
    page.setCardPaymentMethod('CARD_TAP');
    fixture.detectChanges();
    expect(page.editor.controls.paymentMethodDetail.value).toBe('');
    expect(page.editor.controls.paymentMethodCustom.value).toBe('');
    expect(page.editor.controls.smsAdditionalComment.value).toBe('Keep this comment');
    expect(page.paymentMethodDetailConfig('CARD_TAP')?.label).toBe('Tap method');

    const next = demoCandidate();
    next.id = 'b'.repeat(64);
    page.open(next);
    fixture.detectChanges();
    expect(page.editor.controls.paymentMethod.value).toBe('NONE');
    expect(page.editor.controls.paymentMethodDetail.value).toBe('');
    expect(page.editor.controls.paymentMethodCustom.value).toBe('');
    expect(page.editor.controls.smsAdditionalComment.value).toBe('');
  });

  it('keeps Bank-only methods in Bank review and always renders its comment field', async () => {
    paymentSources.set([
      {
        id: 'source-debit',
        nickname: 'Synthetic bank',
        kind: 'DEBIT',
        institution: 'Fictional Bank',
        lastDigits: '417',
        noLimit: true,
        autoLoad: false,
        archived: false,
      },
    ]);
    bankCashTracking.set({ enabled: true, askCardSettlementFunding: false });
    const fixture = TestBed.createComponent(SmsSyncPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const candidate = demoCandidate();
    candidate.kind = 'BANK_DEBIT';
    candidate.item = {
      ...candidate.item!,
      kind: 'BANK_DEBIT',
      direction: 'DEBIT',
      purposeHint: 'PURCHASE',
      accountDigits: '417',
      issuer: 'ICICI',
    };
    const page = fixture.componentInstance;
    page.open(candidate);
    fixture.detectChanges();
    expect(page.bankEditor.controls.paymentMethod.value).toBe('NONE');
    expect(page.bankPaymentMethods).toHaveLength(8);
    expect(page.bankPaymentMethods.slice(-3).map((item) => item.label)).toEqual([
      'NEFT',
      'Cheque',
      'SWIFT/ WIRE',
    ]);
    expect(page.paymentMethodDetailConfig('NEFT')).toBeUndefined();
    expect(fixture.nativeElement.querySelectorAll('.sms-additional-comment textarea')).toHaveLength(
      1,
    );
    page.bankEditor.controls.smsAdditionalComment.setValue('Keep comment');
    page.setBankPaymentMethod('CHEQUE');
    expect(page.bankEditor.controls.paymentMethodDetail.value).toBe('');
    expect(page.bankEditor.controls.paymentMethodCustom.value).toBe('');
    expect(page.bankEditor.controls.smsAdditionalComment.value).toBe('Keep comment');
  });
});
