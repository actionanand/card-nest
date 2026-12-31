import { LoadingService } from './core/services/loading.service';
import { AppLoader } from './shared/app-loader';
import { AnnouncementPopup } from './shared/announcements/announcement-popup';
import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { SqliteDatabase, SqliteWriteOutcomeUnknown } from './core/data/sqlite-database';
import { AppLockService } from './core/services/app-lock.service';
import { CardNestStore } from './core/services/card-nest-store';
import { ConsumerWalletService } from './core/services/consumer-wallet.service';
import { NotificationService } from './core/services/notification.service';
import { SnackbarService } from './core/services/snackbar.service';
import { AppIcon } from './shared/app-icon';
import { PaymentSourcePicker } from './shared/payment-source-picker';
import { CardTransaction } from './core/models/domain';
import { indiaTodayIso } from './core/services/india-date';
import { parseMoneyToMinor } from './core/services/money';
import { UiPreferencesService } from './core/services/ui-preferences.service';
import { UtilitiesService } from './features/utilities/utilities.service';
import { BankActivityService } from './features/bank-activity/bank-activity.service';
import { focusedElement, isTextEntry } from './shared/text-entry-focus';
import { CommittedSaveRefreshError } from './core/services/committed-save-refresh-error';
import { bankTrackingEnabled } from './core/services/source-balance';

interface NativeLaunchBridge {
  hideSplash(): void;
}

interface NativeLaunchWindow extends Window {
  CardNestNative?: NativeLaunchBridge;
}

function sanitizedMoneyInput(value: string): string {
  const numeric = value.replace(/[^0-9.]/g, '');
  const [whole = '', ...fractions] = numeric.split('.');
  return fractions.length ? `${whole}.${fractions.join('').slice(0, 2)}` : whole;
}

