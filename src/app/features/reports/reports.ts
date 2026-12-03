import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { ExportPeriod } from '../../core/models/export';
import { CardNestStore } from '../../core/services/card-nest-store';
import { displayBankAccountSuffix } from '../../core/services/bank-account-identifier';
import { ExportService } from '../../core/services/export.service';
import {
  netInformationalWalletSpending,
  sumConsolidatedSpending,
} from '../../core/services/financial-spending';
import { formatMoney } from '../../core/services/money';
import { bankCashTracked, isBankOrCash } from '../../core/services/source-balance';
import { AppIcon } from '../../shared/app-icon';
import { AppSelectOption, AppSelectPicker } from '../../shared/app-select-picker';
import { ReportChart } from '../../shared/report-chart';
import { ProfileModal } from '../../shared/profile-modal';
import { SpendingAnalysisPanel } from './spending-analysis-panel';

interface ReportCycle {
  readonly key: string;
  readonly label: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly offset: number;
}

type ReportSection = 'OVERVIEW' | 'ANALYSIS' | 'BUDGET';

function savedReportSection(): ReportSection {
  try {
    const value = globalThis.localStorage?.getItem('cardnest_reports_section');
    return value === 'ANALYSIS' || value === 'BUDGET' ? value : 'OVERVIEW';
  } catch { return 'OVERVIEW'; }
}


@Component({
  selector: 'app-reports-page',
  imports: [ReportChart, AppIcon, AppSelectPicker, ProfileModal, SpendingAnalysisPanel],
  templateUrl: './reports.html',
  styleUrl: './reports.scss',
})
export class ReportsPage {
  readonly store = inject(CardNestStore);
  private readonly exporter = inject(ExportService);
  readonly activeSection = signal<ReportSection>(savedReportSection());
  readonly analysisPanel = viewChild(SpendingAnalysisPanel);
  readonly analysisCategory = signal('');
  readonly overviewFiltersOpen = signal(false);
  readonly draftCycle = signal('');
  readonly overviewCycleOptions = computed<readonly AppSelectOption[]>(() => [
    ...this.periodOptions().filter((option) => option.value !== 'PAST'),
    ...this.availableCycles().slice(1).map((cycle) => ({ value: cycle.key, label: cycle.label })),
  ]);
  readonly selectedCycleKey = signal('');
  readonly trendPage = signal(0);
  readonly trendPageSize = 12;
  readonly selectedCategoryId = signal<string | null>(null);
  readonly pastCyclePickerOpen = signal(false);
  readonly pastCycleYear = signal(new Date().getFullYear());

  readonly availableCycles = computed<readonly ReportCycle[]>(() => {
    const current = this.cycleForOffset(0);
    const datedRecords = [
      ...this.store.consolidatedSpending().map((item) => item.date),
      ...this.store.walletFinancialEvents().map((event) => event.eventDate),
      ...this.store.incomeHistory().map((item) => item.cycleStartDate),
    ].filter(Boolean);
    const earliestCycle = this.cycleContaining(datedRecords.sort()[0] ?? current.startDate);
    const cycleCount = Math.max(1, this.monthDistance(earliestCycle.startDate, current.startDate) + 1);
    return Array.from({ length: cycleCount }, (_, offset) => this.cycleForOffset(offset));
  });

  readonly selectedCycle = computed(
    () =>
      this.availableCycles().find((cycle) => cycle.key === this.selectedCycleKey()) ??
      this.availableCycles()[0] ??
      this.cycleForOffset(0),
  );

  readonly selectedRangePeriod = computed<ExportPeriod | null>(() => {
    const value = this.selectedCycleKey();
    if (!value.startsWith('RANGE:')) return null;
    const period = value.slice(6);
    return ['THREE', 'SIX', 'YEAR', 'ALL'].includes(period)
      ? (period as ExportPeriod)
      : null;
  });

  readonly selectedReportCycles = computed<readonly ReportCycle[]>(() => {
    const period = this.selectedRangePeriod();
    if (!period) return [this.selectedCycle()];
    const count = period === 'ALL' ? this.availableCycles().length : this.periodCount(period);
    // Fixed-length presets include empty historical cycles, just like the PDF.
    if (period === 'ALL') return [...this.availableCycles()].reverse();
    return Array.from({ length: count }, (_, index) => this.cycleForOffset(count - index - 1));
  });

