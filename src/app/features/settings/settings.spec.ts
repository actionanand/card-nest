import { environment } from '../../../environments/environment';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import axe from 'axe-core';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { Capacitor } from '@capacitor/core';
import { SettingsPage } from './settings';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { AppLockService } from '../../core/services/app-lock.service';
import { UtilitiesService } from '../utilities/utilities.service';
import { App } from '../../app';
import { NotificationService } from '../../core/services/notification.service';
import { UiPreferencesService } from '../../core/services/ui-preferences.service';
import { ConsumerWalletService } from '../../core/services/consumer-wallet.service';

describe('Settings controls', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    TestBed.overrideProvider(APP_ENVIRONMENT, {
      useFactory: () => ({ ...environment, announcements: undefined }),
    });
    TestBed.configureTestingModule({
      imports: [SettingsPage],
      providers: [
        provideRouter([]),
        {
          provide: SqliteDatabase,
          useValue: {
            ready: signal(false),
            unavailableReason: signal(null),
            writeRecoveryNeeded: signal(false),
            query: async () => [],
            run: async () => 0,
          },
        },
      ],
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });
  it('links Settings to the unified Backup and Restore route', () => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('#data a[href="/settings/backup"]')?.textContent,
    ).toContain('Backup & Restore');
  });
  it.each(['web', 'android'])('renders SMS settings only on Android (%s)', (platform) => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(platform === 'android');
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    const labels = [
      ...fixture.nativeElement.querySelectorAll('#appearance label.toggle'),
    ] as HTMLLabelElement[];
    const swipe = labels.find((label) =>
      label.textContent?.includes('Enable SMS review swipe actions'),
    );
    expect(swipe !== undefined).toBe(platform === 'android');
  });

  it('keeps the selected FAB visible when actual Settings theme radios retain focus', async () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false })),
    );
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    TestBed.overrideProvider(NotificationService, {
      useValue: {
        enabled: signal(false),
        reminderDaysBefore: signal(1),
        lastError: signal(null),
        setUtilityReminders: vi.fn(),
        reschedule: vi.fn().mockResolvedValue(undefined),
        shouldRequestNotificationPermission: vi.fn().mockResolvedValue(false),
        refreshPermission: vi.fn(),
      },
    });
    const settings = TestBed.createComponent(SettingsPage);
    const app = TestBed.createComponent(App);
    document.body.append(settings.nativeElement, app.nativeElement);
    const preferences = TestBed.inject(UiPreferencesService);
    preferences.setFloatingShortcutEnabled(true);
    (TestBed.inject(SqliteDatabase).ready as ReturnType<typeof signal<boolean>>).set(true);
    TestBed.inject(AppLockService).foreground.set(true);
    settings.detectChanges();
    app.detectChanges();
    await app.whenStable();
    try {
      for (const mode of ['QUICK_TRANSACTION', 'SMS_SYNC'] as const) {
        preferences.setFloatingShortcutMode(mode);
        for (const theme of ['LIGHT', 'DARK', 'SYSTEM']) {
          const radio = settings.nativeElement.querySelector(
            `input[name="theme"][value="${theme}"]`,
          ) as HTMLInputElement;
          radio.focus();
          radio.click();
          await settings.whenStable();
          app.detectChanges();
          expect(settings.componentInstance.theme()).toBe(theme);
          expect(app.componentInstance.floatingShortcutVisible()).toBe(true);
          expect(app.nativeElement.querySelectorAll('.floating-shortcut-fab')).toHaveLength(1);
        }
      }
      const text = settings.nativeElement.querySelector(
        'input:not([type]), input[type="text"]',
      ) as HTMLInputElement;
      text.focus();
      await app.whenStable();
      app.detectChanges();
      expect(app.componentInstance.floatingShortcutVisible()).toBe(false);
      text.blur();
      await app.whenStable();
      app.detectChanges();
      expect(app.componentInstance.floatingShortcutVisible()).toBe(true);
    } finally {
      settings.destroy();
      app.destroy();
      settings.nativeElement.remove();
      app.nativeElement.remove();
    }
  });
  it('scrolls and focuses every Settings section without navigation or losing form state', () => {
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    fixture.componentInstance.pinForm.controls.newPin.setValue('1234');
    const before = location.href;
    for (const id of [
      'security',
      'appearance',
      'defaults',
      'bank-cash',
      'utilities',
      'notifications',
      'data',
    ] as const) {
      const section = fixture.nativeElement.querySelector(`#${id}`) as HTMLElement;
      const scroll = vi.fn();
      section.scrollIntoView = scroll;
      document.body.append(fixture.nativeElement);
      fixture.componentInstance.scrollSection(id);
      expect(scroll).toHaveBeenCalledWith({ block: 'start', behavior: 'instant' });
      expect(document.activeElement).toBe(section);
    }
    expect(location.href).toBe(before);
    expect(fixture.componentInstance.pinForm.controls.newPin.value).toBe('1234');
    fixture.nativeElement.remove();
  });
  it('keeps Bank and Cash tracking disabled when either activation popup is cancelled', () => {
    const fixture = TestBed.createComponent(SettingsPage);
    const page = fixture.componentInstance;
    const bankCheckbox = { checked: true } as HTMLInputElement;
    page.toggleBankTracking({ target: bankCheckbox } as unknown as Event);
    expect(page.bankTrackingConfirmationOpen()).toBe(true);
    expect(bankCheckbox.checked).toBe(false);
    page.bankTrackingConfirmationOpen.set(false);
    expect(page.store.bankCashTracking().bankEnabled).not.toBe(true);

    const cashCheckbox = { checked: true } as HTMLInputElement;
    page.toggleCashTracking({ target: cashCheckbox } as unknown as Event);
    expect(page.cashTrackingSetupOpen()).toBe(true);
    expect(page.cashBalanceValue()).toBe('0');
    expect(cashCheckbox.checked).toBe(false);
    page.cashTrackingSetupOpen.set(false);
    expect(page.store.bankCashTracking().cashEnabled).not.toBe(true);
    fixture.destroy();
  });
  it('submits a Cash baseline once when confirmation is triggered repeatedly', async () => {
    const fixture = TestBed.createComponent(SettingsPage);
    const page = fixture.componentInstance;
    const enableCashTracking = vi
      .spyOn(page.store, 'enableCashTracking')
      .mockImplementation(() => new Promise((resolve) => (release = resolve)));
    let release!: () => void;
    page.cashTrackingSetupOpen.set(true);
    page.cashBalanceValue.set('12.34');
    const first = page.confirmCashTracking(new Event('submit'));
    await page.confirmCashTracking(new Event('submit'));
    expect(enableCashTracking).toHaveBeenCalledTimes(1);
    expect(enableCashTracking).toHaveBeenCalledWith(1234);
    release();
    await first;
    expect(page.cashTrackingSetupOpen()).toBe(false);
    fixture.destroy();
  });
  it.each(['light', 'dark'])(
    'passes available AXE WCAG checks for Settings in %s mode',
    async (theme) => {
      document.documentElement.dataset['theme'] = theme;
      const fixture = TestBed.createComponent(SettingsPage);
      fixture.detectChanges();
      await fixture.whenStable();
      document.body.append(fixture.nativeElement);
      try {
        const audit = await axe.run(fixture.nativeElement as HTMLElement, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
          rules: { 'color-contrast': { enabled: false } },
        });
        expect(audit.violations).toEqual([]);
      } finally {
        fixture.nativeElement.remove();
        document.documentElement.removeAttribute('data-theme');
      }
    },
    30000,
  );
  it('focuses the budget deep-link after rendering without a navigation timeout', async () => {
    TestBed.overrideProvider(ActivatedRoute, { useValue: { fragment: of('monthly-budget') } });
    TestBed.inject(SqliteDatabase).ready.set(true);
    const scroll = vi.fn();
    HTMLElement.prototype.scrollIntoView = scroll;
    const fixture = TestBed.createComponent(SettingsPage);
    document.body.append(fixture.nativeElement);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement?.id).toBe('monthly-budget');
    expect(fixture.componentInstance.currentSection()).toBe('defaults');
    expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'instant' });
    const labels = [...fixture.nativeElement.querySelectorAll('label')] as HTMLLabelElement[];
    expect(
      labels
        .find((label) => label.textContent?.includes('Show transaction time'))
        ?.classList.contains('toggle'),
    ).toBe(true);
    expect(fixture.nativeElement.querySelector('.auto-lock-row app-select-picker')).toBeTruthy();
    fixture.nativeElement.remove();
  });
  it('defaults Utilities visible and Utility Reminders off, hiding only the reminder control', async () => {
    TestBed.inject(SqliteDatabase).ready.set(true);
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const utilities = TestBed.inject(UtilitiesService);
    expect(utilities.settings()).toEqual({ showIndianUtilities: true, utilityReminders: false });
    expect(fixture.nativeElement.textContent).toContain('Show Indian Utilities');
    expect(fixture.nativeElement.textContent).toContain('Utility Reminders');
    await utilities.setShowIndianUtilities(false);
    fixture.detectChanges();
    expect(utilities.mobileProfiles()).toEqual([]);
    expect(fixture.nativeElement.textContent).not.toContain('Utility Reminders');
    expect(fixture.nativeElement.textContent).toContain('Show Indian Utilities');
    fixture.destroy();
  });
  it('shows one Android-only floating shortcut control with exclusive Quick Transaction and SMS Sync modes', async () => {
    localStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const preferences = fixture.componentInstance.uiPreferences;
    expect(fixture.nativeElement.textContent).toContain('Enable floating shortcut');
    expect(preferences.floatingShortcut()).toEqual({ enabled: true, mode: 'QUICK_TRANSACTION' });
    expect(
      fixture.nativeElement.querySelectorAll('.floating-shortcut-settings app-select-picker'),
    ).toHaveLength(1);
    expect(fixture.nativeElement.textContent).toContain('Quick Transaction default source');

    expect(preferences.setFloatingShortcutMode('SMS_SYNC')).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('SMS Sync');
    expect(fixture.nativeElement.textContent).not.toContain('Quick Transaction default source');
    expect(preferences.floatingShortcutEnabled()).toBe(true);
    expect(
      fixture.nativeElement.querySelectorAll('.floating-shortcut-settings app-select-picker'),
    ).toHaveLength(1);

    expect(preferences.setFloatingShortcutEnabled(false)).toBe(true);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('.floating-shortcut-settings app-select-picker'),
    ).toBeNull();
    expect(preferences.floatingShortcutMode()).toBe('SMS_SYNC');
    fixture.destroy();
  });
  it.each([
    ['Android Chrome', false, 'web'],
    ['desktop web', false, 'web'],
    ['iOS native', true, 'ios'],
  ])('hides shortcut settings on %s', async (_label, native, platform) => {
    localStorage.clear();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(native);
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('.floating-shortcut-settings')).toBeNull();
    expect(fixture.componentInstance.uiPreferences.setFloatingShortcutEnabled(true)).toBe(false);
    fixture.destroy();
  });
  it('keeps Wallets off when setup is opened and cancelled', async () => {
    const enabled = signal(false);
    const service = {
      enabled,
      hasEligibleWallets: signal(false),
      setEnabled: vi.fn(async (value: boolean) => enabled.set(value)),
    };
    TestBed.overrideProvider(ConsumerWalletService, { useValue: service });
    const database = TestBed.inject(SqliteDatabase);
    database.ready.set(true);
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    const checkbox = fixture.nativeElement.querySelector(
      '#wallets input[type="checkbox"]',
    ) as HTMLInputElement;
    checkbox.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.walletSetupOpen()).toBe(true);
    expect(fixture.componentInstance.consumerWallets.enabled()).toBe(false);
    expect(service.setEnabled).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Set up Wallets');
    const cancel = [...fixture.nativeElement.querySelectorAll('app-profile-modal button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === 'Cancel',
    ) as HTMLButtonElement;
    cancel.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.walletSetupOpen()).toBe(false);
    expect(fixture.componentInstance.consumerWallets.enabled()).toBe(false);
    fixture.destroy();
  });

  it('re-enables saved wallets directly and persists an explicit OFF selection', async () => {
    const enabled = signal(false);
    const hasEligibleWallets = signal(true);
    const service = {
      enabled,
      hasEligibleWallets,
      setEnabled: vi.fn(async (value: boolean) => enabled.set(value)),
    };
    TestBed.overrideProvider(ConsumerWalletService, { useValue: service });
    TestBed.inject(SqliteDatabase).ready.set(true);
    const fixture = TestBed.createComponent(SettingsPage);
    fixture.detectChanges();
    const checkbox = fixture.nativeElement.querySelector(
      '#wallets input[type="checkbox"]',
    ) as HTMLInputElement;
    checkbox.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.setEnabled).toHaveBeenNthCalledWith(1, true);
    expect(enabled()).toBe(true);
    checkbox.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.setEnabled).toHaveBeenNthCalledWith(2, false);
    expect(enabled()).toBe(false);
    fixture.destroy();
  });

  it.each(['FASTAG', 'CONSUMER'] as const)(
    'starts %s setup without enabling Wallets before persistence',
    async (kind) => {
      const enabled = signal(false);
      const service = {
        enabled,
        hasEligibleWallets: signal(false),
        setEnabled: vi.fn(async (value: boolean) => enabled.set(value)),
        beginSetup: vi.fn(async (setupKind: 'FASTAG' | 'CONSUMER') => ({
          id: `setup-${setupKind}`,
          kind: setupKind,
          createdAt: '2026-11-02T12:00:00Z',
        })),
      };
      TestBed.overrideProvider(ConsumerWalletService, { useValue: service });
      TestBed.inject(SqliteDatabase).ready.set(true);
      const router = TestBed.inject(Router);
      vi.spyOn(router, 'navigate').mockResolvedValue(true);
      const fixture = TestBed.createComponent(SettingsPage);
      fixture.detectChanges();
      const checkbox = fixture.nativeElement.querySelector(
        '#wallets input[type="checkbox"]',
      ) as HTMLInputElement;
      checkbox.click();
      fixture.detectChanges();
      const choice = [...fixture.nativeElement.querySelectorAll('app-profile-modal button')].find(
        (button: HTMLButtonElement) =>
          button.textContent?.includes(kind === 'FASTAG' ? 'FASTag' : 'Wallet'),
      ) as HTMLButtonElement;
      choice.click();
      await fixture.whenStable();
      expect(service.beginSetup).toHaveBeenCalledWith(kind);
      expect(router.navigate).toHaveBeenCalledWith(['/wallets'], {
        queryParams: { setup: `setup-${kind}` },
      });
      expect(enabled()).toBe(false);
      expect(service.setEnabled).not.toHaveBeenCalled();
      fixture.destroy();
    },
  );
});
