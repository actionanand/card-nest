import { UiPreferencesService } from '../../core/services/ui-preferences.service';
import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { CardNestStore } from '../../core/services/card-nest-store';
import {
  formatMoney,
  transactionEffect,
  spendingContribution,
  transactionLabel,
} from '../../core/services/money';
import { netInformationalWalletSpending } from '../../core/services/financial-spending';
import { AppIcon } from '../../shared/app-icon';
import { AppDatePipe } from '../../core/services/date-format.service';
import { CardNetworkLogo } from '../../shared/card-network-logo';
import { CardTransaction } from '../../core/models/domain';
import { calendarDayDifference, DeviceCalendarClock } from '../../core/services/device-date';
import { cardBillingDueDays } from '../../core/services/billing-cycle';

type BreakdownView = 'OUTSTANDING' | 'STATEMENT' | 'UNBILLED';

@Component({
  selector: 'app-dashboard-page',
  imports: [RouterLink, AppIcon, AppDatePipe, CardNetworkLogo],
  templateUrl: './dashboard.html',
  styleUrl: './dashboard.scss',
})
export class DashboardPage {
  private readonly calendarClock = inject(DeviceCalendarClock);
  readonly transactionKind = transactionLabel;
  readonly store = inject(CardNestStore);
  readonly preferences = inject(UiPreferencesService);
  readonly snapshot = this.store.dashboard;
  readonly greeting = computed(() => {
    const hour = new Date().getHours();
    const salutation = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    const name = this.store.profileDisplayName();
    return `${salutation}${name ? `, ${name}` : ''}.`;
  });
  readonly recentTransactions = computed(() => this.store.transactions().slice(0, 4));
  readonly upcomingPayments = computed(() =>
    this.store
      .activeCards()
      .map((card) => {
        const due = this.store.cardBillingDue(card.id);
        return {
          card,
          amount: due.amountMinor,
          dueDate: due.dueDate,
          dueDates: due.dueDates,
          days: cardBillingDueDays(due),
        };
      })
      .filter((payment) => payment.amount > 0)
      .sort((left, right) => (left.days ?? Infinity) - (right.days ?? Infinity)),
  );
  readonly hasBudget = computed(
    () => Number.isFinite(this.store.monthlyBudgetMinor()) && this.store.monthlyBudgetMinor() > 0,
  );
  readonly budgetPercent = computed(() => {
    const spend = this.snapshot().monthlySpendMinor;
    if (!this.hasBudget() || !Number.isFinite(spend)) return 0;
    return Math.max(0, Math.min(100, Math.round((spend / this.store.monthlyBudgetMinor()) * 100)));
  });
  readonly walletSpendingMinor = computed(() => {
    const cycle = this.store.currentIncomePeriod();
    return netInformationalWalletSpending(
      this.store.walletFinancialEvents(),
      cycle.cycleStartDate,
      cycle.cycleEndDate,
    );
  });

  readonly breakdownView = signal<BreakdownView | null>(null);
  readonly ignorePaidDues = signal(true);
  readonly breakdownHelpOpen = signal(false);
  readonly breakdownTitle = computed(() => {
    switch (this.breakdownView()) {
      case 'STATEMENT':
        return 'Statement dues';
      case 'UNBILLED':
        return 'Unbilled';
      case 'OUTSTANDING':
        return 'Total outstanding';
      default:
        return '';
    }
  });
  readonly breakdownDescription = computed(() => {
    switch (this.breakdownView()) {
      case 'STATEMENT':
        return 'The latest generated statement of each card — this cycle’s transactions plus any balance carried forward.';
      case 'UNBILLED':
        return 'Purchases made after the latest statement that will appear on the next bill.';
      case 'OUTSTANDING':
        return 'Everything you currently owe across active cards, billed and unbilled.';
      default:
        return '';
    }
  });
  readonly breakdownTotal = computed(() => {
    switch (this.breakdownView()) {
      case 'STATEMENT':
        return this.snapshot().statementDueMinor;
      case 'UNBILLED':
        return this.snapshot().unbilledMinor;
      case 'OUTSTANDING':
        return this.snapshot().outstandingMinor;
      default:
        return 0;
    }
  });
  readonly breakdownGroups = computed(() => {
    const view = this.breakdownView();
    if (!view) return [];
    const groups = this.store
      .activeCards()
      .map((card) => {
        const transactions =
          view === 'STATEMENT'
            ? this.store.cardStatementTransactions(card.id)
            : view === 'UNBILLED'
              ? this.store.cardUnbilledTransactions(card.id)
              : this.store.cardOutstandingTransactions(card.id);
        const carriedForwardMinor =
          view === 'UNBILLED' ? 0 : this.store.cardCarriedForwardMinor(card.id);
        const activity = transactions.reduce((sum, item) => sum + transactionEffect(item), 0);
        const due = view === 'STATEMENT' ? this.store.cardBillingDue(card.id) : null;
        const subtotal = due?.amountMinor ?? Math.max(0, carriedForwardMinor + activity);
        return {
          card,
          subtotal,
          carriedForwardMinor,
          dueDate: due?.dueDate ?? null,
          dueDates: due?.dueDates ?? [],
          transactions: [...transactions].sort((left, right) =>
            right.transactionDate.localeCompare(left.transactionDate),
          ),
        };
      })
      .filter((group) =>
        this.ignorePaidDues()
          ? group.subtotal > 0
          : group.subtotal > 0 || group.transactions.length > 0,
      );
    if (view === 'STATEMENT') {
      // Nearest payment due date first.
      groups.sort((left, right) => (left.dueDate ?? '').localeCompare(right.dueDate ?? ''));
    }
    return groups;
  });

