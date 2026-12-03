import { CardTransaction, Category, ConsumerWalletEvent } from '../../core/models/domain';
import { ConsolidatedSpendingEntry } from '../../core/services/financial-spending';
import { isPurchasePayment, parseMoneyToMinor, transactionLabel } from '../../core/services/money';
import { ExportChart, ExportDocument } from '../../core/models/export';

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
  readonly currency: string;
}

export function normalizeSpendingSearch(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase('en-IN').trim().replace(/\s+/gu, ' ');
}

export function spendingAmountQueryMinor(value: string): number | null {
  const amount = value.trim().replace(/^(?:₹|INR)\s*/i, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return null;
  return parseMoneyToMinor(amount.replace(/,/g, ''));
}

export function filterSpendingEntries(
  entries: readonly ConsolidatedSpendingEntry[],
  transactions: readonly CardTransaction[],
  walletEvents: readonly ConsumerWalletEvent[],
  filter: SpendingAnalysisFilter,
  categories: readonly Category[] = [],
  sourceNames: ReadonlyMap<string, string> = new Map(),
): readonly ConsolidatedSpendingEntry[] {
  const transactionById = new Map(transactions.map((transaction) => [transaction.id, transaction]));
  const walletEventById = new Map(walletEvents.map((event) => [event.id, event]));
  const search = normalizeSpendingSearch(filter.search);
  const exactAmount = spendingAmountQueryMinor(filter.search);
  const categoryById = new Map(categories.map((category) => [category.id, category.name]));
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
    const text = [
      transaction?.merchant, related?.merchant, transaction?.notes,
      transaction?.smsAdditionalComment, walletEvent?.merchant, walletEvent?.notes,
      categoryById.get(entry.categoryId), sourceNames.get(entry.sourceId),
    ].filter(Boolean).map((value) => normalizeSpendingSearch(value ?? ''));
    const grossAmount = transaction?.amountMinor ?? Math.abs(entry.amountMinor);
    return text.some((value) => value.includes(search)) ||
      (exactAmount !== null && (grossAmount === exactAmount || Math.abs(entry.amountMinor) === exactAmount));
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
}

export interface SpendingMonth extends SpendingGroup {
  readonly startDate: string;
  readonly endDate: string;
  readonly partial: boolean;
  readonly previousMinor: number | null;
  readonly cumulativeMinor: number;
}

export interface SpendingAnalysisSnapshot {
  readonly filter: SpendingAnalysisFilter;
  readonly period: SpendingPeriod;
  readonly mode: SpendingPeriodMode;
  readonly entries: readonly SpendingDetail[];
  readonly categories: readonly SpendingGroup[];
  readonly negativeCategories: readonly SpendingGroup[];
  readonly positiveCategoryTotalMinor: number;
  readonly months: readonly SpendingMonth[];
  readonly grossMinor: number;
  readonly reductionsMinor: number;
  readonly netMinor: number;
  readonly purchaseCount: number;
  readonly purchaseTotalMinor: number;
  readonly previousMinor: number | null;
  readonly highestMonth: SpendingMonth | null;
  readonly lowestMonth: SpendingMonth | null;
  readonly latestMonthChange: string;
}

interface MutableGroup {
  id: string;
  label: string;
  grossMinor: number;
  reductionsMinor: number;
  netMinor: number;
  purchaseCount: number;
}

function addToGroup(group: MutableGroup, item: SpendingDetail): void {
  group.netMinor += item.amountMinor;
  if (item.purchase) group.purchaseCount++;
  if (item.amountMinor > 0) group.grossMinor += item.amountMinor;
  else group.reductionsMinor += item.amountMinor;
}

function emptyGroup(id: string, label: string): MutableGroup {
  return { id, label, grossMinor: 0, reductionsMinor: 0, netMinor: 0, purchaseCount: 0 };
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
  const allCategoryEntries = filterSpendingEntries(
    entries,
    transactions,
    walletEvents,
    { ...filter, categoryId: '', startDate: '0001-01-01', endDate: '9999-12-31' },
    categories,
    sourceNames,
  );
  const selectedEntries = filter.categoryId
    ? allCategoryEntries.filter((entry) => entry.categoryId === filter.categoryId)
    : allCategoryEntries;
  const detailsFor = (matching: readonly ConsolidatedSpendingEntry[]): SpendingDetail[] => matching.map((entry): SpendingDetail => {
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
  const details = detailsFor(selectedEntries.filter((entry) => entry.date >= filter.startDate && entry.date <= filter.endDate));
  const categoryDetails = detailsFor(allCategoryEntries.filter((entry) => entry.date >= filter.startDate && entry.date <= filter.endDate));
  const categoryGroups = new Map<string, MutableGroup>();
  const historicalCategoryIds = new Set(entries.map((entry) => entry.categoryId));
  for (const category of categories) {
    if (!category.archived || historicalCategoryIds.has(category.id))
      categoryGroups.set(category.id, emptyGroup(category.id, category.name));
  }
  for (const item of categoryDetails) {
    const category = categoryGroups.get(item.categoryId) ?? emptyGroup(item.categoryId, item.category);
    addToGroup(category, item);
    categoryGroups.set(item.categoryId, category);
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
  for (const item of details) {
    let key = monthStart(item.date.slice(0, 7), startDay)!;
    if (key > item.date) key = shiftMonths(key, -1);
    const group = monthById.get(key);
    if (group) addToGroup(group, item);
  }
  const ordered = [...selectedEntries].sort((left, right) => left.date.localeCompare(right.date));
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
  const earliest = allCategoryEntries.reduce<string | undefined>((value, entry) => !value || entry.date < value ? entry.date : value, undefined);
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
  let cumulativeMinor = 0;
  const months = monthGroups.map((month) => {
    cumulativeMinor += month.netMinor;
    return { ...month, cumulativeMinor };
  });
  const frozenCategories = [...categoryGroups.values()].sort((left, right) => right.netMinor - left.netMinor || left.label.localeCompare(right.label));
  const positiveCategoryTotalMinor = frozenCategories.reduce((total, category) => total + Math.max(0, category.netMinor), 0);
  const comparableMonths = months.filter((month) => month.previousMinor !== null);
  return {
    filter: { ...filter }, period: { ...period }, mode, entries: details,
    categories: frozenCategories,
    negativeCategories: frozenCategories.filter((category) => category.netMinor < 0),
    positiveCategoryTotalMinor,
    months,
    grossMinor: details.reduce((sum, item) => sum + Math.max(0, item.amountMinor), 0),
    reductionsMinor: details.reduce((sum, item) => sum + Math.min(0, item.amountMinor), 0),
    netMinor: details.reduce((sum, item) => sum + item.amountMinor, 0),
    purchaseCount: details.filter((item) => item.purchase).length,
    purchaseTotalMinor: details.reduce((sum, item) => sum + (item.purchase ? item.amountMinor : 0), 0),
    previousMinor,
    highestMonth: months.reduce<SpendingMonth | null>((highest, month) => !highest || month.netMinor > highest.netMinor ? month : highest, null),
    lowestMonth: months.reduce<SpendingMonth | null>((lowest, month) => !lowest || month.netMinor < lowest.netMinor ? month : lowest, null),
    latestMonthChange: comparableMonths.length ? spendingChange(comparableMonths.at(-1)!.netMinor, comparableMonths.at(-1)!.previousMinor) : 'N/A',
  };
}

export function mostlyUsedSpending(months: readonly Pick<SpendingMonth, 'netMinor' | 'partial'>[]): { amountMinor: number; count: number } | null {
  const amounts = months.filter((month) => !month.partial && month.netMinor > 0).map((month) => month.netMinor).sort((left, right) => left - right);
  let start = 0;
  let sum = 0;
  let best: { amountMinor: number; count: number; spread: number } | null = null;
  for (let end = 0; end < amounts.length; end++) {
    sum += amounts[end];
    while (amounts[start] < amounts[end] * 0.9) sum -= amounts[start++];
    const count = end - start + 1;
    const spread = (amounts[end] - amounts[start]) / amounts[end];
    if (count >= 2 && (!best || count > best.count || (count === best.count && spread < best.spread)))
      best = { amountMinor: Math.round(sum / count), count, spread };
  }
  return best ? { amountMinor: best.amountMinor, count: best.count } : null;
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
  labels: { readonly category: string; readonly source: string; readonly generatedOn: string; readonly preset?: string; readonly cycleStartDay?: number },
  money: (amountMinor: number) => string,
  date: (value: string) => string,
): ExportDocument {
  const groupRows = (groups: readonly SpendingGroup[]) => groups.map((group) => ({
    cells: [group.label, money(group.grossMinor), money(group.reductionsMinor), money(group.netMinor), String(group.purchaseCount), snapshot.positiveCategoryTotalMinor > 0 ? `${Math.round(Math.max(0, group.netMinor) * 100 / snapshot.positiveCategoryTotalMinor)}%` : 'N/A'],
  }));
  const budgets = categories
    .filter((category) => !snapshot.filter.categoryId || category.id === snapshot.filter.categoryId)
    .map((category) => {
      const current = snapshot.categories.find((group) => group.id === category.id)?.netMinor ?? 0;
      const limit = snapshot.filter.currency === 'INR' && category.showLimit ? category.monthlyLimitMinor : undefined;
      return { cells: [category.name, limit === undefined ? 'No budget configured' : money(limit), money(current), limit === undefined || snapshot.months.length !== 1 ? 'N/A' : money(limit - current)] };
    });
  const selectedCategory = categories.find((category) => category.id === snapshot.filter.categoryId);
  const selectedLimit = snapshot.filter.currency === 'INR' && selectedCategory?.showLimit ? selectedCategory.monthlyLimitMinor : undefined;
  const typical = snapshot.filter.categoryId ? mostlyUsedSpending(snapshot.months) : null;
  const charts: ExportChart[] = [];
  const categoryAverage = snapshot.months.length ? Math.round(snapshot.netMinor / snapshot.months.length) / 100 : 0;
  for (let offset = 0; offset < snapshot.months.length; offset += 12) {
    const months = snapshot.months.slice(offset, offset + 12);
    const suffix = snapshot.months.length > 12 ? ` (${offset + 1}-${offset + months.length} of ${snapshot.months.length})` : '';
    const chartLabels = months.map((month) => `${month.label}${month.partial ? ' to date' : ''}`);
    charts.push({ title: `Cumulative spending${suffix}`, kind: 'line', labels: chartLabels, currency: snapshot.filter.currency, datasets: [{ label: 'Cumulative net spending', values: months.map((month) => month.cumulativeMinor / 100), colour: '#176b5b' }] });
    charts.push({ title: `Monthly net expense${suffix}`, kind: 'column', labels: chartLabels, currency: snapshot.filter.currency, datasets: [{ label: 'Net expense', values: months.map((month) => month.netMinor / 100), colour: '#d45c3d' }] });
    if (snapshot.filter.categoryId) charts.push({ title: `Category spending trend: ${labels.category}${suffix}`, kind: 'line', labels: chartLabels, currency: snapshot.filter.currency, datasets: [
      { label: 'Net expense', values: months.map((month) => month.netMinor / 100), colour: '#176b5b' },
      { label: 'Average', values: months.map(() => categoryAverage), colour: '#a65323', dashed: true },
      ...(typical ? [{ label: 'Mostly used', values: months.map(() => typical.amountMinor / 100), colour: '#2f6dba', dashed: true }] : []),
    ] });
  }
  const positiveCategories = snapshot.categories.filter((category) => category.netMinor > 0);
  const palette = ['#176b5b', '#d45c3d', '#2f6dba', '#9c6a14', '#7b5195', '#328a74', '#ba4964', '#577f2d', '#a65323', '#4561a8'];
  if (positiveCategories.length) charts.push({ title: 'Spending by category: positive net expenses', kind: 'pie', labels: positiveCategories.map((category) => category.label), currency: snapshot.filter.currency, segmentColours: positiveCategories.map((category, index) => snapshot.filter.categoryId ? category.id === snapshot.filter.categoryId ? '#176b5b' : '#cbd3cf' : palette[index % palette.length]), datasets: [{ label: 'Positive net expenses', values: positiveCategories.map((category) => category.netMinor / 100), colour: '#176b5b' }] });
  const budgetSection = snapshot.filter.categoryId
    ? {
        title: 'Category budget by period: current configured monthly limit, not historical snapshots',
        headers: ['Period', 'Start', 'End', 'Monthly limit', 'Spending', 'Remaining', 'Cumulative spending'],
        rows: [
          ...snapshot.months.map((month) => ({ cells: [month.label, date(month.startDate), date(month.endDate), selectedLimit === undefined ? 'No budget configured' : money(selectedLimit), money(month.netMinor), selectedLimit === undefined ? 'N/A' : money(selectedLimit - month.netMinor), money(month.cumulativeMinor)] })),
          { cells: ['Selected period total', '', '', '', money(snapshot.netMinor), '', money(snapshot.netMinor)] },
        ],
      }
    : { title: 'Budget comparison: current configured monthly limits, not historical snapshots', headers: ['Category', 'Monthly limit', 'Selected spending', 'Difference'], rows: budgets };
  return {
    title: 'CardNest spending analysis',
    subtitle: `${date(snapshot.period.startDate)} - ${date(snapshot.period.endDate)}`,
    generatedOn: labels.generatedOn,
    summary: [
      { label: 'Period type', value: snapshot.mode === 'CYCLE' ? 'Budget cycle' : 'Calendar month' },
      { label: 'Calculation period', value: `${date(snapshot.period.startDate)} - ${date(snapshot.period.endDate)}` },
      ...(labels.preset ? [{ label: 'Selected period', value: labels.preset }] : []),
      ...(snapshot.mode === 'CYCLE' && labels.cycleStartDay ? [{ label: 'Cycle start day', value: String(labels.cycleStartDay) }] : []),
      { label: 'Period status', value: snapshot.period.partial ? 'Includes current partial period' : 'Selected period' },
      { label: 'Category', value: labels.category },
      { label: 'Payment source', value: labels.source },
      { label: 'Currency', value: snapshot.filter.currency },
      ...(snapshot.filter.search ? [{ label: 'Search', value: snapshot.filter.search }] : []),
      { label: 'Gross expenses', value: money(snapshot.grossMinor) },
      { label: 'Spending reductions', value: money(snapshot.reductionsMinor) },
      { label: 'Net spending', value: money(snapshot.netMinor) },
      { label: 'Average monthly spending', value: snapshot.months.length ? money(Math.round(snapshot.netMinor / snapshot.months.length)) : 'N/A' },
      ...(snapshot.filter.categoryId ? [{ label: 'Mostly used', value: typical ? `${money(typical.amountMinor)} (${typical.count} similar periods)` : 'Not enough similar completed periods' }] : []),
      { label: 'Highest month', value: snapshot.highestMonth ? `${snapshot.highestMonth.label}: ${money(snapshot.highestMonth.netMinor)}` : 'N/A' },
      { label: 'Latest comparable month', value: snapshot.latestMonthChange },
    ],
    sections: [
      { title: 'Monthly spending', headers: ['Period', 'Start', 'End', 'Gross', 'Reductions', 'Net', 'Purchases', 'Previous', 'Change', 'Cumulative'], rows: snapshot.months.map((month) => ({ cells: [month.label + (month.partial ? ' (month to date)' : ''), date(month.startDate), date(month.endDate), money(month.grossMinor), money(month.reductionsMinor), money(month.netMinor), String(month.purchaseCount), month.previousMinor === null ? 'N/A' : money(month.previousMinor), spendingChange(month.netMinor, month.previousMinor), money(month.cumulativeMinor)] })) },
      { title: 'Category spending', headers: ['Category', 'Gross', 'Reductions', 'Net', 'Purchases', 'Positive expense share'], rows: groupRows(snapshot.categories) },
      budgetSection,
      { title: 'Matching financial contributions', headers: ['Date', 'Merchant / notes', 'Category', 'Source', 'Type', 'Gross amount', 'Contribution'], rows: snapshot.entries.map((entry) => ({ cells: [entry.time ? `${date(entry.date)} · ${entry.time}` : date(entry.date), [entry.merchant, entry.notes].filter(Boolean).join('\n'), entry.category, entry.source, entry.type, money(entry.grossAmountMinor), money(entry.amountMinor)] })) },
    ],
    charts,
  };
}