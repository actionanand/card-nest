export const SMS_REVIEW_FILTERS_KEY = 'sms_review_filters';
export type SmsReviewSortOrder = 'RECEIVED_DESC' | 'TRANSACTION_DESC';
export const SMS_REVIEW_SORT_ORDERS: readonly SmsReviewSortOrder[] = [
  'RECEIVED_DESC',
  'TRANSACTION_DESC',
];
export const SMS_KINDS = [
  'PURCHASE',
  'BANK_DEBIT',
  'BANK_CREDIT',
  'BANK_TRANSFER',
  'CARD_PAYMENT_RECEIVED',
  'PAYMENT_INITIATED',
  'CASHBACK',
  'REFUND',
  'PLUXEE_TOPUP',
  'PLUXEE_PURCHASE',
  'FASTAG_TOLL',
  'FASTAG_TOPUP',
  'LOAN_DEBIT',
  'STATEMENT',
  'PAYMENT_REMINDER',
  'LOAN_REMINDER',
  'SCHEDULED_CHARGE',
] as const;
const EXCLUDED_BY_DEFAULT: ReadonlySet<string> = new Set([
  'CARD_PAYMENT_RECEIVED',
  'PAYMENT_REMINDER',
  'STATEMENT',
]);
export const INITIAL_MULTIPLE_KINDS = SMS_KINDS.filter((kind) => !EXCLUDED_BY_DEFAULT.has(kind));

export interface SmsReviewFilters {
  state: string;
  kind: string;
  search: string;
  source: string;
  from: string;
  to: string;
  read: string;
  mode: 'SINGLE' | 'MULTIPLE';
  kinds: string[];
  multipleInitialized: boolean;
  hideAlreadyAdded: boolean;
  sortOrder: SmsReviewSortOrder;
}

export function defaultReviewFilters(): SmsReviewFilters {
  return {
    state: 'PENDING',
    kind: 'ALL',
    search: '',
    source: '',
    from: '',
    to: '',
    read: 'UNREAD',
    mode: 'MULTIPLE',
    kinds: [...INITIAL_MULTIPLE_KINDS],
    multipleInitialized: true,
    hideAlreadyAdded: true,
    sortOrder: 'RECEIVED_DESC',
  };
}

/** Saved preferences and restored backups are untrusted input, never SQL fragments. */
export function reviewFilters(value: unknown): SmsReviewFilters {
  const defaults = defaultReviewFilters();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  const item = value as Record<string, unknown>;
  const choice = (key: 'state' | 'kind' | 'read', allowed: readonly string[]): string =>
    typeof item[key] === 'string' && allowed.includes(item[key]) ? item[key] : defaults[key];
  const text = (key: 'search' | 'source') =>
    typeof item[key] === 'string' && item[key].length <= 1000 ? item[key] : '';
  const date = (key: 'from' | 'to') => {
    const day = item[key];
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return '';
    const parsed = new Date(`${day}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day
      ? day
      : '';
  };
  const savedMode = item['mode'];
  const kindIsValid =
    typeof item['kind'] === 'string' && ['ALL', ...SMS_KINDS].includes(item['kind']);
  const mode =
    savedMode === 'SINGLE' || savedMode === 'MULTIPLE'
      ? savedMode
      : kindIsValid
        ? 'SINGLE'
        : defaults.mode;
  return {
    state: choice('state', [
      'ALL',
      'PENDING',
      'DEFERRED',
      'ERROR',
      'IMPORTED',
      'MATCHED_EXISTING',
      'REJECTED',
      'IGNORED',
    ]),
    kind: choice('kind', ['ALL', ...SMS_KINDS]),
    search: text('search'),
    source: text('source'),
    from: date('from'),
    to: date('to'),
    read: choice('read', ['UNREAD', 'READ', 'ALL']),
    mode,
    kinds: Array.isArray(item['kinds'])
      ? [
          ...new Set(
            item['kinds']
              .slice(0, 100)
              .filter(
                (kind): kind is string =>
                  typeof kind === 'string' && (SMS_KINDS as readonly string[]).includes(kind),
              ),
          ),
        ]
      : mode === 'MULTIPLE'
        ? defaults.kinds
        : [],
    multipleInitialized: mode === 'MULTIPLE' || item['multipleInitialized'] === true,
    hideAlreadyAdded: item['hideAlreadyAdded'] !== false,
    sortOrder: SMS_REVIEW_SORT_ORDERS.includes(item['sortOrder'] as SmsReviewSortOrder)
      ? (item['sortOrder'] as SmsReviewSortOrder)
      : defaults.sortOrder,
  };
}

export function migrateReviewFilters(value: unknown): SmsReviewFilters {
  const filters = reviewFilters(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return filters;
  const saved = value as Record<string, unknown>;
  if (
    saved['typeDefaultsVersion'] === undefined &&
    filters.kind === 'ALL' &&
    filters.mode === 'SINGLE' &&
    filters.kinds.length === 0 &&
    !filters.multipleInitialized
  ) {
    const defaults = defaultReviewFilters();
    return { ...filters, mode: defaults.mode, kinds: defaults.kinds, multipleInitialized: true };
  }
  return filters;
}

export function serializeReviewFilters(filters: SmsReviewFilters): string {
  return JSON.stringify({ ...filters, typeDefaultsVersion: 1 });
}
