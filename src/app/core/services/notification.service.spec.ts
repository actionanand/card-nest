import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { CreditCard } from '../models/domain';
import { SqliteDatabase } from '../data/sqlite-database';
import { NotificationService, UtilityNotificationTarget } from './notification.service';
import { CardBillingDue } from './billing-cycle';

vi.hoisted(() => vi.resetModules());
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    createChannel: vi.fn(),
    checkPermissions: vi.fn(),
    cancel: vi.fn(),
    schedule: vi.fn(),
    getPending: vi.fn(),
  },
}));

describe('NotificationService combined card and utility schedule', () => {
  const card: CreditCard = {
    id: 'notification-fiction-card',
    nickname: 'Fictional card',
    issuerName: 'Fictional Bank',
    lastDigits: '4321',
    network: 'VISA',
    theme: 'green',
    statementDay: 1,
    dueDateMode: 'DAYS_AFTER_STATEMENT',
    daysAfterStatement: 45,
    adjustDueDateOnWeekend: false,
    currencyCode: 'INR',
    openingBalanceMinor: 0,
    remindToSettle: true,
    annualFeeEnabled: false,
    emergencyPhones: [],
    supportEmails: [],
    archived: false,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  };
  let pending: { id: number; extra?: unknown; at?: Date }[] = [];
  let service: NotificationService;

  beforeEach(() => {
    pending = [];
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.mocked(LocalNotifications.createChannel).mockResolvedValue();
    vi.mocked(LocalNotifications.checkPermissions).mockResolvedValue({ display: 'granted' });
    vi.mocked(LocalNotifications.cancel).mockImplementation(async ({ notifications }) => {
      const ids = new Set(notifications.map((item) => item.id));
      pending = pending.filter((item) => !ids.has(item.id));
    });
    vi.mocked(LocalNotifications.schedule).mockImplementation(async ({ notifications }) => {
      const ids = new Set(notifications.map(({ id }) => id));
      pending = [
        ...pending.filter(({ id }) => !ids.has(id)),
        ...notifications.map((item) => ({
          id: item.id,
          extra: item.extra,
          at: item.schedule?.at,
        })),
      ];
      return { notifications: pending as never };
    });
    vi.mocked(LocalNotifications.getPending).mockImplementation(async () => ({
      notifications: pending as never,
    }));
    TestBed.configureTestingModule({
      providers: [
        NotificationService,
        {
          provide: SqliteDatabase,
          useValue: {
            ready: () => true,
            query: async (_statement: string, values: readonly unknown[]) => [
              { encrypted_value: values[0] === 'notifications_payment_reminders' ? '1' : '5' },
            ],
            run: async () => 1,
          },
        },
      ],
    });
    service = TestBed.inject(NotificationService);
  });

  afterEach(() => vi.restoreAllMocks());

  function localDateAfter(days: number): string {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  it('keeps card reminders when adding utilities and keeps utilities when card reminders are disabled', async () => {
    await service.initialise([card], () => 100_000);
    const scheduleDate = localDateAfter(3);
    const eventDate = localDateAfter(10);
    const utility: UtilityNotificationTarget = {
      id: `utility-profile:MOBILE_VOICE:${eventDate}:7`,
      profileId: 'utility-profile',
      kind: 'MOBILE_VOICE',
      scheduleDate,
      eventDate,
      title: 'Outgoing calling plan ending',
      body: 'Fictional Sam: recorded voice coverage ends soon.',
    };
    service.setUtilityReminders([utility]);
    await service.reschedule([card], () => 100_000);
    expect(
      pending.some((item) => (item.extra as { source?: string })?.source === 'card-nest'),
    ).toBe(true);
    expect(
      pending.some((item) => (item.extra as { source?: string })?.source === 'card-nest-utility'),
    ).toBe(true);
    const scheduledUtility = pending.find(
      (item) => (item.extra as { source?: string })?.source === 'card-nest-utility',
    );
    expect(
      `${scheduledUtility?.at?.getFullYear()}-${String((scheduledUtility?.at?.getMonth() ?? 0) + 1).padStart(2, '0')}-${String(scheduledUtility?.at?.getDate()).padStart(2, '0')}`,
    ).toBe(scheduleDate);
    expect(new Set(pending.map((item) => item.id)).size).toBe(pending.length);

    await service.cancelAll([card]);
    expect(service.enabled()).toBe(false);
    expect(pending).toHaveLength(1);
    expect((pending[0].extra as { source: string }).source).toBe('card-nest-utility');

    service.setUtilityReminders([]);
    await service.reschedule([card], () => 100_000);
    expect(pending).toEqual([]);
  });

  it('still schedules a later payment date after the earlier obligation is overdue', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2027, 0, 5, 10));
      await service.initialise([card], () => ({
        amountMinor: 200000,
        calendarDate: '2027-01-05',
        statementDate: null,
        dueDate: null,
        dueDates: ['2027-01-04', '2027-01-09'],
      }));
      expect(pending).toHaveLength(5);
      expect(vi.mocked(LocalNotifications.schedule).mock.lastCall?.[0].notifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: 'Payment due today',
            body: expect.stringContaining('09-01-2027'),
          }),
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('deduplicates dates and retains stable reminder IDs through a term change and payment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2027, 0, 2, 8));
      const cardWithReminders: CreditCard = {
        ...card,
        annualFeeEnabled: true,
        annualFee: { renewalMonth: 3, renewalDay: 1, amountMinor: 50000, frequencyMonths: 12 },
        expiryMonth: 3,
        expiryYear: 2027,
      };
      const billing: CardBillingDue = {
        amountMinor: 200000,
        calendarDate: '2027-01-02',
        statementDate: null,
        dueDate: null,
        dueDates: ['2027-01-04', '2027-01-09', '2027-01-09'],
      };
      const snapshots = () =>
        vi.mocked(LocalNotifications.schedule).mock.lastCall?.[0].notifications ?? [];
      const payments = () => snapshots().filter((target) => target.extra?.kind === 'PAYMENT');
      const january9 = () =>
        payments()
          .filter((target) => target.body.includes('09-01-2027'))
          .map(({ id }) => id);
      await service.initialise([cardWithReminders], () => billing);
      expect(payments()).toHaveLength(9);
      expect(payments().every((target) => !target.body.includes('2,000'))).toBe(true);
      expect(snapshots().map(({ extra }) => extra?.kind)).toEqual(
        expect.arrayContaining(['ANNUAL_FEE', 'EXPIRY']),
      );
      const initialIds = pending.map(({ id }) => id);
      expect(new Set(initialIds).size).toBe(initialIds.length);
      const laterIds = january9();
      expect(laterIds).toHaveLength(6);
      const changedTerms = { ...cardWithReminders, statementDay: 25, daysAfterStatement: 15 };
      await service.reschedule([changedTerms], () => ({ ...billing, amountMinor: 150000 }));
      expect(pending.map(({ id }) => id)).toEqual(initialIds);
      await service.reschedule([changedTerms], () => ({
        ...billing,
        amountMinor: 100000,
        dueDate: '2027-01-09',
        dueDates: ['2027-01-09'],
      }));
      expect(january9()).toEqual(laterIds);
      expect(payments().every((target) => target.body.includes('1,000'))).toBe(true);
      await service.reschedule([changedTerms], () => ({
        ...billing,
        amountMinor: 0,
        dueDates: [],
      }));
      expect(payments()).toEqual([]);
      expect(pending).toHaveLength(2);
      expect(service.lastError()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('assigns distinct IDs to colliding card hashes and keeps them on schedule replacement', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2027, 0, 2, 8));
      const cards = [
        { ...card, id: 'Aa' },
        { ...card, id: 'BB' },
      ];
      const due = (): CardBillingDue => ({
        amountMinor: 200000,
        calendarDate: '2027-01-02',
        statementDate: null,
        dueDate: null,
        dueDates: ['2027-01-04', '2027-01-09'],
      });
      await service.initialise(cards, due);
      const ids = pending.map(({ id }) => id);
      expect(ids).toHaveLength(18);
      expect(new Set(ids).size).toBe(ids.length);
      await service.reschedule([...cards].reverse(), due);
      expect(pending.map(({ id }) => id)).toEqual(ids);
    } finally {
      vi.useRealTimers();
    }
  });

  it('limits plugin-backed utility targets below the Android alarm ceiling without dropping card reminders', async () => {
    await service.initialise([card], () => 100_000);
    const targets = Array.from({ length: 500 }, (_, index) => {
      const scheduleDate = localDateAfter(10 + Math.floor(index / 4));
      return {
        id: `utility-profile-${index}:MOBILE_PLAN:${scheduleDate}:7`,
        profileId: `utility-profile-${index}`,
        kind: 'MOBILE_PLAN' as const,
        scheduleDate,
        eventDate: localDateAfter(17 + Math.floor(index / 4)),
        title: 'Mobile plan reminder',
        body: 'A recorded recharge plan is approaching its last active day. Check CardNest.',
      };
    });
    service.setUtilityReminders(targets);
    await service.reschedule([card], () => 100_000);

    expect(pending).toHaveLength(450);
    expect(
      pending.some((item) => (item.extra as { source?: string })?.source === 'card-nest'),
    ).toBe(true);
    expect(new Set(pending.map((item) => item.id)).size).toBe(pending.length);
  });
});
