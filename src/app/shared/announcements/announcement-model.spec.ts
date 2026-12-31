import {
  compareVersion,
  eligibleAudience,
  eligibleRepeat,
  instant,
  localize,
  mergeFeeds,
  parseFeed,
} from './announcement-model';

const root = (announcements: unknown[]) =>
  JSON.stringify({ schemaVersion: 2, defaultLanguage: 'en', announcements });
const item = (overrides: Record<string, unknown> = {}) => ({
  id: 'example',
  revision: 1,
  enabled: true,
  title: { en: 'Notice', ta: 'செய்தி' },
  message: { en: 'Information' },
  ...overrides,
});
const parse = (overrides: Record<string, unknown> = {}) =>
  parseFeed(root([item(overrides)]))?.announcements[0];
const audience = { version: '1.10.0', versionCode: 55, platform: 'android', language: 'en' };
const now = Date.parse('2027-01-01T00:00:00+05:30');

describe('announcement schema 2', () => {
  it('applies defaults and locale fallback without executing content', () => {
    const notice = parse()!;
    expect(notice.repeatPolicy).toBe('every_launch');
    expect(notice.priority).toBe(0);
    expect(localize(notice.title, 'ta-IN')).toBe('செய்தி');
    expect(localize(notice.title, 'sa')).toBe('Notice');
    expect(localize(parse({ title: { en: '<script>test</script>' } })!.title, 'en')).toBe(
      '<script>test</script>',
    );
  });
  it.each([
    { repeatPolicy: 'first_n_launches' },
    { repeatPolicy: 'once', maxDisplays: 3 },
    { repeatPolicy: 'cooldown' },
    { cooldownSeconds: 60 },
    { repeatPolicy: 'cooldown', cooldownSeconds: 59 },
    { repeatPolicy: 'first_n_launches', maxDisplays: 1001 },
    { unknown: true },
    { revision: 0 },
    { enabled: 'true' },
    { title: { ta: 'செய்தி' } },
    { title: { en: ' ' } },
    { title: { en: 'x'.repeat(121) } },
    { publishedAt: '2027-02-30T01:00:00Z' },
    { publishedAt: '2027-01-01T24:00:00Z' },
    { publishedAt: '2027-01-01T00:00:00' },
    { publishedAt: '2027-01-02T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z' },
    { minAppVersion: '1.10.0', maxAppVersion: '1.9.0' },
    { minVersionCode: 99, maxVersionCode: 1 },
    { platforms: ['all'] },
    { platforms: ['web', 'web'] },
    { actions: [{ type: 'open_https', label: { en: 'Open' }, url: 'https://a@evil.example' }] },
    { actions: [{ type: 'execute', label: { en: 'Run' } }] },
    {
      actions: [
        { type: 'close', label: { en: 'OK' } },
        { label: { en: 'OK' }, type: 'close' },
      ],
    },
  ])('rejects invalid field combination %j', (fields) => expect(parse(fields)).toBeUndefined());
  it('rejects duplicate IDs, escaped duplicate properties and oversize feeds', () => {
    expect(parseFeed(root([item(), item()]))).toBeNull();
    expect(
      parseFeed(root([item()]).replace('"enabled":true', '"enabled":false,"enabl\\u0065d":true')),
    ).toBeNull();
    expect(parseFeed(root([item()]) + ' '.repeat(65536))).toBeNull();
    expect(parseFeed(root([]))).toEqual({ announcements: [] });
  });
  it('uses absolute IST instants, exclusive expiry and numeric version bounds', () => {
    expect(instant('2027-01-01T00:00:00+05:30')).toBe(instant('2026-12-31T18:30:00Z'));
    expect(instant('2028-02-29T00:00:00Z')).toBeDefined();
    expect(compareVersion('1.10.0', '1.9.0')).toBeGreaterThan(0);
    const notice = parse({
      publishedAt: '2027-01-01T00:00:00+05:30',
      expiresAt: '2027-01-02T00:00:00+05:30',
      minAppVersion: '1.9.0',
      maxAppVersion: '1.10.0',
      minVersionCode: 55,
      platforms: ['android'],
    })!;
    expect(eligibleAudience(notice, audience, now - 1)).toBe(false);
    expect(eligibleAudience(notice, audience, now)).toBe(true);
    expect(eligibleAudience(notice, audience, now + 86400000)).toBe(false);
    expect(eligibleAudience(notice, { ...audience, versionCode: undefined }, now)).toBe(false);
    expect(eligibleAudience(notice, { ...audience, platform: 'web' }, now)).toBe(false);
  });
  it('implements all repeat policies including cooldown, explicit dismissal and higher revision', () => {
    const previous = { revision: 1, count: 1, lastShown: now, dismissed: false };
    expect(eligibleRepeat(parse({ repeatPolicy: 'once' })!, previous, now)).toBe(false);
    expect(eligibleRepeat(parse({ repeatPolicy: 'every_launch' })!, previous, now)).toBe(true);
    expect(
      eligibleRepeat(
        parse({ repeatPolicy: 'first_n_launches', maxDisplays: 3 })!,
        { ...previous, count: 3 },
        now,
      ),
    ).toBe(false);
    expect(
      eligibleRepeat(
        parse({ repeatPolicy: 'cooldown', cooldownSeconds: 60 })!,
        previous,
        now + 59999,
      ),
    ).toBe(false);
    expect(
      eligibleRepeat(
        parse({ repeatPolicy: 'cooldown', cooldownSeconds: 60 })!,
        previous,
        now + 60000,
      ),
    ).toBe(true);
    for (const repeatPolicy of ['until_dismissed', 'once_per_revision']) {
      const notice = parse({ repeatPolicy })!;
      expect(notice.permanentAcknowledgement).toBe(true);
      expect(eligibleRepeat(notice, previous, now)).toBe(true);
      expect(eligibleRepeat(notice, { ...previous, dismissed: true }, now)).toBe(false);
    }
    expect(
      eligibleRepeat(
        parse({ revision: 2, repeatPolicy: 'once' })!,
        { ...previous, dismissed: true },
        now,
      ),
    ).toBe(true);
    expect(eligibleRepeat(parse()!, { ...previous, revision: 2 }, now)).toBe(false);
  });
  it('merges with deterministic order and app override before filtering', () => {
    const app = parseFeed(
      root([item({ id: 'app-b', priority: 10 }), item({ id: 'duplicate', enabled: false })]),
    );
    const shared = parseFeed(
      root([
        item({ id: 'duplicate', priority: 100 }),
        item({ id: 'shared', priority: 10 }),
        item({ id: 'urgent', priority: 20 }),
      ]),
    );
    const merged = mergeFeeds(app, shared);
    expect(merged.map(({ notice }) => notice.id)).toEqual([
      'urgent',
      'app-b',
      'shared',
      'duplicate',
    ]);
    expect(merged.at(-1)?.notice.enabled).toBe(false);
  });
});
