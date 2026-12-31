/** Schema 2 wire contract: actionanand/ar-app-announcements. No Angular or host dependencies. */
export const MAX_FEED_BYTES = 64 * 1024;
export const REPEAT_POLICIES = [
  'once',
  'every_launch',
  'first_n_launches',
  'until_dismissed',
  'once_per_revision',
  'cooldown',
] as const;
export type RepeatPolicy = (typeof REPEAT_POLICIES)[number];
type Localized = Readonly<Record<string, string>>;
export interface Announcement {
  readonly id: string;
  readonly revision: number;
  readonly enabled: boolean;
  readonly priority: number;
  readonly repeatPolicy: RepeatPolicy;
  readonly maxDisplays?: number;
  readonly cooldownSeconds?: number;
  readonly publishedAt?: number;
  readonly expiresAt?: number;
  readonly minAppVersion?: string;
  readonly maxAppVersion?: string;
  readonly minVersionCode?: number;
  readonly maxVersionCode?: number;
  readonly platforms?: readonly string[];
  readonly title: Localized;
  readonly message: Localized;
  /** Only the safe dismissal affordance is relevant to CardNest's informational popup. */
  readonly permanentAcknowledgement: boolean;
}
export interface Feed {
  readonly announcements: readonly Announcement[];
}
export interface Audience {
  readonly platform: string;
  readonly version: string;
  readonly versionCode?: number;
  readonly language: string;
}
export interface AnnouncementHistory {
  readonly revision: number;
  readonly count: number;
  readonly lastShown: number;
  readonly dismissed: boolean;
}
export interface Candidate {
  readonly notice: Announcement;
  readonly source: 'app' | 'shared';
}
const TYPES = [
  'general',
  'feature',
  'maintenance',
  'downtime',
  'migration',
  'critical',
  'greeting',
  'promotion',
] as const;
const STYLES = ['popup', 'banner', 'card'] as const;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const LOCALE = /^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/;
const PLATFORM = /^[a-z][a-z0-9_-]{0,31}$/;
const INSTANT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const FIELDS = [
  'id',
  'revision',
  'enabled',
  'type',
  'priority',
  'displayStyle',
  'repeatPolicy',
  'maxDisplays',
  'cooldownSeconds',
  'publishedAt',
  'expiresAt',
  'minAppVersion',
  'maxAppVersion',
  'minVersionCode',
  'maxVersionCode',
  'platforms',
  'title',
  'message',
  'actions',
];
export const validId = (value: unknown): value is string =>
  typeof value === 'string' && ID.test(value);