  readonly selectedPeriodLabel = computed(() => {
    const cycles = this.selectedReportCycles();
    if (cycles.length === 1) return cycles[0].label;
    const lastCycle = cycles.at(-1) ?? cycles[0];
    return `${this.displayIsoDate(cycles[0].startDate, false)} - ${this.displayIsoDate(lastCycle.endDate, true)}`;
  });

  readonly historicalCycles = computed(() =>
    this.availableCycles().slice(1).filter((cycle) =>
      this.store.transactions().some(
        (item) =>
          item.transactionDate >= cycle.startDate && item.transactionDate <= cycle.endDate,
      ) ||
      this.store.incomeHistory().some(
        (item) => item.cycleStartDate >= cycle.startDate && item.cycleStartDate <= cycle.endDate,
      ),
    ),
  );

  readonly pastCycleYears = computed(() =>
    [...new Set(this.historicalCycles().map((cycle) => Number(cycle.startDate.slice(0, 4))))].sort(
      (left, right) => right - left,
    ),
  );

  readonly pastCycleMonths = computed(() => {
    const year = this.pastCycleYear();
    return Array.from({ length: 12 }, (_, month) => {
      const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
      const cycle = this.historicalCycles().find((item) => item.startDate.startsWith(monthKey));
      return {
        month,
        name: new Date(year, month, 1, 12).toLocaleDateString('en-IN', { month: 'short' }),
        cycle,
      };
    });
  });

  readonly periodPickerValue = computed(() => {
    if (this.selectedRangePeriod()) return this.selectedCycleKey();
    const currentCycle = this.availableCycles()[0];
    return this.selectedCycle().key === currentCycle.key ? currentCycle.key : 'PAST';
  });

  readonly periodOptions = computed<readonly AppSelectOption[]>(() => [
    {
      value: this.availableCycles()[0].key,
      label: this.availableCycles()[0].label,
      detail: `Current budget cycle - starts on day ${this.store.budgetCycleStartDay()}`,
    },
    { value: 'RANGE:THREE', label: 'Last 3 budget cycles', detail: 'Combined totals' },
    { value: 'RANGE:SIX', label: 'Last 6 budget cycles', detail: 'Combined totals' },
    { value: 'RANGE:YEAR', label: 'Last 1 year', detail: '12 budget cycles combined' },
    { value: 'RANGE:ALL', label: 'All recorded cycles', detail: 'All available report data' },
    {
      value: 'PAST',
      label:
        this.periodPickerValue() === 'PAST'
          ? `Past cycle: ${this.selectedCycle().label}`
          : 'Choose a past cycle',
      detail: 'Open month and year calendar',
      disabled: this.historicalCycles().length === 0,
    },
  ]);

