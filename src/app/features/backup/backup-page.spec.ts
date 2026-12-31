import { Capacitor } from '@capacitor/core';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BackupSuiteAccess } from '@ng-ar/backup-ui';
import { environment as production } from '../../../environments/environment.production';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { ThemeService } from '../../core/services/theme.service';
import { BackupPage } from './backup';
import { CardNestBackup } from './card-nest-backup';

describe('Backup access confirmation', () => {
  function setup({
    hosted = true,
    pilot = true,
    validation = false,
    remembered = false,
    hasPin = false,
    available = true,
  } = {}) {
    const authorize = vi
      .fn<(pin: string, confirm: boolean) => Promise<void>>()
      .mockResolvedValue(undefined);
    const ready = signal(available);
    const context = signal({ dataset: 0, credential: 0, lock: 0 });
    const validationConfirmed = signal(remembered);
    TestBed.configureTestingModule({
      imports: [BackupPage],
      providers: [
        provideRouter([]),
        {
          provide: APP_ENVIRONMENT,
          useValue: {
            ...production,
            backupValidation: validation,
            dropboxSync: { ...production.dropboxSync, enabled: hosted, webPilot: hosted && pilot },
          },
        },
        {
          provide: CardNestBackup,
          useValue: {
            authorized: signal(false),
            available: ready,
            validationContext: context,
            validationConfirmed,
            authorize,
            revoke: vi.fn(),
          },
        },
        { provide: ApplicationPinService, useValue: { hasPin: signal(hasPin) } },
        { provide: BackupSuiteAccess, useValue: { setHostAccess: vi.fn() } },
        { provide: ThemeService, useValue: { theme: signal('LIGHT') } },
      ],
    });
    const fixture = TestBed.createComponent(BackupPage);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const form = element.querySelector('form');
    const checkbox = element.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const button = element.querySelector<HTMLButtonElement>('button[type="submit"]');
    const pinInput = element.querySelector<HTMLInputElement>('input[type="password"]');
    return {
      fixture,
      element,
      form,
      checkbox,
      button,
      pinInput,
      authorize,
      ready,
      context,
      validationConfirmed,
      revoke: TestBed.inject(CardNestBackup).revoke,
    };
  }

  function submit(form: HTMLFormElement) {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  }

  it('keeps hosted confirmation mandatory and allows tapping the entire label', async () => {
    const { fixture, element, form, checkbox, button, authorize } = setup();
    expect(element.querySelector('.backup-page')?.classList.contains('access-gate')).toBe(true);
    expect(checkbox?.labels?.[0].textContent).toContain('only synthetic records');
    expect(button?.disabled).toBe(true);
    submit(form!);
    expect(authorize).not.toHaveBeenCalled();

    checkbox!.labels![0].querySelector('span')!.click();
    fixture.detectChanges();
    expect(checkbox?.checked).toBe(true);
    expect(button?.disabled).toBe(false);
    checkbox!.click();
    fixture.detectChanges();
    expect(button?.disabled).toBe(true);
    checkbox!.click();
    fixture.detectChanges();
    submit(form!);
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('', true);
  });

  it('retains the PIN field and blocks duplicate authorization while pending', async () => {
    const { fixture, form, checkbox, button, pinInput, authorize, validationConfirmed } = setup({
      hasPin: true,
    });
    let finish!: () => void;
    authorize.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    expect(pinInput?.required).toBe(true);
    expect(pinInput?.labels?.[0].hidden).toBe(false);
    checkbox!.click();
    pinInput!.value = '1234';
    fixture.detectChanges();
    submit(form!);
    fixture.detectChanges();
    expect(button?.disabled).toBe(true);
    expect(pinInput?.value).toBe('');
    submit(form!);
    expect(authorize).toHaveBeenCalledExactlyOnceWith('1234', true);
    validationConfirmed.set(true);
    finish();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button?.disabled).toBe(false);
  });

  it('automatically opens normal production backup when no PIN is configured', async () => {
    const { fixture, checkbox, authorize, pinInput } = setup({ hosted: false });
    await fixture.whenStable();
    expect(checkbox).toBeNull();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('', false);
    expect(pinInput?.labels?.[0].hidden).toBe(true);
  });

  it('opens public web backup with Dropbox enabled and no synthetic consent', async () => {
    const { fixture, checkbox, authorize } = setup({ hosted: true, pilot: false });
    await fixture.whenStable();
    expect(checkbox).toBeNull();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('', false);
  });

  it('requires a PIN only on hosted web when Dropbox is enabled and PIN is configured', async () => {
    const { fixture, form, checkbox, authorize, pinInput } = setup({
      hosted: true,
      pilot: false,
      hasPin: true,
    });
    expect(checkbox).toBeNull();
    expect(pinInput?.required).toBe(true);
    expect(authorize).not.toHaveBeenCalled();
    pinInput!.value = '1234';
    submit(form!);
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('1234', false);
  });

  it('requires the existing PIN in production without synthetic-data confirmation', async () => {
    const { fixture, form, checkbox, authorize, pinInput, button } = setup({
      hosted: false,
      hasPin: true,
    });
    expect(checkbox).toBeNull();
    expect(authorize).not.toHaveBeenCalled();
    expect(pinInput?.required).toBe(true);
    expect(button?.disabled).toBe(false);
    pinInput!.value = '1234';
    submit(form!);
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('1234', false);
  });

  it('still requires explicit consent in isolated Android validation', () => {
    const { checkbox, button, authorize } = setup({ hosted: false, validation: true });
    expect(checkbox).not.toBeNull();
    expect(button?.disabled).toBe(true);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('opens a previously confirmed test session without another consent prompt', async () => {
    const { fixture, checkbox, authorize } = setup({ remembered: true });
    await fixture.whenStable();
    expect(checkbox).toBeNull();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('', false);
  });

  it('still requires PIN when test consent is remembered', () => {
    const { checkbox, pinInput, authorize } = setup({ remembered: true, hasPin: true });
    expect(checkbox).toBeNull();
    expect(pinInput?.required).toBe(true);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('invalidates a checked confirmation before submission if the test dataset changes', () => {
    const { fixture, checkbox, button, form, authorize, context } = setup();
    checkbox!.click();
    fixture.detectChanges();
    expect(button?.disabled).toBe(false);
    context.set({ dataset: 1, credential: 0, lock: 0 });
    fixture.detectChanges();
    expect(checkbox?.checked).toBe(false);
    expect(button?.disabled).toBe(true);
    submit(form!);
    expect(authorize).not.toHaveBeenCalled();
  });

  it('automatically opens production backup once initially unavailable storage becomes ready', async () => {
    const { fixture, authorize, ready } = setup({ hosted: false, available: false });
    expect(authorize).not.toHaveBeenCalled();
    ready.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledExactlyOnceWith('', false);
  });

  it('does not retry automatic entry after failure until the user explicitly retries', async () => {
    const { fixture, element, authorize, ready } = setup({ hosted: false, available: false });
    authorize.mockRejectedValueOnce(new Error('Synthetic storage failure'));
    ready.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(element.querySelector('[role="alert"]')?.textContent).toContain(
      'Synthetic storage failure',
    );
    const form = element.querySelector('form')!;
    submit(form);
    await fixture.whenStable();
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it('does not automatically authorize a retired page when storage becomes ready', async () => {
    const { fixture, authorize, ready } = setup({ hosted: false, available: false });
    window.dispatchEvent(new Event('pagehide'));
    ready.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(authorize).not.toHaveBeenCalled();
  });

  it('preserves the suite redirect transaction on web pagehide and revokes on cached return', () => {
    const platform = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    const { revoke } = setup({ hosted: true, available: false });
    window.dispatchEvent(new Event('pagehide'));
    expect(revoke).not.toHaveBeenCalled();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(revoke).toHaveBeenCalledExactlyOnceWith(true);
    platform.mockRestore();
  });

  it('still revokes Android host access on pagehide', () => {
    const platform = vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    const { revoke } = setup({ hosted: false, available: false });
    window.dispatchEvent(new Event('pagehide'));
    expect(revoke).toHaveBeenCalledExactlyOnceWith(true);
    platform.mockRestore();
  });

  it('keeps the unavailable-storage status instead of showing a form', () => {
    const { element, form } = setup({ available: false });
    expect(form).toBeNull();
    expect(element.querySelector('[role="status"]')?.textContent).toContain('Unlock CardNest');
  });
});
