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
    '(window:cardnest:dataset-restored)': 'refreshAfterNativeRestore()',
  },
})
export class BackupPage {
  protected readonly backup = inject(CardNestBackup);
  protected readonly pin = inject(ApplicationPinService);
  private readonly suite = inject(BackupSuiteAccess);
  private readonly injector = inject(Injector);
  private readonly panel = viewChild(BackupRestorePanel, { read: ElementRef<HTMLElement> });
  private readonly suitePanel = viewChild(BackupRestorePanel);
  private readonly restoredNatively = signal(false);
  private readonly themes = inject(ThemeService);
  private readonly environment = inject(APP_ENVIRONMENT);
  protected readonly validationBuild =
    this.environment.backupValidation ||
    (this.environment.dropboxSync?.enabled && this.environment.dropboxSync.webPilot);
  protected readonly confirmed = signal(false);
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
      if (this.restoredNatively() && !this.suitePanel()?.cloud?.datasetBusy()) {
        this.restoredNatively.set(false);
        window.location.reload();
      }
    });
    inject(DestroyRef).onDestroy(() => this.retire());
  }

  protected retire(): void {
    this.backup.revoke(true);
    this.suite.setHostAccess(false);
  }

  protected refreshAfterNativeRestore(): void {
    this.restoredNatively.set(true);
  }

  protected async authorize(event: Event, pin: string): Promise<void> {
    event.preventDefault();
    if (this.authorizing() || (this.validationBuild && !this.confirmed())) return;
    this.authorizing.set(true);
    this.error.set('');
    try {
      await this.backup.authorize(pin);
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
