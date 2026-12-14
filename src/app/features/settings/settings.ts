import {
  Component,
  afterNextRender,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { BackupDeliveryDialog } from '../../shared/backup-delivery-dialog';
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
import { BackupService } from '../../core/services/backup.service';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { ExportService } from '../../core/services/export.service';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';
import { AppDateFormat, DateFormatService } from '../../core/services/date-format.service';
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
type BackupAction = 'CREATE' | 'RESTORE';
type ProtectedDataAction = 'DELETE_ALL' | 'RETENTION';

@Component({
  selector: 'app-settings-page',
  imports: [
    ReactiveFormsModule,
    AppIcon,
    ConfirmationDialog,
    ProfileModal,
    PaymentSourcePicker,
    AppSelectPicker,
    PlatformTools,
    BackupDeliveryDialog,
  ],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
  host: { '(document:keydown.escape)': 'closeDialogs()' },
})
export class SettingsPage {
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
  private readonly backups = inject(BackupService);
  readonly dropboxPilot =
    Capacitor.getPlatform() === 'web' && !!inject(APP_ENVIRONMENT).dropboxSync?.webPilot;

  openDropboxSync(): void {
    if (this.dropboxPilot) void this.router.navigate(['/dropbox']);
  }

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
  readonly showBackupDialog = signal(false);
  readonly backupAction = signal<BackupAction>('CREATE');
  readonly backupPin = signal('');
  readonly backupPassphrase = signal('');
  readonly backupConfirmation = signal('');
  readonly backupError = signal<string | null>(null);
  readonly processingBackup = signal(false);
  readonly pendingBackup = signal<{ fileName: string; contents: string } | null>(null);
  readonly deliveringBackup = signal(false);
  readonly deliveryError = signal<string | null>(null);
  readonly backupSharingOpened = signal(false);
  readonly canShareBackup = () => this.backups.canShare();
  readonly revealBackupPassphrase = signal(false);
  readonly revealBackupConfirmation = signal(false);
  readonly restoreConfirmationOpen = signal(false);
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
  private selectedBackupContents = '';
  private pendingRestorePassphrase = '';
  readonly pinButton = viewChild<ElementRef<HTMLButtonElement>>('pinButton');
  readonly currentPinInput = viewChild<ElementRef<HTMLInputElement>>('currentPinInput');
  readonly newPinInput = viewChild<ElementRef<HTMLInputElement>>('newPinInput');
  readonly createBackupButton = viewChild<ElementRef<HTMLButtonElement>>('createBackupButton');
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

  constructor() {
    effect(() => {
      if (this.appLock.locked()) {
        this.pendingBackup.set(null);
        this.backupSharingOpened.set(false);
        this.clearBackupCredentials();
        this.showBackupDialog.set(false);
      }
    });
    inject(DestroyRef).onDestroy(() => {
      this.pendingBackup.set(null);
      this.clearBackupCredentials();
    });
  }

  private clearBackupCredentials(): void {
    this.backupPin.set('');
    this.backupPassphrase.set('');
    this.backupConfirmation.set('');
    this.revealBackupPassphrase.set(false);
    this.revealBackupConfirmation.set(false);
    this.pendingRestorePassphrase = '';
    this.selectedBackupContents = '';
    this.restoreConfirmationOpen.set(false);
  }

  closeBackupDelivery(): void {
    if (this.deliveringBackup()) return;
    this.pendingBackup.set(null);
    this.deliveryError.set(null);
    this.backupSharingOpened.set(false);
    if (!this.appLock.locked())
      queueMicrotask(() => this.createBackupButton()?.nativeElement.focus());
  }

  async deliverBackup(action: 'SAVE' | 'SHARE'): Promise<void> {
    const backup = this.pendingBackup();
    if (!backup || this.deliveringBackup() || this.appLock.locked()) return;
    this.deliveringBackup.set(true);
    this.deliveryError.set(null);
    this.backupSharingOpened.set(false);
    try {
      if (action === 'SAVE') {
        await this.backups.save(backup.fileName, backup.contents);
        this.snackbar.show('Encrypted backup saved.');
      } else {
        const opened = await this.backups.share(backup.fileName, backup.contents);
        if (!opened) return;
        // Android resolves once the chooser is launched, not when a recipient finishes.
        // Keep this recovery state in place while the selected app runs.
        this.backupSharingOpened.set(true);
        this.snackbar.show('Backup sharing opened. Finish saving in the selected app.', 'INFO');
        return;
      }
      this.pendingBackup.set(null);
    } catch (error: unknown) {
      this.deliveryError.set(
        error instanceof Error ? error.message : 'The backup could not be delivered. Try again.',
      );
    } finally {
      this.deliveringBackup.set(false);
      if (!this.pendingBackup() && !this.appLock.locked())
        queueMicrotask(() => this.createBackupButton()?.nativeElement.focus());
    }
  }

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
  toggleBankTracking(event: Event): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = bankTrackingEnabled(this.store.bankCashTracking());
    if (enabled) {
      this.trackingError.set(null);
      this.bankTrackingConfirmationOpen.set(true);
      return;
    }
    void this.store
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
  toggleCashTracking(event: Event): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked = cashTrackingEnabled(this.store.bankCashTracking());
    if (enabled) {
      this.cashBalanceValue.set('0');
      this.trackingError.set(null);
      this.cashTrackingSetupOpen.set(true);
      return;
    }
    void this.store
      .disableCashTracking()
      .then(() => this.snackbar.show('Cash balance tracking turned off. Saved history kept.'))
      .catch(() => this.snackbar.show('Tracking could not be updated. Please retry.', 'WARNING'));
  }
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
  toggleCardSettlementFunding(event: Event): void {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    input.checked =
      bankTrackingEnabled(this.store.bankCashTracking()) &&
      this.store.bankCashTracking().askCardSettlementFunding;
    void this.store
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
    if (this.showBackupDialog()) {
      this.closeBackupDialog();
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

  async updateCycleDay(event: Event): Promise<void> {
    const value = Number((event.target as HTMLInputElement).value);
    await this.store.setBudgetCycleStartDay(value);
    this.preferenceMessage.set(
      `Budget cycle updated. Current income period: ${this.store.currentIncomePeriodLabel()}.`,
    );
  }

  async updateEmiMinimum(event: Event): Promise<void> {
    const amount = parseMoneyToMinor((event.target as HTMLInputElement).value);
    if (amount === null || amount <= 0) {
      this.preferenceMessage.set('Enter a valid minimum amount for EMI conversion.');
      return;
    }
    await this.store.setEmiMinimum(amount);
    this.preferenceMessage.set('Minimum amount for EMI conversion updated.');
  }

  async updateSpendHighlightThreshold(event: Event): Promise<void> {
    const amount = parseMoneyToMinor((event.target as HTMLInputElement).value);
    if (amount === null || amount <= 0) {
      this.preferenceMessage.set('Enter a valid minimum amount to highlight transactions.');
      return;
    }
    await this.store.setSpendHighlightThreshold(amount);
    this.preferenceMessage.set('Minimum amount to highlight transactions updated.');
  }

  async updateProfileTitle(value: string): Promise<void> {
    await this.store.setProfileTitle(value);
  }

  async updateProfileName(event: Event): Promise<void> {
    await this.store.setProfileName((event.target as HTMLInputElement).value);
    this.preferenceMessage.set(
      this.store.profileName() ? 'Greeting name saved.' : 'Greeting name removed.',
    );
  }

  async updateDisplayCountry(countryCode: string): Promise<void> {
    await this.store.setDisplayCountry(countryCode);
    this.preferenceMessage.set('Country and display currency updated.');
  }

  async updateDisplayCurrency(currencyCode: string): Promise<void> {
    await this.store.setDisplayCurrency(currencyCode);
    this.preferenceMessage.set('Display currency updated.');
  }

  async updateDateFormat(value: string): Promise<void> {
    await this.dateFormats.setFormat(value as AppDateFormat);
    this.preferenceMessage.set('Date format updated.');
  }

  async updateFlashSource(sourceId: string): Promise<void> {
    await this.store.setFlashTransactionSource(sourceId);
    this.preferenceMessage.set('Flash transaction source updated.');
  }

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
      await this.notifications.reschedule(this.store.cards(), (cardId) =>
        this.store.cardDueAmount(cardId),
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
      await this.utilities.setUtilityReminders(input.checked);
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
      await this.notifications.reschedule(this.store.cards(), (cardId) =>
        this.store.cardDueAmount(cardId),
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

  toggleWallets(event: Event): void {
    const input = event.target as HTMLInputElement;
    const requested = input.checked;
    input.checked = this.consumerWallets.enabled();
    this.walletSetupError.set(null);
    if (!requested) {
      if (this.consumerWallets.enabled())
        void this.consumerWallets
          .setEnabled(false)
          .then(() => this.snackbar.show('Wallets are off. Wallet history and balances are kept.'))
          .catch(() => this.snackbar.show('Wallets setting could not be saved.', 'WARNING'));
      return;
    }
    if (!this.consumerWallets.hasEligibleWallets()) {
      this.walletSetupOpen.set(true);
      return;
    }
    void this.consumerWallets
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
      await this.notifications.cancelAll(this.store.cards());
      this.snackbar.show('Payment reminders disabled.', 'INFO');
      return;
    }
    const granted = await this.notifications.requestPermission(this.store.cards(), (cardId) =>
      this.store.cardDueAmount(cardId),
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

  async updateReminderTiming(value: string): Promise<void> {
    await this.notifications.setReminderDaysBefore(Number(value), this.store.cards(), (cardId) =>
      this.store.cardDueAmount(cardId),
    );
    const schedulingError = this.notifications.lastError();
    this.snackbar.show(
      schedulingError ??
        `Payment reminders will start ${value === '0' ? 'on the due date' : `${value} ${value === '1' ? 'day' : 'days'} before the due date`}.`,
      schedulingError ? 'WARNING' : 'SUCCESS',
    );
  }

  async updateExpiryCalculation(useFirstDay: boolean): Promise<void> {
    await this.cardExpiry.setUseFirstDay(useFirstDay);
    await this.notifications.reschedule(this.store.cards(), (cardId) =>
      this.store.cardDueAmount(cardId),
    );
    const schedulingError = this.notifications.lastError();
    this.snackbar.show(
      schedulingError ??
        `Card expiry will use the ${useFirstDay ? 'first' : 'final'} day of the expiry month.`,
      schedulingError ? 'WARNING' : 'SUCCESS',
    );
  }

  openCreateBackup(): void {
    this.resetBackupDialog('CREATE');
    this.showBackupDialog.set(true);
  }

  exportMaskedCsv(): void {
    this.exporter.exportTransactions('CSV', 'ALL', this.store.transactions());
  }

  async openRestoreBackup(): Promise<void> {
    try {
      this.selectedBackupContents = await this.backups.chooseBackup();
      this.resetBackupDialog('RESTORE');
      this.showBackupDialog.set(true);
    } catch (error: unknown) {
      this.snackbar.show(
        error instanceof Error ? error.message : 'The backup file could not be opened.',
        'WARNING',
      );
    }
  }

  closeBackupDialog(): void {
    if (this.processingBackup()) return;
    this.showBackupDialog.set(false);
    this.backupError.set(null);
    this.backupSharingOpened.set(false);
    this.clearBackupCredentials();
  }

  async submitBackup(event: Event): Promise<void> {
    event.preventDefault();
    if (this.processingBackup() || this.pendingBackup()) return;
    this.processingBackup.set(true);
    this.backupError.set(null);
    try {
      const passphrase = this.backupPassphrase();
      if (this.pin.hasPin() && !(await this.pin.verifyPin(this.backupPin()))) {
        this.backupError.set('The application PIN is incorrect.');
        return;
      }
      if (this.backupAction() === 'CREATE' && passphrase !== this.backupConfirmation()) {
        this.backupError.set('The backup passphrases do not match.');
        return;
      }
      if (this.backupAction() === 'RESTORE') {
        this.pendingRestorePassphrase = passphrase;
        this.restoreConfirmationOpen.set(true);
        return;
      }
      if (this.backupAction() === 'CREATE') {
        const backup = await this.backups.create(passphrase);
        this.showBackupDialog.set(false);
        this.clearBackupCredentials();
        if (!this.appLock.locked()) this.pendingBackup.set(backup);
        return;
      }
    } catch (error: unknown) {
      this.backupError.set(
        error instanceof Error ? error.message : 'The backup operation could not be completed.',
      );
    } finally {
      this.processingBackup.set(false);
    }
  }

  async confirmRestoreBackup(): Promise<void> {
    this.restoreConfirmationOpen.set(false);
    this.processingBackup.set(true);
    this.backupError.set(null);
    try {
      await this.backups.restore(this.selectedBackupContents, this.pendingRestorePassphrase);
      this.clearBackupCredentials();
      this.showBackupDialog.set(false);
      const cleanupWarning = this.database.discoveryCleanupWarning();
      this.snackbar.show(
        cleanupWarning ?? 'Backup restored. CardNest will reload now.',
        cleanupWarning ? 'WARNING' : 'SUCCESS',
      );
      globalThis.setTimeout(() => globalThis.location.reload(), 900);
    } catch (error: unknown) {
      this.backupError.set(
        error instanceof Error ? error.message : 'The backup operation could not be completed.',
      );
    } finally {
      this.processingBackup.set(false);
      this.pendingRestorePassphrase = '';
    }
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

  private async executeProtectedAction(): Promise<void> {
    const action = this.protectedAction();
    if (!action || this.processingProtectedAction()) return;
    this.processingProtectedAction.set(true);
    try {
      if (action === 'DELETE_ALL') {
        await this.notifications.cancelAll(this.store.cards());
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

  private resetBackupDialog(action: BackupAction): void {
    this.backupAction.set(action);
    this.backupPin.set('');
    this.backupPassphrase.set('');
    this.backupConfirmation.set('');
    this.backupError.set(null);
    this.revealBackupPassphrase.set(false);
    this.revealBackupConfirmation.set(false);
    this.restoreConfirmationOpen.set(false);
  }
}