@Component({
  selector: 'app-root',
  imports: [
    AnnouncementPopup,
    AppLoader,
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    AppIcon,
    PaymentSourcePicker,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  host: {
    '(document:keydown.escape)': 'dismissNotificationPermissionConfirmation()',
    '(document:focusin)': 'refreshFabKeyboardState()',
    '(document:focusout)': 'refreshFabKeyboardState()',
    '(window:focus)': 'refreshNotificationPermission()',
    '(window:cardnest:dataset-restored)': 'reloadRestoredDataset()',
  },
})
export class App {
  readonly store = inject(CardNestStore);
  readonly loading = inject(LoadingService);
  readonly consumerWallets = inject(ConsumerWalletService);
  private readonly notifications = inject(NotificationService);
  readonly database = inject(SqliteDatabase);
  readonly appLock = inject(AppLockService);
  readonly snackbar = inject(SnackbarService);
  readonly uiPreferences = inject(UiPreferencesService);
  readonly utilities = inject(UtilitiesService);
  private readonly bankActivity = inject(BankActivityService);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);

  readonly showNotificationPermissionConfirmation = signal(false);
  private readonly announcementStartupReady = signal(false);
  private readonly notificationPermissionRequestPending = signal(false);
  readonly announcementAvailable = computed(
    () =>
      this.announcementStartupReady() &&
      this.database.ready() &&
      !this.database.writeRecoveryNeeded() &&
      !this.loading.starting() &&
      !this.loading.active() &&
      this.appLock.foreground() &&
      !this.appLock.locked() &&
      !this.appLock.biometricInProgress() &&
      !this.unlocking() &&
      !this.showNotificationPermissionConfirmation() &&
      !this.notificationPermissionRequestPending() &&
      !this.flashTransactionOpen() &&
      !this.mobileMenuOpen() &&
      !this.router.currentNavigation() &&
      this.router.url === '/',
  );
  readonly blockingDialogOpen = signal(false);
  readonly mobileMenuOpen = signal(false);
  readonly lockPin = signal('');
  readonly lockError = signal<string | null>(null);
  readonly unlocking = signal(false);
  readonly flashTransactionOpen = signal(false);
  readonly savingFlashTransaction = signal(false);
  readonly smsShortcutNavigationPending = signal(false);
  readonly keyboardInputFocused = signal(false);
  readonly flashSourceId = signal('');
  readonly flashAmount = signal('');
  readonly flashMerchant = signal('');
  readonly flashError = signal<string | null>(null);
  readonly flashCurrency = computed(
    () =>
      this.store.cards().find((card) => card.id === this.flashSourceId())?.currencyCode ?? 'INR',
  );
  private flashTransactionId: string | null = null;
  readonly allowNotificationsButton = viewChild<ElementRef<HTMLButtonElement>>(
    'allowNotificationsButton',
  );
  readonly mainContent = viewChild<ElementRef<HTMLElement>>('mainContent');
  readonly floatingShortcutVisible = computed(
    () =>
      this.uiPreferences.androidNative &&
      this.database.ready() &&
      this.uiPreferences.floatingShortcutEnabled() &&
      this.appLock.foreground() &&
      !this.appLock.locked() &&
      !this.blockingDialogOpen() &&
      !this.showNotificationPermissionConfirmation() &&
      !this.keyboardInputFocused() &&
      !this.flashTransactionOpen(),
  );

  protected reloadRestoredDataset(): void {
    this.document.defaultView?.location.reload();
  }

  constructor() {
    this.loading.connectRouter(this.router, this.destroyRef, inject(Injector));
    const win = this.document.defaultView;
    const guardBack = (event: Event) => {
      if (!this.appLock.locked() && this.appLock.foreground() && this.loading.blocksBack()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    win?.addEventListener('cardnest:back', guardBack, true);
    this.destroyRef.onDestroy(() => win?.removeEventListener('cardnest:back', guardBack, true));
    effect(() => {
      if (this.loading.starting()) return;
      this.store.paymentSources();
      const enabled = bankTrackingEnabled(this.store.bankCashTracking());
      if (this.database.ready() && enabled) {
        void this.bankActivity
          .reload()
          .catch((error: unknown) =>
            this.bankActivity.accountSync.error.set(
              error instanceof Error ? error.message : 'Bank account synchronization failed.',
            ),
          );
      }
    });
    this.refreshFabKeyboardState();
    const MutationObserverClass = this.document.defaultView?.MutationObserver;
    if (
      this.uiPreferences.androidNative &&
      MutationObserverClass &&
      this.document.documentElement
    ) {
      const refreshDialogState = () => {
        this.blockingDialogOpen.set(
          !!this.document.querySelector(
            'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
          ),
        );
        this.refreshFabKeyboardState();
      };
      const observer = new MutationObserverClass(refreshDialogState);
      observer.observe(this.document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['open', 'aria-modal', 'role'],
      });
      refreshDialogState();
      this.destroyRef.onDestroy(() => observer.disconnect());
    }

    effect(() => {
      if (this.loading.starting()) return;
      const cards = this.store.cards();
      this.store.transactions();
      this.notifications.setUtilityReminders(this.utilities.reminderTargets());
      void this.notifications.reschedule(cards, (cardId, reference) =>
        this.store.cardBillingDue(cardId, reference),
      );
    });

    effect(() => {
      if (
        this.appLock.locked() &&
        this.appLock.foreground() &&
        this.appLock.biometricEnabled() &&
        this.appLock.biometricAvailable() &&
        this.appLock.biometricAutoAttemptAvailable() &&
        !this.appLock.biometricInProgress()
      ) {
        queueMicrotask(() => void this.appLock.authenticateWithBiometrics());
      }
    });

    afterNextRender(() => {
      (globalThis.window as NativeLaunchWindow | undefined)?.CardNestNative?.hideSplash();
      void this.loading.ready.then(() => {
        if (this.destroyRef.destroyed) return;
        const startupWarning = this.store.initialisationWarning();
        if (startupWarning) this.snackbar.show(startupWarning, 'WARNING');
        else
          void this.loading
            .run('Loading recurring transactions…', async () => {
              await this.store.materializeRecurringTransactions();
            })
            .catch((error: unknown) => {
              this.snackbar.show(
                error instanceof Error
                  ? error.message
                  : 'Recurring transactions could not be saved. Reopen CardNest to retry.',
                'WARNING',
              );
            });
        void this.openNotificationPermissionConfirmationIfNeeded()
          .catch(() => undefined)
          .finally(() => {
            if (!this.destroyRef.destroyed) this.announcementStartupReady.set(true);
          });
      });
    });
  }

  dismissNotificationPermissionConfirmation(): void {
    this.mobileMenuOpen.set(false);
    if (!this.showNotificationPermissionConfirmation()) return;
    this.showNotificationPermissionConfirmation.set(false);
    queueMicrotask(() => this.mainContent()?.nativeElement.focus());
  }

  refreshFabKeyboardState(): void {
    queueMicrotask(() => {
      this.keyboardInputFocused.set(
        this.uiPreferences.androidNative && isTextEntry(focusedElement(this.document)),
      );
    });
  }

  refreshNotificationPermission(): void {
    void this.notifications.refreshPermission();
  }

  async confirmNotificationPermission(): Promise<void> {
    if (this.notificationPermissionRequestPending()) return;
    this.notificationPermissionRequestPending.set(true);
    this.showNotificationPermissionConfirmation.set(false);
    try {
      const granted = await this.notifications.requestPermission(
        this.store.cards(),
        (cardId, reference) => this.store.cardBillingDue(cardId, reference),
      );
      const schedulingError = this.notifications.lastError();

      this.snackbar.show(
        granted && !schedulingError
          ? 'Notifications are enabled. CardNest will send private card reminders.'
          : (schedulingError ??
              'Notifications were not enabled. You can allow them later in Android settings.'),
        granted && !schedulingError ? 'SUCCESS' : 'WARNING',
        15000,
      );
    } finally {
      this.notificationPermissionRequestPending.set(false);
      queueMicrotask(() => this.mainContent()?.nativeElement.focus());
    }
  }

  async submitUnlock(event: Event): Promise<void> {
    event.preventDefault();
    if (this.unlocking()) return;
    this.unlocking.set(true);
    this.lockError.set(null);
    try {
      const unlocked = await this.appLock.unlock(this.lockPin());
      if (unlocked) {
        this.lockPin.set('');
        return;
      }
      this.lockError.set('Incorrect PIN. Please try again.');
    } finally {
      this.unlocking.set(false);
    }
  }

  openFlashTransaction(): void {
    if (
      !this.floatingShortcutVisible() ||
      this.uiPreferences.floatingShortcutMode() !== 'QUICK_TRANSACTION'
    )
      return;
    const availableIds = [
      ...this.store.alphabeticalActiveCards().map((card) => card.id),
      ...this.store.activePaymentSources().map((source) => source.id),
    ];
    const preferred = this.store.flashTransactionSourceId();
    const activeSources = this.store.activePaymentSources();
    const fallback =
      this.store.alphabeticalActiveCards()[0]?.id ??
      (activeSources.filter((source) => source.kind === 'DEBIT').length > 1
        ? ''
        : (activeSources[0]?.id ?? ''));
    this.flashSourceId.set(availableIds.includes(preferred) ? preferred : fallback);
    this.flashAmount.set('');
    this.flashMerchant.set('');
    this.flashError.set(null);
    this.flashTransactionId = null;
    this.flashTransactionOpen.set(true);
  }

  closeFlashTransaction(): void {
    if (this.savingFlashTransaction()) return;
    this.flashTransactionOpen.set(false);
    this.flashError.set(null);
    this.flashTransactionId = null;
  }

  closeFlashFromBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closeFlashTransaction();
  }

  sanitizeFlashAmount(event: Event): void {
    const input = event.target as HTMLInputElement;
    const sanitized = sanitizedMoneyInput(input.value);
    input.value = sanitized;
    this.flashAmount.set(sanitized);
  }

  updateFlashSource(sourceId: string): void {
    this.flashSourceId.set(sourceId);
  }

  async openSmsSyncFromShortcut(): Promise<void> {
    if (
      !this.floatingShortcutVisible() ||
      this.uiPreferences.floatingShortcutMode() !== 'SMS_SYNC' ||
      this.smsShortcutNavigationPending()
    )
      return;
    const smsSyncRoute = this.router.config.find(
      (route) => route.data?.['floatingShortcut'] === 'SMS_SYNC',
    );
    if (!smsSyncRoute?.path) {
      this.warnSmsShortcutNavigationFailure();
      return;
    }
    const smsSyncUrl = `/${smsSyncRoute.path}`;
    if (this.router.url.split(/[?#]/, 1)[0] === smsSyncUrl) return;
    this.smsShortcutNavigationPending.set(true);
    try {
      if (!(await this.router.navigateByUrl(smsSyncUrl))) this.warnSmsShortcutNavigationFailure();
    } catch {
      this.warnSmsShortcutNavigationFailure();
    } finally {
      this.smsShortcutNavigationPending.set(false);
    }
  }

  async saveFlashTransaction(event: Event): Promise<void> {
    event.preventDefault();
    if (
      !this.flashTransactionOpen() ||
      this.savingFlashTransaction() ||
      !this.uiPreferences.showFlashTransaction()
    )
      return;
    const amountMinor = parseMoneyToMinor(this.flashAmount());
    if (!this.flashSourceId() || amountMinor === null || amountMinor <= 0) {
      this.flashError.set('Enter an amount and choose a payment source.');
      return;
    }
    this.savingFlashTransaction.set(true);
    this.flashError.set(null);
    try {
      const timestamp = new Date().toISOString();
      const transaction: CardTransaction = {
        id: (this.flashTransactionId ??= crypto.randomUUID()),
        cardId: this.flashSourceId(),
        type: 'PURCHASE',
        amountMinor,
        currencyCode: this.flashCurrency(),
        transactionDate: indiaTodayIso(),
        merchant: this.flashMerchant().trim() || undefined,
        categoryId: 'other',
        attachmentIds: [],
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      await this.loading.run('Saving transaction…', () =>
        this.store.saveManualTransaction(transaction),
      );
      this.flashTransactionId = null;
      this.flashTransactionOpen.set(false);
      this.flashError.set(null);
      this.snackbar.show('Flash transaction added.');
    } catch (error: unknown) {
      if (error instanceof CommittedSaveRefreshError) {
        this.flashTransactionOpen.set(false);
        this.flashTransactionId = null;
        this.snackbar.show(error.message, 'WARNING');
        return;
      }
      this.flashError.set(
        error instanceof SqliteWriteOutcomeUnknown
          ? error.message
          : 'Could not save this transaction. Your entries are still here. Try again.',
      );
    } finally {
      this.savingFlashTransaction.set(false);
    }
  }

  private warnSmsShortcutNavigationFailure(): void {
    this.snackbar.show('SMS Sync could not be opened. Please try again.', 'WARNING');
  }

  private async openNotificationPermissionConfirmationIfNeeded(): Promise<void> {
    if (!(await this.notifications.shouldRequestNotificationPermission())) return;
    this.showNotificationPermissionConfirmation.set(true);
    queueMicrotask(() => this.allowNotificationsButton()?.nativeElement.focus());
  }
}