  readonly periodTransactions = computed(() => {
    const cycles = this.selectedReportCycles();
    const firstCycle = cycles[0];
    const lastCycle = cycles.at(-1) ?? firstCycle;
    return this.store
      .transactions()
      .filter(
        (item) =>
          item.transactionDate >= firstCycle.startDate &&
          item.transactionDate <= lastCycle.endDate,
      );
  });
  readonly expenses = computed(() => {
    const cycles = this.selectedReportCycles();
    const startDate = cycles[0]?.startDate;
    const endDate = cycles.at(-1)?.endDate ?? startDate;
    return this.store
      .consolidatedSpending()
      .filter((entry) => entry.date >= startDate && entry.date <= endDate);
  });
  readonly totalSpent = computed(() =>
    sumConsolidatedSpending(this.expenses()),
  );
  readonly walletSpending = computed(() => {
    const cycles = this.selectedReportCycles();
    return netInformationalWalletSpending(
      this.store.walletFinancialEvents(),
      cycles[0]?.startDate,
      cycles.at(-1)?.endDate,
    );
  });
  readonly incomingPayments = computed(() =>
    this.periodTransactions()
      .filter((item) => item.type === 'PAYMENT')
      .reduce((sum, item) => sum + item.amountMinor, 0),
  );
  readonly nonCardSpent = computed(() => {
    const sourceIds = new Set(this.store.paymentSources().map((source) => source.id));
    return this.expenses()
      .filter((item) => sourceIds.has(item.sourceId))
      .reduce((sum, item) => sum + item.amountMinor, 0);
  });
  readonly recurringAndEmi = computed(() =>
    this.expenses()
      .filter((item) => {
        const transaction = this.store
          .transactions()
          .find((entry) => entry.id === item.sourceTransactionId);
        return !!transaction?.recurringRuleId || !!transaction?.emiPlanId;
      })
      .reduce((sum, item) => sum + item.amountMinor, 0),
  );
  readonly loanCommitments = computed(() =>
    this.selectedReportCycles().reduce(
      (total, cycle) =>
        total +
        this.store
          .loans()
          .filter(
            (loan) =>
              loan.status === 'ACTIVE' &&
              this.loanRunsInCycle(loan.startDate, loan.endDate, loan.debitDay, cycle),
          )
          .reduce((sum, loan) => sum + loan.installmentMinor, 0),
      0,
    ),
  );
  readonly monthlyLoans = computed(() => this.recurringAndEmi() + this.loanCommitments());
  readonly pluxeeLoad = computed(() =>
    this.store
      .paymentSources()
      .filter((source) => source.kind === 'MEAL' && source.autoLoad)
      .reduce((sum, source) => sum + (source.loadAmountMinor ?? 0), 0),
  );
  readonly trackedSourceFunds = computed(() =>
    this.store
      .paymentSources()
      .filter((source) =>
        isBankOrCash(source)
          ? bankCashTracked(source, this.store.bankCashTracking())
          : source.kind !== 'MEAL' && !source.noLimit,
      )
      .reduce((sum, source) => sum + (source.balanceMinor ?? 0), 0),
  );
  readonly periodIncome = computed(() =>
    this.selectedReportCycles().reduce((total, cycle) => {
      const record = this.store
        .incomeHistory()
        .find(
          (income) =>
            income.cycleStartDate === cycle.startDate || income.periodKey === cycle.key,
        );
      return (
        total +
        (record?.amountMinor ?? (cycle.offset === 0 ? this.store.monthlyIncomeMinor() : 0))
      );
    }, 0),
  );
  readonly availableThisMonth = computed(() =>
    Math.max(
      0,
      this.periodIncome() +
        this.pluxeeLoad() +
        this.trackedSourceFunds() -
        this.totalSpent() -
        this.loanCommitments(),
    ),
  );
  readonly expenseRatio = computed(() =>
    this.periodIncome() ? Math.round((this.totalSpent() / this.periodIncome()) * 100) : 0,
  );
  readonly byCategory = computed(() => {
    const total = this.totalSpent();
    return this.store
      .categories()
      .map((category) => {
        const amount = this.expenses()
          .filter((item) => item.categoryId === category.id)
          .reduce((sum, item) => sum + item.amountMinor, 0);
        return { ...category, amount, percent: total ? Math.round((amount / total) * 100) : 0 };
      })
      .filter((item) => item.amount !== 0)
      .sort((a, b) => b.amount - a.amount);
  });
  readonly bySource = computed(() =>
    [...this.store.cards(), ...this.store.paymentSources()]
      .map((source) => ({
        id: source.id,
        name: `${source.nickname}${'lastDigits' in source && source.lastDigits ? ` ${'kind' in source && source.kind === 'DEBIT' ? displayBankAccountSuffix(source.lastDigits) : source.lastDigits}` : ''}`,
        amount: this.expenses()
          .filter((item) => item.sourceId === source.id)
          .reduce((sum, item) => sum + item.amountMinor, 0),
      }))
      .filter((item) => item.amount !== 0)
      .sort((a, b) => b.amount - a.amount),
  );
  readonly categoryLabels = computed(() => this.byCategory().map((item) => item.name));
  readonly categoryValues = computed(() => this.byCategory().map((item) => item.amount / 100));
  readonly categoryColours = computed(() =>
    this.byCategory().map((item) => item.colour ?? '#28684e'),
  );
  readonly sourceLabels = computed(() => this.bySource().map((item) => item.name));
  readonly sourceValues = computed(() => this.bySource().map((item) => item.amount / 100));
  readonly sourceColours = computed(() =>
    this.bySource().map((_, index) => ['#28684e', '#3d7d65', '#6b9f88', '#d69b3c'][index % 4]),
  );
  readonly trend = computed(() => {
    const expenses = new Map<string, number>();
    for (const entry of this.store.consolidatedSpending()) {
      const key = this.cycleContaining(entry.date).startDate;
      expenses.set(key, (expenses.get(key) ?? 0) + entry.amountMinor);
    }
    const incomes = new Map<string, number>();
    for (const item of this.store.incomeHistory()) {
      if (!incomes.has(item.cycleStartDate)) incomes.set(item.cycleStartDate, item.amountMinor);
      if (!incomes.has(item.periodKey)) incomes.set(item.periodKey, item.amountMinor);
    }
    return this.selectedReportCycles().map((cycle) => {
      const income = incomes.get(cycle.startDate) ?? (cycle.offset === 0 ? this.store.monthlyIncomeMinor() : 0);
      const expense = expenses.get(cycle.startDate) ?? 0;
      return { ...cycle, income, expense, remaining: income - expense };
    });
  });
  readonly visibleTrend = computed(() => this.trend().slice(this.trendPage() * this.trendPageSize, (this.trendPage() + 1) * this.trendPageSize));
  readonly trendPageCount = computed(() => Math.max(1, Math.ceil(this.trend().length / this.trendPageSize)));
  readonly trendRange = computed(() => {
    const total = this.trend().length;
    return { start: total ? this.trendPage() * this.trendPageSize + 1 : 0, end: Math.min((this.trendPage() + 1) * this.trendPageSize, total), total };
  });
  readonly trendLabels = computed(() => this.visibleTrend().map((item) => item.label));
  readonly expenseTrendValues = computed(() => this.visibleTrend().map((item) => item.expense / 100));
  readonly remainingTrendValues = computed(() => this.visibleTrend().map((item) => item.remaining / 100));
  readonly incomeTrendValues = computed(() => this.visibleTrend().map((item) => item.income / 100));
  readonly selectedCategory = computed(() =>
    this.byCategory().find((category) => category.id === this.selectedCategoryId()),
  );
  readonly selectedCategoryValues = computed(() => {
    const categoryId = this.selectedCategoryId();
    return this.visibleTrend().map((cycle) =>
      this.store
        .consolidatedSpending()
        .filter(
          (item) =>
            item.categoryId === categoryId &&
            item.date >= cycle.startDate &&
            item.date <= cycle.endDate,
        )
          .reduce((sum, item) => sum + item.amountMinor / 100, 0),
    );
  });

