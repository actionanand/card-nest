import { AppDatePipe, DateFormatService } from '../../core/services/date-format.service';
import { LoadingService, loadingOperation } from '../../core/services/loading.service';
import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { CardNestStore } from '../../core/services/card-nest-store';
import {
  eligiblePaymentMember,
  paymentGroupHistoryCount,
  paymentGroupPaymentCount,
} from '../../core/services/payment-groups';
import { formatMoney, parseMoneyToMinor } from '../../core/services/money';
import { CardTransaction, PaymentGroup } from '../../core/models/domain';
import { ConsumerWalletService } from '../../core/services/consumer-wallet.service';
import { AppSelectPicker } from '../../shared/app-select-picker';
import { PaymentBreakdown, WalletGroupBreakdownEntry } from '../../shared/payment-breakdown';
import { ProfileModal } from '../../shared/profile-modal';
import { ConfirmationDialog } from '../../shared/confirmation-dialog';

interface PaymentMemberChoice {
  readonly key: string;
  readonly id: string;
  readonly kind: 'CARD' | 'WALLET';
  readonly label: string;
  readonly date: string;
  readonly source: string;
  readonly amountMinor: number;
}

function calendarDayOrdinal(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value
    ? timestamp / 86_400_000
    : null;
}

@Component({
  selector: 'app-payment-groups-panel',
  imports: [
    AppDatePipe,
    ReactiveFormsModule,
    AppSelectPicker,
    PaymentBreakdown,
    ProfileModal,
    ConfirmationDialog,
  ],
  template: `
    <app-profile-modal title="Combine Payments" [busy]="busy()" (closed)="closed.emit()">
      <div class="combine-flow">
        @if (!targetEntries().length) {
          <section class="empty-state" aria-labelledby="combine-empty-title">
            <h3 id="combine-empty-title">No recorded purchases are available to combine.</h3>
            <p>Add a real purchase first. Combine Payments never creates a fictional entry.</p>
            <div class="step-actions">
              <button class="btn" type="button" [disabled]="busy()" (click)="closed.emit()">
                Close
              </button>
              <button class="btn btn-primary" type="button" (click)="addTransaction.emit('')">
                Add transaction
              </button>
            </div>
          </section>
        } @else {
          <nav class="steps" aria-label="Combine Payments steps">
            @for (label of stepLabels; track label; let index = $index) {
              <span
                [class.current]="step() === index + 1"
                [attr.aria-current]="step() === index + 1 ? 'step' : null"
              >
                <span>{{ index + 1 }}</span
                >{{ label }}
              </span>
            }
          </nav>
          <p class="step-count" aria-live="polite">Step {{ step() }} of 4</p>
          @if (error()) {
            <p class="form-error" role="alert">{{ error() }}</p>
          }
          @if (step() === 1) {
            <section class="step-body" aria-labelledby="combine-step-title">
              <h3 id="combine-step-title">Select original purchase</h3>
              <app-select-picker
                label="Original purchase or existing payment group"
                [searchable]="true"
                [options]="targets()"
                [value]="target()"
                (valueChange)="chooseTarget($event)"
              />
              @if (target()) {
                <p class="step-note">{{ selectedTargetLabel() }}</p>
              }
            </section>
            <div class="step-actions">
              <button class="btn" type="button" [disabled]="busy()" (click)="closed.emit()">
                Cancel
              </button>
              <button
                class="btn btn-primary"
                type="button"
                [disabled]="!target()"
                (click)="step.set(2)"
              >
                Continue
              </button>
            </div>
          } @else if (step() === 2) {
            <section class="step-body" aria-labelledby="combine-step-title">
              <h3 id="combine-step-title">Select related recorded payments</h3>
              <label
                >Search recorded payments<input
                  type="search"
                  [formControl]="search"
                  placeholder="Merchant, date, amount or source"
              /></label>
              <fieldset>
                <legend>Eligible recorded payments</legend>
                @for (entry of available().slice(0, limit()); track entry.key) {
                  <label class="member"
                    ><input
                      type="checkbox"
                      [checked]="selected().has(entry.key)"
                      [disabled]="!!dateSpanError(entry)"
                      (change)="toggle(entry.key)"
                    />
                    <span
                      >{{ entry.kind === 'WALLET' ? 'Wallet purchase' : entry.label }} ·
                      {{ entry.date | appDate }}<br />{{ entry.source }} ·
                      {{ money(entry.amountMinor) }}
                      @if (dateSpanError(entry); as warning) {
                        <small class="member-warning">{{ warning }}</small>
                      }
                    </span></label
                  >
                } @empty {
                  <p class="step-note">No additional eligible recorded payments are available.</p>
                }
              </fieldset>
              @if (limit() < available().length) {
                <button class="btn" type="button" (click)="limit.set(limit() + 20)">
                  Show more recorded payments
                </button>
              }
              @if (group(); as current) {
                <details class="group-management">
                  <summary>
                    Manage {{ paymentCount(current) }} current payments
                    @if (refundCount(current)) {
                      · {{ refundCount(current) }} refunds in history
                    }
                  </summary>
                  @for (entry of preview().slice(0, memberLimit()); track entry.id) {
                    @if (isCurrentMember(current, entry.id)) {
                      <div class="group-member">
                        <span>{{ entryLabel(entry) }} · {{ money(entryAmount(entry)) }}</span>
                        <button
                          class="btn remove-payment"
                          type="button"
                          [disabled]="busy()"
                          (click)="removeEntry(entry)"
                        >
                          Remove
                        </button>
                      </div>
                    }
                  }
                  @if (memberLimit() < historyCount(current)) {
                    <button class="btn" type="button" (click)="memberLimit.set(memberLimit() + 20)">
                      Show more members
                    </button>
                  }
                  <button
                    class="btn dissolve-group"
                    type="button"
                    [disabled]="busy()"
                    (click)="dissolve()"
                  >
                    Dissolve group, keep every payment
                  </button>
                </details>
              }
            </section>
            <div class="step-actions">
              <button class="btn" type="button" (click)="step.set(1)">Back</button>
              <button class="btn" type="button" [disabled]="busy()" (click)="requestNewPayment()">
                Add new payment
              </button>
              <button
                class="btn btn-primary"
                type="button"
                [disabled]="busy()"
                (click)="reviewGrouping()"
              >
                Review grouping
              </button>
            </div>
          } @else if (step() === 3) {
            <section class="step-body" aria-labelledby="combine-step-title">
              <h3 id="combine-step-title">Review grouping</h3>
              <label>Group title / merchant<input [formControl]="title" maxlength="150" /></label>
              <label
                >Actual bill total (optional)<input [formControl]="bill" inputmode="decimal"
              /></label>
              <app-payment-breakdown [entries]="preview()" [billTotalMinor]="billValue()" />
            </section>
            <div class="step-actions">
              <button class="btn" type="button" (click)="step.set(2)">Back</button>
              <button class="btn btn-primary" type="button" (click)="reviewSave()">
                Continue to save
              </button>
            </div>
          } @else {
            <section class="step-body" aria-labelledby="combine-step-title">
              <h3 id="combine-step-title">Save payment group</h3>
              <p class="step-note">
                {{ previewPaymentCount() }} payments · {{ money(previewTotal()) }} paid
                @if (previewRefundTotal() > 0) {
                  · {{ money(previewRefundTotal()) }} wallet refunds in group history
                }
              </p>
              @for (entry of preview(); track entry.id) {
                <p class="review-entry">
                  {{ entryLabel(entry) }} · {{ money(entryAmount(entry)) }}
                </p>
              }
              <app-payment-breakdown [entries]="preview()" [billTotalMinor]="billValue()" />
              <p class="step-note">
                Grouping existing payments does not create another transaction or debit.
              </p>
            </section>
            <div class="step-actions">
              <button class="btn" type="button" [disabled]="busy()" (click)="step.set(3)">
                Back
              </button>
              <button class="btn" type="button" [disabled]="busy()" (click)="closed.emit()">
                Cancel
              </button>
              <button
                class="btn btn-primary"
                type="button"
                [disabled]="busy() || preview().length < 2"
                (click)="save()"
              >
                {{ busy() ? 'Saving…' : 'Save payment group' }}
              </button>
            </div>
          }
        }
      </div>
      @if (destructiveAction(); as action) {
        <app-confirmation-dialog
          [title]="
            action.kind === 'DISSOLVE' ? 'Dissolve payment group?' : 'Remove payment from group?'
          "
          [message]="
            action.kind === 'DISSOLVE'
              ? 'The group relationship will be deleted. All original payments and refunds remain recorded; no financial balance or transaction will be deleted.'
              : 'Only this payment’s membership in the group will be removed. The original transaction and its financial history remain in the ledger.'
          "
          [confirmLabel]="action.kind === 'DISSOLVE' ? 'Dissolve group' : 'Remove payment'"
          [busy]="busy()"
          [error]="error() || null"
          (confirmed)="confirmDestructiveAction()"
          (cancelled)="cancelDestructiveAction()"
        />
      }
    </app-profile-modal>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .combine-flow {
      display: grid;
      min-width: 0;
      gap: 0.65rem;
    }
    .steps {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 0.35rem;
      padding-bottom: 0.6rem;
      border-bottom: 1px solid var(--line);
    }
    .steps > span {
      display: grid;
      justify-items: center;
      gap: 0.25rem;
      color: var(--muted);
      font-size: 0.68rem;
      text-align: center;
      overflow-wrap: anywhere;
    }
    .steps > span > span {
      display: grid;
      width: 1.65rem;
      aspect-ratio: 1;
      place-items: center;
      border: 1px solid var(--line);
      border-radius: 50%;
    }
    .steps > .current {
      color: var(--accent);
      font-weight: 700;
    }
    .steps > .current > span {
      border-color: var(--accent);
      color: var(--on-accent);
      background: var(--accent);
    }
    .step-count,
    .step-note {
      margin: 0;
      color: var(--muted);
      font-size: 0.82rem;
      overflow-wrap: anywhere;
    }
    .step-body {
      display: grid;
      min-width: 0;
      gap: 0.75rem;
    }
    .step-body h3 {
      margin: 0;
      font-size: 1rem;
    }
    .step-body label {
      display: grid;
      gap: 0.3rem;
    }
    .step-body label.member {
      display: flex;
      align-items: center;
      gap: 0.7rem;
      min-height: 44px;
      padding: 0.45rem 0;
      border-bottom: 1px solid var(--line);
    }
    .step-body label.member span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .step-body label.member input[type='checkbox'] {
      width: 19px;
      min-width: 19px;
      height: 19px;
      min-height: 19px;
      flex: 0 0 19px;
      margin: 0;
      align-self: flex-start;
      accent-color: var(--accent);
    }
    .step-body fieldset {
      display: grid;
      gap: 0.25rem;
      min-width: 0;
      padding: 0.65rem 0.8rem;
      border: 1px solid var(--line);
      border-radius: 0.6rem;
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.6rem;
    }
    .step-actions {
      position: sticky;
      bottom: 0;
      z-index: 1;
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 0.55rem;
      margin-inline: -1rem;
      padding: 0.75rem 1rem max(0.75rem, env(safe-area-inset-bottom));
      border-top: 1px solid var(--line);
      background: var(--surface);
    }
    .step-actions .btn {
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .empty-state {
      display: grid;
      gap: 0.75rem;
      min-width: 0;
    }
    .empty-state h3,
    .empty-state p,
    .review-entry {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .group-management {
      display: grid;
      gap: 0.5rem;
    }
    .group-management summary {
      min-height: 44px;
      align-content: center;
      cursor: pointer;
    }
    .group-member {
      display: flex;
      min-width: 0;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding-block: 0.45rem;
      border-bottom: 1px solid var(--line);
    }
    .group-member > span {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .member-warning {
      display: block;
      margin-top: 0.25rem;
      color: var(--danger);
      font-size: 0.75rem;
    }
    .remove-payment {
      flex: 0 0 auto;
      border-color: var(--danger);
      color: var(--danger);
      background: var(--surface);
    }
    .dissolve-group {
      margin-top: 0.55rem;
      border-color: color-mix(in srgb, #b85b18 45%, var(--line));
      color: var(--ink);
      background: color-mix(in srgb, #e6a14b 22%, var(--surface));
    }
    fieldset {
      min-width: 0;
      border: 1px solid var(--line);
    }
    button {
      min-height: 44px;
    }
    @media (max-width: 24rem) {
      .steps > span {
        font-size: 0.6rem;
      }
      .step-actions {
        justify-content: stretch;
      }
      .step-actions > .btn {
        flex: 1 1 7rem;
      }
    }
  `,
})
export class PaymentGroupsPanel {
  readonly foregroundWork = inject(LoadingService);
  private readonly dates = inject(DateFormatService);
  readonly store = inject(CardNestStore);
  readonly walletService = inject(ConsumerWalletService);
  readonly groupId = input('');
  readonly closed = output<void>();
  readonly addTransaction = output<string>();
  readonly stepLabels = ['Purchase', 'Payments', 'Review', 'Save'];
  readonly step = signal(1);
  readonly target = signal('');
  readonly selected = signal<ReadonlySet<string>>(new Set());
  readonly busy = signal(false);
  readonly error = signal('');
  readonly destructiveAction = signal<
    | { readonly kind: 'REMOVE'; readonly id: string }
    | { readonly kind: 'DISSOLVE'; readonly id: string }
    | null
  >(null);
  readonly limit = signal(20);
  readonly memberLimit = signal(20);
  readonly title = new FormControl('', { nonNullable: true });
  readonly bill = new FormControl('', { nonNullable: true });
  readonly search = new FormControl('', { nonNullable: true });
  private readonly term = signal('');
  readonly money = (value: number) => formatMoney(value, 'INR');
  readonly group = computed(() => {
    const target = this.target();
    const id = target.startsWith('GROUP:') ? target.slice(6) : '';
    return this.store.paymentGroups().find((group) => group.id === id);
  });
  readonly memberChoices = computed<readonly PaymentMemberChoice[]>(() => {
    const groupedCardIds = new Set(this.store.paymentGroups().flatMap((group) => group.memberIds));
    const groupedWalletIds = new Set(
      this.store
        .paymentGroups()
        .flatMap((group) => group.walletMembers.map((member) => member.walletEventId)),
    );
    const cards = this.store
      .transactions()
      .filter((item) => eligiblePaymentMember(item) && !groupedCardIds.has(item.id))
      .map((item) => ({
        key: `CARD:${item.id}`,
        id: item.id,
        kind: 'CARD' as const,
        label: item.merchant || 'Purchase',
        date: item.transactionDate,
        source: this.store.sourceDetail(item.cardId),
        amountMinor: item.amountMinor,
      }));
    const wallets = this.walletService
      .events()
      .filter(
        (event) =>
          event.eventType === 'PURCHASE' &&
          event.balanceDeltaMinor === -event.amountMinor &&
          !groupedWalletIds.has(event.id),
      )
      .map((event) => ({
        key: `WALLET:${event.id}`,
        id: event.id,
        kind: 'WALLET' as const,
        label: event.merchant || 'Wallet purchase',
        date: event.eventDate,
        source: this.walletName(event.walletId),
        amountMinor: event.amountMinor,
      }));
    return [...cards, ...wallets].sort(
      (left, right) => right.date.localeCompare(left.date) || left.key.localeCompare(right.key),
    );
  });
  readonly targets = computed(() => [
    { value: '', label: 'Choose a purchase or existing payment group' },
    ...this.store.paymentGroups().map((group) => ({
      value: `GROUP:${group.id}`,
      label: group.title || 'Payment group',
      detail: `${this.paymentCount(group)} payments${this.refundCount(group) ? ` · ${this.refundCount(group)} refunds` : ''} · ${this.dates.formatTimestampDate(group.createdAt)} · ${this.groupSummary(group)}`,
    })),
    ...this.memberChoices().map((entry) => ({
      value: entry.key,
      label: entry.kind === 'WALLET' ? `${entry.label} · Wallet` : entry.label,
      detail: `${this.dates.format(entry.date)} · ${this.money(entry.amountMinor)} · ${entry.source}`,
    })),
  ]);
  readonly targetEntries = computed(() => this.targets().slice(1));
  readonly available = computed(() =>
    this.memberChoices().filter(
      (entry) =>
        entry.key !== this.target() &&
        `${entry.label} ${entry.date} ${entry.amountMinor / 100} ${entry.source}`
          .toLowerCase()
          .includes(this.term()),
    ),
  );
  dateSpanError(entry: PaymentMemberChoice): string | null {
    return this.dateSpanErrorFor([...this.currentGroupPaymentDates(), entry.date]);
  }
  currentDateSpanError(): string | null {
    return this.selected().size ? this.dateSpanErrorFor(this.currentGroupPaymentDates()) : null;
  }
  private dateSpanErrorFor(dates: readonly string[]): string | null {
    if (!dates.length) return null;
    const ordinals = dates.map(calendarDayOrdinal);
    if (ordinals.some((day) => day === null)) return 'This payment has an invalid event date.';
    const days = ordinals as number[];
    return Math.max(...days) - Math.min(...days) > 1
      ? 'A group can include payments from only two adjacent calendar dates.'
      : null;
  }
  private currentGroupPaymentDates(): string[] {
    const group = this.group();
    const cardIds = new Set(group?.memberIds ?? []);
    const walletIds = new Set(
      group?.walletMembers
        .filter((member) => member.memberKind === 'WALLET_PURCHASE')
        .map((member) => member.walletEventId) ?? [],
    );
    if (!group && this.target().startsWith('CARD:')) cardIds.add(this.target().slice(5));
    if (!group && this.target().startsWith('WALLET:')) walletIds.add(this.target().slice(7));
    for (const key of this.selected()) {
      if (key.startsWith('CARD:')) cardIds.add(key.slice(5));
      else if (key.startsWith('WALLET:')) walletIds.add(key.slice(7));
    }
    return [
      ...this.store
        .transactions()
        .filter((item) => cardIds.has(item.id))
        .map((item) => item.transactionDate),
      ...this.walletService
        .events()
        .filter((event) => walletIds.has(event.id) && event.eventType === 'PURCHASE')
        .map((event) => event.eventDate),
    ];
  }
  readonly preview = computed<readonly (CardTransaction | WalletGroupBreakdownEntry)[]>(() => {
    const group = this.group();
    const keys = new Set([
      ...(group?.memberIds.map((id) => `CARD:${id}`) ?? []),
      ...(group?.walletMembers.map((member) => `WALLET:${member.walletEventId}`) ?? []),
      ...(!group && this.target().startsWith('CARD:') ? [this.target()] : []),
      ...(!group && this.target().startsWith('WALLET:') ? [this.target()] : []),
      ...this.selected(),
    ]);
    return [...keys].flatMap<CardTransaction | WalletGroupBreakdownEntry>((key) => {
      const [kind, id] = key.split(':', 2);
      if (kind === 'CARD') {
        const transaction = this.store.transactions().find((item) => item.id === id);
        return transaction ? [transaction] : [];
      }
      if (kind !== 'WALLET') return [];
      const event = this.walletService.events().find((item) => item.id === id);
      if (!event) return [];
      const member = group?.walletMembers.find((item) => item.walletEventId === event.id);
      return [
        {
          id: event.id,
          kind: member?.memberKind ?? 'WALLET_PURCHASE',
          eventDate: event.eventDate,
          amountMinor: event.amountMinor,
          walletLabel: this.walletName(event.walletId),
          eventLabel:
            event.eventType === 'REVERSAL'
              ? 'Purchase cancellation'
              : event.eventType === 'REFUND'
                ? 'Wallet refund'
                : 'Wallet purchase',
        },
      ];
    });
  });
  readonly previewTotal = computed(() =>
    this.preview().reduce(
      (total, entry) =>
        total + ('kind' in entry && entry.kind === 'WALLET_REFUND' ? 0 : entry.amountMinor),
      0,
    ),
  );
  readonly previewRefundTotal = computed(() =>
    this.preview()
      .filter((entry) => 'kind' in entry && entry.kind === 'WALLET_REFUND')
      .reduce((total, entry) => total + entry.amountMinor, 0),
  );
  readonly previewPaymentCount = computed(
    () =>
      this.preview().length -
      this.preview().filter((entry) => 'kind' in entry && entry.kind === 'WALLET_REFUND').length,
  );
  // The breakdown reads the current form value on Angular's form event turn.
  billValue(): number | null {
    return this.bill.value.trim() ? parseMoneyToMinor(this.bill.value) : null;
  }
  constructor() {
    effect(() => {
      const id = this.groupId();
      untracked(() => this.chooseTarget(id));
    });
    const subscription = this.search.valueChanges.subscribe((value) => {
      this.term.set(value.toLowerCase().trim());
      this.limit.set(20);
    });
    inject(DestroyRef).onDestroy(() => subscription.unsubscribe());
  }
  chooseTarget(id: string): void {
    const existingGroup = this.store.paymentGroups().find((item) => item.id === id);
    const member = this.memberChoices().find((item) => item.id === id);
    this.target.set(existingGroup ? `GROUP:${id}` : (member?.key ?? id));
    this.selected.set(new Set());
    this.step.set(1);
    const group = this.group();
    this.title.setValue(group?.title ?? '');
    this.bill.setValue(group?.billTotalMinor == null ? '' : String(group.billTotalMinor / 100));
  }
  selectedTargetLabel(): string {
    const target = this.targets().find((entry) => entry.value === this.target());
    return target && 'detail' in target ? target.detail : '';
  }
  walletName(walletId: string): string {
    const wallet = this.walletService.wallets().find((item) => item.id === walletId);
    return `Consumer wallet · ${wallet?.nickname || wallet?.customName || wallet?.providerId || 'Archived wallet'}`;
  }
  groupSummary(group: PaymentGroup): string {
    const cardEntries = group.memberIds.flatMap((id) => {
      const item = this.store.transactions().find((entry) => entry.id === id);
      return item
        ? [
            `${item.merchant || 'Purchase'} ${this.money(item.amountMinor)} ${this.store.sourceDetail(item.cardId)}`,
          ]
        : [];
    });
    const walletEntries = group.walletMembers.flatMap((member) => {
      const event = this.walletService.events().find((item) => item.id === member.walletEventId);
      return event
        ? [
            `${member.memberKind === 'WALLET_REFUND' ? 'Refund' : 'Wallet'} ${this.money(event.amountMinor)} ${this.walletName(event.walletId)}`,
          ]
        : [];
    });
    return [...cardEntries, ...walletEntries].join(' · ');
  }
  paymentCount(group: PaymentGroup): number {
    return paymentGroupPaymentCount(group);
  }
  historyCount(group: PaymentGroup): number {
    return paymentGroupHistoryCount(group);
  }
  refundCount(group: PaymentGroup): number {
    return group.walletMembers.filter((member) => member.memberKind === 'WALLET_REFUND').length;
  }
  isCurrentMember(group: PaymentGroup, id: string): boolean {
    return (
      group.memberIds.includes(id) ||
      group.walletMembers.some((member) => member.walletEventId === id)
    );
  }
  entryLabel(entry: CardTransaction | WalletGroupBreakdownEntry): string {
    return 'kind' in entry
      ? `${entry.eventLabel ?? (entry.kind === 'WALLET_REFUND' ? 'Wallet refund' : 'Wallet purchase')} · ${entry.walletLabel} · ${entry.eventDate}`
      : `${entry.merchant || 'Purchase'} · ${this.store.sourceDetail(entry.cardId)} · ${entry.transactionDate}`;
  }
  entryAmount(entry: CardTransaction | WalletGroupBreakdownEntry): number {
    return 'kind' in entry && entry.kind === 'WALLET_REFUND'
      ? -entry.amountMinor
      : entry.amountMinor;
  }
  reviewSave(): void {
    const dateError = this.currentDateSpanError();
    if (dateError) {
      this.error.set(dateError);
      return;
    }
    const bill = this.billValue();
    if (this.bill.value.trim() && bill === null) {
      this.error.set('Enter a valid bill total.');
      return;
    }
    this.error.set('');
    this.step.set(4);
  }
  reviewGrouping(): void {
    if (this.busy()) return;
    const dateError = this.currentDateSpanError();
    if (dateError) {
      this.error.set(dateError);
      return;
    }
    if (this.previewPaymentCount() < 2) {
      this.error.set('Select at least two recorded payments to review this group.');
      return;
    }
    this.error.set('');
    this.step.set(3);
  }
  toggle(id: string): void {
    const member = this.memberChoices().find((item) => item.key === id || item.id === id);
    if (!member) return;
    const dateError = this.dateSpanError(member);
    if (dateError) {
      this.error.set(dateError);
      return;
    }
    this.error.set('');
    const key = member?.key ?? id;
    this.selected.update((ids) => {
      const next = new Set(ids);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  @loadingOperation('Saving payment group…')
  async save(): Promise<void> {
    const dateError = this.currentDateSpanError();
    if (dateError) {
      this.error.set(dateError);
      return;
    }
    await this.run(async () => {
      const bill = this.billValue();
      if (this.bill.value.trim() && bill === null) throw new Error('Enter a valid bill total.');
      const selected = [...this.selected()];
      const cardIds = selected.filter((key) => key.startsWith('CARD:')).map((key) => key.slice(5));
      const walletEventIds = selected
        .filter((key) => key.startsWith('WALLET:'))
        .map((key) => key.slice(7));
      const group = this.group();
      if (group && !selected.length)
        await this.store.updatePaymentGroup(group.id, {
          title: this.title.value,
          billTotalMinor: bill,
        });
      else {
        const target = group?.id ?? this.target();
        if (!target) throw new Error('Select an original purchase.');
        await this.store.combinePayments(
          cardIds,
          target,
          { title: this.title.value, billTotalMinor: bill },
          walletEventIds,
        );
      }
      this.selected.set(new Set());
      this.closed.emit();
    });
  }
  async remove(id: string): Promise<void> {
    await this.run(async () => {
      await this.store.removePaymentMember(id);
      this.selected.set(new Set());
      if (!this.group()) this.chooseTarget('');
    });
  }
  async removeEntry(entry: CardTransaction | WalletGroupBreakdownEntry): Promise<void> {
    if (this.busy()) return;
    this.error.set('');
    this.destructiveAction.set({
      kind: 'REMOVE',
      id: `${'kind' in entry ? 'WALLET' : 'CARD'}:${entry.id}`,
    });
  }
  async dissolve(): Promise<void> {
    const group = this.group();
    if (!group || this.busy()) return;
    this.error.set('');
    this.destructiveAction.set({ kind: 'DISSOLVE', id: group.id });
  }
  cancelDestructiveAction(): void {
    if (this.busy()) return;
    this.destructiveAction.set(null);
    this.error.set('');
  }
  @loadingOperation('Updating payment group…')
  async confirmDestructiveAction(): Promise<void> {
    const action = this.destructiveAction();
    if (!action || this.busy()) return;
    await this.run(async () => {
      await this.store.removePaymentMember(action.id, action.kind === 'DISSOLVE');
      this.destructiveAction.set(null);
      this.selected.set(new Set());
      if (action.kind === 'DISSOLVE' || !this.group()) this.chooseTarget('');
    });
  }
  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await work();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Unable to save grouping.');
    } finally {
      this.busy.set(false);
    }
  }
  requestNewPayment(): void {
    const group = this.group();
    const target = group?.id ?? this.target();
    this.addTransaction.emit(target);
  }
}
