import { CardTransaction, Category, ConsumerWalletEvent } from '../../core/models/domain';
import { ConsolidatedSpendingEntry } from '../../core/services/financial-spending';
import { isPurchasePayment, transactionLabel } from '../../core/services/money';
import { ExportDocument } from '../../core/models/export';

export type SpendingSearchField = 'ALL' | 'MERCHANT' | 'NOTES';
export type SpendingPeriodMode = 'CALENDAR' | 'CYCLE';
export type SpendingPeriodPreset =
  | 'CURRENT' | 'PREVIOUS' | 'LAST_3' | 'LAST_6' | 'LAST_12'
  | 'CURRENT_YEAR' | 'PREVIOUS_YEAR' | 'MONTH' | 'MONTH_RANGE' | 'DATES' | 'ALL';

export interface SpendingPeriodSelection {
  readonly mode: SpendingPeriodMode;
  readonly preset: SpendingPeriodPreset;
  readonly fromMonth: string;
  readonly toMonth: string;
  readonly fromDate: string;
  readonly toDate: string;
}

export interface SpendingPeriod {
  readonly startDate: string;
  readonly endDate: string;
  readonly partial: boolean;
  readonly previousStartDate?: string;
  readonly previousEndDate?: string;
}

function localDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  return date;
}

function dateIso(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function parseDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = localDate(Number(match[1]), Number(match[2]), Number(match[3]));
  return dateIso(date) === value ? date : null;
}

function shiftMonths(value: string, months: number): string {
  const date = parseDate(value)!;
  const first = localDate(date.getFullYear(), date.getMonth() + 1 + months, 1);
  const last = localDate(first.getFullYear(), first.getMonth() + 2, 0).getDate();
  first.setDate(Math.min(date.getDate(), last));
  return dateIso(first);
}

function shiftDays(value: string, days: number): string {
  const date = parseDate(value)!;
  date.setDate(date.getDate() + days);
  return dateIso(date);
}

function monthStart(month: string, day: number): string | null {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const date = `${month}-${String(day).padStart(2, '0')}`;
  return parseDate(date) ? date : null;
}

