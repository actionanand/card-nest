import { Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
  readonly colours = input<readonly string[]>([]);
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
    budgetCycleStartDay: () => 1,
    sourceDetail: () => 'Synthetic card',
  };
  const database = { ready: () => true, query: vi.fn(async () => []), run: vi.fn(async () => 1) };
  const exporter = { exportSpendingAnalysis: vi.fn(async () => undefined) };

  beforeEach(() => {
    vi.clearAllMocks();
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
    expect(fixture.nativeElement.querySelectorAll('.transaction-detail-link')).toHaveLength(1);
    expect((fixture.nativeElement.querySelector('.transaction-detail-link') as HTMLAnchorElement).getAttribute('href')).toContain('details=synthetic');
    page.openFilters();
    page.form.patchValue({ categoryId: 'groceries', sourceId: 'card', search: 'weekly supplies', searchField: 'NOTES', preset: 'MONTH_RANGE', fromMonth: '2026-11', toMonth: '2026-12' });
    expect(page.applied().search).toBe('');
    page.filtersOpen.set(false);
    page.openFilters();
    expect(page.form.controls.search.value).toBe('');
    page.form.patchValue({ categoryId: 'groceries', sourceId: 'card', search: 'weekly supplies', searchField: 'NOTES', preset: 'MONTH_RANGE', fromMonth: '2026-11', toMonth: '2026-12' });
    page.applyFilters();
    expect(page.filtersOpen()).toBe(false);
    expect(page.snapshot()?.netMinor).toBe(12500);
    expect(page.snapshot()?.months.map((month) => month.netMinor)).toEqual([0, 12500]);
    await vi.waitFor(() => expect(database.run).toHaveBeenCalled());
    expect(JSON.stringify(database.run.mock.calls)).not.toContain('weekly supplies');
    await page.exportPdf();
    expect(exporter.exportSpendingAnalysis).toHaveBeenCalledWith(expect.objectContaining({ summary: expect.arrayContaining([expect.objectContaining({ label: 'Net spending', value: expect.stringContaining('125') })]) }), '2026-11-01', '2026-12-31');
    fixture.destroy();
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

  it('persists merchant drill-down and calculates budget income ratio from recorded income', async () => {
    const fixture = TestBed.createComponent(SpendingAnalysisPanel);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.categoryIncomeRatio(12500)).toBe('50%');
    page.selectMerchant('Synthetic Market');
    await vi.waitFor(() => expect(database.run).toHaveBeenCalled());
    expect(page.applied().search).toBe('Synthetic Market');
    expect(page.applied().searchField).toBe('MERCHANT');
    expect(JSON.stringify(database.run.mock.calls)).not.toContain('Synthetic Market');
    fixture.destroy();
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