  constructor() {
    effect(() => {
      const lastPage = this.trendPageCount() - 1;
      if (this.trendPage() > lastPage) this.trendPage.set(lastPage);
    });
  }

  money(value: number): string {
    return formatMoney(value, 'INR');
  }

  updatePeriodValue(value: string): void {
    if (value === 'PAST') {
      this.openPastCyclePicker();
      return;
    }
    this.selectedCycleKey.set(value);
    this.trendPage.set(0);
    this.selectedCategoryId.set(null);
  }

  goToTrendPage(page: number): void {
    this.trendPage.set(Math.max(0, Math.min(this.trendPageCount() - 1, page)));
  }

  exportPdf(): void {
    if (this.activeSection() !== 'OVERVIEW') {
      void this.analysisPanel()?.exportPdf();
      return;
    }
    const period = this.selectedRangePeriod();
    if (period) {
      this.exporter.exportStatistics(period, undefined, this.selectedReportCycles());
      return;
    }
    this.exporter.exportStatisticsForCycle(this.selectedCycle());
  }

  selectCategory(categoryId: string): void {
    this.analysisCategory.set(categoryId);
    this.setSection('ANALYSIS', true);
  }

  setSection(section: ReportSection, preserveCategory = false): void {
    if (!preserveCategory) this.analysisCategory.set('');
    this.activeSection.set(section);
    try { globalThis.localStorage?.setItem('cardnest_reports_section', section); } catch { return; }
  }

  openFilters(): void {
    if (this.activeSection() !== 'OVERVIEW') this.analysisPanel()?.openFilters();
    else {
      this.draftCycle.set(this.selectedCycleKey() || this.availableCycles()[0].key);
      this.overviewFiltersOpen.set(true);
    }
  }

  applyOverviewFilters(): void {
    this.updatePeriodValue(this.draftCycle());
    this.overviewFiltersOpen.set(false);
  }

