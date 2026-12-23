import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { DropboxSyncService, MockDropboxTransport, type DropboxAccount } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { ThemeService, type AppTheme } from '../../core/services/theme.service';
import { createDropboxEnvironment } from '../../../environments/dropbox.config';
import { dropboxRoutes } from './dropbox.routes';
import { CardNestDropboxPage } from './dropbox-sync';
import { CardNestDropboxSession, provideCardNestDropboxSession } from './dropbox-session';

@Component({ template: '' })
class OtherPage {}

describe('CardNest Dropbox route integration', () => {
  const config = createDropboxEnvironment({
    enabled: true,
    webPilot: true,
    appKey: 'abc123def456ghi',
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'http://localhost:3028/dropbox/callback',
  });
  let remote: MockDropboxTransport;
  let theme: ReturnType<typeof signal<AppTheme>>;
  let credential: ReturnType<typeof signal<number>>;

  beforeEach(() => {
    remote = new MockDropboxTransport('Test account');
    theme = signal<AppTheme>('SYSTEM');
    credential = signal(0);
    const [route] = dropboxRoutes;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'dropbox',
            children: [{ ...route, providers: provideCardNestDropboxSession(remote) }],
          },
          { path: 'other', component: OtherPage },
        ]),
        { provide: APP_ENVIRONMENT, useValue: { dropboxSync: config } },
        { provide: ThemeService, useValue: { theme } },
        {
          provide: SqliteDatabase,
          useValue: {
            ready: signal(true),
            replacingDataset: signal(false),
            datasetGeneration: signal(0),
          },
        },
        { provide: AppLockService, useValue: { locked: signal(false) } },
        {
          provide: ApplicationPinService,
          useValue: { hasPin: signal(false), credentialRevision: credential },
        },
      ],
    });
    // Test route lifecycle without relying on jsdom's native dialog implementation.
    TestBed.overrideComponent(CardNestDropboxPage, { set: { template: '' } });
  });

  it('passes the real environment to the published service and shares the closed gate across routes', async () => {
    const harness = await RouterTestingHarness.create();
    const page = await harness.navigateByUrl(
      '/dropbox/callback?code=synthetic',
      CardNestDropboxPage,
    );
    const session = page.session;
    const sync: DropboxSyncService = session.sync;
    expect(sync.hostAccess()).toBe(false);
    expect(sync.config).toMatchObject({
      passwordProtection: true,
      compressionEnabled: true,
      passwordPolicy: { minimumLength: 16, maximumLength: 128, rejectWeakPasswords: true },
      maximumBytes: 8 * 1024 * 1024,
      maxDecodedBackupBytes: 32 * 1024 * 1024,
      namespace: config.namespace,
      directory: config.directory,
      initialSchedule: config.initialSchedule,
      theme: 'host',
    });
    for (const key of [
      'retentionCount',
      'retentionScope',
      'showAndroidSizeSettings',
      'showAndroidRetentionSettings',
    ]) {
      expect(sync.config).not.toHaveProperty(key);
    }
    expect(sync.schedule()).toEqual(config.initialSchedule);
    for (const [host, expected] of [
      ['SYSTEM', 'system'],
      ['LIGHT', 'light'],
      ['DARK', 'dark'],
    ] as const) {
      theme.set(host);
      expect(sync.config.hostTheme?.()).toBe(expected);
    }
    const dismiss = vi.spyOn(page, 'dismissDialog');
    session.consent.set(true);
    await session.authorize('');
    await sync.connect();
    TestBed.tick();
    await harness.navigateByUrl('/other');
    const reopened = await harness.navigateByUrl('/dropbox', CardNestDropboxPage);
    expect(dismiss).toHaveBeenCalledOnce();
    expect(reopened.session).toBe(session);
    expect(sync.account()?.name).toBe('Test account');
    expect(session.consent()).toBe(true);
    credential.update((value) => value + 1);
    expect(session.adapter.authorized()).toBe(false);
    TestBed.tick();
    expect(sync.hostAccess()).toBe(false);
    expect(sync.account()).toBeNull();
  });

  it('lets the library replace account state, then revokes host access on disconnect', async () => {
    const harness = await RouterTestingHarness.create();
    const { session }: { session: CardNestDropboxSession } = await harness.navigateByUrl(
      '/dropbox',
      CardNestDropboxPage,
    );
    session.consent.set(true);
    await session.authorize('');
    await session.sync.connect();
    TestBed.tick();
    const previous = session.sync.session();
    const switched: DropboxAccount = { id: 'other-account', name: 'Other test account' };
    vi.spyOn(remote, 'account').mockResolvedValue(switched);
    await session.sync.refresh();
    expect(session.sync.account()).toEqual(switched);
    expect(session.sync.session()).not.toBe(previous);
    await session.sync.disconnect();
    TestBed.tick();
    expect(session.adapter.authorized()).toBe(false);
    expect(session.sync.hostAccess()).toBe(false);
  });
});