export function resolveSpendingPeriod(
  selection: SpendingPeriodSelection,
  today: string,
  cycleStartDay: number,
  earliestDate?: string,
  latestDate?: string,
): SpendingPeriod | null {
  const now = parseDate(today);
  if (!now || !Number.isInteger(cycleStartDay) || cycleStartDay < 1 || cycleStartDay > 28)
    return null;
  const startDay = selection.mode === 'CYCLE' ? cycleStartDay : 1;
  let current = monthStart(today.slice(0, 7), startDay)!;
  if (current > today) current = shiftMonths(current, -1);
  let start: string;
  let end: string;
  let months = 0;
  switch (selection.preset) {
    case 'CURRENT': start = current; end = today; months = 1; break;
    case 'PREVIOUS': start = shiftMonths(current, -1); end = shiftDays(current, -1); months = 1; break;
    case 'LAST_3': case 'LAST_6': case 'LAST_12':
      months = selection.preset === 'LAST_3' ? 3 : selection.preset === 'LAST_6' ? 6 : 12;
      start = shiftMonths(current, 1 - months); end = today; break;
    case 'CURRENT_YEAR': start = `${today.slice(0, 4)}-01-01`; end = today; months = 12; break;
    case 'PREVIOUS_YEAR': {
      const year = now.getFullYear() - 1;
      start = `${year}-01-01`; end = `${year}-12-31`; months = 12; break;
    }
    case 'MONTH': case 'MONTH_RANGE': {
      const first = monthStart(selection.fromMonth, startDay);
      const last = monthStart(selection.preset === 'MONTH' ? selection.fromMonth : selection.toMonth, startDay);
      if (!first || !last || first > last) return null;
      start = first; end = shiftDays(shiftMonths(last, 1), -1);
      months = (Number(last.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(last.slice(5, 7)) - Number(first.slice(5, 7)) + 1;
      break;
    }
    case 'DATES':
      if (!parseDate(selection.fromDate) || !parseDate(selection.toDate) || selection.fromDate > selection.toDate) return null;
      start = selection.fromDate; end = selection.toDate; break;
    case 'ALL':
      start = earliestDate && parseDate(earliestDate) && earliestDate < today ? earliestDate : current;
      return { startDate: start, endDate: latestDate && parseDate(latestDate) && latestDate > today ? latestDate : today, partial: today < shiftDays(shiftMonths(current, 1), -1) };
  }
  const currentCycleEnd = shiftDays(shiftMonths(current, 1), -1);
  const partial = start <= today && (end > today || (end === today && today < currentCycleEnd));
  if (partial && selection.preset !== 'DATES' && selection.preset !== 'MONTH_RANGE') end = today;
  if (months) return {
    startDate: start, endDate: end, partial,
    previousStartDate: shiftMonths(start, -months),
    previousEndDate: partial ? shiftMonths(end, -months) : shiftDays(start, -1),
  };
  const startDate = parseDate(start)!;
  const endDate = parseDate(end)!;
  const ordinal = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const days = ordinal(endDate) - ordinal(startDate) + 1;
  return { startDate: start, endDate: end, partial, previousStartDate: shiftDays(start, -days), previousEndDate: shiftDays(start, -1) };
}

export interface SpendingAnalysisFilter {
  readonly startDate: string;
  readonly endDate: string;
  readonly categoryId: string;
  readonly sourceId: string;
  readonly search: string;
  readonly searchField: SpendingSearchField;
  readonly currency: string;
}

export function normalizeSpendingSearch(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-IN').trim().replace(/\s+/gu, ' ');
}

export function filterSpendingEntries(
  entries: readonly ConsolidatedSpendingEntry[],
  transactions: readonly CardTransaction[],
  walletEvents: readonly ConsumerWalletEvent[],
  filter: SpendingAnalysisFilter,
): readonly ConsolidatedSpendingEntry[] {
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const walletEventById = new Map(walletEvents.map((event) => [event.id, event]));
  const search = normalizeSpendingSearch(filter.search);
  return entries.filter((entry) => {
    if (entry.date < filter.startDate || entry.date > filter.endDate) return false;
    if (filter.categoryId && entry.categoryId !== filter.categoryId) return false;
    if (filter.sourceId && entry.sourceId !== filter.sourceId) return false;
    const transaction = entry.sourceTransactionId
      ? transactionById.get(entry.sourceTransactionId)
      : undefined;
    if ((transaction?.currencyCode ?? 'INR') !== filter.currency) return false;
    if (!search) return true;
    const walletEvent = entry.walletEventId ? walletEventById.get(entry.walletEventId) : undefined;
    const related = transaction?.relatedTransactionId ? transactionById.get(transaction.relatedTransactionId) : undefined;
    const merchant = transaction?.merchant || related?.merchant || walletEvent?.merchant || 'Unknown merchant';
    const notes = [transaction?.notes, transaction?.smsAdditionalComment, walletEvent?.notes];
    return (
      (filter.searchField !== 'NOTES' && normalizeSpendingSearch(merchant).includes(search)) ||
      (filter.searchField !== 'MERCHANT' &&
        notes.some((note) => normalizeSpendingSearch(note ?? '').includes(search)))
    );
  });
}

export interface SpendingDetail {
  readonly id: string;
  readonly date: string;
  readonly time?: string;
  readonly merchant: string;
  readonly notes: string;
  readonly categoryId: string;
  readonly category: string;
  readonly sourceId: string;
  readonly source: string;
  readonly type: string;
  readonly grossAmountMinor: number;
  readonly amountMinor: number;
  readonly purchase: boolean;
  readonly transactionId?: string;
}

export interface SpendingGroup {
  readonly id: string;
  readonly label: string;
  readonly grossMinor: number;
  readonly reductionsMinor: number;
  readonly netMinor: number;
  readonly purchaseCount: number;
  readonly purchaseTotalMinor: number;
  readonly largestMinor: number;
  readonly previousMinor: number | null;
  readonly highestMonth: string | null;
}

export interface SpendingMonth extends SpendingGroup {
  readonly startDate: string;
  readonly endDate: string;
  readonly partial: boolean;
  readonly previousMinor: number | null;
}

export interface SpendingAnalysisSnapshot {
  readonly filter: SpendingAnalysisFilter;
  readonly period: SpendingPeriod;
  readonly mode: SpendingPeriodMode;
  readonly entries: readonly SpendingDetail[];
  readonly categories: readonly SpendingGroup[];
  readonly merchants: readonly SpendingGroup[];
  readonly months: readonly SpendingMonth[];
  readonly grossMinor: number;
  readonly reductionsMinor: number;
  readonly netMinor: number;
  readonly purchaseCount: number;
  readonly purchaseTotalMinor: number;
  readonly previousMinor: number | null;
}

interface MutableGroup {
  id: string;
  label: string;
  grossMinor: number;
  reductionsMinor: number;
  netMinor: number;
  purchaseCount: number;
  purchaseTotalMinor: number;
  largestMinor: number;
  previousMinor: number | null;
  highestMonth: string | null;
}

function addToGroup(group: MutableGroup, item: SpendingDetail): void {
  group.netMinor += item.amountMinor;
  if (item.amountMinor > 0) group.grossMinor += item.amountMinor;
  else group.reductionsMinor += item.amountMinor;
  if (item.purchase) {
    group.purchaseCount++;
    group.purchaseTotalMinor += item.amountMinor;
    group.largestMinor = Math.max(group.largestMinor, item.amountMinor);
  }
}

function emptyGroup(id: string, label: string): MutableGroup {
  return { id, label, grossMinor: 0, reductionsMinor: 0, netMinor: 0, purchaseCount: 0, purchaseTotalMinor: 0, largestMinor: 0, previousMinor: null, highestMonth: null };
}

export function createSpendingSnapshot(
  entries: readonly ConsolidatedSpendingEntry[],
  transactions: readonly CardTransaction[],
  walletEvents: readonly ConsumerWalletEvent[],
  categories: readonly Category[],
  sourceNames: ReadonlyMap<string, string>,
  filter: SpendingAnalysisFilter,
  period: SpendingPeriod,
  mode: SpendingPeriodMode,
  cycleStartDay: number,
  today: string,
): SpendingAnalysisSnapshot {
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const walletById = new Map(walletEvents.map((event) => [event.id, event]));
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const allFiltered = filterSpendingEntries(entries, transactions, walletEvents, {
    ...filter, startDate: '0001-01-01', endDate: '9999-12-31',
  });
  const selected = allFiltered.filter((entry) => entry.date >= filter.startDate && entry.date <= filter.endDate);
  const details = selected.map((entry): SpendingDetail => {
    const transaction = entry.sourceTransactionId ? transactionById.get(entry.sourceTransactionId) : undefined;
    const event = entry.walletEventId ? walletById.get(entry.walletEventId) : undefined;
    const related = transaction?.relatedTransactionId ? transactionById.get(transaction.relatedTransactionId) : undefined;
    const merchant = transaction?.merchant || related?.merchant || event?.merchant || 'Unknown merchant';
    const category = categoryById.get(entry.categoryId);
    return {
      id: entry.id, date: entry.date, time: entry.kind === 'SOURCE_TRANSACTION' ? transaction?.transactionTime : event?.eventTime,
      merchant, notes: [transaction?.notes, transaction?.smsAdditionalComment, event?.notes].filter(Boolean).join(' · '),
      categoryId: entry.categoryId, category: category?.name ?? 'Other',
      sourceId: entry.sourceId, source: sourceNames.get(entry.sourceId) ?? 'Unknown source',
      type: entry.kind === 'SOURCE_TRANSACTION' && transaction ? transactionLabel(transaction) : entry.kind.replaceAll('_', ' '),
      grossAmountMinor: entry.kind === 'SOURCE_TRANSACTION' && transaction ? transaction.amountMinor : Math.abs(entry.amountMinor),
      amountMinor: entry.amountMinor,
      purchase: !!transaction && isPurchasePayment(transaction) && entry.amountMinor > 0,
      transactionId: transaction?.id,
    };
  });
  const categoryGroups = new Map<string, MutableGroup>();
  const merchantGroups = new Map<string, MutableGroup>();
  const historicalCategoryIds = new Set(entries.map((entry) => entry.categoryId));
  for (const category of categories) {
    if ((!filter.categoryId || category.id === filter.categoryId) && (!category.archived || historicalCategoryIds.has(category.id)))
      categoryGroups.set(category.id, emptyGroup(category.id, category.name));
  }
  for (const item of details) {
    const category = categoryGroups.get(item.categoryId) ?? emptyGroup(item.categoryId, item.category);
    addToGroup(category, item);
    categoryGroups.set(item.categoryId, category);
    const merchantId = normalizeSpendingSearch(item.merchant) || 'unknown merchant';
    const merchant = merchantGroups.get(merchantId) ?? emptyGroup(merchantId, item.merchant);
    addToGroup(merchant, item);
    merchantGroups.set(merchantId, merchant);
  }
  const startDay = mode === 'CYCLE' ? cycleStartDay : 1;
  let bucketStart = monthStart(period.startDate.slice(0, 7), startDay)!;
  if (bucketStart > period.startDate) bucketStart = shiftMonths(bucketStart, -1);
  const monthGroups: (MutableGroup & { startDate: string; endDate: string; partial: boolean; previousMinor: number | null })[] = [];
  while (bucketStart <= period.endDate) {
    const next = shiftMonths(bucketStart, 1);
    if (next.length !== 10 || next <= bucketStart) break;
    const fullEnd = shiftDays(next, -1);
    const startDate = bucketStart < period.startDate ? period.startDate : bucketStart;
    const endDate = fullEnd > period.endDate ? period.endDate : fullEnd;
    monthGroups.push({ ...emptyGroup(bucketStart, bucketStart.slice(0, 7)), startDate, endDate, partial: bucketStart <= today && today < fullEnd && endDate === today, previousMinor: null });
    bucketStart = next;
  }
  const monthById = new Map(monthGroups.map((month) => [month.id, month]));
  const categoryMonths = new Map<string, Map<string, number>>();
  const merchantMonths = new Map<string, Map<string, number>>();
  for (const item of details) {
    let key = monthStart(item.date.slice(0, 7), startDay)!;
    if (key > item.date) key = shiftMonths(key, -1);
    const group = monthById.get(key);
    if (group) addToGroup(group, item);
    for (const [groups, groupId] of [[categoryMonths, item.categoryId], [merchantMonths, normalizeSpendingSearch(item.merchant)]] as const) {
      const amounts = groups.get(groupId) ?? new Map<string, number>();
      amounts.set(key, (amounts.get(key) ?? 0) + item.amountMinor);
      groups.set(groupId, amounts);
    }
  }
  for (const [groups, totals] of [[categoryGroups, categoryMonths], [merchantGroups, merchantMonths]] as const) {
    for (const group of groups.values()) {
      const amounts = totals.get(group.id);
      if (!amounts?.size) continue;
      let highest: number | null = null;
      let highestId = '';
      for (const [monthId, amount] of amounts ?? []) {
        if (highest === null || amount > highest || (amount === highest && monthId < highestId)) {
          highest = amount; highestId = monthId;
        }
      }
      if ((amounts?.size ?? 0) < monthGroups.length && (highest === null || highest < 0))
        highestId = monthGroups.find((month) => !amounts?.has(month.id))?.id ?? highestId;
      group.highestMonth = monthById.get(highestId)?.label ?? null;
    }
  }
  const ordered = [...allFiltered].sort((left, right) => left.date.localeCompare(right.date));
  const prefix = [0];
  for (const entry of ordered) prefix.push(prefix[prefix.length - 1] + entry.amountMinor);
  const upperBound = (date: string, inclusive: boolean): number => {
    let low = 0;
    let high = ordered.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (ordered[middle].date < date || (inclusive && ordered[middle].date === date)) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const totalBetween = (start: string, end: string) => prefix[upperBound(end, true)] - prefix[upperBound(start, false)];
  const baseline = filterSpendingEntries(entries, transactions, walletEvents, { ...filter, categoryId: '', sourceId: '', search: '', startDate: '0001-01-01', endDate: '9999-12-31' });
  const earliest = baseline.reduce<string | undefined>((value, entry) => !value || entry.date < value ? entry.date : value, undefined);
  for (const month of monthGroups) {
    const priorFrom = shiftMonths(month.startDate, -1);
    const fullEnd = shiftDays(shiftMonths(month.id, 1), -1);
    const priorTo = month.endDate === fullEnd ? shiftDays(month.id, -1) : shiftMonths(month.endDate, -1);
    if (earliest && earliest <= priorTo)
      month.previousMinor = totalBetween(priorFrom, priorTo);
  }
  const previousMinor = period.previousStartDate && period.previousEndDate && earliest && earliest <= period.previousEndDate
    ? totalBetween(period.previousStartDate, period.previousEndDate)
    : null;
  if (previousMinor !== null && period.previousStartDate && period.previousEndDate) {
    const categoryPrevious = new Map<string, number>();
    const merchantPrevious = new Map<string, number>();
    for (const entry of ordered) {
      if (entry.date < period.previousStartDate || entry.date > period.previousEndDate) continue;
      categoryPrevious.set(entry.categoryId, (categoryPrevious.get(entry.categoryId) ?? 0) + entry.amountMinor);
      const transaction = entry.sourceTransactionId ? transactionById.get(entry.sourceTransactionId) : undefined;
      const related = transaction?.relatedTransactionId ? transactionById.get(transaction.relatedTransactionId) : undefined;
      const event = entry.walletEventId ? walletById.get(entry.walletEventId) : undefined;
      const key = normalizeSpendingSearch(transaction?.merchant || related?.merchant || event?.merchant || 'Unknown merchant');
      merchantPrevious.set(key, (merchantPrevious.get(key) ?? 0) + entry.amountMinor);
    }
    for (const group of categoryGroups.values()) group.previousMinor = categoryPrevious.get(group.id) ?? 0;
    for (const group of merchantGroups.values()) group.previousMinor = merchantPrevious.get(group.id) ?? 0;
  }
  return {
    filter: { ...filter }, period: { ...period }, mode, entries: details,
    categories: [...categoryGroups.values()].sort((left, right) => right.netMinor - left.netMinor || left.label.localeCompare(right.label)),
    merchants: [...merchantGroups.values()].sort((left, right) => right.netMinor - left.netMinor || left.label.localeCompare(right.label)),
    months: monthGroups,
    grossMinor: details.reduce((sum, item) => sum + Math.max(0, item.amountMinor), 0),
    reductionsMinor: details.reduce((sum, item) => sum + Math.min(0, item.amountMinor), 0),
    netMinor: details.reduce((sum, item) => sum + item.amountMinor, 0),
    purchaseCount: details.filter((item) => item.purchase).length,
    purchaseTotalMinor: details.reduce((sum, item) => sum + (item.purchase ? item.amountMinor : 0), 0),
    previousMinor,
  };
}

export function spendingChange(current: number, previous: number | null): string {
  if (previous === null || previous < 0) return 'N/A';
  if (previous === 0) return current > 0 ? 'New spending' : current === 0 ? 'No change' : 'N/A';
  const percent = Math.round(((current - previous) / previous) * 100);
  return percent === 0 ? 'No change' : percent > 0 ? `Spending increased ${percent}%` : `Spending decreased ${Math.abs(percent)}%`;
}

export function spendingAnalysisDocument(
  snapshot: SpendingAnalysisSnapshot,
  categories: readonly Category[],
  labels: { readonly category: string; readonly source: string; readonly generatedOn: string },
  money: (amountMinor: number) => string,
  date: (value: string) => string,
): ExportDocument {
  const groupRows = (groups: readonly SpendingGroup[]) => groups.map((group) => ({
    cells: [group.label, money(group.grossMinor), money(group.reductionsMinor), money(group.netMinor), String(group.purchaseCount), group.purchaseCount ? money(Math.round(group.purchaseTotalMinor / group.purchaseCount)) : 'N/A', group.purchaseCount ? money(group.largestMinor) : 'N/A', snapshot.netMinor > 0 ? `${Math.round(group.netMinor * 100 / snapshot.netMinor)}%` : 'N/A', group.highestMonth ?? 'N/A', group.previousMinor === null ? 'N/A' : money(group.previousMinor), spendingChange(group.netMinor, group.previousMinor)],
  }));
  const budgets = categories
    .filter((category) => !snapshot.filter.categoryId || category.id === snapshot.filter.categoryId)
    .map((category) => {
      const current = snapshot.categories.find((group) => group.id === category.id)?.netMinor ?? 0;
      const limit = snapshot.filter.currency === 'INR' && category.showLimit ? category.monthlyLimitMinor : undefined;
      return { cells: [category.name, limit === undefined ? 'No budget configured' : money(limit), money(current), limit === undefined || snapshot.months.length !== 1 ? 'N/A' : money(limit - current)] };
    });
  return {
    title: 'CardNest spending analysis',
    subtitle: `${date(snapshot.period.startDate)} - ${date(snapshot.period.endDate)}`,
    generatedOn: labels.generatedOn,
    summary: [
      { label: 'Period type', value: snapshot.mode === 'CYCLE' ? 'Budget cycle' : 'Calendar month' },
      { label: 'Category', value: labels.category },
      { label: 'Payment source', value: labels.source },
      { label: 'Currency', value: snapshot.filter.currency },
      ...(snapshot.filter.search ? [{ label: 'Search', value: snapshot.filter.search }] : []),
      { label: 'Gross expenses', value: money(snapshot.grossMinor) },
      { label: 'Spending reductions', value: money(snapshot.reductionsMinor) },
      { label: 'Net spending', value: money(snapshot.netMinor) },
      { label: 'Purchases', value: String(snapshot.purchaseCount) },
      { label: 'Average per period (includes partial periods)', value: snapshot.months.length ? money(Math.round(snapshot.netMinor / snapshot.months.length)) : 'N/A' },
      { label: 'Average purchase', value: snapshot.purchaseCount ? money(Math.round(snapshot.purchaseTotalMinor / snapshot.purchaseCount)) : 'N/A' },
      { label: 'Previous comparable period', value: snapshot.previousMinor === null ? 'N/A' : money(snapshot.previousMinor) },
      { label: 'Change', value: spendingChange(snapshot.netMinor, snapshot.previousMinor) },
    ],
    sections: [
      { title: 'Monthly spending', headers: ['Period', 'Start', 'End', 'Gross', 'Reductions', 'Net', 'Purchases', 'Previous', 'Change'], rows: snapshot.months.map((month) => ({ cells: [month.label + (month.partial ? ' (month to date)' : ''), date(month.startDate), date(month.endDate), money(month.grossMinor), money(month.reductionsMinor), money(month.netMinor), String(month.purchaseCount), month.previousMinor === null ? 'N/A' : money(month.previousMinor), spendingChange(month.netMinor, month.previousMinor)] })) },
      { title: 'Category spending', headers: ['Category', 'Gross', 'Reductions', 'Net', 'Purchases', 'Average purchase', 'Largest', 'Share', 'Highest month', 'Previous', 'Change'], rows: groupRows(snapshot.categories) },
      { title: 'Merchant spending', headers: ['Merchant', 'Gross', 'Reductions', 'Net', 'Purchases', 'Average purchase', 'Largest', 'Share', 'Highest month', 'Previous', 'Change'], rows: groupRows(snapshot.merchants) },
      { title: 'Budget comparison: current configured monthly limits, not historical snapshots', headers: ['Category', 'Monthly limit', 'Selected spending', 'Difference'], rows: budgets },
      { title: 'Matching financial contributions', headers: ['Date', 'Time', 'Merchant', 'Notes', 'Category', 'Source', 'Type', 'Gross amount', 'Signed contribution'], rows: snapshot.entries.map((entry) => ({ cells: [date(entry.date), entry.time ?? '', entry.merchant, entry.notes, entry.category, entry.source, entry.type, money(entry.grossAmountMinor), money(entry.amountMinor)] })) },
    ],
  };
}