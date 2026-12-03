import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CardNestStore } from '../../core/services/card-nest-store';
import { ExportService } from '../../core/services/export.service';
import { ReportsPage } from './reports';

describe('Stats and budget overview periods', () => {
  const exporter = { exportStatistics: vi.fn(), exportStatisticsForCycle: vi.fn() };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [ReportsPage],
      providers: [
        {
          provide: CardNestStore,
          useValue: {
            consolidatedSpending: signal([]),
            walletFinancialEvents: signal([]),
            incomeHistory: signal([]),
            budgetCycleStartDay: signal(25),
            monthlyIncomeMinor: signal(0),
          },
        },
        { provide: ExportService, useValue: exporter },
      ],
    }).overrideComponent(ReportsPage, { set: { template: '' } });
  });

  it('includes empty cycles for fixed presets and exports the same unpaged range', () => {
    const fixture = TestBed.createComponent(ReportsPage);
    const page = fixture.componentInstance;
    page.activeSection.set('OVERVIEW');
    expect(page.availableCycles()).toHaveLength(1);
    for (const [period, count] of [['THREE', 3], ['SIX', 6], ['YEAR', 12]] as const) {
      page.updatePeriodValue(`RANGE:${period}`);
      const cycles = page.selectedReportCycles();
      expect(cycles).toHaveLength(count);
      expect(cycles.map((cycle) => cycle.offset)).toEqual(
        Array.from({ length: count }, (_, index) => count - index - 1),
      );
      expect(cycles.every((cycle) => cycle.startDate.endsWith('-25'))).toBe(true);
      expect(page.trend().map((cycle) => cycle.expense)).toEqual(Array(count).fill(0));
      page.exportPdf();
      expect(exporter.exportStatistics).toHaveBeenLastCalledWith(period, undefined, cycles);
    }
    page.updatePeriodValue('RANGE:ALL');
    expect(page.selectedReportCycles()).toEqual(page.availableCycles());
    fixture.destroy();
  });
});