  readonly statementNearestDue = computed(() =>
    this.breakdownView() === 'STATEMENT'
      ? (this.breakdownGroups().find((group) => group.dueDate)?.dueDate ?? null)
      : null,
  );

  /** Whether a row lowers what is owed (payments, refunds, cashbacks). */
  rowReducesBalance(transaction: CardTransaction): boolean {
    return transactionEffect(transaction) < 0;
  }
  rowAmount(transaction: CardTransaction): string {
    const effect = transactionEffect(transaction);
    return `${effect < 0 ? '+' : '−'}${formatMoney(Math.abs(effect), transaction.currencyCode)}`;
  }
  carriedForwardLabel(minor: number): string {
    return `${minor < 0 ? '+' : '−'}${formatMoney(Math.abs(minor), 'INR')}`;
  }

  /** Largest single spend (charge) in the current breakdown, used to grade highlights. */
  readonly spendMax = computed(() => {
    let max = 0;
    for (const group of this.breakdownGroups()) {
      for (const transaction of group.transactions) {
        const effect = spendingContribution(transaction);
        if (effect > max) max = effect;
      }
    }
    return max;
  });

  /** Grades a spend row relative to the biggest spend in this popup; credits are never graded. */
  spendTier(transaction: CardTransaction): 'high' | 'mid' | null {
    if (!this.store.highlightDashboardSpending()) return null;
    const effect = spendingContribution(transaction);
    if (effect <= 0) return null;
    const max = this.spendMax();
    if (max <= 0) return null;
    const threshold = this.store.spendHighlightThresholdMinor();
    if (max >= threshold) {
      // Only grade spends above the configured minimum, scaled across the qualifying range.
      if (effect < threshold) return null;
      const midpoint = (threshold + max) / 2;
      return effect >= midpoint ? 'high' : 'mid';
    }
    // Everything is below the minimum: fall back to highlighting the largest relatively.
    const ratio = effect / max;
    if (ratio >= 0.66) return 'high';
    if (ratio >= 0.33) return 'mid';
    return null;
  }

  installmentIcon(transaction: CardTransaction): string {
    return transaction.emiPlanId ? 'schedule' : 'repeat';
  }
  installmentBadge(transaction: CardTransaction): string | null {
    if (transaction.emiPlanId && transaction.emiInstallmentNumber) {
      const total =
        transaction.emiTenureMonths ??
        this.store.emiInstallments().filter((item) => item.emiPlanId === transaction.emiPlanId)
          .length;
      return `${transaction.emiInstallmentNumber}/${total || '∞'}`;
    }
    if (transaction.recurringRuleId) {
      const siblings = this.store
        .transactions()
        .filter((item) => item.recurringRuleId === transaction.recurringRuleId)
        .sort(
          (left, right) =>
            left.transactionDate.localeCompare(right.transactionDate) ||
            left.createdAt.localeCompare(right.createdAt),
        );
      const position = Math.max(1, siblings.findIndex((item) => item.id === transaction.id) + 1);
      const limit = this.store
        .recurringRules()
        .find((rule) => rule.id === transaction.recurringRuleId)?.occurrenceLimit;
      return `${position}/${limit ?? '∞'}`;
    }
    return null;
  }

  openBreakdown(view: BreakdownView): void {
    this.breakdownView.set(view);
    this.breakdownHelpOpen.set(false);
  }
  closeBreakdown(): void {
    this.breakdownView.set(null);
  }

  money(value: number, currency = 'INR'): string {
    return formatMoney(value, currency);
  }
  cardName(cardId: string): string {
    return this.store.sourceName(cardId);
  }
  categoryName(categoryId: string): string {
    return this.store.categories().find((item) => item.id === categoryId)?.name ?? 'Other';
  }
  category(categoryId: string) {
    return this.store.categories().find((item) => item.id === categoryId);
  }
  isCredit(type: string): boolean {
    return ['PAYMENT', 'REFUND', 'CASHBACK', 'CREDIT'].includes(type);
  }
  dueTone(days: number | null): 'overdue' | 'urgent' | 'soon' | 'comfortable' {
    if (days === null) return 'comfortable';
    if (days < 0) return 'overdue';
    if (days <= 3) return 'urgent';
    if (days <= 8) return 'soon';
    return 'comfortable';
  }
  dueDays(dateIso: string): number {
    return calendarDayDifference(this.calendarClock.calendar().dateIso, dateIso);
  }
}
