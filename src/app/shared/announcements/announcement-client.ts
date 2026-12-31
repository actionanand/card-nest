import type { AnnouncementEnvironment } from '../../../environments/announcements.config';
import {
  AnnouncementHistory,
  Audience,
  Candidate,
  Feed,
  MAX_FEED_BYTES,
  eligibleAudience,
  eligibleRepeat,
  mergeFeeds,
  parseFeed,
  parseStrictJson,
  record,
  validId,
} from './announcement-model';

type Source = Candidate['source'];
interface CachedFeed {
  readonly text: string;
  readonly feed: Feed;
  readonly validatedAt: number;
}
type History = Map<string, AnnouncementHistory>;
const SOURCES = ['app', 'shared'] as const;
const DAY = 86400000;
const HISTORY_LIMIT = 1024 * 1024;
const safeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Independent feeds, bounded network I/O, and installation-local display state. */
export class AnnouncementClient {
  private readonly urls = new Map<Source, string>();
  private readonly cache = new Map<Source, CachedFeed>();
  private readonly controllers = new Set<AbortController>();
  private readonly lastAttempt = new Map<Source, number>();
  private refreshing: Promise<void> | null = null;
  private stopped = false;
  private presented = false;
  private readonly key: string;
  private readonly historyKey: string;
  private readonly maxCacheAge: number;
  private readonly sources: readonly Source[];

  constructor(
    private readonly config: AnnouncementEnvironment,
    readonly audience: Audience,
    private readonly storage: () => Storage | null,
    private readonly request: typeof fetch = (...args) => fetch(...args),
    private readonly clock: () => number = Date.now,
    private readonly locks?: LockManager,
  ) {
    this.sources = config.includeShared ? SOURCES : ['app'];
    this.maxCacheAge = Math.min(7, Math.max(0, config.maxCacheAgeDays)) * DAY;
    this.key = `ar-announcements:v2:${config.apiBaseUrl}:${config.appId}`;
    this.historyKey = `ar-announcements:v2:${config.appId}:history`;
    if (
      !config.enabled ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(config.appId) ||
      config.appId === 'shared'
    )
      return;
    try {
      const base = new URL(config.apiBaseUrl);
      if (
        base.protocol !== 'https:' ||
        base.username ||
        base.password ||
        base.port ||
        base.search ||
        base.hash ||
        !base.pathname.endsWith('/')
      )
        return;
      for (const source of this.sources) {
        this.urls.set(
          source,
          new URL(`${source === 'app' ? config.appId : 'shared'}/announcements.json`, base).href,
        );
      }
    } catch {
      /* Misconfigured URL: fail closed. */
    }
  }

