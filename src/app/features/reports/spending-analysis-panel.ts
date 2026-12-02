import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { CardNestStore } from '../../core/services/card-nest-store';
import { DateFormatService } from '../../core/services/date-format.service';
import { DeviceCalendarClock } from '../../core/services/device-date';
import { ExportService } from '../../core/services/export.service';
import { preferredMoneyLocale } from '../../core/services/currency-display';
import { AppDatePicker } from '../../shared/app-date-picker';
import { AppIcon } from '../../shared/app-icon';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { ProfileModal } from '../../shared/profile-modal';
import { ReportChart } from '../../shared/report-chart';
import {
  createSpendingSnapshot, filterSpendingEntries, resolveSpendingPeriod, spendingAnalysisDocument, spendingChange,
  SpendingAnalysisFilter, SpendingPeriodMode, SpendingPeriodPreset, SpendingPeriodSelection,
  SpendingSearchField,
} from './spending-analysis';

interface AnalysisOptions extends SpendingPeriodSelection {
  readonly categoryId: string;
  readonly sourceId: string;
  readonly search: string;
  readonly searchField: SpendingSearchField;
  readonly currency: string;
  readonly chart: 'column' | 'line';
  readonly merchantSort: 'HIGH' | 'LOW' | 'COUNT' | 'NAME';
}

