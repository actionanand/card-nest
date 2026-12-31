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
  function setup({ hosted = true, hasPin = false, available = true } = {}) {
    const authorize = vi.fn<(pin: string) => Promise<void>>().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      imports: [BackupPage],
      providers: [
        provideRouter([]),
        {
          provide: APP_ENVIRONMENT,
          useValue: {
            ...production,
            dropboxSync: { ...production.dropboxSync, enabled: hosted, webPilot: hosted },
          },
        },
        {
          provide: CardNestBackup,
          useValue: {
            authorized: signal(false),
            available: signal(available),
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
    return { fixture, element, form, checkbox, button, pinInput, authorize };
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
    expect(authorize).toHaveBeenCalledExactlyOnceWith('');
  });

  it('retains the PIN field and blocks duplicate authorization while pending', async () => {
    const { fixture, form, checkbox, button, pinInput, authorize } = setup({ hasPin: true });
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
    expect(authorize).toHaveBeenCalledExactlyOnceWith('1234');
    finish();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button?.disabled).toBe(false);
  });

  it('does not show the synthetic-data checkbox in normal production', () => {
    const { checkbox, button, pinInput } = setup({ hosted: false });
    expect(checkbox).toBeNull();
    expect(button?.disabled).toBe(false);
    expect(pinInput?.labels?.[0].hidden).toBe(true);
  });

  it('keeps the unavailable-storage status instead of showing a form', () => {
    const { element, form } = setup({ available: false });
    expect(form).toBeNull();
    expect(element.querySelector('[role="status"]')?.textContent).toContain('Unlock CardNest');
  });
});