  get enabled(): boolean {
    return !this.stopped && this.urls.size > 0;
  }
  stop(): void {
    this.stopped = true;
    for (const controller of this.controllers) controller.abort();
  }
  private get(key: string): string | null {
    try {
      return this.storage()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  private set(key: string, value: string): boolean {
    try {
      const storage = this.storage();
      if (!storage) return false;
      storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
  private readCache(source: Source): CachedFeed | undefined {
    const raw = this.get(`${this.key}:feed:${source}`);
    if (!raw || raw.length > MAX_FEED_BYTES * 8) return undefined;
    try {
      const data = parseStrictJson(raw);
      if (!record(data) || typeof data['text'] !== 'string' || !safeNumber(data['validatedAt']))
        return undefined;
      const feed = parseFeed(data['text']);
      return feed ? { text: data['text'], validatedAt: data['validatedAt'], feed } : undefined;
    } catch {
      return undefined;
    }
  }
  private usable(cache: CachedFeed | undefined, now: number): cache is CachedFeed {
    return !!cache && now >= cache.validatedAt && now - cache.validatedAt <= this.maxCacheAge;
  }
  private readHistory(): History | null {
    // Unlike a missing history key, an inaccessible store is not a new installation.
    try {
      const storage = this.storage();
      if (!storage) return null;
      const raw = storage.getItem(this.historyKey);
      if (raw === null) return new Map();
      if (raw.length > HISTORY_LIMIT) return null;
      const parsed = parseStrictJson(raw);
      if (!Array.isArray(parsed)) return null;
      const result: History = new Map();
      for (const entry of parsed) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          !validId(entry[0]) ||
          result.has(entry[0])
        )
          return null;
        const h: unknown = entry[1];
        if (
          !record(h) ||
          !safeNumber(h['revision']) ||
          h['revision'] < 1 ||
          h['revision'] > 2147483647 ||
          !safeNumber(h['count']) ||
          !safeNumber(h['lastShown']) ||
          typeof h['dismissed'] !== 'boolean'
        )
          return null;
        result.set(entry[0], {
          revision: h['revision'],
          count: h['count'],
          lastShown: h['lastShown'],
          dismissed: h['dismissed'],
        });
      }
      return result;
    } catch {
      return null;
    }
  }
  private writeHistory(history: History): boolean {
    const value = JSON.stringify([...history]);
    return value.length <= HISTORY_LIMIT && this.set(this.historyKey, value);
  }
  private observeRevisions(history: History, now: number, persist = true): boolean {
    let changed = false;
    for (const cached of this.cache.values()) {
      if (!this.usable(cached, now)) continue;
      for (const notice of cached.feed.announcements) {
        const previous = history.get(notice.id);
        if (!previous || previous.revision < notice.revision) {
          history.set(notice.id, {
            revision: notice.revision,
            count: 0,
            lastShown: 0,
            dismissed: false,
          });
          changed = true;
        }
      }
    }
    return !changed || !persist || this.writeHistory(history);
  }

  /** Serialize local history transactions across same-origin tabs when Web Locks is available. */
  async exclusive<T>(work: () => T): Promise<T | undefined> {
    try {
      return this.locks ? await this.locks.request(this.historyKey, work) : work();
    } catch {
      return undefined;
    }
  }

  refresh(): Promise<void> {
    if (!this.enabled) return Promise.resolve();
    if (this.refreshing) return this.refreshing;
    const now = this.clock();
    const due = this.sources.filter((source) => {
      const previous = this.lastAttempt.get(source);
      return (
        previous === undefined ||
        now - previous >= Math.max(60_000, this.config.minimumRefreshIntervalMs)
      );
    });
    if (!due.length) return Promise.resolve();
    for (const source of due) this.lastAttempt.set(source, now);
    this.refreshing = Promise.all(due.map((source) => this.refreshFeed(source)))
      .then(async () => {
        await this.exclusive(() => {
          if (this.stopped) return;
          const history = this.readHistory();
          if (history) this.observeRevisions(history, this.clock());
        });
      })
      .finally(() => {
        this.refreshing = null;
      });
    return this.refreshing;
  }
  private async refreshFeed(source: Source): Promise<void> {
    const url = this.urls.get(source);
    if (!url) return;
    const cached = this.cache.get(source) ?? this.readCache(source);
    if (cached) this.cache.set(source, cached);
    const controller = new AbortController();
    this.controllers.add(controller);
    const deadline = setTimeout(
      () => controller.abort(),
      Math.max(1, Math.min(10_000, this.config.requestTimeoutMs)),
    );
    try {
      const response = await abortable(
        this.request(url, {
          method: 'GET',
          credentials: 'omit',
          redirect: 'error',
          cache: 'no-cache',
          referrerPolicy: 'no-referrer',
          signal: controller.signal,
        }),
        controller.signal,
      );
      if (controller.signal.aborted || this.stopped) return;
      let next: CachedFeed;
      if (response.status === 304 && cached) {
        next = { ...cached, validatedAt: this.clock() };
      } else {
        if (!response.ok || !response.body || (response.url && response.url !== url)) return;
        const length = response.headers.get('content-length');
        if (length && Number(length) > MAX_FEED_BYTES) {
          controller.abort();
          return;
        }
        const text = await abortable(readBounded(response.body, controller), controller.signal);
        if (text === null || controller.signal.aborted || this.stopped) return;
        const feed = parseFeed(text);
        if (!feed) return;
        next = { text, feed, validatedAt: this.clock() };
      }
      this.cache.set(source, next);
      this.set(
        `${this.key}:feed:${source}`,
        JSON.stringify({ text: next.text, validatedAt: next.validatedAt }),
      );
    } catch {
      /* Offline, deadline, malformed text or redirect: keep the separate last valid feed. */
    } finally {
      clearTimeout(deadline);
      this.controllers.delete(controller);
    }
  }
  private merged(now: number): Candidate[] {
    const feed = (source: Source) => {
      const cached = this.cache.get(source);
      return this.usable(cached, now) ? cached.feed : null;
    };
    return mergeFeeds(feed('app'), feed('shared'));
  }
  candidate(): Candidate | null {
    if (!this.enabled || this.presented || this.refreshing) return null;
    const now = this.clock(),
      history = this.readHistory();
    if (!history || !this.observeRevisions(history, now, false)) return null;
    return (
      this.merged(now).find(
        ({ notice }) =>
          eligibleAudience(notice, this.audience, now) &&
          eligibleRepeat(notice, history.get(notice.id), now),
      ) ?? null
    );
  }
  /** Called synchronously only after the dialog actually opens, before yielding to the next paint. */
  recordPresentation(candidate: Candidate): boolean {
    const selected = this.candidate();
    if (!selected || selected.notice !== candidate.notice || selected.source !== candidate.source)
      return false;
    const history = this.readHistory();
    if (!history) return false;
    const now = this.clock(),
      notice = selected.notice;
    this.observeRevisions(history, now, false);
    const previous = history.get(notice.id);
    if (!eligibleRepeat(notice, previous, now) || !eligibleAudience(notice, this.audience, now))
      return false;
    const same = previous?.revision === notice.revision ? previous : undefined;
    history.set(notice.id, {
      revision: notice.revision,
      count: Math.min(Number.MAX_SAFE_INTEGER, (same?.count ?? 0) + 1),
      lastShown: Math.max(same?.lastShown ?? 0, now),
      dismissed: false,
    });
    if (!this.writeHistory(history)) return false;
    this.presented = true;
    return true;
  }
  acknowledge(candidate: Candidate): void {
    if (!this.presented || !candidate.notice.permanentAcknowledgement) return;
    const history = this.readHistory(),
      previous = history?.get(candidate.notice.id);
    if (history && previous?.revision === candidate.notice.revision) {
      history.set(candidate.notice.id, { ...previous, dismissed: true });
      this.writeHistory(history);
    }
  }
  /** Expiry/removal/revision changes close a visible notice, without selecting another this launch. */
  stillCurrent(candidate: Candidate): boolean {
    const now = this.clock();
    const current = this.merged(now).find(({ notice }) => notice.id === candidate.notice.id);
    return (
      !!current &&
      current.source === candidate.source &&
      current.notice.revision === candidate.notice.revision &&
      eligibleAudience(current.notice, this.audience, now)
    );
  }
  /** Wake up for published/expiry/cooldown/cache boundaries even without another fetch. */
  nextCheckDelay(): number {
    const now = this.clock();
    const boundaries = [now + 60_000];
    const history = this.readHistory();
    for (const cache of this.cache.values()) {
      if (!this.usable(cache, now)) continue;
      boundaries.push(cache.validatedAt + this.maxCacheAge + 1);
      for (const notice of cache.feed.announcements) {
        if (notice.publishedAt !== undefined) boundaries.push(notice.publishedAt);
        if (notice.expiresAt !== undefined) boundaries.push(notice.expiresAt);
        const last = history?.get(notice.id);
        if (notice.cooldownSeconds && last?.revision === notice.revision && last.count)
          boundaries.push(last.lastShown + notice.cooldownSeconds * 1000);
      }
    }
    return Math.max(
      1,
      Math.ceil(Math.min(...boundaries.filter((boundary) => boundary > now)) - now),
    );
  }
}

async function readBounded(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
): Promise<string | null> {
  const reader = body.getReader(),
    chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (controller.signal.aborted) return null;
      if (result.done) break;
      total += result.value.byteLength;
      if (total > MAX_FEED_BYTES) {
        controller.abort();
        return null;
      }
      chunks.push(result.value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } finally {
    reader.releaseLock();
  }
}

/** A timeout remains bounded even if a transport fails to reject on abort. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new Error('Announcement request aborted'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