@Component({
  selector: 'app-spending-analysis-panel',
  imports: [ReactiveFormsModule, RouterLink, AppIcon, AppDatePicker, AppSelectPicker, ProfileModal, ReportChart],
  templateUrl: './spending-analysis-panel.html',
  styleUrl: './spending-analysis-panel.scss',
})
export class SpendingAnalysisPanel {
  readonly initialCategoryId = input('');
  readonly budgetOnly = input(false);
  readonly store = inject(CardNestStore);
  private readonly clock = inject(DeviceCalendarClock);
  private readonly dates = inject(DateFormatService);
  private readonly database = inject(SqliteDatabase);
  private readonly exporter = inject(ExportService);
  readonly filtersOpen = signal(false);
  readonly filterError = signal('');
  readonly exporting = signal(false);
  readonly transactionPage = signal(0);
  readonly monthPage = signal(0);
  readonly merchantPage = signal(0);
  readonly pageSize = 25;
  readonly monthPageSize = 12;
  readonly modes: readonly AppSelectOption[] = [{ value: 'CALENDAR', label: 'Calendar month' }, { value: 'CYCLE', label: 'Budget cycle' }];
  readonly presets: readonly AppSelectOption[] = [
    { value: 'CURRENT', label: 'Current period' }, { value: 'PREVIOUS', label: 'Previous period' },
    { value: 'LAST_3', label: 'Last 3 months' }, { value: 'LAST_6', label: 'Last 6 months' },
    { value: 'LAST_12', label: 'Last 1 year' }, { value: 'CURRENT_YEAR', label: 'Current calendar year' },
    { value: 'PREVIOUS_YEAR', label: 'Previous calendar year' }, { value: 'MONTH', label: 'Specific month' },
    { value: 'MONTH_RANGE', label: 'Custom month range' }, { value: 'DATES', label: 'Custom date range' },
    { value: 'ALL', label: 'All time' },
  ];
  readonly searchFields: readonly AppSelectOption[] = [{ value: 'ALL', label: 'All text fields' }, { value: 'MERCHANT', label: 'Merchant or title' }, { value: 'NOTES', label: 'Notes or description' }];
  readonly chartTypes: readonly AppSelectOption[] = [{ value: 'column', label: 'Bar chart' }, { value: 'line', label: 'Line chart' }];
  readonly merchantSorts: readonly AppSelectOption[] = [{ value: 'HIGH', label: 'Highest spending' }, { value: 'LOW', label: 'Lowest spending' }, { value: 'COUNT', label: 'Most purchases' }, { value: 'NAME', label: 'Merchant name' }];
  private defaults(): AnalysisOptions {
    const today = this.clock.calendar().dateIso;
    return { mode: 'CALENDAR', preset: 'CURRENT', fromMonth: today.slice(0, 7), toMonth: today.slice(0, 7), fromDate: today, toDate: today, categoryId: '', sourceId: '', search: '', searchField: 'ALL', currency: 'INR', chart: 'column', merchantSort: 'HIGH' };
  }
  readonly applied = signal<AnalysisOptions>(this.defaults());
  readonly form = new FormGroup({
    mode: new FormControl<SpendingPeriodMode>('CALENDAR', { nonNullable: true }),
    preset: new FormControl<SpendingPeriodPreset>('CURRENT', { nonNullable: true }),
    fromMonth: new FormControl('', { nonNullable: true }), toMonth: new FormControl('', { nonNullable: true }),
    fromDate: new FormControl('', { nonNullable: true }), toDate: new FormControl('', { nonNullable: true }),
    categoryId: new FormControl('', { nonNullable: true }), sourceId: new FormControl('', { nonNullable: true }),
    search: new FormControl('', { nonNullable: true }), searchField: new FormControl<SpendingSearchField>('ALL', { nonNullable: true }),
    currency: new FormControl('INR', { nonNullable: true }),
    chart: new FormControl<'column' | 'line'>('column', { nonNullable: true }),
    merchantSort: new FormControl<'HIGH' | 'LOW' | 'COUNT' | 'NAME'>('HIGH', { nonNullable: true }),
  });
  readonly categoryOptions = computed<readonly AppSelectOption[]>(() => {
    const historical = new Set(this.store.consolidatedSpending().map((entry) => entry.categoryId));
    return [{ value: '', label: 'All categories' }, ...this.store.categories().filter((category) => !category.archived || historical.has(category.id)).map((category) => ({ value: category.id, label: `${category.name}${category.archived ? ' (archived)' : ''}` }))];
  });
  readonly sourceOptions = computed<readonly AppSelectOption[]>(() => [
    { value: '', label: 'All payment sources' },
    ...[...this.store.cards(), ...this.store.paymentSources()].map((source) => ({ value: source.id, label: `${this.store.sourceDetail(source.id)}${source.archived ? ' (archived)' : ''}` })),
    ...[...new Set(this.store.consolidatedSpending().map((entry) => entry.sourceId))].filter((id) => !this.store.cards().some((card) => card.id === id) && !this.store.paymentSources().some((source) => source.id === id)).map((id) => ({ value: id, label: 'Removed payment source' })),
  ]);
  readonly currencyOptions = computed<readonly AppSelectOption[]>(() => [...new Set(['INR', ...this.store.transactions().map((item) => item.currencyCode)])].filter((code) => /^[A-Z]{3}$/.test(code)).sort().map((value) => ({ value, label: value })));
  readonly period = computed(() => {
    const dates = this.store.consolidatedSpending().map((entry) => entry.date).sort();
    return resolveSpendingPeriod(this.applied(), this.clock.calendar().dateIso, this.store.budgetCycleStartDay(), dates[0], dates.at(-1));
  });
  readonly snapshot = computed(() => {
    const period = this.period();
    if (!period) return null;
    const applied = this.applied();
    const filter: SpendingAnalysisFilter = { startDate: period.startDate, endDate: period.endDate, categoryId: applied.categoryId, sourceId: applied.sourceId, search: applied.search, searchField: applied.searchField, currency: applied.currency };
    const sourceNames = new Map(this.sourceOptions().map((option) => [option.value, option.label]));
    return createSpendingSnapshot(this.store.consolidatedSpending(), this.store.transactions(), this.store.walletFinancialEvents(), this.store.categories(), sourceNames, filter, period, applied.mode, this.store.budgetCycleStartDay(), this.clock.calendar().dateIso);
  });
  readonly categoryTotal = computed(() => {
    const snapshot = this.snapshot();
    if (!snapshot) return 0;
    if (!snapshot.filter.categoryId) return snapshot.netMinor;
    return filterSpendingEntries(this.store.consolidatedSpending(), this.store.transactions(), this.store.walletFinancialEvents(), { ...snapshot.filter, categoryId: '' }).reduce((total, entry) => total + entry.amountMinor, 0);
  });
  readonly categoryRows = computed(() => {
    const snapshot = this.snapshot();
    if (!snapshot) return [];
    const groups = new Map(snapshot.categories.map((group) => [group.id, group]));
    const history = new Set(this.store.consolidatedSpending().map((entry) => entry.categoryId));
    return this.store.categories().filter((category) => (!snapshot.filter.categoryId || snapshot.filter.categoryId === category.id) && (!category.archived || history.has(category.id))).map((category) => ({
      category,
      group: groups.get(category.id) ?? { id: category.id, label: category.name, grossMinor: 0, reductionsMinor: 0, netMinor: 0, purchaseCount: 0, purchaseTotalMinor: 0, largestMinor: 0, previousMinor: null, highestMonth: null },
      limit: snapshot.filter.currency === 'INR' && category.showLimit ? category.monthlyLimitMinor : undefined,
    })).sort((left, right) => right.group.netMinor - left.group.netMinor || left.category.name.localeCompare(right.category.name));
  });
  readonly categoryIncreases = computed(() => this.categoryRows().filter((row) => row.group.previousMinor !== null && row.group.netMinor > row.group.previousMinor).sort((left, right) => (right.group.netMinor - right.group.previousMinor!) - (left.group.netMinor - left.group.previousMinor!)).slice(0, 3));
  readonly categoryDecreases = computed(() => this.categoryRows().filter((row) => row.group.previousMinor !== null && row.group.netMinor < row.group.previousMinor).sort((left, right) => (left.group.netMinor - left.group.previousMinor!) - (right.group.netMinor - right.group.previousMinor!)).slice(0, 3));
  readonly highestMonth = computed(() => this.snapshot()?.months.reduce<import('./spending-analysis').SpendingMonth | null>((highest, month) => !highest || month.netMinor > highest.netMinor ? month : highest, null) ?? null);
  readonly lowestMonth = computed(() => this.snapshot()?.months.reduce<import('./spending-analysis').SpendingMonth | null>((lowest, month) => !lowest || month.netMinor < lowest.netMinor ? month : lowest, null) ?? null);
  readonly largestPurchase = computed(() => this.snapshot()?.entries.reduce((largest, entry) => entry.purchase ? Math.max(largest, entry.amountMinor) : largest, 0) ?? 0);
  readonly currentMonth = computed(() => this.snapshot()?.months.find((month) => month.startDate <= this.clock.calendar().dateIso && month.endDate >= this.clock.calendar().dateIso) ?? null);
  readonly visibleMonths = computed(() => this.snapshot()?.months.slice(this.monthPage() * this.monthPageSize, (this.monthPage() + 1) * this.monthPageSize) ?? []);
  readonly visibleTransactions = computed(() => [...(this.snapshot()?.entries ?? [])].sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id)).slice(this.transactionPage() * this.pageSize, (this.transactionPage() + 1) * this.pageSize));
  readonly sortedMerchants = computed(() => {
    const sort = this.applied().merchantSort;
    return [...(this.snapshot()?.merchants ?? [])].sort((left, right) => sort === 'NAME' ? left.label.localeCompare(right.label) : sort === 'COUNT' ? right.purchaseCount - left.purchaseCount || left.label.localeCompare(right.label) : sort === 'LOW' ? left.netMinor - right.netMinor || left.label.localeCompare(right.label) : right.netMinor - left.netMinor || left.label.localeCompare(right.label));
  });
  readonly visibleMerchants = computed(() => this.sortedMerchants().slice(this.merchantPage() * this.pageSize, (this.merchantPage() + 1) * this.pageSize));
  readonly chartLabels = computed(() => this.visibleMonths().map((month) => `${month.label}${month.partial ? ' MTD' : ''}`));
  readonly chartValues = computed(() => this.visibleMonths().map((month) => month.netMinor / 100));

  constructor() {
    effect(() => {
      const categoryId = this.initialCategoryId();
      if (categoryId) this.applied.update((current) => ({ ...current, categoryId }));
    });
    effect(() => {
      const current = this.applied();
      const categories = this.store.categories();
      const sources = this.sourceOptions();
      const missingCategory = !!current.categoryId && categories.length > 0 && !categories.some((category) => category.id === current.categoryId);
      const missingSource = !!current.sourceId && !sources.some((source) => source.value === current.sourceId);
      if (missingCategory || missingSource)
        this.applied.update((value) => ({ ...value, categoryId: missingCategory ? '' : value.categoryId, sourceId: missingSource ? '' : value.sourceId }));
    });
    void this.loadPreferences();
  }
  private async loadPreferences(): Promise<void> {
    if (!this.database.ready()) return;
    try {
      const [row] = await this.database.query<{ encrypted_value: string }>('SELECT encrypted_value FROM app_preferences WHERE key=?', ['spending_analysis_preferences']);
      if (!row) return;
      const value: unknown = JSON.parse(row.encrypted_value);
      if (!value || typeof value !== 'object') return;
      const stored = value as Record<string, unknown>;
      const defaults = this.defaults();
      const mode = this.modes.some((item) => item.value === stored['mode']) ? stored['mode'] as SpendingPeriodMode : defaults.mode;
      const preset = this.presets.some((item) => item.value === stored['preset']) ? stored['preset'] as SpendingPeriodPreset : defaults.preset;
      const next: AnalysisOptions = { ...defaults, mode, preset,
        fromMonth: typeof stored['fromMonth'] === 'string' ? stored['fromMonth'] : defaults.fromMonth,
        toMonth: typeof stored['toMonth'] === 'string' ? stored['toMonth'] : defaults.toMonth,
        fromDate: typeof stored['fromDate'] === 'string' ? stored['fromDate'] : defaults.fromDate,
        toDate: typeof stored['toDate'] === 'string' ? stored['toDate'] : defaults.toDate,
        categoryId: this.categoryOptions().some((item) => item.value === stored['categoryId']) ? String(stored['categoryId']) : '',
        sourceId: this.sourceOptions().some((item) => item.value === stored['sourceId']) ? String(stored['sourceId']) : '',
        currency: this.currencyOptions().some((item) => item.value === stored['currency']) ? String(stored['currency']) : 'INR',
        chart: stored['chart'] === 'line' ? 'line' : 'column',
        searchField: this.searchFields.some((item) => item.value === stored['searchField']) ? stored['searchField'] as SpendingSearchField : defaults.searchField,
        merchantSort: this.merchantSorts.some((item) => item.value === stored['merchantSort']) ? stored['merchantSort'] as AnalysisOptions['merchantSort'] : defaults.merchantSort,
      };
      this.applied.set(resolveSpendingPeriod(next, this.clock.calendar().dateIso, this.store.budgetCycleStartDay()) ? { ...next, categoryId: this.initialCategoryId() || next.categoryId } : defaults);
    } catch { this.filterError.set('Saved report preferences could not be loaded.'); }
  }
  private async savePreferences(): Promise<void> {
    if (!this.database.ready()) return;
    const { mode, preset, categoryId, sourceId, currency, chart, fromMonth, toMonth, fromDate, toDate, searchField, merchantSort } = this.applied();
    await this.database.run('INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value', ['spending_analysis_preferences', JSON.stringify({ mode, preset, categoryId, sourceId, currency, chart, fromMonth, toMonth, fromDate, toDate, searchField, merchantSort })]);
  }
  openFilters(): void { this.form.reset(this.applied()); this.filterError.set(''); this.filtersOpen.set(true); }
  resetDraft(): void { this.form.reset(this.defaults()); this.filterError.set(''); }
  applyFilters(): void {
    const next = this.form.getRawValue();
    if (!resolveSpendingPeriod(next, this.clock.calendar().dateIso, this.store.budgetCycleStartDay())) {
      this.filterError.set('Choose a valid date or month range with the start before the end.'); return;
    }
    this.applied.set(next); this.transactionPage.set(0); this.monthPage.set(0); this.merchantPage.set(0); this.filtersOpen.set(false);
    void this.savePreferences().catch(() => this.filterError.set('Report preferences could not be saved.'));
  }
  selectCategory(categoryId: string): void { this.applied.update((current) => ({ ...current, categoryId: current.categoryId === categoryId ? '' : categoryId })); this.transactionPage.set(0); this.monthPage.set(0); this.merchantPage.set(0); void this.savePreferences().catch(() => this.filterError.set('Report preferences could not be saved.')); }
  selectMerchant(merchant: string): void { this.applied.update((current) => ({ ...current, search: merchant, searchField: 'MERCHANT' })); this.transactionPage.set(0); this.monthPage.set(0); this.merchantPage.set(0); void this.savePreferences().catch(() => this.filterError.set('Report preferences could not be saved.')); }
  money(amountMinor: number): string { return new Intl.NumberFormat(preferredMoneyLocale(), { style: 'currency', currency: this.applied().currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amountMinor / 100); }
  date(value: string): string { return this.dates.format(value); }
  change(current: number, previous: number | null): string { return spendingChange(current, previous); }
  percent(value: number, total: number): string { return total > 0 ? `${Math.round(value * 100 / total)}%` : 'N/A'; }
  average(value: number, count: number): string { return count ? this.money(Math.round(value / count)) : 'N/A'; }
  categoryIncomeRatio(spendingMinor: number): string {
    const snapshot = this.snapshot();
    if (!snapshot) return 'N/A';
    const income = this.store.incomeHistory()
      .filter((record) => record.cycleStartDate >= snapshot.period.startDate && record.cycleStartDate <= snapshot.period.endDate)
      .reduce((total, record) => total + record.amountMinor, 0);
    return income > 0 ? `${Math.round((spendingMinor / income) * 100)}%` : 'N/A';
  }
  categoryLabel(): string { return this.categoryOptions().find((item) => item.value === this.applied().categoryId)?.label ?? 'All categories'; }
  sourceLabel(): string { return this.sourceOptions().find((item) => item.value === this.applied().sourceId)?.label ?? 'All payment sources'; }
  async exportPdf(): Promise<void> {
    const snapshot = this.snapshot();
    if (!snapshot || this.exporting()) return;
    this.exporting.set(true);
    try {
      const document = spendingAnalysisDocument(snapshot, this.store.categories(), { category: this.categoryLabel(), source: this.sourceLabel(), generatedOn: this.date(this.clock.calendar().dateIso) }, (value) => this.money(value), (value) => this.date(value));
      await this.exporter.exportSpendingAnalysis(document, snapshot.period.startDate, snapshot.period.endDate);
    } finally { this.exporting.set(false); }
  }
}