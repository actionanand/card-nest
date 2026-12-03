import { Component, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import axe from 'axe-core';
import { DEFAULT_CATEGORIES } from '../../core/data/category-definitions';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { CardTransaction } from '../../core/models/domain';
import { CardNestStore } from '../../core/services/card-nest-store';
import { DateFormatService } from '../../core/services/date-format.service';
import { DeviceCalendarClock } from '../../core/services/device-date';
import { ExportService } from '../../core/services/export.service';
import { projectConsolidatedSpending } from '../../core/services/financial-spending';
import { ReportChart } from '../../shared/report-chart';
import { SpendingAnalysisPanel } from './spending-analysis-panel';

@Component({ selector: 'app-report-chart', template: '<div role="img" [attr.aria-label]="accessibleLabel()"></div>' })
class StubChart {
  readonly kind = input('');
  readonly labels = input<readonly string[]>([]);
  readonly values = input<readonly number[]>([]);
  readonly secondaryValues = input<readonly number[]>([]);
  readonly secondaryDashed = input(false);
  readonly tertiaryValues = input<readonly number[]>([]);
  readonly datasetLabels = input<readonly string[]>([]);
  readonly colours = input<readonly string[]>([]);
  readonly segmentIds = input<readonly string[]>([]);
  readonly segmentSelected = output<string>();
  readonly currencyCode = input('');
  readonly accessibleLabel = input('');
}

describe('Spending analysis filter dialog', () => {
  const purchase: CardTransaction = { id: 'synthetic', cardId: 'card', type: 'PURCHASE', amountMinor: 12500, currencyCode: 'INR', transactionDate: '2026-12-01', merchant: 'Synthetic Market', notes: 'Weekly supplies', categoryId: 'groceries', attachmentIds: [], createdAt: '', updatedAt: '' };
  const transactions = signal<readonly CardTransaction[]>([purchase]);
  const categories = signal(DEFAULT_CATEGORIES);
  const store = {
    transactions, categories,
    cards: signal([{ id: 'card', nickname: 'Synthetic card', archived: false }]),
    paymentSources: signal([]),
    walletFinancialEvents: signal([]),
    incomeHistory: signal([{ cycleStartDate: '2026-12-01', periodKey: '2026-12-01', amountMinor: 25000 }]),
    consolidatedSpending: () => projectConsolidatedSpending(transactions(), [], []),
    budgetCycleStartDay: signal(1),
    sourceDetail: () => 'Synthetic card',
  };
  const database = { ready: () => true, query: vi.fn(async (): Promise<{ encrypted_value: string }[]> => []), run: vi.fn(async () => 1) };
  const exporter = { exportSpendingAnalysis: vi.fn(async () => undefined) };

  beforeEach(() => {
    vi.clearAllMocks();
    store.budgetCycleStartDay.set(1);
    TestBed.configureTestingModule({
      imports: [SpendingAnalysisPanel],
      providers: [
        provideRouter([]),
        { provide: CardNestStore, useValue: store },
        { provide: SqliteDatabase, useValue: database },
        { provide: DeviceCalendarClock, useValue: { calendar: signal({ dateIso: '2026-12-02', monthIso: '2026-12', timeZone: 'Asia/Kolkata', timeOfDay: '12:00' }) } },
        { provide: DateFormatService, useValue: { format: (value: string) => value } },
        { provide: ExportService, useValue: exporter },
      ],
    }).overrideComponent(SpendingAnalysisPanel, { remove: { imports: [ReportChart] }, add: { imports: [StubChart] } });
  });

  it('keeps draft filters separate until applied and never persists search text', async () => {
    const fixture = TestBed.createComponent(SpendingAnalysisPanel);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.snapshot()?.netMinor).toBe(12500);
    expect(page.pieIds()).toContain('groceries');
    expect(page.pieValues()).toContain(125);
    expect(page.snapshot()?.months.at(-1)?.cumulativeMinor).toBe(page.snapshot()?.netMinor);
    expect(fixture.nativeElement.querySelectorAll('.transaction-detail-link')).toHaveLength(1);
    expect((fixture.nativeElement.querySelector('.transaction-detail-link') as HTMLAnchorElement).getAttribute('href')).toContain('details=synthetic');
    expect(fixture.nativeElement.querySelector('.transaction-detail-link')?.textContent).toContain('Synthetic Market');
    expect(fixture.nativeElement.querySelector('.transaction-detail-link')?.textContent).toContain('Weekly supplies');
    expect(fixture.nativeElement.querySelector('#analysis-budgets-title')).toBeNull();
    page.openFilters();
    page.form.patchValue({ categoryId: 'groceries', sourceId: 'card', search: 'weekly supplies', preset: 'MONTH_RANGE', fromMonth: '2026-11', toMonth: '2026-12' });
    expect(page.applied().search).toBe('');
    page.filtersOpen.set(false);
    page.openFilters();
    expect(page.form.controls.search.value).toBe('');
    page.form.patchValue({ categoryId: 'groceries', sourceId: 'card', search: 'weekly supplies', preset: 'MONTH_RANGE', fromMonth: '2026-11', toMonth: '2026-12' });
    page.applyFilters();
    expect(page.filtersOpen()).toBe(false);
    expect(page.snapshot()?.netMinor).toBe(12500);
    expect(page.snapshot()?.months.map((month) => month.netMinor)).toEqual([0, 12500]);
    expect(page.visibleMonths().map((month) => month.cumulativeMinor)).toEqual([0, 12500]);
    await vi.waitFor(() => expect(database.run).toHaveBeenCalled());
    expect(JSON.stringify(database.run.mock.calls)).not.toContain('weekly supplies');
    await page.exportPdf();
    expect(exporter.exportSpendingAnalysis).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.arrayContaining([expect.objectContaining({ label: 'Net spending', value: expect.stringContaining('125') })]) }), '2026-11-01', '2026-12-31');
    fixture.destroy();
  });

  it('disables the appropriate icon controls at the first and last month and transaction pages', async () => {
    transactions.set(Array.from({ length: 26 }, (_, index) => ({ ...purchase, id: `page-${index}` })));
    try {
      const fixture = TestBed.createComponent(SpendingAnalysisPanel);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      page.applied.update((current) => ({ ...current, preset: 'MONTH_RANGE', fromMonth: '2025-01', toMonth: '2026-12' }));
      fixture.detectChanges();
      expect(page.averageChartValues()).toEqual(Array(12).fill(135.42));
      const button = (label: string): HTMLButtonElement => fixture.nativeElement.querySelector(`button[aria-label="${label}"]`);
      for (const kind of ['month', 'transaction']) {
        expect(button(`First ${kind} page`).disabled).toBe(true);
        expect(button(`Previous ${kind} page`).disabled).toBe(true);
        expect(button(`Next ${kind} page`).disabled).toBe(false);
        expect(button(`Last ${kind} page`).disabled).toBe(false);
        button(`Last ${kind} page`).click();
        fixture.detectChanges();
        if (kind === 'month') expect(page.averageChartValues()).toEqual(Array(12).fill(135.42));
        expect(button(`First ${kind} page`).disabled).toBe(false);
        expect(button(`Previous ${kind} page`).disabled).toBe(false);
        expect(button(`Next ${kind} page`).disabled).toBe(true);
        expect(button(`Last ${kind} page`).disabled).toBe(true);
        button(`First ${kind} page`).click();
        fixture.detectChanges();
        expect(button(`First ${kind} page`).disabled).toBe(true);
      }
      fixture.destroy();
    } finally { transactions.set([purchase]); }
  });

  it('rejects reversed ranges and restores the applied values when reopened', async () => {
    const fixture = TestBed.createComponent(SpendingAnalysisPanel);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    page.openFilters();
    page.form.patchValue({ preset: 'DATES', fromDate: '2026-12-31', toDate: '2026-12-01' });
    page.applyFilters();
    expect(page.filtersOpen()).toBe(true);
    expect(page.filterError()).toContain('valid');
    expect(page.applied().preset).toBe('CURRENT');
    fixture.destroy();
  });

  it('shows all-category budgets or selected-category period spending with an unpaged cumulative total', async () => {
    categories.set(DEFAULT_CATEGORIES.map((category) => category.id === 'groceries' ? { ...category, showLimit: true, monthlyLimitMinor: 20000 } : category));
    transactions.set([
      { ...purchase, id: 'early', transactionDate: '2025-12-01', amountMinor: 10000 },
      { ...purchase, id: 'late', transactionDate: '2026-12-01', amountMinor: 12500 },
      { ...purchase, id: 'refund', type: 'REFUND', transactionDate: '2026-12-02', amountMinor: 2500 },
    ]);
    try {
      const fixture = TestBed.createComponent(SpendingAnalysisPanel);
      fixture.componentRef.setInput('budgetOnly', true);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      page.applied.update((current) => ({ ...current, mode: 'CALENDAR', preset: 'MONTH_RANGE', fromMonth: '2025-12', toMonth: '2026-12' }));
      fixture.detectChanges();
      const section: HTMLElement = fixture.nativeElement.querySelector('[aria-labelledby="analysis-budgets-title"]');
      expect(section.textContent).toContain('Expense / income');
      expect(section.querySelector('tfoot')).toBeNull();
      page.selectCategory('groceries');
      fixture.detectChanges();
      expect(section.querySelectorAll('tbody tr')).toHaveLength(12);
      expect(section.querySelector('tbody tr')?.textContent).toContain(page.money(10000));
      expect(section.querySelector('tfoot')?.textContent).toContain(page.money(20000));
      (section.querySelector('[aria-label="Last budget page"]') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(section.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(section.querySelector('tbody tr')?.textContent).toContain(page.money(10000));
      expect(section.querySelector('tbody tr')?.textContent).toContain(page.money(20000));
      expect(section.querySelector('tfoot')?.textContent).toContain(page.money(20000));
      expect((section.querySelector('[aria-label="Last budget page"]') as HTMLButtonElement).disabled).toBe(true);
      fixture.destroy();
    } finally {
      categories.set(DEFAULT_CATEGORIES);
      transactions.set([purchase]);
    }
  });

  it('selects a category from the chart legend and calculates the budget income ratio', async () => {
    const fixture = TestBed.createComponent(SpendingAnalysisPanel);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.categoryIncomeRatio(12500)).toBe('50%');
    page.selectCategory('groceries');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-labelledby="analysis-monthly-title"] h3')?.textContent).toContain('Category spending trend');
    const trend = fixture.nativeElement.querySelector('app-report-chart[accessibleLabel="Monthly net spending trend and average for the selected category"]');
    expect(trend).not.toBeNull();
    expect(page.monthlyChartValues()).toEqual([125]);
    await vi.waitFor(() => expect(database.run).toHaveBeenCalled());
    expect(page.applied().categoryId).toBe('groceries');
    fixture.destroy();
  });

  it('uses the global cycle boundary, allows a calendar override and resets to the global default', async () => {
    store.budgetCycleStartDay.set(25);
    transactions.set([
      { ...purchase, id: 'before', transactionDate: '2026-10-24', amountMinor: 1000 },
      { ...purchase, id: 'start', transactionDate: '2026-10-25', amountMinor: 2000 },
      { ...purchase, id: 'end', transactionDate: '2026-11-24', amountMinor: 3000 },
      { ...purchase, id: 'after', transactionDate: '2026-11-25', amountMinor: 4000 },
    ]);
    try {
      const fixture = TestBed.createComponent(SpendingAnalysisPanel);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      expect(page.applied().mode).toBe('GLOBAL');
      expect(page.period()).toMatchObject({ startDate: '2026-11-25', endDate: '2026-12-02' });
      page.openFilters();
      page.form.patchValue({ preset: 'MONTH', fromMonth: '2026-10', categoryId: 'groceries' });
      page.applyFilters();
      fixture.detectChanges();
      expect(page.period()).toMatchObject({ startDate: '2026-10-25', endDate: '2026-11-24' });
      expect(page.monthlyChartValues()).toEqual([50]);
      page.openFilters();
      page.form.controls.mode.setValue('CALENDAR');
      page.applyFilters();
      expect(page.period()).toMatchObject({ startDate: '2026-10-01', endDate: '2026-10-31' });
      expect(page.monthlyChartValues()).toEqual([30]);
      page.openFilters();
      page.resetDraft();
      expect(page.form.controls.mode.value).toBe('GLOBAL');
      expect(page.form.controls.preset.value).toBe('CURRENT');
      expect(page.form.controls.categoryId.value).toBe('');
      page.applyFilters();
      store.budgetCycleStartDay.set(20);
      expect(page.period()).toMatchObject({ startDate: '2026-11-20', endDate: '2026-12-02' });
      fixture.destroy();
    } finally {
      store.budgetCycleStartDay.set(1);
      transactions.set([purchase]);
    }
  });

  it('plots selected-category monthly net amounts including zero months rather than cumulative amounts', async () => {
    transactions.set([
      { ...purchase, id: 'october', transactionDate: '2026-10-10', amountMinor: 12000 },
      { ...purchase, id: 'december', transactionDate: '2026-12-01', amountMinor: 4000 },
    ]);
    try {
      const fixture = TestBed.createComponent(SpendingAnalysisPanel);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      page.applied.update((current) => ({ ...current, mode: 'CALENDAR', preset: 'MONTH_RANGE', fromMonth: '2026-10', toMonth: '2026-12', categoryId: 'groceries' }));
      fixture.detectChanges();
      const charts = fixture.debugElement.queryAll(By.directive(StubChart)).map((element) => element.componentInstance as StubChart);
      const trend = charts.find((chart) => chart.accessibleLabel() === 'Monthly net spending trend and average for the selected category');
      expect(trend?.kind()).toBe('line');
      expect(trend?.labels()).toEqual(['2026-10', '2026-11', '2026-12']);
      expect(trend?.values()).toEqual([120, 0, 40]);
      expect(trend?.secondaryValues()).toEqual([53.33, 53.33, 53.33]);
      expect(trend?.secondaryDashed()).toBe(true);
      expect(page.cumulativeChartValues()).toEqual([120, 120, 160]);
      page.selectCategory('groceries');
      fixture.detectChanges();
      expect(fixture.debugElement.queryAll(By.directive(StubChart)).some((element) => (element.componentInstance as StubChart).accessibleLabel() === 'Monthly net spending trend and average for the selected category')).toBe(false);
      fixture.destroy();
    } finally { transactions.set([purchase]); }
  });

  it('shows the largest nearby-spending cluster as a separate reference line', async () => {
    transactions.set([201, 220, 300, 500, 221, 700, 501].map((amount, index) => ({
      ...purchase, id: `cluster-${index}`, amountMinor: amount * 100,
      transactionDate: `2026-${String(index + 1).padStart(2, '0')}-01`,
    })));
    try {
      const fixture = TestBed.createComponent(SpendingAnalysisPanel);
      const page = fixture.componentInstance;
      fixture.detectChanges();
      await fixture.whenStable();
      page.applied.update((current) => ({ ...current, mode: 'CALENDAR', preset: 'MONTH_RANGE', fromMonth: '2026-01', toMonth: '2026-07', categoryId: 'groceries' }));
      fixture.detectChanges();
      const charts = fixture.debugElement.queryAll(By.directive(StubChart)).map((element) => element.componentInstance as StubChart);
      const trend = charts.find((chart) => chart.accessibleLabel() === 'Monthly net spending trend and average for the selected category');
      expect(page.mostlyUsed()).toEqual({ amountMinor: 21400, count: 3 });
      expect(trend?.tertiaryValues()).toEqual(Array(7).fill(214));
      expect(fixture.nativeElement.textContent).toContain(`Mostly used: ${page.money(21400)}`);
      fixture.destroy();
    } finally { transactions.set([purchase]); }
  });

  it('ignores legacy default calendar preferences and restores explicitly chosen boundaries', async () => {
    store.budgetCycleStartDay.set(25);
    database.query.mockResolvedValueOnce([{ encrypted_value: JSON.stringify({ mode: 'CALENDAR', preset: 'CURRENT' }) }]);
    const legacy = TestBed.createComponent(SpendingAnalysisPanel);
    legacy.detectChanges();
    await legacy.whenStable();
    expect(legacy.componentInstance.applied().mode).toBe('GLOBAL');
    expect(legacy.componentInstance.period()?.startDate).toBe('2026-11-25');
    legacy.destroy();
    database.query.mockResolvedValueOnce([{ encrypted_value: JSON.stringify({ periodBoundary: 'CALENDAR', preset: 'CURRENT' }) }]);
    const selected = TestBed.createComponent(SpendingAnalysisPanel);
    selected.detectChanges();
    await selected.whenStable();
    expect(selected.componentInstance.applied().mode).toBe('CALENDAR');
    expect(selected.componentInstance.period()?.startDate).toBe('2026-12-01');
    selected.destroy();
  });

  it.each(['LIGHT', 'DARK'])('labels the filter dialog accessibly in %s mode', async (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const fixture = TestBed.createComponent(SpendingAnalysisPanel);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.openFilters();
    fixture.detectChanges();
    await fixture.whenStable();
    const violations = (await axe.run(fixture.nativeElement as HTMLElement, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] }, rules: { 'color-contrast': { enabled: false } } })).violations;
    expect(violations).toEqual([]);
    fixture.destroy();
    document.documentElement.removeAttribute('data-theme');
  }, 30000);
});