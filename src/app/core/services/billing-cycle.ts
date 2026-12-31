import { CreditCard } from '../models/domain';
import { calendarDayDifference } from './device-date';

function localDate(year: number, month: number, day: number): Date {
  return new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));
}

export function toIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function statementDateFor(reference: Date, statementDay: number): Date {
  const thisMonth = localDate(reference.getFullYear(), reference.getMonth(), statementDay);
  return reference <= thisMonth
    ? thisMonth
    : localDate(reference.getFullYear(), reference.getMonth() + 1, statementDay);
}

export function offsetStatementDate(statement: Date, statementDay: number, months: number): Date {
  return localDate(statement.getFullYear(), statement.getMonth() + months, statementDay);
}

export function previousStatementDate(statementDate: Date, statementDay: number): Date {
  return offsetStatementDate(statementDate, statementDay, -1);
}

export function latestStatementDateFor(reference: Date, statementDay: number): Date {
  const statement = offsetStatementDate(reference, statementDay, 0);
  return toIsoDate(statement) > toIsoDate(reference)
    ? previousStatementDate(statement, statementDay)
    : statement;
}

/** Whether transactions dated on the statement generation day start the next billing cycle. */
export function excludesStatementDayTransactions(
  card: Pick<CreditCard, 'excludeStatementDayTransactions'>,
): boolean {
  return card.excludeStatementDayTransactions !== false;
}

/** Whether a ledger entry has been billed by the supplied statement cycle. */
export function isTransactionIncludedInStatement(
  transactionDate: string,
  statementDate: Date,
  card: Pick<CreditCard, 'excludeStatementDayTransactions'>,
  assignedStatementDate?: string,
): boolean {
  const statementIso = toIsoDate(statementDate);
  if (assignedStatementDate) return assignedStatementDate <= statementIso;
  return excludesStatementDayTransactions(card)
    ? transactionDate < statementIso
    : transactionDate <= statementIso;
}

/** Statement for a ledger entry, including a previously assigned installment cycle. */
export function transactionStatementDate(
  transactionDate: string,
  card: Pick<CreditCard, 'statementDay' | 'excludeStatementDayTransactions'>,
  assignedStatementDate?: string,
): Date {
  if (assignedStatementDate) return new Date(assignedStatementDate + 'T00:00:00');
  const [year, month] = transactionDate.split('-').map(Number);
  const statement = localDate(year, month - 1, card.statementDay);
  return isTransactionIncludedInStatement(transactionDate, statement, card)
    ? statement
    : offsetStatementDate(statement, card.statementDay, 1);
}

export function statementPeriod(reference: Date, statementDay: number): { start: Date; end: Date } {
  const end = statementDateFor(reference, statementDay);
  const previous = previousStatementDate(end, statementDay);
  const start = new Date(previous);
  start.setDate(start.getDate() + 1);
  return { start, end };
}

export function paymentDueDate(
  statementDate: Date,
  card: Pick<
    CreditCard,
    'dueDateMode' | 'paymentDueDay' | 'daysAfterStatement' | 'adjustDueDateOnWeekend'
  >,
): Date {
  let due: Date;
  if (card.dueDateMode === 'DAYS_AFTER_STATEMENT') {
    due = new Date(statementDate);
    due.setDate(due.getDate() + (card.daysAfterStatement ?? 20));
  } else {
    const paymentDueDay = card.paymentDueDay ?? 1;
    const sameMonth = offsetStatementDate(statementDate, paymentDueDay, 0);
    due =
      sameMonth > statementDate ? sameMonth : offsetStatementDate(statementDate, paymentDueDay, 1);
  }
  if (card.dueDateMode === 'DAYS_AFTER_STATEMENT' && card.adjustDueDateOnWeekend) {
    if (due.getDay() === 6) due.setDate(due.getDate() + 2);
    if (due.getDay() === 0) due.setDate(due.getDate() + 1);
  }
  return due;
}

