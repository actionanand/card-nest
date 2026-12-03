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
  createSpendingSnapshot, mostlyUsedSpending, resolveSpendingPeriod, spendingAnalysisDocument, spendingChange,
  SpendingAnalysisFilter, SpendingPeriodMode, SpendingPeriodPreset, SpendingPeriodSelection,
} from './spending-analysis';

interface AnalysisOptions extends Omit<SpendingPeriodSelection, 'mode'> {
  readonly mode: SpendingPeriodMode | 'GLOBAL';
  readonly categoryId: string;
  readonly sourceId: string;
  readonly search: string;
  readonly currency: string;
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
  readonly pageSize = 25;
  readonly monthPageSize = 12;
  readonly modes: readonly AppSelectOption[] = [{ value: 'GLOBAL', label: 'Global budget cycle' }, { value: 'CALENDAR', label: 'Calendar month' }];
  readonly presets: readonly AppSelectOption[] = [
    { value: 'CURRENT', label: 'Current period' }, { value: 'PREVIOUS', label: 'Previous period' },
    { value: 'LAST_3', label: 'Last 3 months' }, { value: 'LAST_6', label: 'Last 6 months' },
    { value: 'LAST_12', label: 'Last 1 year' }, { value: 'CURRENT_YEAR', label: 'Current calendar year' },
    { value: 'PREVIOUS_YEAR', label: 'Previous calendar year' }, { value: 'MONTH', label: 'Specific month' },
    { value: 'MONTH_RANGE', label: 'Custom month range' }, { value: 'DATES', label: 'Custom date range' },
    { value: 'ALL', label: 'All time' },
  ];
  private defaults(): AnalysisOptions {
    const today = this.clock.calendar().dateIso;
    return { mode: 'GLOBAL', preset: 'CURRENT', fromMonth: today.slice(0, 7), toMonth: today.slice(0, 7), fromDate: today, toDate: today, categoryId: '', sourceId: '', search: '', currency: 'INR' };
  }
  readonly applied = signal<AnalysisOptions>(this.defaults());
  readonly form = new FormGroup({
    mode: new FormControl<SpendingPeriodMode | 'GLOBAL'>('GLOBAL', { nonNullable: true }),
    preset: new FormControl<SpendingPeriodPreset>('CURRENT', { nonNullable: true }),
    fromMonth: new FormControl('', { nonNullable: true }), toMonth: new FormControl('', { nonNullable: true }),
    fromDate: new FormControl('', { nonNullable: true }), toDate: new FormControl('', { nonNullable: true }),
    categoryId: new FormControl('', { nonNullable: true }), sourceId: new FormControl('', { nonNullable: true }),
    search: new FormControl('', { nonNullable: true }),
    currency: new FormControl('INR', { nonNullable: true }),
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
    return resolveSpendingPeriod(this.periodSelection(this.applied()), this.clock.calendar().dateIso, this.store.budgetCycleStartDay(), dates[0], dates.at(-1));
  });
  private periodSelection(options: AnalysisOptions): SpendingPeriodSelection {
    return { ...options, mode: options.mode === 'GLOBAL' ? 'CYCLE' : options.mode };
  }
  readonly snapshot = computed(() => {
    const period = this.period();
    if (!period) return null;
    const applied = this.applied();
    const filter: SpendingAnalysisFilter = { startDate: period.startDate, endDate: period.endDate, categoryId: applied.categoryId, sourceId: applied.sourceId, search: applied.search, currency: applied.currency };
    const sourceNames = new Map(this.sourceOptions().map((option) => [option.value, option.label]));
    return createSpendingSnapshot(this.store.consolidatedSpending(), this.store.transactions(), this.store.walletFinancialEvents(), this.store.categories(), sourceNames, filter, period, this.periodSelection(applied).mode, this.store.budgetCycleStartDay(), this.clock.calendar().dateIso);
  });
  readonly categoryTotal = computed(() => {
    return this.snapshot()?.positiveCategoryTotalMinor ?? 0;
  });
  readonly categoryRows = computed(() => {
    const snapshot = this.snapshot();
    if (!snapshot) return [];
    const groups = new Map(snapshot.categories.map((group) => [group.id, group]));
    const history = new Set(this.store.consolidatedSpending().map((entry) => entry.categoryId));
    return this.store.categories().filter((category) => !category.archived || history.has(category.id)).map((category) => ({
      category,
      group: groups.get(category.id) ?? { id: category.id, label: category.name, grossMinor: 0, reductionsMinor: 0, netMinor: 0, purchaseCount: 0 },
      limit: snapshot.filter.currency === 'INR' && category.showLimit ? category.monthlyLimitMinor : undefined,
    })).sort((left, right) => right.group.netMinor - left.group.netMinor || left.category.name.localeCompare(right.category.name));
  });
  readonly budgetRows = computed(() => {
    const categoryId = this.snapshot()?.filter.categoryId;
    return this.categoryRows().filter((row) => !categoryId || row.category.id === categoryId);
  });
  readonly positiveCategories = computed(() => this.snapshot()?.categories.filter((category) => category.netMinor > 0) ?? []);
  readonly negativeCategories = computed(() => this.snapshot()?.negativeCategories ?? []);
  readonly pieColours = computed(() => {
    const selected = this.applied().categoryId;
    const palette = ['#176b5b', '#d45c3d', '#2f6dba', '#9c6a14', '#7b5195', '#328a74', '#ba4964', '#577f2d', '#a65323', '#4561a8'];
    return this.positiveCategories().map((category, index) => selected
      ? category.id === selected ? '#176b5b' : '#cbd3cf'
      : palette[index % palette.length]);
  });
  readonly positiveCategoryRows = computed(() => {
    const colourById = new Map(this.positiveCategories().map((category, index) => [category.id, this.pieColours()[index]]));
    return this.categoryRows().filter((row) => row.group.netMinor > 0).map((row) => ({
      ...row,
      colour: colourById.get(row.category.id) ?? '#cbd3cf',
    }));
  });
  readonly pieIds = computed(() => this.positiveCategories().map((category) => category.id));
  readonly pieLabels = computed(() => this.positiveCategories().map((category) => category.label));
  readonly pieValues = computed(() => this.positiveCategories().map((category) => category.netMinor / 100));
  readonly visibleMonths = computed(() => this.snapshot()?.months.slice(this.monthPage() * this.monthPageSize, (this.monthPage() + 1) * this.monthPageSize) ?? []);
  readonly visibleTransactions = computed(() => [...(this.snapshot()?.entries ?? [])].sort((left, right) => right.date.localeCompare(left.date) || left.id.localeCompare(right.id)).slice(this.transactionPage() * this.pageSize, (this.transactionPage() + 1) * this.pageSize));
  readonly monthPageCount = computed(() => Math.max(1, Math.ceil((this.snapshot()?.months.length ?? 0) / this.monthPageSize)));
  readonly transactionPageCount = computed(() => Math.max(1, Math.ceil((this.snapshot()?.entries.length ?? 0) / this.pageSize)));
  readonly monthRange = computed(() => {
    const total = this.snapshot()?.months.length ?? 0;
    return { start: total ? this.monthPage() * this.monthPageSize + 1 : 0, end: Math.min((this.monthPage() + 1) * this.monthPageSize, total), total };
  });
  readonly transactionRange = computed(() => {
    const total = this.snapshot()?.entries.length ?? 0;
    return { start: total ? this.transactionPage() * this.pageSize + 1 : 0, end: Math.min((this.transactionPage() + 1) * this.pageSize, total), total };
  });
  readonly chartLabels = computed(() => this.visibleMonths().map((month) => `${month.label}${month.partial ? ' MTD' : ''}`));
  readonly monthlyChartValues = computed(() => this.visibleMonths().map((month) => month.netMinor / 100));
  readonly averageChartValues = computed(() => {
    const snapshot = this.snapshot();
    const average = snapshot?.months.length ? Math.round(snapshot.netMinor / snapshot.months.length) / 100 : 0;
    return this.visibleMonths().map(() => average);
  });
  readonly mostlyUsed = computed(() => mostlyUsedSpending(this.snapshot()?.months ?? []));
  readonly mostlyUsedChartValues = computed(() => {
    const value = this.mostlyUsed();
    return value ? this.visibleMonths().map(() => value.amountMinor / 100) : [];
  });
  readonly cumulativeChartValues = computed(() => this.visibleMonths().map((month) => month.cumulativeMinor / 100));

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
    effect(() => {
      const lastPage = this.monthPageCount() - 1;
      if (this.monthPage() > lastPage) this.monthPage.set(lastPage);
    });
    effect(() => {
      const lastPage = this.transactionPageCount() - 1;
      if (this.transactionPage() > lastPage) this.transactionPage.set(lastPage);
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
      const mode = this.modes.some((item) => item.value === stored['periodBoundary']) ? stored['periodBoundary'] as AnalysisOptions['mode'] : defaults.mode;
      const preset = this.presets.some((item) => item.value === stored['preset']) ? stored['preset'] as SpendingPeriodPreset : defaults.preset;
      const next: AnalysisOptions = { ...defaults, mode, preset,
        fromMonth: typeof stored['fromMonth'] === 'string' ? stored['fromMonth'] : defaults.fromMonth,
        toMonth: typeof stored['toMonth'] === 'string' ? stored['toMonth'] : defaults.toMonth,
        fromDate: typeof stored['fromDate'] === 'string' ? stored['fromDate'] : defaults.fromDate,
        toDate: typeof stored['toDate'] === 'string' ? stored['toDate'] : defaults.toDate,
        categoryId: this.categoryOptions().some((item) => item.value === stored['categoryId']) ? String(stored['categoryId']) : '',
        sourceId: this.sourceOptions().some((item) => item.value === stored['sourceId']) ? String(stored['sourceId']) : '',
        currency: this.currencyOptions().some((item) => item.value === stored['currency']) ? String(stored['currency']) : 'INR',
      };
      this.applied.set(resolveSpendingPeriod(this.periodSelection(next), this.clock.calendar().dateIso, this.store.budgetCycleStartDay()) ? { ...next, categoryId: this.initialCategoryId() || next.categoryId } : defaults);
    } catch { this.filterError.set('Saved report preferences could not be loaded.'); }
  }
  private async savePreferences(): Promise<void> {
    if (!this.database.ready()) return;
    const { mode, preset, categoryId, sourceId, currency, fromMonth, toMonth, fromDate, toDate } = this.applied();
    await this.database.run('INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value', ['spending_analysis_preferences', JSON.stringify({ periodBoundary: mode, preset, categoryId, sourceId, currency, fromMonth, toMonth, fromDate, toDate })]);
  }
  openFilters(): void { this.form.reset(this.applied()); this.filterError.set(''); this.filtersOpen.set(true); }
  resetDraft(): void { this.form.reset(this.defaults()); this.filterError.set(''); }
  applyFilters(): void {
    const next = this.form.getRawValue();
    if (!resolveSpendingPeriod(this.periodSelection(next), this.clock.calendar().dateIso, this.store.budgetCycleStartDay())) {
      this.filterError.set('Choose a valid date or month range with the start before the end.'); return;
    }
    this.applied.set(next); this.transactionPage.set(0); this.monthPage.set(0); this.filtersOpen.set(false);
    void this.savePreferences().catch(() => this.filterError.set('Report preferences could not be saved.'));
  }
  selectCategory(categoryId: string): void { this.applied.update((current) => ({ ...current, categoryId: current.categoryId === categoryId ? '' : categoryId })); this.transactionPage.set(0); this.monthPage.set(0); void this.savePreferences().catch(() => this.filterError.set('Report preferences could not be saved.')); }
  goToMonthPage(page: number): void { this.monthPage.set(Math.max(0, Math.min(this.monthPageCount() - 1, page))); }
  goToTransactionPage(page: number): void { this.transactionPage.set(Math.max(0, Math.min(this.transactionPageCount() - 1, page))); }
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
      const document = spendingAnalysisDocument(snapshot, this.store.categories(), { category: this.categoryLabel(), source: this.sourceLabel(), generatedOn: this.date(this.clock.calendar().dateIso), preset: this.presets.find((preset) => preset.value === this.applied().preset)?.label, cycleStartDay: this.store.budgetCycleStartDay() }, (value) => this.money(value), (value) => this.date(value));
      await this.exporter.exportSpendingAnalysis(document, snapshot.period.startDate, snapshot.period.endDate);
    } finally { this.exporting.set(false); }
  }
}