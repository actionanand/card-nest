import { CardTransaction, ConsumerWalletEvent, ConsumerWalletExpenseReversal } from '../../core/models/domain';
import { projectConsolidatedSpending } from '../../core/services/financial-spending';
import { createSpendingSnapshot, filterSpendingEntries, resolveSpendingPeriod, spendingAnalysisDocument, spendingChange, SpendingAnalysisFilter, SpendingPeriodSelection } from './spending-analysis';
import { DEFAULT_CATEGORIES } from '../../core/data/category-definitions';

describe('Spending analysis filters', () => {
  const base: CardTransaction = {
    id: 'purchase', cardId: 'card', type: 'PURCHASE', amountMinor: 12500,
    currencyCode: 'INR', transactionDate: '2000-02-29', merchant: 'Synthetic Market',
    notes: 'Weekly supplies', categoryId: 'groceries', attachmentIds: [],
    createdAt: '2000-02-29T00:00:00Z', updatedAt: '2000-02-29T00:00:00Z',
  };
  const transactions: CardTransaction[] = [
    base,
    { ...base, id: 'payment', type: 'PAYMENT', amountMinor: 3000 },
    { ...base, id: 'foreign', currencyCode: 'USD', amountMinor: 5000 },
    { ...base, id: 'refund', type: 'REFUND', amountMinor: 2500, transactionDate: '2000-03-01' },
  ];
  const filter: SpendingAnalysisFilter = {
    startDate: '1900-01-01', endDate: '2026-12-31', categoryId: 'groceries',
    sourceId: 'card', search: '  SYNTHETIC   market ', searchField: 'ALL', currency: 'INR',
  };
  it('filters the canonical projection without treating payments or foreign currency as INR', () => {
    const entries = projectConsolidatedSpending(transactions, [], []);
    expect(filterSpendingEntries(entries, transactions, [], filter).map((entry) => entry.amountMinor)).toEqual([12500, -2500]);
  });
  it('matches notes literally and respects the selected search field and inclusive dates', () => {
    const entries = projectConsolidatedSpending(transactions, [], []);
    expect(filterSpendingEntries(entries, transactions, [], { ...filter, endDate: '2000-02-29', search: 'weekly supplies', searchField: 'NOTES' })).toHaveLength(1);
    expect(filterSpendingEntries(entries, transactions, [], { ...filter, search: 'weekly supplies', searchField: 'MERCHANT' })).toEqual([]);
    expect(filterSpendingEntries(entries, transactions, [], { ...filter, search: '.*' })).toEqual([]);
  });
  it('aggregates signed entries and includes empty months without counting refunds as purchases', () => {
    const entries = projectConsolidatedSpending(transactions, [], []);
    const period = { startDate: '2000-02-01', endDate: '2000-04-30', partial: false };
    const snapshot = createSpendingSnapshot(entries, transactions, [], DEFAULT_CATEGORIES, new Map([['card', 'Synthetic card']]), { ...filter, startDate: period.startDate, endDate: period.endDate }, period, 'CALENDAR', 1, '2026-12-02');
    expect(snapshot.netMinor).toBe(10000);
    expect(snapshot.grossMinor).toBe(12500);
    expect(snapshot.reductionsMinor).toBe(-2500);
    expect(snapshot.purchaseCount).toBe(1);
    expect(snapshot.months.map((month) => month.netMinor)).toEqual([12500, -2500, 0]);
    expect(snapshot.months[2].previousMinor).toBe(-2500);
    expect(snapshot.categories[0].netMinor).toBe(10000);
    expect(snapshot.merchants[0].netMinor).toBe(10000);
    const report = spendingAnalysisDocument(snapshot, DEFAULT_CATEGORIES, { category: 'Pantry Staples', source: 'Synthetic card', generatedOn: '2026-12-02' }, (value) => String(value), (value) => value);
    expect(report.summary).toContainEqual({ label: 'Net spending', value: '10000' });
    expect(report.summary).toContainEqual({ label: 'Search', value: filter.search });
    expect(report.sections[0].rows.map((row) => row.cells[5])).toEqual(['12500', '-2500', '0']);
    expect(report.sections.at(-1)?.rows.map((row) => row.cells.at(-1))).toEqual(['12500', '-2500']);
  });
  it('keeps retained wallet loads and reversals without counting wallet purchases twice', () => {
    const load: ConsumerWalletEvent = { id: 'load', walletId: 'wallet', eventType: 'FUNDED_LOAD', eventDate: '2000-02-01', amountMinor: 5000, balanceDeltaMinor: 5000, debitAmountMinor: 5000, fundingSourceId: 'card', fundingCategoryId: 'groceries', merchant: 'Synthetic Market', sourceTransactionId: 'removed', createdAt: '', updatedAt: '' };
    const walletPurchase: ConsumerWalletEvent = { ...load, id: 'wallet-purchase', eventType: 'PURCHASE', amountMinor: 2000, balanceDeltaMinor: -2000 };
    const returned: ConsumerWalletEvent = { ...load, id: 'return', eventType: 'UPI_LITE_RETURN', eventDate: '2000-03-01', amountMinor: 1000, balanceDeltaMinor: -1000 };
    const reversal: ConsumerWalletExpenseReversal = { returnEventId: 'return', creditEventId: 'load', fundedLoadEventId: 'load', reversedMinor: 1000, createdAt: '' };
    const events = [load, walletPurchase, returned];
    const entries = projectConsolidatedSpending([], events, [reversal]);
    const period = { startDate: '2000-02-01', endDate: '2000-03-31', partial: false };
    const snapshot = createSpendingSnapshot(entries, [], events, DEFAULT_CATEGORIES, new Map([['card', 'Synthetic card']]), { ...filter, startDate: period.startDate, endDate: period.endDate, search: '' }, period, 'CALENDAR', 1, '2026-12-02');
    expect(snapshot.netMinor).toBe(4000);
    expect(snapshot.entries.map((entry) => entry.type)).toEqual(['RETAINED WALLET LOAD', 'UPI LITE EXPENSE REVERSAL']);
    expect(snapshot.purchaseCount).toBe(0);
    expect(snapshot.months.map((month) => month.netMinor)).toEqual([5000, -1000]);
  });
});

