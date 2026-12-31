import { TestBed, ComponentFixture } from '@angular/core/testing';
import axe from 'axe-core';
import { AppEnvironment } from '../../../environments/environment.model';
import { announcementConfig } from '../../../environments/announcements.config';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { AnnouncementPopup } from './announcement-popup';

const buildFeed = (policy = 'once') =>
  JSON.stringify({
    schemaVersion: 2,
    defaultLanguage: 'en',
    announcements: [
      {
        id: 'test-popup',
        revision: 1,
        enabled: true,
        repeatPolicy: policy,
        title: { en: 'Synthetic notice' },
        message: { en: '<img src=x onerror=alert(1)> plain text' },
      },
    ],
  });
let fixture: ComponentFixture<AnnouncementPopup>;
let payload: string;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
let originalShow: PropertyDescriptor | undefined;
let originalClose: PropertyDescriptor | undefined;
function dialog(): HTMLDialogElement {
  return fixture.nativeElement.querySelector('dialog');
}
async function settle() {
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
}
async function waitOpen() {
  await vi.waitFor(async () => {
    await settle();
    expect(dialog().open).toBe(true);
  });
}
async function create(available: boolean) {
  fixture = TestBed.createComponent(AnnouncementPopup);
  fixture.componentRef.setInput('available', available);
  fixture.componentRef.setInput('foreground', true);
  await settle();
}
const environment: AppEnvironment = {
  smsPageSize: 200,
  rescanOnParserUpgrade: false,
  maxWallets: 15,
  parkingHistoryLimit: 100,
  seedDemoData: false,
  announcements: { ...announcementConfig },
};

describe('root announcement popup', () => {
  beforeEach(() => {
    localStorage.clear();
    payload = buildFeed();
    // JSDOM versions without the top-layer implementation still exercise the exact opening/closing contract.
    originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
    originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
    if (typeof HTMLDialogElement.prototype.showModal !== 'function')
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.setAttribute('open', '');
        },
      });
    if (typeof HTMLDialogElement.prototype.close !== 'function')
      Object.defineProperty(HTMLDialogElement.prototype, 'close', {
        configurable: true,
        value: function (this: HTMLDialogElement) {
          this.removeAttribute('open');
        },
      });
    fetchMock = vi.fn<typeof fetch>(
      async (url) =>
        new Response(
          String(url).includes('/card-nest/')
            ? payload
            : JSON.stringify({ schemaVersion: 2, defaultLanguage: 'en', announcements: [] }),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({
      imports: [AnnouncementPopup],
      providers: [{ provide: APP_ENVIRONMENT, useValue: environment }],
    });
  });
  afterEach(() => {
    fixture?.destroy();
    if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShow);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  it('waits for host availability and existing dialogs; renders only plain text and one OK', async () => {
    const blocker = document.createElement('div');
    blocker.setAttribute('role', 'dialog');
    blocker.setAttribute('aria-modal', 'true');
    document.body.append(blocker);
    try {
      await create(false);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(dialog().open).toBe(false);
      fixture.componentRef.setInput('available', true);
      await settle();
      expect(dialog().open).toBe(false);
      blocker.remove();
      await waitOpen();
      expect(dialog().querySelector('img')).toBeNull();
      expect(dialog().textContent).toContain('<img src=x onerror=alert(1)>');
      expect(dialog().querySelectorAll('button')).toHaveLength(1);
      expect(dialog().querySelector('button')?.textContent?.trim()).toBe('OK');
      dialog().querySelector('button')!.click();
      await settle();
      expect(dialog().open).toBe(false);
      fixture.componentRef.setInput('foreground', false);
      await settle();
      fixture.componentRef.setInput('foreground', true);
      await settle();
      expect(dialog().open).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      blocker.remove();
    }
  });
  it.each(['LIGHT', 'DARK'])(
    'has labelled dialog, focus, scroll lock and AXE checks in %s theme',
    async (theme) => {
      document.documentElement.setAttribute('data-theme', theme);
      const trigger = document.createElement('button');
      trigger.textContent = 'Original control';
      document.body.append(trigger);
      trigger.focus();
      try {
        await create(true);
        await waitOpen();
        const ok = dialog().querySelector('button')!;
        expect(document.activeElement).toBe(ok);
        expect(document.body.style.overflow).toBe('hidden');
        expect(
          (
            await axe.run(fixture.nativeElement, {
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
              rules: { 'color-contrast': { enabled: false } },
            })
          ).violations,
        ).toEqual([]);
        const back = new Event('cardnest:back', { cancelable: true });
        window.dispatchEvent(back);
        await settle();
        expect(back.defaultPrevented).toBe(true);
        expect(dialog().open).toBe(false);
        expect(document.body.style.overflow).not.toBe('hidden');
        expect(document.activeElement).toBe(trigger);
      } finally {
        trigger.remove();
      }
    },
    30000,
  );
  it('retires an open popup immediately on lock/background and does not reopen it on resume', async () => {
    payload = buildFeed('every_launch');
    await create(true);
    await waitOpen();
    fixture.componentRef.setInput('available', false);
    await settle();
    expect(dialog().open).toBe(false);
    fixture.componentRef.setInput('foreground', false);
    await settle();
    fixture.componentRef.setInput('available', true);
    fixture.componentRef.setInput('foreground', true);
    await settle();
    expect(dialog().open).toBe(false);
  });
  it('distinguishes permanent OK from Back for acknowledgement policies', async () => {
    payload = buildFeed('until_dismissed');
    await create(true);
    await waitOpen();
    expect(dialog().textContent).toContain('will not appear again');
    dialog().querySelector('button')!.click();
    await settle();
    fixture.destroy();
    await create(true);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await settle();
    expect(dialog().open).toBe(false);
  });
});
