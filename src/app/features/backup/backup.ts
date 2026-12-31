import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  viewChild,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { BackupRestorePanel, BackupSuiteAccess } from '@ng-ar/backup-ui';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { ThemeService } from '../../core/services/theme.service';
import { AppIcon } from '../../shared/app-icon';
import { CardNestBackup } from './card-nest-backup';

@Component({
  selector: 'app-backup-page',
  imports: [RouterLink, BackupRestorePanel, AppIcon],
  templateUrl: './backup.html',
  styleUrl: './backup.scss',
  host: {
    '(window:pagehide)': 'retire()',
  },
})
export class BackupPage {
  protected readonly backup = inject(CardNestBackup);
  protected readonly pin = inject(ApplicationPinService);
  private readonly suite = inject(BackupSuiteAccess);
  private readonly injector = inject(Injector);
  private readonly panel = viewChild(BackupRestorePanel, { read: ElementRef<HTMLElement> });
  private readonly themes = inject(ThemeService);
  private readonly environment = inject(APP_ENVIRONMENT);
  protected readonly validationBuild =
    this.environment.backupValidation ||
    (this.environment.dropboxSync?.enabled && this.environment.dropboxSync.webPilot);
  protected readonly requiresConfirmation = computed(
    () => !!this.validationBuild && !this.backup.validationConfirmed(),
  );
  private readonly confirmedContext = signal<ReturnType<
    CardNestBackup['validationContext']
  > | null>(null);
  protected readonly confirmed = computed(
    () => this.backup.available() && this.confirmedContext() === this.backup.validationContext(),
  );
  private autoEntryAttempted = false;
  protected readonly error = signal('');
  protected readonly authorizing = signal(false);
  protected readonly theme = computed(() => {
    const theme = this.themes.theme();
    return theme === 'DARK' ? 'dark' : theme === 'LIGHT' ? 'light' : 'system';
  });

  constructor() {
    effect(() => {
      const allowed = this.backup.authorized();
      untracked(() => this.suite.setHostAccess(allowed));
    });
    effect(() => {
      const available = this.backup.available();
      if (!available) {
        this.confirmedContext.set(null);
        return;
      }
      // No extra confirmation or Continue click for normal unprotected access.
      // Retain an explicit form for PIN, first-time test consent, or retry.
      if (
        !this.autoEntryAttempted &&
        !this.backup.authorized() &&
        !this.pin.hasPin() &&
        !this.requiresConfirmation()
      ) {
        this.autoEntryAttempted = true;
        untracked(() => void this.requestAuthorization(''));
      }
    });
    inject(DestroyRef).onDestroy(() => this.retire());
  }

  protected confirm(checked: boolean): void {
    this.confirmedContext.set(
      checked && this.backup.available() ? this.backup.validationContext() : null,
    );
  }

  protected retire(): void {
    this.autoEntryAttempted = true;
    this.backup.revoke(true);
    this.suite.setHostAccess(false);
  }

  protected async authorize(event: Event, pin: string): Promise<void> {
    event.preventDefault();
    await this.requestAuthorization(pin);
  }

  private async requestAuthorization(pin: string): Promise<void> {
    if (this.authorizing() || (this.requiresConfirmation() && !this.confirmed())) return;
    this.autoEntryAttempted = true;
    this.authorizing.set(true);
    this.error.set('');
    try {
      await this.backup.authorize(pin, this.requiresConfirmation() && this.confirmed());
      this.confirmedContext.set(null);
      afterNextRender(() => this.panel()?.nativeElement.focus(), { injector: this.injector });
    } catch (error: unknown) {
      if (this.backup.available()) {
        this.error.set(error instanceof Error ? error.message : 'Backup access was denied.');
      }
    } finally {
      this.authorizing.set(false);
    }
  }
}