describe('Spending analysis periods', () => {
  const selection: SpendingPeriodSelection = {
    mode: 'CALENDAR', preset: 'CURRENT', fromMonth: '2024-02', toMonth: '2025-01',
    fromDate: '2024-02-01', toDate: '2024-03-15',
  };
  it('resolves current and previous months with equivalent elapsed dates', () => {
    expect(resolveSpendingPeriod(selection, '2024-03-12', 1)).toMatchObject({
      startDate: '2024-03-01', endDate: '2024-03-12', previousStartDate: '2024-02-01', previousEndDate: '2024-02-12',
    });
    expect(resolveSpendingPeriod({ ...selection, preset: 'PREVIOUS' }, '2024-03-12', 1)).toMatchObject({
      startDate: '2024-02-01', endDate: '2024-02-29',
    });
  });
  it('uses the cycle start month across year boundaries', () => {
    expect(resolveSpendingPeriod({ ...selection, mode: 'CYCLE', preset: 'MONTH_RANGE' }, '2026-12-02', 15)).toMatchObject({
      startDate: '2024-02-15', endDate: '2025-02-14',
    });
    expect(resolveSpendingPeriod({ ...selection, mode: 'CYCLE' }, '2026-01-03', 15)).toMatchObject({
      startDate: '2025-12-15', endDate: '2026-01-03', previousStartDate: '2025-11-15', previousEndDate: '2025-12-03',
    });
  });
  it('includes the full recorded history and rejects invalid ranges', () => {
    expect(resolveSpendingPeriod({ ...selection, preset: 'ALL' }, '2026-12-02', 1, '1990-01-15')?.startDate).toBe('1990-01-15');
    expect(resolveSpendingPeriod({ ...selection, preset: 'ALL' }, '2026-12-02', 1, '1990-01-15', '2027-01-10')?.endDate).toBe('2027-01-10');
    expect(resolveSpendingPeriod({ ...selection, preset: 'DATES', fromDate: '2024-02-30' }, '2026-12-02', 1)).toBeNull();
    expect(resolveSpendingPeriod({ ...selection, preset: 'MONTH_RANGE', fromMonth: '2025-01', toMonth: '2024-01' }, '2026-12-02', 1)).toBeNull();
  });
  it.each([
    ['LAST_3', '2024-01-01', '2024-03-12'], ['LAST_6', '2023-10-01', '2024-03-12'],
    ['LAST_12', '2023-04-01', '2024-03-12'], ['CURRENT_YEAR', '2024-01-01', '2024-03-12'],
    ['PREVIOUS_YEAR', '2023-01-01', '2023-12-31'],
  ] as const)('resolves %s inclusively', (preset, startDate, endDate) => {
    expect(resolveSpendingPeriod({ ...selection, preset }, '2024-03-12', 1)).toMatchObject({ startDate, endDate });
  });
  it('preserves both custom date boundaries and compares an equal-length preceding range', () => {
    expect(resolveSpendingPeriod({ ...selection, preset: 'DATES', fromDate: '2024-03-01', toDate: '2024-03-15' }, '2024-03-12', 1)).toMatchObject({ startDate: '2024-03-01', endDate: '2024-03-15', previousStartDate: '2024-02-15', previousEndDate: '2024-02-29' });
  });
  it.each([[100, null, 'N/A'], [100, 0, 'New spending'], [0, 0, 'No change'], [50, 100, 'Spending decreased 50%'], [200, 100, 'Spending increased 100%'], [10, -10, 'N/A']] as const)('describes change without invalid division', (current, previous, label) => {
    expect(spendingChange(current, previous)).toBe(label);
  });
});