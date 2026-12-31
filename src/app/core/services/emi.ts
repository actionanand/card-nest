import { CreditCard, EmiInstallment, EmiPlan, Money } from '../models/domain';
import {
  isTransactionIncludedInStatement,
  offsetStatementDate,
  paymentDueDate,
  statementDateFor,
  toIsoDate,
} from './billing-cycle';

type EmiCard = Pick<
  CreditCard,
  | 'statementDay'
  | 'dueDateMode'
  | 'paymentDueDay'
  | 'daysAfterStatement'
  | 'adjustDueDateOnWeekend'
  | 'excludeStatementDayTransactions'
>;
export type EmiStartMode =
  'THIS_STATEMENT' | 'NEXT_STATEMENT' | 'THIS_MONTH' | 'NEXT_MONTH' | 'PREVIOUS_MONTH' | 'CUSTOM';

export interface EmiBillingCycle {
  readonly statementDate: string;
  readonly dueDate: string;
}

export function eligibleEmiCycles(
  purchaseDate: string,
  today: string,
  card: EmiCard,
  mode: EmiStartMode,
  customMonth: string,
): readonly EmiBillingCycle[] {
  const purchase = new Date(purchaseDate + 'T00:00:00');
  const reference = new Date(today + 'T00:00:00');
  if (
    !Number.isFinite(purchase.getTime()) ||
    toIsoDate(purchase) !== purchaseDate ||
    !Number.isFinite(reference.getTime()) ||
    toIsoDate(reference) !== today
  )
    return [];
  let earliest = statementDateFor(purchase, card.statementDay);
  if (!isTransactionIncludedInStatement(purchaseDate, earliest, card))
    earliest = offsetStatementDate(earliest, card.statementDay, 1);
  const cycle = (statement: Date): EmiBillingCycle => ({
    statementDate: toIsoDate(statement),
    dueDate: toIsoDate(paymentDueDate(statement, card)),
  });
  if (mode === 'THIS_STATEMENT' || mode === 'NEXT_STATEMENT') {
    const current = statementDateFor(reference, card.statementDay);
    const first = current > earliest ? current : earliest;
    return [
      cycle(offsetStatementDate(first, card.statementDay, mode === 'NEXT_STATEMENT' ? 1 : 0)),
    ];
  }
  const offset = mode === 'NEXT_MONTH' ? 1 : mode === 'PREVIOUS_MONTH' ? -1 : 0;
  const month =
    mode === 'CUSTOM'
      ? customMonth
      : toIsoDate(offsetStatementDate(reference, 1, offset)).slice(0, 7);
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(month)) return [];
  const anchor = new Date(month + '-01T00:00:00');
  const lookback =
    card.dueDateMode === 'FIXED_DAY' ? 2 : Math.ceil((card.daysAfterStatement ?? 20) / 28) + 1;
  return Array.from({ length: lookback + 1 }, (_, index) =>
    offsetStatementDate(anchor, card.statementDay, index - lookback),
  )
    .filter((statement) => statement >= earliest)
    .map(cycle)
    .filter((item) => item.dueDate.startsWith(month + '-'));
}

export function monthlyEmi(
  principalMinor: Money,
  annualRateBasisPoints: number,
  months: number,
): Money {
  if (months <= 0) throw new Error('Tenure must be greater than zero.');
  if (annualRateBasisPoints === 0) return Math.round(principalMinor / months);
  const monthlyRate = annualRateBasisPoints / 10_000 / 12;
  const growth = (1 + monthlyRate) ** months;
  return Math.round((principalMinor * monthlyRate * growth) / (growth - 1));
}

export function createEmiSchedule(plan: EmiPlan, card: EmiCard): readonly EmiInstallment[] {
  const installmentMinor = monthlyEmi(
    plan.convertedAmountMinor,
    plan.annualRateBasisPoints,
    plan.tenureMonths,
  );
  const monthlyRate = plan.annualRateBasisPoints / 10_000 / 12;
  let remaining = plan.convertedAmountMinor;
  const start = new Date(plan.startDate + 'T00:00:00');
  if (!Number.isFinite(start.getTime()) || toIsoDate(start) !== plan.startDate)
    throw new Error('Choose a valid EMI start date.');
  const firstStatement = statementDateFor(start, card.statementDay);
  return Array.from({ length: plan.tenureMonths }, (_, index) => {
    const statement = offsetStatementDate(firstStatement, card.statementDay, index);
    const interest = Math.round(remaining * monthlyRate);
    const principal =
      index === plan.tenureMonths - 1
        ? remaining
        : Math.min(remaining, Math.max(0, installmentMinor - interest));
    remaining -= principal;
    return {
      installmentNumber: index + 1,
      statementDate: toIsoDate(statement),
      dueDate: toIsoDate(paymentDueDate(statement, card)),
      principalMinor: principal,
      interestMinor: interest,
      totalMinor: principal + interest,
      remainingPrincipalMinor: remaining,
      paid: false,
    };
  });
}
