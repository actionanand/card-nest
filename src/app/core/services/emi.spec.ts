import { EmiPlan } from '../models/domain';
import { createEmiSchedule, eligibleEmiCycles, monthlyEmi } from './emi';

describe('EMI calculations', () => {
  it('splits a no-cost EMI without losing minor units', () => {
    const plan: EmiPlan = {
      id: 'emi',
      transactionId: 'tx',
      cardId: 'card',
      convertedAmountMinor: 10000,
      remainingPurchaseMinor: 0,
      tenureMonths: 3,
      annualRateBasisPoints: 0,
      interestType: 'NO_COST',
      processingFeeMinor: 0,
      taxMinor: 0,
      startDate: '2026-07-14',
      status: 'ACTIVE',
    };
    const schedule = createEmiSchedule(plan, {
      statementDay: 15,
      dueDateMode: 'DAYS_AFTER_STATEMENT',
      daysAfterStatement: 20,
      adjustDueDateOnWeekend: false,
    });
    expect(schedule.map((item) => item.principalMinor)).toEqual([3333, 3333, 3334]);
    expect(schedule.at(-1)?.remainingPrincipalMinor).toBe(0);
  });

  it('uses the reducing-balance formula for standard EMI', () => {
    expect(monthlyEmi(3000000, 1400, 12)).toBe(269361);
  });

  it('rejects invalid tenure', () => {
    expect(() => monthlyEmi(10000, 1000, 0)).toThrow();
  });
});

describe('EMI billing cycles', () => {
  const card = {
    statementDay: 20,
    dueDateMode: 'DAYS_AFTER_STATEMENT' as const,
    daysAfterStatement: 15,
    adjustDueDateOnWeekend: false,
  };
  const cycles = (mode: Parameters<typeof eligibleEmiCycles>[3], month = '') =>
    eligibleEmiCycles('2026-10-12', '2026-12-10', card, mode, month);

  it('resolves statement and payment month choices independently across the year boundary', () => {
    expect(cycles('THIS_STATEMENT')).toEqual([
      { statementDate: '2026-12-20', dueDate: '2027-01-04' },
    ]);
    expect(cycles('NEXT_STATEMENT')).toEqual([
      { statementDate: '2027-01-20', dueDate: '2027-02-04' },
    ]);
    expect(cycles('THIS_MONTH')).toEqual([{ statementDate: '2026-11-20', dueDate: '2026-12-05' }]);
    expect(cycles('NEXT_MONTH')).toEqual(cycles('THIS_STATEMENT'));
    expect(cycles('PREVIOUS_MONTH')).toEqual([
      { statementDate: '2026-10-20', dueDate: '2026-11-04' },
    ]);
    expect(cycles('CUSTOM', '2027-02')).toEqual(cycles('NEXT_STATEMENT'));
    expect(cycles('CUSTOM', '2026-09')).toEqual([]);
  });

  it('handles the purchase cutoff and exposes both eligible cycles when a month has two due dates', () => {
    expect(eligibleEmiCycles('2026-12-20', '2026-12-18', card, 'THIS_STATEMENT', '')).toEqual([
      { statementDate: '2027-01-20', dueDate: '2027-02-04' },
    ]);
    expect(
      eligibleEmiCycles(
        '2026-12-20',
        '2026-12-18',
        {
          ...card,
          excludeStatementDayTransactions: false,
        },
        'THIS_STATEMENT',
        '',
      ),
    ).toEqual(cycles('THIS_STATEMENT'));
    const earlyDay = { ...card, statementDay: 1, daysAfterStatement: 30 };
    expect(eligibleEmiCycles('2028-01-01', '2028-03-10', earlyDay, 'THIS_MONTH', '')).toEqual([
      { statementDate: '2028-02-01', dueDate: '2028-03-02' },
      { statementDate: '2028-03-01', dueDate: '2028-03-31' },
    ]);
  });

  it.each([29, 30, 31])('clamps billing day %d without skipping leap February', (statementDay) => {
    const plan = {
      id: 'synthetic',
      transactionId: 'purchase',
      cardId: 'card',
      convertedAmountMinor: 300001,
      remainingPurchaseMinor: 0,
      tenureMonths: 3,
      annualRateBasisPoints: 1200,
      interestType: 'STANDARD',
      processingFeeMinor: 0,
      taxMinor: 0,
      startDate: '2028-01-01',
      status: 'ACTIVE',
    } satisfies EmiPlan;
    const schedule = createEmiSchedule(plan, {
      ...card,
      statementDay,
      adjustDueDateOnWeekend: true,
    });
    expect(schedule.map(({ statementDate }) => statementDate)).toEqual([
      '2028-01-' + statementDay,
      '2028-02-29',
      '2028-03-' + statementDay,
    ]);
    expect(schedule.reduce((sum, row) => sum + row.principalMinor, 0)).toBe(
      plan.convertedAmountMinor,
    );
    expect(
      schedule.every(
        (row) => !row.paid && row.totalMinor === row.principalMinor + row.interestMinor,
      ),
    ).toBe(true);
  });
});