export const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const allowed = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === 'string' && values.some((item) => item === value);
const keys = (value: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(value).every((key) => fields.includes(key));
const validVersion = (value: unknown): value is string =>
  typeof value === 'string' && VERSION.test(value);
const optional = <T>(
  value: unknown,
  test: (value: unknown) => value is T,
): value is T | undefined => value === undefined || test(value);
const versionCode = (value: unknown): value is number => integer(value, 0, 2147483647);
const count = (value: unknown): value is number => integer(value, 1, 1000);
const interval = (value: unknown): value is number => integer(value, 60, 31536000);

function localized(value: unknown, max: number): value is Localized {
  return (
    record(value) &&
    Object.hasOwn(value, 'en') &&
    Object.keys(value).length <= 40 &&
    Object.entries(value).every(
      ([locale, text]) =>
        locale.length <= 35 &&
        LOCALE.test(locale) &&
        typeof text === 'string' &&
        /\S/u.test(text) &&
        Array.from(text).length <= max,
    )
  );
}

export function instant(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = INSTANT.exec(value);
  if (!match || match[1] === '0000') return undefined;
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const leap = +year % 4 === 0 && (+year % 100 !== 0 || +year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    +month < 1 ||
    +month > 12 ||
    +day < 1 ||
    +day > days[+month - 1] ||
    +hour > 23 ||
    +minute > 59 ||
    +second > 59
  )
    return undefined;
  const base = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}${zone}`);
  const parsed = base + (fraction ? Number(`0.${fraction}`) * 1000 : 0);
  return Number.isFinite(parsed) ? parsed : undefined;
}
export function compareVersion(left: string, right: string): number {
  const a = left.split('.').map(Number),
    b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
function validHttps(value: unknown): boolean {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !/^https:\/\/[^\s]+$/.test(value) ||
    Array.from(value).some(
      (character) =>
        character === '\\' || character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127,
    )
  )
    return false;
  try {
    const url = new URL(value);
    // Validate the raw authority too: URL normalizes an empty userinfo and encoded hostnames.
    const authority = value.slice(8).split(/[/?#]/)[0];
    const host = authority.replace(/:443$/, '');
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^[a-zA-Z0-9.-]+$/.test(host) &&
      host.split('.').every((part) => !!part && !part.startsWith('-') && !part.endsWith('-'))
    );
  } catch {
    return false;
  }
}
function validAction(value: unknown): value is Record<string, unknown> {
  if (!record(value) || !localized(value['label'], 60)) return false;
  switch (value['type']) {
    case 'close':
    case 'dismiss':
      return keys(value, ['type', 'label']);
    case 'open_app_route':
      return keys(value, ['type', 'label', 'target']) && validId(value['target']);
    case 'open_https':
      return keys(value, ['type', 'label', 'url']) && validHttps(value['url']);
    case 'open_play_store':
      return (
        keys(value, ['type', 'label', 'packageId']) &&
        typeof value['packageId'] === 'string' &&
        value['packageId'].length <= 200 &&
        /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(value['packageId'])
      );
    default:
      return false;
  }
}
function parseNotice(value: unknown): Announcement | null {
  if (!record(value) || !keys(value, FIELDS)) return null;
  const {
    id,
    revision,
    enabled,
    type = 'general',
    priority = 0,
    displayStyle = 'popup',
    repeatPolicy = 'every_launch',
    maxDisplays,
    cooldownSeconds,
    minAppVersion,
    maxAppVersion,
    minVersionCode,
    maxVersionCode,
    platforms,
    title,
    message,
    actions = [],
  } = value;
  if (
    !validId(id) ||
    !integer(revision, 1, 2147483647) ||
    typeof enabled !== 'boolean' ||
    !allowed(type, TYPES) ||
    !integer(priority, -1000000, 1000000) ||
    !allowed(displayStyle, STYLES) ||
    !allowed(repeatPolicy, REPEAT_POLICIES) ||
    !localized(title, 120) ||
    !localized(message, 600)
  )
    return null;
  if (
    !optional(maxDisplays, count) ||
    !optional(cooldownSeconds, interval) ||
    (repeatPolicy === 'first_n_launches'
      ? maxDisplays === undefined
      : repeatPolicy !== 'cooldown' && maxDisplays !== undefined) ||
    (repeatPolicy === 'cooldown' ? cooldownSeconds === undefined : cooldownSeconds !== undefined)
  )
    return null;
  const publishedAt = instant(value['publishedAt']),
    expiresAt = instant(value['expiresAt']);
  if (
    (value['publishedAt'] !== undefined && publishedAt === undefined) ||
    (value['expiresAt'] !== undefined && expiresAt === undefined) ||
    (publishedAt !== undefined && expiresAt !== undefined && expiresAt <= publishedAt)
  )
    return null;
  if (
    !optional(minAppVersion, validVersion) ||
    !optional(maxAppVersion, validVersion) ||
    !optional(minVersionCode, versionCode) ||
    !optional(maxVersionCode, versionCode) ||
    (minAppVersion && maxAppVersion && compareVersion(minAppVersion, maxAppVersion) > 0) ||
    (minVersionCode !== undefined &&
      maxVersionCode !== undefined &&
      minVersionCode > maxVersionCode)
  )
    return null;
  if (
    platforms !== undefined &&
    (!Array.isArray(platforms) ||
      platforms.length < 1 ||
      platforms.length > 16 ||
      !platforms.every(
        (item: unknown) => typeof item === 'string' && item !== 'all' && PLATFORM.test(item),
      ) ||
      new Set(platforms).size !== platforms.length)
  )
    return null;
  if (!Array.isArray(actions) || actions.length > 2 || !actions.every(validAction)) return null;
  // Reject structurally duplicate action objects even if their keys are reordered.
  if (actions.length === 2 && canonical(actions[0]) === canonical(actions[1])) return null;
  return {
    id,
    revision,
    enabled,
    priority,
    repeatPolicy,
    maxDisplays,
    cooldownSeconds,
    publishedAt,
    expiresAt,
    minAppVersion,
    maxAppVersion,
    minVersionCode,
    maxVersionCode,
    platforms,
    title,
    message,
    permanentAcknowledgement:
      repeatPolicy === 'until_dismissed' ||
      repeatPolicy === 'once_per_revision' ||
      (actions.some((action) => action['type'] === 'dismiss') &&
        !actions.some((action) => action['type'] === 'close')),
  };
}
function canonical(value: unknown): string {
  if (record(value))
    return JSON.stringify(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return JSON.stringify(value);
}
/** JSON.parse plus a bounded token walk rejects duplicate keys, including escaped spellings. */
export function parseStrictJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  const stack: (Set<string> | null)[] = [];
  const tokens = /"(?:[^"\\]|\\[\s\S])*"\s*:?|[{}[\]]/g;
  for (const match of text.matchAll(tokens)) {
    const token = match[0];
    if (token === '{') stack.push(new Set());
    else if (token === '[') stack.push(null);
    else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const seen = stack.at(-1);
      if (!seen || seen.has(key)) throw new Error('Duplicate JSON key');
      seen.add(key);
    }
    if (stack.length > 16) throw new Error('Excessive JSON nesting');
  }
  return parsed;
}
export function parseFeed(text: string): Feed | null {
  if (new TextEncoder().encode(text).byteLength > MAX_FEED_BYTES) return null;
  try {
    const raw = parseStrictJson(text);
    if (
      !record(raw) ||
      !keys(raw, ['schemaVersion', 'defaultLanguage', 'announcements']) ||
      raw['schemaVersion'] !== 2 ||
      raw['defaultLanguage'] !== 'en' ||
      !Array.isArray(raw['announcements']) ||
      raw['announcements'].length > 64
    )
      return null;
    const notices: Announcement[] = [],
      seen = new Set<string>();
    for (const item of raw['announcements']) {
      const notice = parseNotice(item);
      if (!notice || seen.has(notice.id)) return null;
      notices.push(notice);
      seen.add(notice.id);
    }
    return { announcements: notices };
  } catch {
    return null;
  }
}
export function localize(map: Localized, language: string): string {
  let locale = language.toLowerCase();
  while (locale) {
    if (Object.hasOwn(map, locale)) return map[locale];
    const index = locale.lastIndexOf('-');
    if (index < 0) break;
    locale = locale.slice(0, index);
  }
  return map['en'];
}
export function eligibleAudience(notice: Announcement, audience: Audience, now: number): boolean {
  return (
    notice.enabled &&
    (notice.publishedAt === undefined || now >= notice.publishedAt) &&
    (notice.expiresAt === undefined || now < notice.expiresAt) &&
    (!notice.platforms || notice.platforms.includes(audience.platform)) &&
    (!(notice.minAppVersion || notice.maxAppVersion) || validVersion(audience.version)) &&
    (!notice.minAppVersion || compareVersion(audience.version, notice.minAppVersion) >= 0) &&
    (!notice.maxAppVersion || compareVersion(audience.version, notice.maxAppVersion) <= 0) &&
    ((notice.minVersionCode === undefined && notice.maxVersionCode === undefined) ||
      versionCode(audience.versionCode)) &&
    (notice.minVersionCode === undefined || audience.versionCode! >= notice.minVersionCode) &&
    (notice.maxVersionCode === undefined || audience.versionCode! <= notice.maxVersionCode)
  );
}
export function eligibleRepeat(
  notice: Announcement,
  history: AnnouncementHistory | undefined,
  now: number,
): boolean {
  if (!history || history.revision < notice.revision) return true;
  if (history.revision > notice.revision || history.dismissed) return false;
  if (notice.repeatPolicy === 'once') return history.count === 0;
  if (notice.maxDisplays !== undefined && history.count >= notice.maxDisplays) return false;
  if (notice.repeatPolicy === 'cooldown' && history.count > 0)
    return now >= history.lastShown + notice.cooldownSeconds! * 1000;
  return true;
}
export function mergeFeeds(app: Feed | null, shared: Feed | null): Candidate[] {
  const merged = new Map<string, Candidate>();
  // App wins duplicate IDs before eligibility, even if its entry is disabled.
  for (const notice of shared?.announcements ?? [])
    merged.set(notice.id, { notice, source: 'shared' });
  for (const notice of app?.announcements ?? []) merged.set(notice.id, { notice, source: 'app' });
  return [...merged.values()].sort(
    (a, b) =>
      b.notice.priority - a.notice.priority ||
      (a.source === b.source ? 0 : a.source === 'app' ? -1 : 1) ||
      (b.notice.publishedAt ?? -Infinity) - (a.notice.publishedAt ?? -Infinity) ||
      (a.notice.id < b.notice.id ? -1 : a.notice.id > b.notice.id ? 1 : 0),
  );
}
