import { DestroyRef, Injector, Service, afterNextRender, computed, signal } from '@angular/core';
import {
  Navigation,
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  NavigationStart,
  Router,
} from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

interface LoadingOperation {
  readonly message: string;
  readonly blocksBack: boolean;
  readonly navigationId?: number;
  readonly cancel?: () => void;
}

const SLOW_OPERATION_MS = 10_000;

const PAGE_LABELS: Readonly<Record<string, string>> = {
  '': 'overview',
  cards: 'cards',
  transactions: 'transactions',
  sources: 'accounts',
  wallets: 'wallets',
  loans: 'loans and EMIs',
  reports: 'reports',
  'category-spending': 'spending',
  'card-benefits': 'card benefits',
  'card-usage': 'card usage',
  'bank-activity': 'bank activity',
  'parking-memo': 'Parking Memo',
  utilities: 'utilities',
  settings: 'settings',
  payables: 'payables',
  reminders: 'reminders',
  categories: 'categories',
};

@Service()
export class LoadingService {
  private readonly operations = signal<ReadonlyMap<symbol, LoadingOperation>>(new Map());
  private readonly waitingNavigations = signal<ReadonlySet<number>>(new Set());
  private readonly slowOperations = signal<ReadonlySet<symbol>>(new Set());
  private readonly blockingOperations = computed(() =>
    [...this.operations()].filter(
      ([, { navigationId }]) =>
        navigationId === undefined || !this.waitingNavigations().has(navigationId),
    ),
  );
  readonly message = computed(() => this.blockingOperations().at(-1)?.[1].message ?? '');
  readonly active = computed(() => this.blockingOperations().length > 0);
  readonly blocksBack = computed(() =>
    this.blockingOperations().some(([, item]) => item.blocksBack),
  );
  private readonly stalledOperation = computed(() =>
    this.blockingOperations()
      .filter(([token]) => this.slowOperations().has(token))
      .at(-1),
  );
  private readonly recoveryToken = signal<symbol | null>(null);
  readonly takingLonger = computed(() => this.stalledOperation() !== undefined);
  readonly recoveryOpen = computed(() => this.recoveryToken() === this.stalledOperation()?.[0]);

  showRecovery(): void {
    this.recoveryToken.set(this.stalledOperation()?.[0] ?? null);
  }

  keepWaiting(): void {
    this.recoveryToken.set(null);
  }
  readonly canCancelNavigation = computed(
    () => !!this.blockingOperations().at(-1)?.[1].cancel && !this.blocksBack(),
  );

  cancelNavigation(): void {
    if (this.canCancelNavigation()) this.blockingOperations().at(-1)?.[1].cancel?.();
  }

  readonly starting = signal(false);
  ready: Promise<void> = Promise.resolve();

  begin(
    message: string,
    blocksBack = true,
    navigationId?: number,
    cancel?: () => void,
  ): () => void {
    const token = Symbol(message);
    this.operations.update((operations) =>
      new Map(operations).set(token, { message, blocksBack, navigationId, cancel }),
    );
    const timer = globalThis.setTimeout(() => {
      this.slowOperations.update((slow) => new Set(slow).add(token));
    }, SLOW_OPERATION_MS);
    return () => {
      globalThis.clearTimeout(timer);
      if (this.recoveryToken() === token) this.keepWaiting();
      this.slowOperations.update((slow) => {
        if (!slow.has(token)) return slow;
        const remaining = new Set(slow);
        remaining.delete(token);
        return remaining;
      });
      this.operations.update((operations) => {
        if (!operations.has(token)) return operations;
        const remaining = new Map(operations);
        remaining.delete(token);
        return remaining;
      });
    };
  }

  async run<T>(message: string, work: () => Promise<T>, lifetime?: DestroyRef): Promise<T> {
    if (lifetime?.destroyed) return work();
    const end = this.begin(message);
    const unregister = lifetime?.onDestroy(end);
    try {
      return await work();
    } finally {
      unregister?.();
      end();
    }
  }

  private readonly submissions = new WeakMap<object, Set<string>>();

  async submit(
    owner: object,
    action: string,
    message: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const running = this.submissions.get(owner) ?? new Set<string>();
    if (running.has(action)) return;
    this.submissions.set(owner, running);
    running.add(action);
    try {
      await this.run(message, work);
    } finally {
      running.delete(action);
    }
  }

  initialise(work: () => Promise<void>): void {
    this.starting.set(true);
    this.ready = this.run('Starting CardNest…', work).finally(() => this.starting.set(false));
  }

  async waitForNavigationDecision(id: number, decision: Promise<boolean>): Promise<boolean> {
    this.waitingNavigations.update((waiting) => new Set(waiting).add(id));
    try {
      return await decision;
    } finally {
      this.resumeNavigation(id);
    }
  }

  private resumeNavigation(id: number): void {
    this.waitingNavigations.update((waiting) => {
      if (!waiting.has(id)) return waiting;
      const remaining = new Set(waiting);
      remaining.delete(id);
      return remaining;
    });
  }

  connectRouter(
    router: Pick<Router, 'events'> & {
      currentNavigation?: () => Pick<Navigation, 'id' | 'abort'> | null;
    },
    destroy: DestroyRef,
    injector: Injector,
  ): void {
    const navigation = new Map<number, () => void>();
    const finish = (id: number) => {
      navigation.get(id)?.();
      navigation.delete(id);
      this.resumeNavigation(id);
    };
    router.events?.pipe(takeUntilDestroyed(destroy)).subscribe((event) => {
      if (event instanceof NavigationStart) {
        const path = event.url.split(/[?#]/)[0];
        const page = path.split('/')[1];
        // The published backup UI owns progress within its routes.
        if (path === '/settings/backup' || path === '/dropbox' || path === '/dropbox/callback')
          return;
        const label = PAGE_LABELS[page];
        const cancel = router.currentNavigation
          ? () => {
              const current = router.currentNavigation?.();
              if (current?.id === event.id) current.abort();
            }
          : undefined;
        navigation.set(
          event.id,
          this.begin(label ? 'Loading ' + label + '…' : 'Loading…', false, event.id, cancel),
        );
      } else if (event instanceof NavigationEnd) {
        // Let the destination acquire its own token during initialization before releasing navigation.
        if (navigation.has(event.id)) afterNextRender(() => finish(event.id), { injector });
      } else if (
        event instanceof NavigationCancel ||
        event instanceof NavigationError ||
        event instanceof NavigationSkipped
      ) {
        finish(event.id);
      }
    });
    destroy.onDestroy(() => {
      for (const end of navigation.values()) end();
      navigation.clear();
    });
  }
}

/** Mark an explicitly invoked page operation. Passive refresh and native prompts remain opt-in. */
export function loadingOperation<Owner extends { foregroundWork: LoadingService }>(
  message: string | ((owner: Owner) => string),
) {
  return <Args extends unknown[]>(
    _: Owner,
    action: string,
    descriptor: TypedPropertyDescriptor<(...args: Args) => Promise<void>>,
  ): void => {
    const work = descriptor.value;
    if (!work) return;
    descriptor.value = function (this: Owner, ...args: Args): Promise<void> {
      const event = args[0];
      if (event instanceof Event && event.type === 'submit') event.preventDefault();
      const label = typeof message === 'string' ? message : message(this);
      return this.foregroundWork.submit(this, action, label, () => work.apply(this, args));
    };
  };
}