  savingsRate(income: number, expense: number): number {
    return income ? Math.round(((income - expense) / income) * 100) : 0;
  }

  openPastCyclePicker(): void {
    const selectedYear = Number(this.selectedCycle().startDate.slice(0, 4));
    this.pastCycleYear.set(
      this.pastCycleYears().includes(selectedYear)
        ? selectedYear
        : (this.pastCycleYears()[0] ?? new Date().getFullYear()),
    );
    this.pastCyclePickerOpen.set(true);
  }

  closePastCyclePicker(): void {
    this.pastCyclePickerOpen.set(false);
  }

  choosePastCycle(cycle: ReportCycle): void {
    this.selectedCycleKey.set(cycle.key);
    this.trendPage.set(0);
    this.selectedCategoryId.set(null);
    this.closePastCyclePicker();
  }

  changePastCycleYear(direction: -1 | 1): void {
    const years = this.pastCycleYears();
    const index = years.indexOf(this.pastCycleYear());
    const nextYear = years[index - direction];
    if (nextYear !== undefined) this.pastCycleYear.set(nextYear);
  }

  canChangePastCycleYear(direction: -1 | 1): boolean {
    const years = this.pastCycleYears();
    const index = years.indexOf(this.pastCycleYear());
    return years[index - direction] !== undefined;
  }

  private periodCount(period: ExportPeriod): number {
    if (period === 'THREE') return 3;
    if (period === 'SIX') return 6;
    if (period === 'YEAR') return 12;
    return 1;
  }

  private loanRunsInCycle(
    startDate: string,
    endDate: string,
    debitDay: number,
    cycle: ReportCycle,
  ): boolean {
    const cycleStart = new Date(`${cycle.startDate}T12:00:00`);
    for (let monthOffset = 0; monthOffset <= 1; monthOffset += 1) {
      const month = new Date(
        cycleStart.getFullYear(),
        cycleStart.getMonth() + monthOffset,
        1,
        12,
      );
      const lastDay = new Date(month.getFullYear(), month.getMonth() + 1, 0, 12).getDate();
      const debitDate = this.localDate(
        new Date(month.getFullYear(), month.getMonth(), Math.min(debitDay, lastDay), 12),
      );
      if (
        debitDate >= cycle.startDate &&
        debitDate <= cycle.endDate &&
        debitDate >= startDate &&
        debitDate <= endDate
      ) {
        return true;
      }
    }
    return false;
  }

  private cycleForOffset(offset: number): ReportCycle {
    const startDay = this.store.budgetCycleStartDay();
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), startDay, 12);
    if (now.getDate() < startDay) start.setMonth(start.getMonth() - 1);
    start.setMonth(start.getMonth() - offset);
    return this.cycleFromStart(start, offset);
  }

  private cycleContaining(isoDate: string): ReportCycle {
    const date = new Date(`${isoDate}T12:00:00`);
    const startDay = this.store.budgetCycleStartDay();
    const start = new Date(date.getFullYear(), date.getMonth(), startDay, 12);
    if (date.getDate() < startDay) start.setMonth(start.getMonth() - 1);
    const current = this.cycleForOffset(0);
    return this.cycleFromStart(start, this.monthDistance(this.localDate(start), current.startDate));
  }

  private cycleFromStart(start: Date, offset: number): ReportCycle {
    const startDay = this.store.budgetCycleStartDay();
    const end = new Date(start.getFullYear(), start.getMonth() + 1, startDay - 1, 12);
    const startDate = this.localDate(start);
    return {
      offset,
      key: startDate,
      label: `${this.displayCycleDate(start, false)} - ${this.displayCycleDate(end, true)}`,
      startDate,
      endDate: this.localDate(end),
    };
  }

  private monthDistance(startDate: string, endDate: string): number {
    const start = new Date(`${startDate}T12:00:00`);
    const end = new Date(`${endDate}T12:00:00`);
    return Math.max(
      0,
      (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth(),
    );
  }

  private displayCycleDate(date: Date, includeYear: boolean): string {
    return date.toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'short',
      ...(includeYear ? { year: 'numeric' as const } : {}),
    });
  }

  private displayIsoDate(isoDate: string, includeYear: boolean): string {
    return this.displayCycleDate(new Date(`${isoDate}T12:00:00`), includeYear);
  }

  private localDate(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
}
