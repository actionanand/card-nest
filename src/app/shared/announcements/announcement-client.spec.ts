import { AnnouncementClient } from './announcement-client';
import { announcementConfig } from '../../../environments/announcements.config';

const root = (announcements: unknown[]) =>
  JSON.stringify({ schemaVersion: 2, defaultLanguage: 'en', announcements });
const item = (overrides: Record<string, unknown> = {}) => ({
  id: 'cardnest-test',
  revision: 1,
  enabled: true,
  title: { en: 'Notice' },
  message: { en: 'Synthetic announcement' },
  repeatPolicy: 'once',
  ...overrides,
});
const audience = { version: '1.3.0', versionCode: 55, platform: 'android', language: 'en' };
const baseNow = Date.parse('2027-01-01T00:00:00Z');
let now: number;
let app: string;
let shared: string;
let offlineApp: boolean;
let offlineShared: boolean;
let request: ReturnType<typeof vi.fn<typeof fetch>>;
const clients: AnnouncementClient[] = [];
function make(overrides: Partial<typeof announcementConfig> = {}, storage = () => localStorage) {
  const client = new AnnouncementClient(
    { ...announcementConfig, ...overrides },
    audience,
    storage,
    request,
    () => now,
  );
  clients.push(client);
  return client;
}
function show(client: AnnouncementClient) {
  const candidate = client.candidate();
  expect(candidate).not.toBeNull();
  expect(client.recordPresentation(candidate!)).toBe(true);
  return candidate!;
}
describe('announcement client', () => {
  beforeEach(() => {
    localStorage.clear();
    now = baseNow;
    app = root([item()]);
    shared = root([]);
    offlineApp = offlineShared = false;
    request = vi.fn<typeof fetch>(async (url) => {
      const appFeed = String(url).includes('/card-nest/');
      if (appFeed ? offlineApp : offlineShared) throw new Error('offline');
      return new Response(appFeed ? app : shared);
    });
  });
  afterEach(() => {
    clients.splice(0).forEach((client) => client.stop());
    vi.restoreAllMocks();
    localStorage.clear();
  });
  it('uses two anonymous GETs, disabled flag and independent shared opt-out', async () => {
    await make({ enabled: false }).refresh();
    expect(request).not.toHaveBeenCalled();
    await make().refresh();
    expect(request).toHaveBeenCalledTimes(2);
    for (const [url, init] of request.mock.calls) {
      expect(String(url)).toMatch(/^https:\/\/raw\.githubusercontent\.com\//);
      expect(init).toMatchObject({
        method: 'GET',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
      });
    }
    request.mockClear();
    await make({ includeShared: false }).refresh();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('preserves three counted launches; merely fetching does not count', async () => {
    app = root([item({ repeatPolicy: 'first_n_launches', maxDisplays: 3 })]);
    const waiting = make();
    await waiting.refresh();
    expect(waiting.candidate()).not.toBeNull();
    for (let i = 0; i < 3; i++) {
      const launch = make();
      await launch.refresh();
      show(launch);
      expect(launch.candidate()).toBeNull();
      await launch.refresh();
      expect(launch.candidate()).toBeNull();
    }
    const fourth = make();
    await fourth.refresh();
    expect(fourth.candidate()).toBeNull();
  });
  it('higher-priority shared wins without using the app count; once closes only after actual display', async () => {
    shared = root([item({ id: 'shared-test', priority: 200 })]);
    const first = make();
    await first.refresh();
    expect(show(first).notice.id).toBe('shared-test');
    const second = make();
    await second.refresh();
    expect(show(second).notice.id).toBe('cardnest-test');
    const third = make();
    await third.refresh();
    expect(third.candidate()).toBeNull();
  });
  it('permanent OK versus temporary close, revision increase and stale rollback', async () => {
    app = root([item({ repeatPolicy: 'until_dismissed' })]);
    const a = make();
    await a.refresh();
    show(a);
    const b = make();
    await b.refresh();
    b.acknowledge(show(b));
    const c = make();
    await c.refresh();
    expect(c.candidate()).toBeNull();
    app = root([item({ revision: 2, enabled: false })]);
    await make().refresh();
    app = root([item({ revision: 1 })]);
    const stale = make();
    await stale.refresh();
    expect(stale.candidate()).toBeNull();
    app = root([item({ revision: 3 })]);
    const fresh = make();
    await fresh.refresh();
    expect(show(fresh).notice.revision).toBe(3);
  });
  it('retains independent valid caches on errors and honors valid empty replacement and expiration', async () => {
    app = root([item({ expiresAt: '2027-01-02T00:00:00Z' })]);
    shared = root([item({ id: 'shared-test', priority: 20 })]);
    await make().refresh();
    offlineApp = true;
    shared = 'malformed';
    const cached = make();
    await cached.refresh();
    expect(show(cached).notice.id).toBe('shared-test');
    offlineApp = false;
    app = root([]);
    offlineShared = true;
    const empty = make();
    await empty.refresh();
    expect(empty.candidate()).toBeNull();
    offlineApp = false;
    app = root([item({ expiresAt: '2027-01-02T00:00:00Z' })]);
    await make().refresh();
    now += 86400000;
    offlineApp = true;
    const expired = make();
    await expired.refresh();
    expect(expired.candidate()).toBeNull();
    now = baseNow + 8 * 86400000;
    const tooOld = make();
    await tooOld.refresh();
    expect(tooOld.candidate()).toBeNull();
  });
  it('cache failure never overwrites a usable other feed; 304 and oversized responses', async () => {
    await make().refresh();
    request.mockImplementation(async (url) =>
      String(url).includes('/card-nest/')
        ? new Response(null, { status: 304 })
        : new Response('x'.repeat(65537)),
    );
    const launch = make();
    await launch.refresh();
    expect(show(launch).notice.id).toBe('cardnest-test');
  });
  it('rejects storage failure and corrupt history; failed display writes do not count', async () => {
    const unavailable = make({}, () => {
      throw new Error('storage inaccessible');
    });
    await unavailable.refresh();
    expect(unavailable.candidate()).toBeNull();
    const good = make();
    await good.refresh();
    const candidate = good.candidate()!;
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(good.recordPresentation(candidate)).toBe(false);
    write.mockRestore();
    expect(good.recordPresentation(candidate)).toBe(true);
    const historyKey = Object.keys(localStorage).find((key) => key.endsWith(':history'))!;
    localStorage.setItem(historyKey, 'broken');
    const corrupt = make();
    await corrupt.refresh();
    expect(corrupt.candidate()).toBeNull();
  });
  it('throttles foreground refresh and waits for both independent feeds', async () => {
    let finish!: (value: Response) => void;
    request.mockImplementation(async (url) =>
      String(url).includes('/shared/')
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : new Response(app),
    );
    const launch = make();
    const first = launch.refresh();
    expect(launch.refresh()).toBe(first);
    expect(launch.candidate()).toBeNull();
    finish(new Response(shared));
    await first;
    await launch.refresh();
    expect(request).toHaveBeenCalledTimes(2);
    now += 60000;
    request.mockImplementation(async () => new Response(root([])));
    await launch.refresh();
    expect(request).toHaveBeenCalledTimes(4);
  });
  it('uses a bounded deadline even if one transport ignores abort', async () => {
    let complete!: (value: Response) => void;
    request.mockImplementation(async (url) =>
      String(url).includes('/shared/')
        ? new Promise((resolve) => {
            complete = resolve;
          })
        : new Response(app),
    );
    const launch = make({ requestTimeoutMs: 25 });
    await launch.refresh();
    expect(show(launch).notice.id).toBe('cardnest-test');
    complete(new Response(root([item({ id: 'late-shared', priority: 100 })])));
    await Promise.resolve();
    expect(launch.candidate()).toBeNull();
  });
  it('preserves history if the trusted API base changes', async () => {
    const first = make();
    await first.refresh();
    show(first);
    const relocated = make({ apiBaseUrl: 'https://example.org/announcements/' });
    await relocated.refresh();
    expect(relocated.candidate()).toBeNull();
  });
});
