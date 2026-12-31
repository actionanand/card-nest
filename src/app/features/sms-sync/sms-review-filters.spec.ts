import {
  defaultReviewFilters,
  migrateReviewFilters,
  reviewFilters,
  serializeReviewFilters,
  SMS_KINDS,
} from './sms-review-filters';

it('omits exactly the three requested categories by default', () => {
  const defaults = defaultReviewFilters();
  expect(defaults.mode).toBe('MULTIPLE');
  expect(SMS_KINDS.filter((kind) => !defaults.kinds.includes(kind))).toEqual([
    'CARD_PAYMENT_RECEIVED',
    'STATEMENT',
    'PAYMENT_REMINDER',
  ]);
  expect(defaults.kinds).toContain('PAYMENT_INITIATED');
});

it('migrates an unversioned All once and preserves custom and subsequently selected types', () => {
  const old = {
    kind: 'ALL',
    mode: 'SINGLE',
    kinds: [],
    multipleInitialized: false,
    state: 'ALL',
    read: 'READ',
    sortOrder: 'TRANSACTION_DESC',
    hideAlreadyAdded: false,
  };
  expect(migrateReviewFilters(old)).toMatchObject({
    mode: 'MULTIPLE',
    state: 'ALL',
    read: 'READ',
    sortOrder: 'TRANSACTION_DESC',
    hideAlreadyAdded: false,
  });
  expect(migrateReviewFilters(JSON.parse(serializeReviewFilters(reviewFilters(old)))).mode).toBe(
    'SINGLE',
  );
  expect(migrateReviewFilters({ ...old, kind: 'STATEMENT' })).toMatchObject({
    kind: 'STATEMENT',
    mode: 'SINGLE',
  });
  expect(reviewFilters({ ...old, mode: 'MULTIPLE', kinds: ['PAYMENT_REMINDER'] }).kinds).toEqual([
    'PAYMENT_REMINDER',
  ]);
});
