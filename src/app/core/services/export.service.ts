import { Service, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { NativeExport } from './native-export';
import { CardTransaction, ConsumerWalletEvent, SourceTransfer } from '../models/domain';
import { transferLabel } from './source-balance';
import {
  ExportDocument,
  ExportFormat,
  ExportPeriod,
  ExportRow,
  ExportSection,
} from '../models/export';
import { CardNestStore } from './card-nest-store';
import { ConsumerWalletService } from './consumer-wallet.service';
import { formatMoney, spendingContribution, transactionEffect, transactionLabel } from './money';
import {
  netInformationalWalletSpending,
  ConsolidatedSpendingEntry,
  sumConsolidatedSpending,
} from './financial-spending';
import { SnackbarService } from './snackbar.service';

interface StatisticsCycleRange {
  readonly key: string;
  readonly label: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly offset: number;
}

interface ExportRange {
  readonly startDate: string;
  readonly endDate: string;
}

@Service()
export class ExportService {
  private readonly store = inject(CardNestStore);
  private readonly consumerWallets = inject(ConsumerWalletService);
  private readonly snackbar = inject(SnackbarService);

  exportTransactions(
    format: ExportFormat,
    period: ExportPeriod,
    candidates: readonly CardTransaction[],
    sourceId = 'ALL',
    walletEvents: readonly ConsumerWalletEvent[] = [],
  ): void {
    const transactions = this.inPeriod(candidates, period);
    const selectedWalletEvents = this.walletEventsIn(
      walletEvents,
      this.periodRange(period),
      sourceId,
    );
    const transfers = this.transfersIn(this.periodRange(period), sourceId, transactions);
    this.deliverTransactions(
      format,
      transactions,
      transfers,
      this.periodLabel(period),
      `cardnest-transactions-${this.filePeriod(period)}`,
      selectedWalletEvents,
    );
  }

  /**
   * Exports a chosen month or statement. When `scope.range` is supplied (calendar month),
   * own-account movements are selected by that range and source filter directly, so a month
   * containing only transfers still exports them. Without a range (card statement), only the
   * funding transfers linked to the exported payments are included.
   */
  exportTransactionSelection(
    format: ExportFormat,
    candidates: readonly CardTransaction[],
    label: string,
    filePeriod: string,
    scope: { readonly range?: ExportRange; readonly sourceId?: string } = {},
    walletEvents: readonly ConsumerWalletEvent[] = [],
  ): void {
    const selectedWalletEvents = scope.range
      ? this.walletEventsIn(walletEvents, scope.range, scope.sourceId ?? 'ALL')
      : walletEvents;
    const transfers = scope.range
      ? this.transfersIn(scope.range, scope.sourceId ?? 'ALL', candidates)
      : this.linkedFunding(candidates);
    this.deliverTransactions(
      format,
      [...candidates],
      transfers,
      label,
      `cardnest-transactions-${filePeriod}`,
      selectedWalletEvents,
    );
  }

  private deliverTransactions(
    format: ExportFormat,
    candidates: CardTransaction[],
    transferCandidates: readonly SourceTransfer[],
    label: string,
    filename: string,
    walletEvents: readonly ConsumerWalletEvent[] = [],
  ): void {
    const transactions = candidates.sort((left, right) =>
      right.transactionDate.localeCompare(left.transactionDate),
    );
    const transfers = [...transferCandidates].sort((left, right) =>
      `${right.transferDate}${right.transferTime ?? ''}`.localeCompare(
        `${left.transferDate}${left.transferTime ?? ''}`,
      ),
    );
    const financialEntries = this.selectedFinancialEntries(transactions, walletEvents);
    if (format === 'CSV') {
      void this.deliverCsv(
        this.transactionsCsv(transactions, transfers, walletEvents),
        `${filename}.csv`,
        `CardNest transactions - ${label}`,
      );
      return;
    }
    // Transfers move money between the user's own accounts; they never count as spending or income.
    const debits = transactions
      .filter((item) => !(transactionEffect(item) < 0))
      .reduce((sum, item) => sum + item.amountMinor, 0);
    const credits = transactions
      .filter((item) => transactionEffect(item) < 0)
      .reduce((sum, item) => sum + item.amountMinor, 0);
    const document: ExportDocument = {
      title: 'CardNest transaction statement',
      subtitle: label,
      generatedOn: this.generatedOn(),
      summary: [
        { label: 'Transactions', value: String(transactions.length) },
        { label: 'Wallet activities (informational)', value: String(walletEvents.length) },
        {
          label: 'Wallet balance movement (informational)',
          value: this.money(walletEvents.reduce((sum, event) => sum + event.balanceDeltaMinor, 0)),
        },
        { label: 'Spent / charged', value: this.money(debits) },
        { label: 'Payments / credits', value: this.money(credits) },
        { label: 'Net outflow', value: this.money(debits - credits) },
        {
          label: 'Net merchant spending',
          value: this.money(sumConsolidatedSpending(financialEntries)),
        },
        ...(transfers.length
          ? [
              {
                label: 'Transfers & settlements (not spending)',
                value: `${transfers.length} · ${this.money(
                  transfers.reduce((sum, item) => sum + item.amountMinor, 0),
                )}`,
              },
            ]
          : []),
      ],
      sections: [
        ...this.transactionSections(transactions),
        ...(financialEntries.some((entry) => entry.kind !== 'SOURCE_TRANSACTION')
          ? [this.financialContributionSection(financialEntries)]
          : []),
        ...(walletEvents.length ? [this.walletActivitySection(walletEvents)] : []),
        ...(transfers.length ? [this.transferSection(transfers)] : []),
      ],
    };
    void this.deliverPdf(document, `${filename}.pdf`);
  }

  exportStatistics(period: ExportPeriod, selectedCycle?: StatisticsCycleRange): void {
    const cycles = selectedCycle ? [selectedCycle] : this.cycles(period);
    const financialEntries = this.store
      .consolidatedSpending()
      .filter((entry) =>
        cycles.some((cycle) => entry.date >= cycle.startDate && entry.date <= cycle.endDate),
      );
    const totalSpent = sumConsolidatedSpending(financialEntries);
    const cycleRows: ExportRow[] = cycles.map((cycle) => {
      const income =
        this.store
          .incomeHistory()
          .find((item) => item.periodKey === cycle.key || item.cycleStartDate === cycle.startDate)
          ?.amountMinor ?? (cycle.offset === 0 ? this.store.monthlyIncomeMinor() : 0);
      const expense = sumConsolidatedSpending(financialEntries, cycle.startDate, cycle.endDate);
      const remaining = income - expense;
      return {
        state: remaining < 0 ? 'warning' : 'normal',
        cells: [
          cycle.label,
          this.money(income),
          this.money(expense),
          this.money(remaining),
          `${income ? Math.round((remaining / income) * 100) : 0}%`,
        ],
      };
    });
    const totalIncome = cycleRows.reduce(
      (sum, _, index) => sum + this.cycleIncome(cycles[index]),
      0,
    );
    const remaining = totalIncome - totalSpent;
    const categories = this.breakdown(
      financialEntries,
      (item) => this.categoryName(item.categoryId),
      totalSpent,
    );
    const sources = this.breakdown(
      financialEntries,
      (item) => this.store.sourceName(item.sourceId),
      totalSpent,
    );
    const sections: ExportSection[] = [
      {
        title: 'Income and expense by budget cycle',
        headers: ['Cycle', 'Income', 'Expense', 'Remaining', 'Savings rate'],
        rows: cycleRows,
      },
      {
        title: 'Category-wise spending',
        headers: ['Category', 'Spent', 'Share'],
        rows: categories,
      },
      {
        title: 'Spending by card and source',
        headers: ['Payment source', 'Spent', 'Share'],
        rows: sources,
      },
      {
        title: 'Largest expenses',
        headers: ['Date', 'Merchant', 'Category', 'Source', 'Amount'],
        rows: [...financialEntries]
          .sort((left, right) => right.amountMinor - left.amountMinor)
          .slice(0, 15)
          .map((item) => ({
            cells: [
              this.displayDate(item.date),
              item.label,
              this.categoryName(item.categoryId),
              this.store.sourceName(item.sourceId),
              this.money(item.amountMinor),
            ],
          })),
      },
    ];
    const document: ExportDocument = {
      title: 'CardNest spending and budget report',
      subtitle: selectedCycle?.label ?? this.periodLabel(period),
      generatedOn: this.generatedOn(),
      summary: [
        { label: 'Tracked income', value: this.money(totalIncome) },
        { label: 'Expense', value: this.money(totalSpent) },
        {
          label: 'Net wallet spending (informational)',
          value: this.money(
            netInformationalWalletSpending(
              this.store.walletFinancialEvents(),
              cycles[0]?.startDate,
              cycles.at(-1)?.endDate,
            ),
          ),
        },
        { label: 'Remaining', value: this.money(remaining) },
        {
          label: 'Expense / income',
          value: `${totalIncome ? Math.round((totalSpent / totalIncome) * 100) : 0}%`,
        },
      ],
      sections,
    };
    void this.deliverPdf(
      document,
      `cardnest-stats-${selectedCycle?.startDate ?? this.filePeriod(period)}.pdf`,
    );
  }

  exportStatisticsForCycle(cycle: StatisticsCycleRange): void {
    this.exportStatistics('MONTH', cycle);
  }

  exportSpendingAnalysis(
    document: ExportDocument,
    startDate: string,
    endDate: string,
  ): Promise<void> {
    return this.deliverPdf(document, `cardnest-spending-analysis-${startDate}-to-${endDate}.pdf`);
  }

  private transactionSections(transactions: readonly CardTransaction[]): ExportSection[] {
    const groups = new Map<string, CardTransaction[]>();
    for (const transaction of transactions) {
      const key = transaction.transactionDate.slice(0, 7);
      groups.set(key, [...(groups.get(key) ?? []), transaction]);
    }
    return [...groups.entries()]
      .sort(([left], [right]) => right.localeCompare(left))
      .map(([key, items]) => ({
        title: new Date(`${key}-01T12:00:00`).toLocaleDateString('en-IN', {
          month: 'long',
          year: 'numeric',
        }),
        stats: [
          { label: 'Entries', value: String(items.length) },
          {
            label: 'Net',
            value: this.money(items.reduce((sum, item) => sum + transactionEffect(item), 0)),
          },
        ],
        headers: [
          'Date',
          'Transaction',
          'Category',
          'Payment source',
          'Add-On cardholder',
          'Type',
          'Amount',
        ],
        rows: items.map((item) => ({
          state: transactionEffect(item) < 0 ? 'credit' : 'normal',
          cells: [
            this.displayDate(item.transactionDate),
            item.merchant || transactionLabel(item),
            this.categoryName(item.categoryId),
            this.store.sourceName(item.cardId),
            this.addOnCardholder(item),
            transactionLabel(item),
            `${transactionEffect(item) < 0 ? '+' : '-'}${this.money(item.amountMinor)}`,
          ],
        })),
      }));
  }

  private transferSection(transfers: readonly SourceTransfer[]): ExportSection {
    return {
      title: 'Transfers & settlements (not spending)',
      stats: [{ label: 'Entries', value: String(transfers.length) }],
      headers: ['Date / time', 'Movement', 'From', 'To / purpose', 'Reference', 'Amount'],
      rows: transfers.map((transfer) => ({
        cells: [
          `${this.displayDate(transfer.transferDate)}${
            transfer.transferTime ? ` ${transfer.transferTime.slice(0, 5)}` : ''
          }`,
          transfer.description || transferLabel(transfer.kind),
          this.transferFrom(transfer),
          this.transferTo(transfer),
          transfer.reference ?? '',
          this.money(transfer.amountMinor),
        ],
      })),
    };
  }

  private addOnCardholder(transaction: CardTransaction): string {
    if (!transaction.addOnCardId) return '';
    const card = (this.store.cards?.() ?? []).find((item) => item.id === transaction.cardId);
    const profile = card?.addOnProfiles?.find((item) => item.id === transaction.addOnCardId);
    if (!profile || !card) return '';
    return `${profile.name} · ${profile.relationship ?? 'Other'} · ${(profile.network ?? card.network).replaceAll('_', ' ')}${profile.lastDigits ? ` · •••• ${profile.lastDigits}` : ''}`;
  }

  private transferFrom(transfer: SourceTransfer): string {
    return `${this.store.sourceName(transfer.fromSourceId)} (${this.store.sourceDetail(transfer.fromSourceId)})`;
  }

  private transferTo(transfer: SourceTransfer): string {
    if (transfer.toSourceId) {
      return `${this.store.sourceName(transfer.toSourceId)} (${this.store.sourceDetail(transfer.toSourceId)})`;
    }
    if (transfer.cardId)
      return `${transferLabel(transfer.kind)}: ${this.store.sourceName(transfer.cardId)}`;
    return transferLabel(transfer.kind);
  }

  private transactionsCsv(
    transactions: readonly CardTransaction[],
    transfers: readonly SourceTransfer[],
    walletEvents: readonly ConsumerWalletEvent[] = [],
  ): string {
    const rows: readonly (readonly string[])[] = [
      [
        'Date',
        'Time',
        'Transaction',
        'Type',
        'Category',
        'Payment source / From',
        'Add-On cardholder',
        'Institution / card / To or purpose',
        'Amount',
        'Direction',
        'Currency',
        'Notes',
        'Payment group ID',
        'Activity ID',
        'Source type',
        'Source name',
        'Activity type',
        'Wallet balance effect',
        'Consolidated expense contribution',
        'Original purchase ID',
      ],
      ...transactions.map((item) => [
        item.transactionDate,
        item.transactionTime ?? '',
        item.merchant ?? '',
        transactionLabel(item),
        this.categoryName(item.categoryId),
        this.store.sourceName(item.cardId),
        this.addOnCardholder(item),
        this.store.sourceDetail(item.cardId),
        (item.amountMinor / 100).toFixed(2),
        transactionEffect(item) < 0 ? 'Credit' : 'Debit',
        item.currencyCode,
        item.notes ?? '',
        item.splitGroupId ?? '',
        item.id,
        (this.store.cards?.() ?? []).some((card) => card.id === item.cardId)
          ? 'Card'
          : 'Payment source',
        this.store.sourceName(item.cardId),
        transactionLabel(item),
        '',
        (spendingContribution(item) / 100).toFixed(2),
        item.relatedTransactionId ?? '',
      ]),
      ...transfers.map((transfer) => [
        transfer.transferDate,
        transfer.transferTime ?? '',
        transfer.description || transferLabel(transfer.kind),
        transferLabel(transfer.kind),
        'Transfer / settlement (not spending)',
        this.transferFrom(transfer),
        '',
        this.transferTo(transfer),
        (transfer.amountMinor / 100).toFixed(2),
        'Transfer',
        transfer.currencyCode,
        transfer.reference ? `Ref ${transfer.reference}` : '',
        '',
        transfer.id,
        'Own-account transfer',
        this.store.sourceName(transfer.fromSourceId),
        transferLabel(transfer.kind),
        '',
        '0.00',
        '',
      ]),
      ...walletEvents.map((event) => [
        event.eventDate,
        event.eventTime ?? '',
        event.merchant ?? event.refundReason ?? this.walletEventLabel(event),
        this.walletEventLabel(event),
        this.categoryName(event.categoryId ?? ''),
        'Consumer Wallet',
        '',
        this.walletName(event.walletId),
        (event.amountMinor / 100).toFixed(2),
        event.balanceDeltaMinor >= 0 ? 'Wallet credit' : 'Wallet debit',
        'INR',
        event.notes ?? event.memo ?? '',
        this.walletPaymentGroupId(event.id),
        event.id,
        'Consumer Wallet',
        this.walletName(event.walletId),
        this.walletEventLabel(event),
        `${event.balanceDeltaMinor >= 0 ? '+' : '-'}${(Math.abs(event.balanceDeltaMinor) / 100).toFixed(2)}`,
        '0.00',
        event.reversalOfEventId ?? '',
      ]),
      ...this.selectedFinancialEntries(transactions, walletEvents)
        .filter((entry) => entry.kind !== 'SOURCE_TRANSACTION')
        .map((entry) => [
          entry.date,
          '',
          entry.label,
          entry.kind === 'UPI_LITE_EXPENSE_REVERSAL'
            ? 'Funded-principal expense reversal'
            : 'Retained wallet-load expense',
          this.categoryName(entry.categoryId),
          this.store.sourceName(entry.sourceId),
          '',
          this.store.sourceDetail(entry.sourceId),
          (Math.abs(entry.amountMinor) / 100).toFixed(2),
          entry.amountMinor < 0 ? 'Expense reversal' : 'Debit',
          'INR',
          '',
          '',
          entry.walletEventId ?? entry.id,
          entry.kind,
          this.store.sourceName(entry.sourceId),
          entry.label,
          '',
          (entry.amountMinor / 100).toFixed(2),
          '',
        ]),
    ];
    return `\uFEFF${rows.map((row) => row.map((cell) => this.csvCell(cell)).join(',')).join('\r\n')}`;
  }

  private walletEventsIn(
    events: readonly ConsumerWalletEvent[],
    range: ExportRange | null,
    sourceId: string,
  ): ConsumerWalletEvent[] {
    return events.filter(
      (event) =>
        (!range || (event.eventDate >= range.startDate && event.eventDate <= range.endDate)) &&
        (sourceId === 'ALL' ||
          sourceId === `consumer-wallet:${event.walletId}` ||
          sourceId === event.fundingSourceId ||
          sourceId === event.returnSourceId),
    );
  }

  private selectedFinancialEntries(
    transactions: readonly CardTransaction[],
    walletEvents: readonly ConsumerWalletEvent[],
  ): readonly ConsolidatedSpendingEntry[] {
    const transactionIds = new Set(transactions.map((item) => item.id));
    const walletEventIds = new Set(walletEvents.map((item) => item.id));
    return this.store
      .consolidatedSpending()
      .filter((entry) =>
        entry.kind === 'SOURCE_TRANSACTION'
          ? !!entry.sourceTransactionId && transactionIds.has(entry.sourceTransactionId)
          : !!entry.walletEventId && walletEventIds.has(entry.walletEventId),
      );
  }

  private walletActivitySection(events: readonly ConsumerWalletEvent[]): ExportSection {
    const ordered = [...events].sort(
      (left, right) =>
        right.eventDate.localeCompare(left.eventDate) ||
        (right.eventTime ?? '').localeCompare(left.eventTime ?? '') ||
        right.id.localeCompare(left.id),
    );
    return {
      title: 'Consumer wallet activity (balance movement; wallet spending is informational)',
      stats: [
        { label: 'Entries', value: String(ordered.length) },
        {
          label: 'Net wallet balance movement',
          value: this.money(ordered.reduce((total, event) => total + event.balanceDeltaMinor, 0)),
        },
        {
          label: 'Net wallet spending (informational)',
          value: this.money(netInformationalWalletSpending(ordered)),
        },
        { label: 'Additional consolidated expense', value: this.money(0) },
      ],
      headers: [
        'Date / time',
        'Activity',
        'Wallet',
        'Category',
        'Amount',
        'Balance effect',
        'Consolidated expense',
        'Original purchase',
        'Payment group',
      ],
      rows: ordered.map((event) => ({
        state: event.balanceDeltaMinor > 0 ? 'credit' : 'normal',
        cells: [
          `${this.displayDate(event.eventDate)}${event.eventTime ? ` ${event.eventTime.slice(0, 5)}` : ''}`,
          event.merchant ?? event.refundReason ?? this.walletEventLabel(event),
          this.walletName(event.walletId),
          this.categoryName(event.categoryId ?? ''),
          this.money(event.amountMinor),
          `${event.balanceDeltaMinor >= 0 ? '+' : '-'}${this.money(Math.abs(event.balanceDeltaMinor))}`,
          this.money(0),
          event.reversalOfEventId ?? '',
          this.walletPaymentGroupId(event.id),
        ],
      })),
    };
  }

  private financialContributionSection(
    entries: readonly ConsolidatedSpendingEntry[],
  ): ExportSection {
    const supplemental = entries.filter((entry) => entry.kind !== 'SOURCE_TRANSACTION');
    return {
      title: 'Wallet-derived consolidated expense contributions',
      stats: [
        { label: 'Entries', value: String(supplemental.length) },
        {
          label: 'Net contribution',
          value: this.money(sumConsolidatedSpending(supplemental)),
        },
      ],
      headers: [
        'Date',
        'Classification',
        'Source',
        'Category',
        'Expense contribution',
        'Linked record',
      ],
      rows: supplemental.map((entry) => ({
        state: entry.amountMinor < 0 ? 'credit' : 'normal',
        cells: [
          this.displayDate(entry.date),
          entry.label,
          this.store.sourceName(entry.sourceId),
          this.categoryName(entry.categoryId),
          this.money(entry.amountMinor),
          entry.walletEventId ?? entry.sourceTransactionId ?? entry.id,
        ],
      })),
    };
  }

  private walletName(walletId: string): string {
    const wallet = this.consumerWallets.wallets().find((item) => item.id === walletId);
    return wallet?.nickname || wallet?.customName || wallet?.providerId || 'Consumer wallet';
  }

  private walletPaymentGroupId(walletEventId: string): string {
    return (
      this.store
        .paymentGroups?.()
        .find((group) =>
          group.walletMembers.some((member) => member.walletEventId === walletEventId),
        )?.id ?? ''
    );
  }

  private walletEventLabel(event: ConsumerWalletEvent): string {
    if (event.eventType === 'PURCHASE') return 'Wallet purchase';
    if (event.eventType === 'REFUND') return 'Wallet refund';
    if (event.eventType === 'REVERSAL') return 'Purchase cancellation';
    if (event.eventType === 'UPI_LITE_RETURN') return 'UPI Lite return to Bank';
    return event.eventType.replaceAll('_', ' ').toLowerCase();
  }

  /**
   * Own-account movements selected by the requested range and source filter directly (not by
   * the dates of exported purchases), plus funding linked to any exported payment. Each
   * transfer appears once.
   */
  private transfersIn(
    range: ExportRange | null,
    sourceId: string,
    transactions: readonly CardTransaction[],
  ): readonly SourceTransfer[] {
    const selected = new Map<string, SourceTransfer>();
    for (const transfer of this.store.transfers()) {
      const inRange =
        !range ||
        (transfer.transferDate >= range.startDate && transfer.transferDate <= range.endDate);
      const matchesSource =
        sourceId === 'ALL' ||
        transfer.fromSourceId === sourceId ||
        transfer.toSourceId === sourceId ||
        transfer.cardId === sourceId;
      if (inRange && matchesSource) selected.set(transfer.id, transfer);
    }
    for (const transfer of this.linkedFunding(transactions)) selected.set(transfer.id, transfer);
    return [...selected.values()];
  }

  private linkedFunding(transactions: readonly CardTransaction[]): readonly SourceTransfer[] {
    const ids = new Set(transactions.map((item) => item.id));
    return this.store
      .transfers()
      .filter(
        (transfer) => !!transfer.paymentTransactionId && ids.has(transfer.paymentTransactionId),
      );
  }

  private breakdown(
    transactions: readonly ConsolidatedSpendingEntry[],
    nameFor: (transaction: ConsolidatedSpendingEntry) => string,
    total: number,
  ): ExportRow[] {
    const amounts = new Map<string, number>();
    for (const transaction of transactions) {
      const name = nameFor(transaction);
      amounts.set(name, (amounts.get(name) ?? 0) + transaction.amountMinor);
    }
    return [...amounts.entries()]
      .sort(([, left], [, right]) => right - left)
      .map(([name, amount]) => ({
        cells: [name, this.money(amount), `${total ? Math.round((amount / total) * 100) : 0}%`],
      }));
  }

  private async deliverPdf(document: ExportDocument, filename: string): Promise<void> {
    if (this.isAndroid()) {
      await this.nativeExport(
        () =>
          NativeExport.exportPdf({
            filename,
            content: JSON.stringify(document),
            title: document.title,
          }),
        'PDF',
      );
      return;
    }
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      this.snackbar.show('Allow pop-ups to create the PDF.', 'WARNING');
      return;
    }
    printWindow.document.write(this.documentHtml(document));
    printWindow.document.close();
    window.setTimeout(() => printWindow.print(), 350);
    this.snackbar.show('PDF opened. Choose Save as PDF in the print dialog.');
  }

  private async deliverCsv(content: string, filename: string, title: string): Promise<void> {
    if (this.isAndroid()) {
      await this.nativeExport(() => NativeExport.exportCsv({ filename, content, title }), 'CSV');
      return;
    }
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    this.snackbar.show('CSV downloaded.');
  }

  private async nativeExport(
    operation: () => Promise<{ path: string }>,
    kind: 'PDF' | 'CSV',
  ): Promise<void> {
    this.snackbar.show(`Preparing ${kind} export.`, 'INFO');
    try {
      await Promise.race([
        operation(),
        new Promise<never>((_, reject) =>
          window.setTimeout(() => reject(new Error('Export timed out')), 30000),
        ),
      ]);
      this.snackbar.show(`${kind} saved to Downloads. You can also share it now.`);
    } catch {
      this.snackbar.show(`Unable to export ${kind}.`, 'WARNING');
    }
  }

  private documentHtml(report: ExportDocument): string {
    const sections = report.sections
      .map(
        (section) =>
          `<section><div class="section-title"><h2>${this.html(section.title)}</h2>${
            section.stats?.length
              ? `<p>${section.stats.map((item) => `${this.html(item.label)}: <strong>${this.html(item.value)}</strong>`).join(' &nbsp; ')}</p>`
              : ''
          }</div><table><thead><tr>${section.headers.map((header) => `<th>${this.html(header)}</th>`).join('')}</tr></thead><tbody>${
            section.rows.length
              ? section.rows
                  .map(
                    (row) =>
                      `<tr class="${row.state ?? 'normal'}">${row.cells.map((cell) => `<td>${this.html(cell)}</td>`).join('')}</tr>`,
                  )
                  .join('')
              : `<tr><td colspan="${section.headers.length}">No data in this period.</td></tr>`
          }</tbody></table></section>`,
      )
      .join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${this.html(report.title)}</title><style>
@page{size:A4 portrait;margin:12mm}*{box-sizing:border-box}body{margin:0;color:#14271e;font:8.5px/1.35 Arial,sans-serif}.brand{padding-bottom:12px;border-bottom:3px solid #28684e}.brand h1{margin:0;font:700 21px Georgia,serif}.brand p{margin:4px 0 0;color:#587066}.summary{display:grid;grid-template-columns:repeat(2,1fr);gap:7px;margin:12px 0}.summary div{padding:9px;border:1px solid #d8e2dc;border-radius:8px;background:#f5f8f5}.summary strong{display:block;color:#28684e;font-size:13px}.summary span{color:#587066}section{margin:13px 0;break-inside:auto}.section-title{display:flex;align-items:end;justify-content:space-between;gap:10px;margin-bottom:5px}.section-title h2{margin:0;font:700 14px Georgia,serif}.section-title p{margin:0;color:#587066}table{width:100%;border-collapse:collapse;table-layout:fixed}th{padding:6px 4px;background:#28684e;color:#fff;text-align:left}td{padding:5px 4px;border-bottom:1px solid #dfe7e2;overflow-wrap:anywhere}tr:nth-child(even) td{background:#f5f8f5}tr.credit td:last-child{color:#197447;font-weight:700}tr.warning td{color:#a1342e}.footer{margin-top:16px;padding-top:7px;border-top:1px solid #d8e2dc;color:#587066;text-align:center}thead{display:table-header-group}@media print{section{break-inside:auto}}
</style></head><body><header class="brand"><h1>${this.html(report.title)}</h1><p>${this.html(report.subtitle)} &middot; Generated ${this.html(report.generatedOn)}</p></header><div class="summary">${report.summary.map((item) => `<div><strong>${this.html(item.value)}</strong><span>${this.html(item.label)}</span></div>`).join('')}</div>${sections}<footer class="footer">CardNest &middot; Private, local-first money tracking</footer></body></html>`;
  }

  private inPeriod(
    transactions: readonly CardTransaction[],
    period: ExportPeriod,
  ): CardTransaction[] {
    const range = this.periodRange(period);
    return transactions.filter(
      (item) =>
        !range ||
        (item.transactionDate >= range.startDate && item.transactionDate <= range.endDate),
    );
  }

  private periodRange(period: ExportPeriod): { startDate: string; endDate: string } | null {
    if (period === 'ALL') return null;
    const count = this.periodCount(period);
    const first = this.cycle(count - 1);
    const last = this.cycle(0);
    return { startDate: first.startDate, endDate: last.endDate };
  }

  private cycles(period: ExportPeriod) {
    const count = period === 'ALL' ? this.allRecordedCycleCount() : this.periodCount(period);
    return Array.from({ length: count }, (_, index) => this.cycle(count - index - 1));
  }

  private cycle(offset: number) {
    const startDay = this.store.budgetCycleStartDay();
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), startDay, 12);
    if (now.getDate() < startDay) start.setMonth(start.getMonth() - 1);
    start.setMonth(start.getMonth() - offset);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, startDay - 1, 12);
    return {
      offset,
      key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
      label: `${this.shortDate(start)} - ${this.shortDate(end)}`,
      startDate: this.localDate(start),
      endDate: this.localDate(end),
    };
  }

  private cycleIncome(cycle: ReturnType<ExportService['cycle']>): number {
    return (
      this.store
        .incomeHistory()
        .find((item) => item.periodKey === cycle.key || item.cycleStartDate === cycle.startDate)
        ?.amountMinor ?? (cycle.offset === 0 ? this.store.monthlyIncomeMinor() : 0)
    );
  }

  private periodCount(period: Exclude<ExportPeriod, 'ALL'>): number {
    return { MONTH: 1, THREE: 3, SIX: 6, YEAR: 12 }[period];
  }

  private allRecordedCycleCount(): number {
    const current = this.cycle(0);
    const dates = [
      ...this.store.consolidatedSpending().map((item) => item.date),
      ...this.store.walletFinancialEvents().map((item) => item.eventDate),
      ...this.store.incomeHistory().map((item) => item.cycleStartDate),
    ].sort();
    const earliest = dates[0];
    if (!earliest) return 1;
    const earliestDate = new Date(`${earliest}T12:00:00`);
    const startDay = this.store.budgetCycleStartDay();
    const earliestCycleStart = new Date(
      earliestDate.getFullYear(),
      earliestDate.getMonth(),
      startDay,
      12,
    );
    if (earliestDate.getDate() < startDay)
      earliestCycleStart.setMonth(earliestCycleStart.getMonth() - 1);
    const currentDate = new Date(`${current.startDate}T12:00:00`);
    const months =
      (currentDate.getFullYear() - earliestCycleStart.getFullYear()) * 12 +
      currentDate.getMonth() -
      earliestCycleStart.getMonth();
    return Math.max(1, months + 1);
  }

  private periodLabel(period: ExportPeriod): string {
    if (period === 'ALL') return 'All recorded transactions';
    const range = this.periodRange(period);
    return range
      ? `${this.displayDate(range.startDate)} - ${this.displayDate(range.endDate)}`
      : 'All recorded transactions';
  }

  private filePeriod(period: ExportPeriod): string {
    return period.toLocaleLowerCase();
  }

  private money(value: number): string {
    return formatMoney(value, 'INR');
  }

  private categoryName(categoryId: string): string {
    return this.store.categories().find((item) => item.id === categoryId)?.name ?? 'Other';
  }

  private displayDate(value: string): string {
    return new Date(`${value}T12:00:00`).toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  private shortDate(value: Date): string {
    return value.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  }

  private localDate(date: Date): string {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  private generatedOn(): string {
    return new Date().toLocaleString('en-IN', { dateStyle: 'long', timeStyle: 'short' });
  }

  private csvCell(value: string): string {
    return `"${value.replaceAll('"', '""')}"`;
  }

  private html(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  private isAndroid(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  }
}