export function daysBetween(from: Date, to: Date): number {
  const start = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const end = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.ceil((end - start) / 86_400_000);
}

export interface CardBillingDue {
  readonly amountMinor: number;
  readonly calendarDate: string;
  readonly statementDate: string | null;
  readonly dueDate: string | null;
  readonly dueDates: readonly string[];
}

/** Rank by the earliest known obligation without assigning the balance to that date. */
export function cardBillingDueDays(billing: CardBillingDue): number | null {
  const earliest = billing.dueDate ?? billing.dueDates[0];
  return earliest ? calendarDayDifference(billing.calendarDate, earliest) : null;
}

export interface GracePeriodBreakdown {
  readonly statementDays: number;
  readonly paymentDays: number;
  readonly totalDays: number;
}

/**
 * Returns the issuer's payment window for one statement. Fixed calendar due dates
 * are retained only as a compatibility path for cards restored from older backups.
 */
export function paymentWindowDays(
  card: Pick<
    CreditCard,
    | 'statementDay'
    | 'dueDateMode'
    | 'paymentDueDay'
    | 'daysAfterStatement'
    | 'adjustDueDateOnWeekend'
  >,
  reference = new Date(),
): number {
  if (card.dueDateMode === 'DAYS_AFTER_STATEMENT') {
    return Math.max(1, card.daysAfterStatement ?? 20);
  }
  const statement = statementDateFor(reference, card.statementDay);
  return Math.max(1, daysBetween(statement, paymentDueDate(statement, card)));
}

export function gracePeriodBreakdown(
  card: Pick<
    CreditCard,
    | 'statementDay'
    | 'dueDateMode'
    | 'paymentDueDay'
    | 'daysAfterStatement'
    | 'adjustDueDateOnWeekend'
  >,
  reference = new Date(),
): GracePeriodBreakdown {
  const statement = statementDateFor(reference, card.statementDay);
  const finalPaymentDate = paymentDueDate(statement, card);
  const statementDays = Math.max(0, daysBetween(reference, statement));
  const paymentDays = Math.max(1, daysBetween(statement, finalPaymentDate));
  return {
    statementDays,
    paymentDays,
    totalDays: Math.max(1, daysBetween(reference, finalPaymentDate)),
  };
}

/** Final date on which a purchase made today would ordinarily need to be paid. */
export function gracePeriodEndDate(
  card: Pick<
    CreditCard,
    | 'statementDay'
    | 'dueDateMode'
    | 'paymentDueDay'
    | 'daysAfterStatement'
    | 'adjustDueDateOnWeekend'
  >,
  reference = new Date(),
): Date {
  return paymentDueDate(statementDateFor(reference, card.statementDay), card);
}

/** Converts the legacy fixed calendar due-date rule to the current issuer window model. */
export function normalizeCardDueDateRule(card: CreditCard, reference = new Date()): CreditCard {
  const needsStatementBoundaryDefault = card.excludeStatementDayTransactions === undefined;
  if (card.dueDateMode === 'DAYS_AFTER_STATEMENT' && !needsStatementBoundaryDefault) return card;
  return {
    ...card,
    excludeStatementDayTransactions: card.excludeStatementDayTransactions ?? true,
    ...(card.dueDateMode === 'DAYS_AFTER_STATEMENT'
      ? {}
      : {
          dueDateMode: 'DAYS_AFTER_STATEMENT' as const,
          paymentDueDay: undefined,
          daysAfterStatement: paymentWindowDays(card, reference),
        }),
  };
}

export function estimatedGracePeriod(
  card: Pick<
    CreditCard,
    | 'statementDay'
    | 'dueDateMode'
    | 'paymentDueDay'
    | 'daysAfterStatement'
    | 'adjustDueDateOnWeekend'
  >,
  reference = new Date(),
): number {
  return gracePeriodBreakdown(card, reference).totalDays;
}
