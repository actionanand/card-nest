import { LoadingService, loadingOperation } from '../../core/services/loading.service';
import {
  Component,
  afterNextRender,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { PlatformTools } from '../../shared/platform-tools';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { AppLockService } from '../../core/services/app-lock.service';
import { CardNestStore } from '../../core/services/card-nest-store';
import {
  ConsumerWalletService,
  WalletSetupKind,
} from '../../core/services/consumer-wallet.service';
import { NotificationService } from '../../core/services/notification.service';
import { AppTheme, ThemeService } from '../../core/services/theme.service';
import { formatMoney, parseMoneyToMinor } from '../../core/services/money';
import {
  bankCashTracked,
  bankTrackingEnabled,
  cashTrackingEnabled,
} from '../../core/services/source-balance';
import { AppIcon } from '../../shared/app-icon';
import { SnackbarService } from '../../core/services/snackbar.service';
import { ExportService } from '../../core/services/export.service';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';
import {
  AppDateFormat,
  AppDatePipe,
  DateFormatService,
} from '../../core/services/date-format.service';
import { APP_VERSION } from '../../core/app-version';
import { Capacitor } from '@capacitor/core';
import { PaymentSourcePicker } from '../../shared/payment-source-picker';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { UiPreferencesService } from '../../core/services/ui-preferences.service';
import { CardExpiryService } from '../../core/services/card-expiry.service';
import {
  COUNTRY_CURRENCY_OPTIONS,
  DISPLAY_CURRENCY_CODES,
  currencyLabel,
  currencySymbol,
} from '../../core/services/currency-display';
import { UtilitiesService } from '../utilities/utilities.service';
import { ProfileModal } from '../../shared/profile-modal';

type PinAction = 'CHANGE' | 'DISABLE';
type ProtectedDataAction = 'DELETE_ALL' | 'RETENTION';

@Component({
  selector: 'app-settings-page',
  imports: [
    AppDatePipe,
    ReactiveFormsModule,
    AppIcon,
    ConfirmationDialog,
    ProfileModal,
    PaymentSourcePicker,
    AppSelectPicker,
    PlatformTools,
    RouterLink,
  ],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
  host: { '(document:keydown.escape)': 'closeDialogs()' },
})
export class SettingsPage {
  readonly foregroundWork = inject(LoadingService);
  private readonly router = inject(Router);
  private readonly budgetInput = viewChild<ElementRef<HTMLInputElement>>('monthlyBudgetInput');
  private readonly route = inject(ActivatedRoute, { optional: true });
  private readonly requestedFragment = signal<string | null>(null);
  private readonly viewReady = signal(false);
  private readonly budgetNavigation = (() => {
    this.route?.fragment
      .pipe(takeUntilDestroyed())
      .subscribe((fragment) => this.requestedFragment.set(fragment));
    afterNextRender(() => this.viewReady.set(true));
    return effect(() => {
      const input = this.budgetInput()?.nativeElement;
      if (
        !this.viewReady() ||
        this.requestedFragment() !== 'monthly-budget' ||
        !input ||
        !this.database.ready()
      )
        return;
      this.currentSection.set('defaults');
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: 'center', behavior: 'instant' });
      this.requestedFragment.set(null);
    });
  })();
  readonly currentSection = signal('security');
  scrollSection(
    id:
      | 'security'
      | 'appearance'
      | 'defaults'
      | 'bank-cash'
      | 'utilities'
      | 'wallets'
      | 'notifications'
      | 'data',
  ): void {
    const section = document.getElementById(id);
    if (!section) return;
    this.currentSection.set(id);
    section.setAttribute('tabindex', '-1');
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  readonly appVersion = APP_VERSION;
  readonly showAppVersion = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  readonly floatingShortcutModeOptions: readonly AppSelectOption[] = [
    { value: 'QUICK_TRANSACTION', label: 'Quick Transaction' },
    { value: 'SMS_SYNC', label: 'SMS Sync' },
  ];
  readonly copyright =
    new Date().getFullYear() > 2026 ? `2026 – ${new Date().getFullYear()}` : '2026';
  readonly database = inject(SqliteDatabase);
  readonly store = inject(CardNestStore);
  readonly consumerWallets = inject(ConsumerWalletService);
  readonly notifications = inject(NotificationService);
  readonly utilities = inject(UtilitiesService);
  readonly pin = inject(ApplicationPinService);
  readonly appLock = inject(AppLockService);
  readonly uiPreferences = inject(UiPreferencesService);
  saveDisplayPreference(
    key: 'sms_swipe_actions_enabled' | 'show_transaction_time',
    event: Event,
  ): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked =
      key === 'sms_swipe_actions_enabled'
        ? this.store.smsSwipeActionsEnabled()
        : this.store.showTransactionTime();
    void this.store
      .setDurableUiPreference(key, enabled)
      .catch(() => this.snackbar.show('Preference could not be saved. Please retry.', 'WARNING'));
  }
  readonly cardExpiry = inject(CardExpiryService);
  private readonly themes = inject(ThemeService);
  private readonly snackbar = inject(SnackbarService);

  private readonly exporter = inject(ExportService);
  readonly dateFormats = inject(DateFormatService);
  readonly theme = this.themes.theme;
  readonly themeOptions: readonly AppTheme[] = ['SYSTEM', 'LIGHT', 'DARK'];
  readonly biometric = this.appLock.biometricEnabled;
  readonly biometricAvailable = this.appLock.biometricAvailable;
  readonly lockOnBackground = this.appLock.lockOnBackground;
  readonly reminders = this.notifications.enabled;
  readonly showPinForm = signal(false);
  readonly pinAction = signal<PinAction>('CHANGE');
  readonly pinError = signal<string | null>(null);
  readonly pinMessage = signal<string | null>(null);
  readonly preferenceMessage = signal<string | null>(null);
  readonly walletSetupOpen = signal(false);
  readonly walletSetupBusy = signal(false);
  readonly walletSetupError = signal<string | null>(null);
  readonly savingPin = signal(false);
  readonly deleteAllConfirmationOpen = signal(false);
  readonly retentionConfirmationOpen = signal(false);
  readonly retentionYears = signal(5);
  readonly autoLockDelay = signal('5');
  readonly reminderTiming = computed(() => String(this.notifications.reminderDaysBefore()));
  readonly autoLockOptions: readonly AppSelectOption[] = [
    { value: '1', label: '1 minute' },
    { value: '5', label: '5 minutes' },
    { value: '15', label: '15 minutes' },
    { value: '30', label: '30 minutes' },
  ];
  readonly titleOptions: readonly AppSelectOption[] = [
    { value: '', label: 'No title' },
    { value: 'Mr', label: 'Mr' },
    { value: 'Ms', label: 'Ms' },
    { value: 'Mrs', label: 'Mrs' },
    { value: 'Mx', label: 'Mx' },
    { value: 'Dr', label: 'Dr' },
  ];
  readonly countryOptions: readonly AppSelectOption[] = COUNTRY_CURRENCY_OPTIONS.map((option) => ({
    value: option.countryCode,
    label: option.countryName,
    detail: `${currencyLabel(option.currencyCode)} · ${option.currencyCode}`,
  }));
  readonly currencyOptions = computed<readonly AppSelectOption[]>(() =>
    DISPLAY_CURRENCY_CODES.map((code) => ({
      value: code,
      label: `${currencyLabel(code)} — ${code}`,
      detail: `Display symbol: ${currencySymbol(code, this.store.displayCountryCode())}`,
    })),
  );
  readonly dateFormatOptions: readonly AppSelectOption[] = this.dateFormats.options.map(
    (option) => ({ value: option.value, label: option.label }),
  );
  readonly reminderTimingOptions: readonly AppSelectOption[] = [
    { value: '5', label: '5 days before' },
    { value: '3', label: '3 days before' },
    { value: '1', label: '1 day before' },
    { value: '0', label: 'On due date' },
  ];
  readonly retentionOptions: readonly AppSelectOption[] = [3, 5, 7, 10].map((years) => ({
    value: String(years),
    label: `${years} years`,
  }));
  readonly protectedAction = signal<ProtectedDataAction | null>(null);
  readonly destructivePin = signal('');
  readonly destructiveAuthError = signal<string | null>(null);
  readonly processingProtectedAction = signal(false);
  readonly retentionCandidateCount = computed(() => {
    const cutoff = new Date();
    cutoff.setFullYear(cutoff.getFullYear() - this.retentionYears());
    const cutoffIso = cutoff.toISOString().slice(0, 10);
    return this.store
      .transactions()
      .filter((transaction) => transaction.transactionDate < cutoffIso).length;
  });
  readonly pinButton = viewChild<ElementRef<HTMLButtonElement>>('pinButton');
  readonly currentPinInput = viewChild<ElementRef<HTMLInputElement>>('currentPinInput');
  readonly newPinInput = viewChild<ElementRef<HTMLInputElement>>('newPinInput');
  readonly pinForm = new FormGroup({
    currentPin: new FormControl('', { nonNullable: true }),
    newPin: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^\d{4,8}$/)],
    }),
    confirmPin: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/^\d{4,8}$/)],
    }),
  });

  setTheme(theme: AppTheme): void {
    void this.themes.setTheme(theme);
  }

  readonly bankTrackingConfirmationOpen = signal(false);
  readonly cashTrackingSetupOpen = signal(false);
  readonly trackingSaving = signal(false);
  readonly trackingError = signal<string | null>(null);
  readonly cashBalanceValue = signal('0');
  readonly trackableSources = computed(() =>
    this.store
      .activePaymentSources()
      .filter(
        (source) =>
          source.kind === 'DEBIT' &&
          source.id !== 'source-debit' &&
          source.institution !== 'Primary bank',
      ),
  );
  sourceDetail(sourceId: string): string {
    return this.store.sourceDetail(sourceId);
  }
  trackedBalance(sourceId: string): string {
    const source = this.store.paymentSources().find((item) => item.id === sourceId);
    return source && bankCashTracked(source, this.store.bankCashTracking())
      ? this.money(source.balanceMinor ?? 0)
      : 'Not set';
  }
  @loadingOperation('Saving bank tracking…')
  async toggleBankTracking(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = bankTrackingEnabled(this.store.bankCashTracking());
    if (enabled) {
      this.trackingError.set(null);
      this.bankTrackingConfirmationOpen.set(true);
      return;
    }
    await this.store
      .disableBankTracking()
      .then(() =>
        this.snackbar.show(
          'Bank/UPI balance tracking turned off. Saved balances and history kept.',
        ),
      )
      .catch(() => this.snackbar.show('Tracking could not be updated. Please retry.', 'WARNING'));
  }
  async continueBankTracking(): Promise<void> {
    this.bankTrackingConfirmationOpen.set(false);
    await this.router.navigate(['/bank-activity'], {
      queryParams: { initializeBankTracking: '1' },
    });
  }
  @loadingOperation('Saving cash tracking…')
  async toggleCashTracking(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = cashTrackingEnabled(this.store.bankCashTracking());
    if (enabled) {
      this.cashBalanceValue.set('0');
      this.trackingError.set(null);
      this.cashTrackingSetupOpen.set(true);
      return;
    }
    await this.store
      .disableCashTracking()
      .then(() => this.snackbar.show('Cash balance tracking turned off. Saved history kept.'))
      .catch(() => this.snackbar.show('Tracking could not be updated. Please retry.', 'WARNING'));
  }
  @loadingOperation('Saving cash tracking…')
  async confirmCashTracking(event: Event): Promise<void> {
    event.preventDefault();
    if (this.trackingSaving()) return;
    const value = parseMoneyToMinor(this.cashBalanceValue().trim());
    if (value === null || value < 0) {
      this.trackingError.set('Enter a valid non-negative cash balance.');
      return;
    }
    this.trackingSaving.set(true);
    try {
      await this.store.enableCashTracking(value);
      this.cashTrackingSetupOpen.set(false);
      this.snackbar.show('Cash balance tracking is on.');
    } catch (error: unknown) {
      this.trackingError.set(
        error instanceof Error ? error.message : 'Tracking could not be turned on.',
      );
    } finally {
      this.trackingSaving.set(false);
    }
  }
  @loadingOperation('Saving card settlement preference…')
  async toggleCardSettlementFunding(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked =
      bankTrackingEnabled(this.store.bankCashTracking()) &&
      this.store.bankCashTracking().askCardSettlementFunding;
    await this.store
      .setCardSettlementFunding(enabled)
      .catch((error: unknown) =>
        this.snackbar.show(
          error instanceof Error ? error.message : 'Preference could not be saved.',
          'WARNING',
        ),
      );
  }

  openPinForm(action: PinAction = 'CHANGE'): void {
    this.pinAction.set(action);
    this.pinError.set(null);
    this.pinMessage.set(null);
    this.pinForm.reset({ currentPin: '', newPin: '', confirmPin: '' });
    this.showPinForm.set(true);
    queueMicrotask(() => {
      (this.currentPinInput() ?? this.newPinInput())?.nativeElement.focus();
    });
  }

  closePinForm(): void {
    if (!this.showPinForm()) return;
    this.showPinForm.set(false);
    this.pinError.set(null);
    queueMicrotask(() => this.pinButton()?.nativeElement.focus());
  }

  closeDialogs(): void {
    if (this.protectedAction()) {
      this.closeProtectedAction();
      return;
    }

    this.closePinForm();
  }

  async savePin(): Promise<void> {
    const value = this.pinForm.getRawValue();
    if (this.pinAction() === 'DISABLE') {
      if (!value.currentPin) {
        this.pinError.set('Enter the current PIN.');
        return;
      }
      this.savingPin.set(true);
      this.pinError.set(null);
      try {
        const disabled = await this.pin.disablePin(value.currentPin);
        if (!disabled) {
          this.pinError.set('The current PIN is incorrect.');
          return;
        }
        await this.appLock.setBiometricEnabled(false);
        this.pinMessage.set('Application PIN disabled.');
        this.snackbar.show('Application PIN disabled.', 'INFO');
        this.closePinForm();
      } finally {
        this.savingPin.set(false);
      }
      return;
    }
    this.pinForm.markAllAsTouched();
    if (this.pinForm.invalid) {
      this.pinError.set('Use a PIN containing 4 to 8 digits.');
      return;
    }
    if (value.newPin !== value.confirmPin) {
      this.pinError.set('The new PIN and confirmation do not match.');
      return;
    }
    if (this.pin.hasPin() && !value.currentPin) {
      this.pinError.set('Enter the current PIN.');
      return;
    }
    this.savingPin.set(true);
    this.pinError.set(null);
    try {
      const changed = await this.pin.changePin(value.currentPin, value.newPin);
      if (!changed) {
        this.pinError.set('The current PIN is incorrect.');
        return;
      }
      this.pinMessage.set('Application PIN updated successfully.');
      this.closePinForm();
      this.pinForm.reset({ currentPin: '', newPin: '', confirmPin: '' });
    } catch (error: unknown) {
      this.pinError.set(error instanceof Error ? error.message : 'The PIN could not be updated.');
    } finally {
      this.savingPin.set(false);
    }
  }

  async toggleBiometric(): Promise<void> {
    if (!this.biometricAvailable()) return;
    const requested = !this.biometric();
    const enabled = await this.appLock.setBiometricEnabled(requested);
    if (requested && !enabled) {
      this.snackbar.show(
        this.appLock.biometricError() ?? 'Biometric unlock could not be enabled.',
        'WARNING',
      );
      return;
    }
    this.snackbar.show(
      enabled ? 'Biometric unlock enabled.' : 'Biometric unlock disabled.',
      enabled ? 'SUCCESS' : 'INFO',
    );
  }

  toggleLockOnBackground(): void {
    void this.appLock.setLockOnBackground(!this.lockOnBackground());
  }

  toggleFloatingShortcut(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (this.uiPreferences.setFloatingShortcutEnabled(input.checked)) return;
    input.checked = this.uiPreferences.floatingShortcutEnabled();
    this.snackbar.show('Floating shortcut setting could not be saved.', 'WARNING');
  }

  selectFloatingShortcutMode(value: string): void {
    if (this.uiPreferences.setFloatingShortcutMode(value as 'QUICK_TRANSACTION' | 'SMS_SYNC'))
      return;
    this.snackbar.show('Floating shortcut mode could not be saved.', 'WARNING');
  }

  toggleScreenshotPrevention(): void {
    this.uiPreferences.setPreventScreenshots(!this.uiPreferences.preventScreenshots());
    this.snackbar.show(
      this.uiPreferences.preventScreenshots()
        ? 'Screenshot protection enabled.'
        : 'Screenshot protection disabled.',
      'INFO',
    );
  }

  money(value: number): string {
    return formatMoney(value, 'INR');
  }

  @loadingOperation('Saving budget settings…')
  async updateMoney(event: Event, target: 'income' | 'budget'): Promise<void> {
    const value = parseMoneyToMinor((event.target as HTMLInputElement).value);
    if (value === null) return;
    try {
      if (target === 'income') await this.store.setMonthlyIncome(value);
      else await this.store.setMonthlyBudget(value);
      this.preferenceMessage.set(
        target === 'income'
          ? `Income saved for ${this.store.currentIncomePeriodLabel()}.`
          : 'Monthly budget saved.',
      );
    } catch (error: unknown) {
      this.preferenceMessage.set(
        error instanceof Error ? error.message : 'The preference could not be saved.',
      );
    }
  }

  @loadingOperation('Updating budget cycle…')
  async updateCycleDay(event: Event): Promise<void> {
    const value = Number((event.target as HTMLInputElement).value);
    await this.savePreference(
      () => this.store.setBudgetCycleStartDay(value),
      () =>
        `Budget cycle updated. Current income period: ${this.store.currentIncomePeriodLabel()}.`,
    );
  }

  @loadingOperation('Saving EMI preference…')
  async updateEmiMinimum(event: Event): Promise<void> {
    const amount = parseMoneyToMinor((event.target as HTMLInputElement).value);
    if (amount === null || amount <= 0) {
      this.preferenceMessage.set('Enter a valid minimum amount for EMI conversion.');
      return;
    }
    await this.savePreference(
      () => this.store.setEmiMinimum(amount),
      () => 'Minimum amount for EMI conversion updated.',
    );
  }

  @loadingOperation('Saving highlight preference…')
  async updateSpendHighlightThreshold(event: Event): Promise<void> {
    const amount = parseMoneyToMinor((event.target as HTMLInputElement).value);
    if (amount === null || amount <= 0) {
      this.preferenceMessage.set('Enter a valid minimum amount to highlight transactions.');
      return;
    }
    await this.savePreference(
      () => this.store.setSpendHighlightThreshold(amount),
      () => 'Minimum amount to highlight transactions updated.',
    );
  }

  @loadingOperation('Saving profile…')
  async updateProfileTitle(value: string): Promise<void> {
    await this.savePreference(() => this.store.setProfileTitle(value));
  }

  @loadingOperation('Saving profile…')
  async updateProfileName(event: Event): Promise<void> {
    const name = (event.target as HTMLInputElement).value;
    await this.savePreference(
      () => this.store.setProfileName(name),
      () => (this.store.profileName() ? 'Greeting name saved.' : 'Greeting name removed.'),
    );
  }

  @loadingOperation('Saving display preferences…')
  async updateDisplayCountry(countryCode: string): Promise<void> {
    await this.savePreference(
      () => this.store.setDisplayCountry(countryCode),
      () => 'Country and display currency updated.',
    );
  }

  @loadingOperation('Saving display preferences…')
  async updateDisplayCurrency(currencyCode: string): Promise<void> {
    await this.savePreference(
      () => this.store.setDisplayCurrency(currencyCode),
      () => 'Display currency updated.',
    );
  }

  @loadingOperation('Saving date format…')
  async updateDateFormat(value: string): Promise<void> {
    await this.savePreference(
      () => this.dateFormats.setFormat(value as AppDateFormat),
      () => 'Date format updated.',
    );
  }

  @loadingOperation('Saving transaction source…')
  async updateFlashSource(sourceId: string): Promise<void> {
    await this.savePreference(
      () => this.store.setFlashTransactionSource(sourceId),
      () => 'Flash transaction source updated.',
    );
  }

  private async savePreference(write: () => Promise<void>, message?: () => string): Promise<void> {
    this.preferenceMessage.set('');
    try {
      await write();
      if (message) this.preferenceMessage.set(message());
    } catch (error: unknown) {
      this.preferenceMessage.set(
        error instanceof Error ? error.message : 'The preference could not be saved.',
      );
    }
  }

  @loadingOperation('Saving Utilities preference…')
  async toggleIndianUtilities(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const previous = this.utilities.showIndianUtilities();
    try {
      await this.utilities.setShowIndianUtilities(input.checked);
      this.notifications.setUtilityReminders(this.utilities.reminderTargets());
      if (input.checked && this.utilities.utilityReminders())
        await this.notifications.refreshPermission();
      this.preferenceMessage.set(
        input.checked
          ? 'Indian Utilities are visible.'
          : 'Indian Utilities are hidden. Saved profiles and history are kept.',
      );
      await this.notifications.reschedule(this.store.cards(), (cardId, reference) =>
        this.store.cardBillingDue(cardId, reference),
      );
    } catch {
      input.checked = previous;
      this.snackbar.show('Indian Utilities setting could not be saved.', 'WARNING');
    }
  }

  async toggleUtilityReminders(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const previous = this.utilities.utilityReminders();
    try {
      await this.foregroundWork.run('Saving utility reminders…', () =>
        this.utilities.setUtilityReminders(input.checked),
      );
      this.notifications.setUtilityReminders(this.utilities.reminderTargets());
      if (input.checked && Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android')
        await this.notifications.refreshPermission();
      if (
        input.checked &&
        Capacitor.isNativePlatform() &&
        Capacitor.getPlatform() === 'android' &&
        this.notifications.permission() !== 'granted'
      ) {
        const granted = await this.notifications.requestUtilityPermission();
        if (!granted) {
          this.snackbar.show(
            'Utility reminders are saved. Allow Android notifications to schedule them.',
            'WARNING',
          );
          return;
        }
      }
      await this.notifications.reschedule(this.store.cards(), (cardId, reference) =>
        this.store.cardBillingDue(cardId, reference),
      );
      this.snackbar.show(
        input.checked
          ? Capacitor.isNativePlatform()
            ? 'Utility reminders enabled.'
            : 'Utility warnings are enabled in Utilities.'
          : 'Utility reminders disabled. Card reminders are unchanged.',
        'SUCCESS',
      );
    } catch {
      input.checked = previous;
      this.snackbar.show('Utility reminder setting could not be saved.', 'WARNING');
    }
  }

  @loadingOperation('Saving Wallets preference…')
  async toggleWallets(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const requested = input.checked;
    input.checked = this.consumerWallets.enabled();
    this.walletSetupError.set(null);
    if (!requested) {
      if (this.consumerWallets.enabled())
        await this.consumerWallets
          .setEnabled(false)
          .then(() => this.snackbar.show('Wallets are off. Wallet history and balances are kept.'))
          .catch(() => this.snackbar.show('Wallets setting could not be saved.', 'WARNING'));
      return;
    }
    if (!this.consumerWallets.hasEligibleWallets()) {
      this.walletSetupOpen.set(true);
      return;
    }
    await this.consumerWallets
      .setEnabled(true)
      .then(() => this.snackbar.show('Wallets are on.'))
      .catch((error: unknown) =>
        this.snackbar.show(
          error instanceof Error ? error.message : 'Wallets could not be enabled.',
          'WARNING',
        ),
      );
  }

  closeWalletSetup(): void {
    if (!this.walletSetupBusy()) this.walletSetupOpen.set(false);
  }

  async chooseWalletSetup(kind: WalletSetupKind): Promise<void> {
    if (this.walletSetupBusy()) return;
    this.walletSetupBusy.set(true);
    this.walletSetupError.set(null);
    let intentId: string | undefined;
    try {
      const intent = await this.consumerWallets.beginSetup(kind);
      intentId = intent.id;
      const navigated = await this.router.navigate(['/wallets'], {
        queryParams: { setup: intent.id },
      });
      if (!navigated) {
        await this.consumerWallets.cancelSetup(intent.id);
        this.walletSetupError.set('Wallet setup could not be opened. Wallets remain off.');
        return;
      }
      this.walletSetupOpen.set(false);
    } catch (error: unknown) {
      if (intentId) await this.consumerWallets.cancelSetup(intentId);
      this.walletSetupError.set(
        error instanceof Error ? error.message : 'Wallet setup could not be started.',
      );
    } finally {
      this.walletSetupBusy.set(false);
    }
  }

  async toggleReminders(): Promise<void> {
    const enable = !this.reminders();
    if (!enable) {
      await this.foregroundWork.run('Disabling payment reminders…', () =>
        this.notifications.cancelAll(this.store.cards()),
      );
      this.snackbar.show('Payment reminders disabled.', 'INFO');
      return;
    }
    const granted = await this.notifications.requestPermission(
      this.store.cards(),
      (cardId, reference) => this.store.cardBillingDue(cardId, reference),
    );
    if (!granted) {
      this.reminders.set(false);
      this.snackbar.show(
        this.notifications.lastError() ?? 'Notification permission was not granted.',
        'WARNING',
      );
      return;
    }
    const schedulingError = this.notifications.lastError();
    this.snackbar.show(
      schedulingError ?? 'Payment reminders enabled and scheduled.',
      schedulingError ? 'WARNING' : 'SUCCESS',
    );
  }

  @loadingOperation('Saving reminder schedule…')
  async updateReminderTiming(value: string): Promise<void> {
    await this.notifications.setReminderDaysBefore(
      Number(value),
      this.store.cards(),
      (cardId, reference) => this.store.cardBillingDue(cardId, reference),
    );
    const schedulingError = this.notifications.lastError();
    this.snackbar.show(
      schedulingError ??
        `Payment reminders will start ${value === '0' ? 'on the due date' : `${value} ${value === '1' ? 'day' : 'days'} before the due date`}.`,
      schedulingError ? 'WARNING' : 'SUCCESS',
    );
  }

  @loadingOperation('Updating card expiry settings…')
  async updateExpiryCalculation(useFirstDay: boolean): Promise<void> {
    await this.cardExpiry.setUseFirstDay(useFirstDay);
    await this.notifications.reschedule(this.store.cards(), (cardId, reference) =>
      this.store.cardBillingDue(cardId, reference),
    );
    const schedulingError = this.notifications.lastError();
    this.snackbar.show(
      schedulingError ??
        `Card expiry will use the ${useFirstDay ? 'first' : 'final'} day of the expiry month.`,
      schedulingError ? 'WARNING' : 'SUCCESS',
    );
  }

  exportMaskedCsv(): void {
    this.exporter.exportTransactions('CSV', 'ALL', this.store.transactions());
  }

  async confirmDeleteAllData(): Promise<void> {
    this.deleteAllConfirmationOpen.set(false);
    await this.requestProtectedAction('DELETE_ALL');
  }

  updateRetentionYears(value: string): void {
    this.retentionYears.set(Number(value));
  }

  async confirmRetentionCleanup(): Promise<void> {
    this.retentionConfirmationOpen.set(false);
    await this.requestProtectedAction('RETENTION');
  }

  async submitDestructivePin(event: Event): Promise<void> {
    event.preventDefault();
    if (!(await this.pin.verifyPin(this.destructivePin()))) {
      this.destructiveAuthError.set('The application PIN is incorrect.');
      return;
    }
    await this.executeProtectedAction();
  }

  async authenticateDestructiveWithBiometrics(): Promise<void> {
    this.destructiveAuthError.set(null);
    if (!(await this.appLock.authenticateWithBiometrics())) {
      this.destructiveAuthError.set(
        this.appLock.biometricError() ?? 'Biometric authentication was not completed.',
      );
      return;
    }
    await this.executeProtectedAction();
  }

  closeProtectedAction(): void {
    if (this.processingProtectedAction()) return;
    this.protectedAction.set(null);
    this.destructivePin.set('');
    this.destructiveAuthError.set(null);
  }

  private async requestProtectedAction(action: ProtectedDataAction): Promise<void> {
    if (!this.pin.hasPin()) {
      this.protectedAction.set(action);
      await this.executeProtectedAction();
      return;
    }
    this.protectedAction.set(action);
    this.destructivePin.set('');
    this.destructiveAuthError.set(null);
  }

  @loadingOperation('Updating CardNest storage…')
  private async executeProtectedAction(): Promise<void> {
    const action = this.protectedAction();
    if (!action || this.processingProtectedAction()) return;
    this.processingProtectedAction.set(true);
    try {
      if (action === 'DELETE_ALL') {
        await this.foregroundWork.run('Disabling payment reminders…', () =>
          this.notifications.cancelAll(this.store.cards()),
        );
        await this.store.deleteAllData();
        this.snackbar.show('All CardNest data deleted.', 'WARNING');
        globalThis.setTimeout(() => globalThis.location.reload(), 700);
        return;
      }
      const removed = await this.store.retainRecentYears(this.retentionYears());
      this.snackbar.show(
        removed
          ? `${removed} older ${removed === 1 ? 'transaction was' : 'transactions were'} deleted.`
          : `No transactions older than ${this.retentionYears()} years were found.`,
        removed ? 'WARNING' : 'INFO',
      );
    } catch (error: unknown) {
      this.destructiveAuthError.set(
        error instanceof Error ? error.message : 'The data cleanup could not be completed.',
      );
      return;
    } finally {
      this.processingProtectedAction.set(false);
    }
    this.closeProtectedAction();
  }
}
