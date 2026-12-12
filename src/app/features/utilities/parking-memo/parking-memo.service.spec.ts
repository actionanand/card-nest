import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { DatabaseSync as Sqlite, SQLInputValue } from 'node:sqlite';
import { DATABASE_MIGRATIONS } from '../../../core/data/migrations';
import { DatabaseSession, SqliteDatabase } from '../../../core/data/sqlite-database';
import { CardNestStore } from '../../../core/services/card-nest-store';
import { ConsumerWalletService } from '../../../core/services/consumer-wallet.service';
import { APP_ENVIRONMENT } from '../../../core/services/app-environment';
import { CardTransaction, ConsumerWalletEvent, PaymentSource } from '../../../core/models/domain';
import { ParkingMemoService } from './parking-memo.service';
import { ParkingSession, ParkingVehicleInput } from './parking-memo-model';

const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
const nativeOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
const useTimeZone = (timeZone: string) =>
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...nativeOptions.call(this), timeZone } as Intl.ResolvedDateTimeFormatOptions;
  });

describe('Parking Memo durable lifecycle and financial references', () => {
  let sql: Sqlite;
  let parking: ParkingMemoService;
  const transactions = signal<readonly CardTransaction[]>([]);
  const sources = signal<readonly PaymentSource[]>([]);
  const events = signal<readonly ConsumerWalletEvent[]>([]);
  const input = (overrides: Partial<ParkingVehicleInput> = {}): ParkingVehicleInput => ({
    ownerName: ' Driver ',
    vehicleType: 'CYCLE',
    ownership: 'SELF',
    archiveDuration: '1_WEEK',
    ...overrides,
  });
  const start = () => new Date(Date.now() - 3600000).toISOString();
  const setupFastag = (archived = false, number = 'AB 12-34') => {
    const source: PaymentSource = {
      id: 'tag',
      kind: 'FASTAG',
      nickname: 'Tag vehicle',
      vehicleNumber: number,
      archived,
      noLimit: false,
      autoLoad: false,
    };
    sources.set([source]);
    sql
      .prepare(
        "INSERT INTO app_preferences VALUES('payment_sources',?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value",
      )
      .run(JSON.stringify([source]));
  };

  beforeEach(() => {
    sql = new DatabaseSync(':memory:');
    sql.exec('PRAGMA foreign_keys=ON');
    for (const migration of DATABASE_MIGRATIONS)
      for (const statement of migration.statements) sql.exec(statement);
    transactions.set([]);
    sources.set([]);
    events.set([]);
    const tx: DatabaseSession = {
      query: async <Row extends Record<string, unknown>>(
        statement: string,
        values: readonly unknown[] = [],
      ) => sql.prepare(statement).all(...(values as SQLInputValue[])) as Row[],
      run: async (statement, values = []) =>
        Number(sql.prepare(statement).run(...(values as SQLInputValue[])).changes),
    };
    let queue = Promise.resolve();
    const database = {
      ready: () => true,
      atomic: <Value>(work: (session: DatabaseSession) => Promise<Value>): Promise<Value> => {
        const result = queue.then(async () => {
          sql.exec('BEGIN');
          try {
            const value = await work(tx);
            sql.exec('COMMIT');
            return value;
          } catch (error: unknown) {
            sql.exec('ROLLBACK');
            throw error;
          }
        });
        queue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: SqliteDatabase, useValue: database },
        {
          provide: CardNestStore,
          useValue: { transactions, paymentSources: sources, cards: signal([]) },
        },
        { provide: ConsumerWalletService, useValue: { events, wallets: signal([]) } },
        { provide: APP_ENVIRONMENT, useValue: { parkingHistoryLimit: 100 } },
      ],
    });
    parking = TestBed.inject(ParkingMemoService);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
    sql.close();
  });

  it.each(['TWO_WHEELER', 'FOUR_WHEELER', 'BUS', 'TRUCK', 'CYCLE'] as const)(
    'registers %s without a registration and trims metadata',
    async (vehicleType) => {
      const vehicle = await parking.saveVehicle(input({ vehicleType }));
      expect(vehicle.ownerName).toBe('Driver');
      expect(vehicle.registrationNumber).toBeUndefined();
      expect(vehicle.archiveDeadline).toBeUndefined();
      await parking.saveVehicle(
        input({ vehicleType, ownerName: 'New driver', colour: ' Blue ' }),
        vehicle.id,
      );
      expect(parking.vehicles()[0].colour).toBe('Blue');
    },
  );
  it('rejects missing owner, invalid type, and normalized duplicates', async () => {
    await expect(parking.saveVehicle(input({ ownerName: ' ' }))).rejects.toThrow('required');
    await expect(parking.saveVehicle(input({ vehicleType: '' }))).rejects.toThrow('required');
    const first = await parking.saveVehicle(input({ registrationNumber: 'Ab-123' }));
    expect(first.registrationNumber).toBe('AB-123');
    await expect(parking.saveVehicle(input({ registrationNumber: ' AB 123 ' }))).rejects.toThrow(
      'already exists',
    );
  });
  it('discovers stable FASTag profiles, protects registration, and synchronizes availability', async () => {
    setupFastag();
    await parking.initialise();
    await parking.initialise();
    expect(parking.vehicles()).toHaveLength(1);
    const discovered = parking.vehicles()[0];
    expect(discovered.vehicleType).toBe('');
    await expect(
      parking.parkVehicle({ vehicleId: discovered.id, placeName: 'Mall', startTimestamp: start() }),
    ).rejects.toThrow('Complete');
    const updated = await parking.saveVehicle(
      input({ registrationNumber: 'Cannot change', vehicleType: 'BUS', ownership: 'RENTED' }),
      discovered.id,
    );
    expect(updated.registrationNumber).toBe('AB 12-34');
    expect(updated.archiveDeadline).toBeUndefined();
    for (const action of [
      parking.archiveVehicle.bind(parking),
      parking.reactivateVehicle.bind(parking),
      parking.deleteVehicle.bind(parking),
    ])
      await expect(action(updated.id)).rejects.toThrow('FASTag');
    const session = await parking.parkVehicle({
      vehicleId: updated.id,
      placeName: 'Airport',
      startTimestamp: start(),
    });
    setupFastag(true, 'CD-567');
    await parking.refresh();
    expect(parking.vehicles()[0].id).toBe(discovered.id);
    expect(parking.vehicles()[0].registrationNumber).toBe('CD-567');
    expect(parking.activeSessions()[0].snapshot.registrationNumber).toBe('AB 12-34');
    expect(parking.activeSessions()[0].id).toBe(session.id);
    setupFastag(false);
    await parking.refresh();
    expect(parking.activeVehicles()).toHaveLength(1);
  });
  it('links a manual profile explicitly without losing either history', async () => {
    const manual = await parking.saveVehicle(
      input({ registrationNumber: 'AB 1234', colour: 'Red' }),
    );
    setupFastag();
    await parking.refresh();
    const linked = parking.vehicles().find((vehicle) => vehicle.fastagSourceId)!;
    await parking.linkFastagVehicle(manual.id, linked.id);
    await parking.refresh();
    expect(parking.vehicles()).toHaveLength(1);
    expect(parking.vehicles()[0]).toMatchObject({
      id: manual.id,
      fastagSourceId: 'tag',
      colour: 'Red',
    });
  });
  it('validates matching registrations when linking and fills missing metadata from FASTag', async () => {
    const mismatch = await parking.saveVehicle(input({ registrationNumber: 'ZZ 9999' }));
    const manual = await parking.saveVehicle(
      input({ registrationNumber: 'ab-12-34', colour: 'Red', displayName: undefined }),
    );
    setupFastag();
    await parking.refresh();
    const discovered = parking.vehicles().find((vehicle) => vehicle.fastagSourceId)!;
    await parking.saveVehicle(
      input({
        vehicleType: 'BUS',
        displayName: 'Fleet bus',
        make: 'Tata',
        colour: 'Blue',
        ownership: 'SELF',
      }),
      discovered.id,
    );
    await expect(parking.linkFastagVehicle(mismatch.id, discovered.id)).rejects.toThrow(
      'same registration',
    );
    const history = await parking.parkVehicle({
      vehicleId: discovered.id,
      placeName: 'Depot',
      startTimestamp: start(),
    });
    await parking.closeParking(history.id, new Date().toISOString());
    await parking.linkFastagVehicle(manual.id, discovered.id);
    const merged = parking.vehicles().find((vehicle) => vehicle.id === manual.id)!;
    expect(merged).toMatchObject({
      fastagSourceId: 'tag',
      registrationNumber: 'AB 12-34',
      colour: 'Red',
      vehicleType: 'CYCLE',
      displayName: 'Fleet bus',
      make: 'Tata',
      archiveDuration: 'KEEP_ACTIVE',
    });
    expect(parking.history()[0]).toMatchObject({ id: history.id, vehicleId: manual.id });
    expect(parking.history()[0].snapshot.vehicleId).toBe(discovered.id);
  });
  it('blocks simultaneous parking of manual and FASTag profiles with the same registration', async () => {
    const manual = await parking.saveVehicle(input({ registrationNumber: 'AB 1234' }));
    setupFastag();
    await parking.refresh();
    const tag = parking.vehicles().find((vehicle) => vehicle.fastagSourceId)!;
    await parking.saveVehicle(input({ vehicleType: 'FOUR_WHEELER' }), tag.id);
    const session = await parking.parkVehicle({
      vehicleId: manual.id,
      placeName: 'Mall',
      startTimestamp: start(),
    });
    await expect(
      parking.parkVehicle({ vehicleId: tag.id, placeName: 'Office', startTimestamp: start() }),
    ).rejects.toThrow('already parked under another profile');
    await expect(parking.linkFastagVehicle(manual.id, tag.id)).rejects.toThrow('Close active');
    await parking.closeParking(session.id, new Date().toISOString());
    await parking.parkVehicle({ vehicleId: tag.id, placeName: 'Office', startTimestamp: start() });
    expect(parking.activeSessions()).toHaveLength(1);
    expect(parking.vehicles()).toHaveLength(2);
  });
  it.each([
    ['1_DAY', 1],
    ['3_DAYS', 3],
    ['1_WEEK', 7],
    ['2_WEEKS', 14],
    ['30_DAYS', 30],
  ] as const)(
    'persists %s policy and does not renew it on unrelated edits',
    async (archiveDuration, days) => {
      const vehicle = await parking.saveVehicle(input({ ownership: 'RENTED', archiveDuration }));
      expect(
        Math.round(
          (Date.parse(vehicle.archiveDeadline!) - Date.parse(vehicle.createdAt)) / 86400000,
        ),
      ).toBe(days);
      const updated = await parking.saveVehicle(
        input({ ownership: 'RENTED', archiveDuration, colour: 'White' }),
        vehicle.id,
      );
      expect(updated.archiveDeadline).toBe(vehicle.archiveDeadline);
      const self = await parking.saveVehicle(input(), vehicle.id);
      expect(self.archiveDeadline).toBeUndefined();
    },
  );
  it('defers automatic archiving while parked and applies it atomically on close', async () => {
    const vehicle = await parking.saveVehicle(input({ ownership: 'RELATIVE' }));
    const session = await parking.parkVehicle({
      vehicleId: vehicle.id,
      placeName: 'Office',
      startTimestamp: start(),
    });
    const expired = { ...vehicle, archiveDeadline: start() };
    sql
      .prepare('UPDATE parking_vehicles SET payload=? WHERE id=?')
      .run(JSON.stringify(expired), vehicle.id);
    await parking.refresh();
    expect(parking.activeVehicles()).toHaveLength(1);
    await expect(parking.archiveVehicle(vehicle.id)).rejects.toThrow('Close');
    await expect(parking.deleteVehicle(vehicle.id)).rejects.toThrow('Close');
    await parking.closeParking(session.id, new Date().toISOString());
    expect(parking.archivedVehicles()).toHaveLength(1);
    await parking.reactivateVehicle(vehicle.id);
    expect(Date.parse(parking.vehicles()[0].archiveDeadline!)).toBeGreaterThan(Date.now());
  });
  it('prevents concurrent duplicate parking, validates timestamps and preserves snapshots on deletion', async () => {
    const vehicle = await parking.saveVehicle(input());
    const other = await parking.saveVehicle(input());
    const value = { vehicleId: vehicle.id, placeName: ' Mall ', startTimestamp: start() };
    const results = await Promise.allSettled([
      parking.parkVehicle(value),
      parking.parkVehicle(value),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    await parking.parkVehicle({ ...value, vehicleId: other.id });
    await parking.refresh();
    expect(parking.activeSessions()).toHaveLength(2);
    await expect(
      parking.editActiveSession(parking.activeSessions()[0].id, {
        placeName: 'X',
        startTimestamp: new Date(Date.now() + 86400000).toISOString(),
      }),
    ).rejects.toThrow('future');
    const session = parking.activeSessions().find((record) => record.vehicleId === vehicle.id)!;
    await expect(
      parking.closeParking(session.id, new Date(Date.now() - 86400000).toISOString()),
    ).rejects.toThrow('between');
    await parking.closeParking(session.id, new Date().toISOString());
    await parking.deleteVehicle(vehicle.id);
    expect(parking.history()[0].snapshot.ownerName).toBe('Driver');
    expect(parking.history()[0].vehicleId).toBeUndefined();
  });
  it('retains 100 completed records with a stable tie-breaker and never removes active parking', async () => {
    const vehicle = await parking.saveVehicle(input());
    for (let index = 0; index < 102; index++) {
      sql
        .prepare(
          'INSERT INTO parking_sessions(id,active,start_timestamp,closing_timestamp,vehicle_snapshot,payload,created_at,updated_at) VALUES(?,0,?,?,?,?,?,?)',
        )
        .run(
          `history-${String(index).padStart(3, '0')}`,
          start(),
          start(),
          '{}',
          '{}',
          start(),
          start(),
        );
    }
    await parking.parkVehicle({ vehicleId: vehicle.id, placeName: 'P1', startTimestamp: start() });
    await parking.refresh();
    expect(parking.history()).toHaveLength(100);
    expect(parking.activeSessions()).toHaveLength(1);
    expect(
      sql.prepare("SELECT id FROM parking_sessions WHERE id='history-000'").get(),
    ).toBeUndefined();
  });
  it('links existing purchases, locks free/assigned charges, permits missing reference replacement, and never changes financial rows', async () => {
    const vehicle = await parking.saveVehicle(input());
    const session = await parking.parkVehicle({
      vehicleId: vehicle.id,
      placeName: 'Garage',
      startTimestamp: start(),
    });
    await parking.closeParking(session.id, new Date().toISOString());
    const date = parking.localDate(session.startTimestamp);
    sql.exec(
      "INSERT INTO categories(id,name,icon,applies_to) VALUES('parking-test','Parking test','car','BOTH')",
    );
    sql
      .prepare(
        "INSERT INTO card_transactions(id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES('expense','parking-test','PURCHASE',500,'USD',?,'{}','before','before')",
      )
      .run(date);
    sql
      .prepare(
        "INSERT INTO card_transactions(id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES('income','parking-test','CREDIT',500,'USD',?,'{}','before','before')",
      )
      .run(date);
    const before = sql.prepare('SELECT * FROM card_transactions ORDER BY id').all();
    await expect(
      parking.assignCharge(session.id, { kind: 'CARD_TRANSACTION', sourceId: 'income' }),
    ).rejects.toThrow('available');
    await parking.assignCharge(session.id, { kind: 'CARD_TRANSACTION', sourceId: 'expense' });
    await expect(parking.assignCharge(session.id, { kind: 'FREE' })).rejects.toThrow('finalized');
    expect(sql.prepare('SELECT * FROM card_transactions ORDER BY id').all()).toEqual(before);
    sql.exec("DELETE FROM card_transactions WHERE id='expense'");
    await parking.assignCharge(session.id, { kind: 'FREE' });
    await expect(parking.assignCharge(session.id, { kind: 'FREE' })).rejects.toThrow('finalized');
    await parking.deleteHistory(session.id);
    expect(sql.prepare("SELECT id FROM card_transactions WHERE id='income'").get()).toBeDefined();
  });

  it('uses local calendar days across midnight and multi-day parking, excluding loads and income', () => {
    useTimeZone('Asia/Kolkata');
    const session: ParkingSession = {
      id: 'range',
      active: false,
      snapshot: { ownerName: 'Driver', vehicleType: 'BUS' },
      placeName: 'Depot',
      startTimestamp: new Date('2026-12-10T23:55:00+05:30').toISOString(),
      closingTimestamp: new Date('2026-12-12T00:05:00+05:30').toISOString(),
      chargeStatus: 'UNASSIGNED',
      createdAt: 'now',
      updatedAt: 'now',
    };
    expect(parking.activityRange(session)).toEqual({ from: '2026-12-09', to: '2026-12-13' });
    const purchase = (
      id: string,
      transactionDate: string,
      overrides: Partial<CardTransaction> = {},
    ): CardTransaction => ({
      id,
      cardId: 'cash',
      categoryId: 'other',
      type: 'PURCHASE',
      amountMinor: 100,
      currencyCode: 'USD',
      transactionDate,
      transactionTime: '00:01',
      attachmentIds: [],
      createdAt: '2099-01-01',
      updatedAt: '2099-01-01',
      ...overrides,
    });
    transactions.set([
      purchase('before', '2026-12-09'),
      purchase('start', '2026-12-10'),
      purchase('middle', '2026-12-11'),
      purchase('end', '2026-12-12'),
      purchase('after', '2026-12-13'),
      purchase('too-early', '2026-12-08'),
      purchase('too-late', '2026-12-14'),
      purchase('load', '2026-12-10', { paymentMethod: 'WALLET_LOADING' }),
      purchase('income', '2026-12-10', { type: 'CREDIT' }),
    ]);
    expect(
      parking
        .eligibleActivities(session)
        .map((activity) => activity.id)
        .sort(),
    ).toEqual(['after', 'before', 'end', 'middle', 'start']);
    const sameDay = {
      ...session,
      closingTimestamp: new Date('2026-12-10T23:59:00+05:30').toISOString(),
    };
    expect(parking.activityRange(sameDay)).toEqual({ from: '2026-12-09', to: '2026-12-11' });
  });

  it.each([
    ['Asia/Kolkata', '2026-12-12', '2026-12-14'],
    ['UTC', '2026-12-11', '2026-12-13'],
    ['America/Los_Angeles', '2026-12-11', '2026-12-13'],
    ['Pacific/Auckland', '2026-12-12', '2026-12-14'],
  ])(
    'derives transaction date ranges from the %s device calendar without shifting stored instants',
    (timeZone, from, to) => {
      useTimeZone(timeZone);
      const session: ParkingSession = {
        id: 'zone',
        active: false,
        snapshot: { ownerName: 'Driver', vehicleType: 'BUS' },
        placeName: 'Depot',
        startTimestamp: '2026-12-12T20:00:00.000Z',
        closingTimestamp: '2026-12-12T21:00:00.000Z',
        chargeStatus: 'UNASSIGNED',
        createdAt: 'now',
        updatedAt: 'now',
      };
      expect(parking.activityRange(session)).toEqual({ from, to });
      expect(session.startTimestamp).toBe('2026-12-12T20:00:00.000Z');
    },
  );

  it('marks financial activity already assigned to another parking, including wallet representations', async () => {
    const vehicle = await parking.saveVehicle(input());
    const first = await parking.parkVehicle({
      vehicleId: vehicle.id,
      placeName: 'A',
      startTimestamp: start(),
    });
    await parking.closeParking(first.id, new Date().toISOString());
    const date = parking.localDate(first.startTimestamp);
    sql.exec(
      "INSERT INTO categories(id,name,icon,applies_to) VALUES('assigned-test','Assigned test','car','BOTH')",
    );
    sql
      .prepare(
        "INSERT INTO card_transactions(id,category_id,type,amount_minor,currency_code,transaction_date,payload,created_at,updated_at) VALUES('paid','assigned-test','PURCHASE',100,'INR',?,'{}','now','now')",
      )
      .run(date);
    await parking.assignCharge(first.id, { kind: 'CARD_TRANSACTION', sourceId: 'paid' });
    const card = {
      kind: 'CARD_TRANSACTION' as const,
      id: 'paid',
      merchant: 'Garage',
      amountMinor: 100,
      currencyCode: 'INR',
      date,
      method: 'Cash',
    };
    expect(parking.isActivityAssigned(card)).toBe(true);
    expect(parking.isActivityAssigned(card, first.id)).toBe(false);
    expect(
      parking.isActivityAssigned({
        ...card,
        kind: 'CONSUMER_WALLET_EVENT',
        id: 'wallet-copy',
        linkedTransactionId: 'paid',
      }),
    ).toBe(true);
    expect(parking.isActivityAssigned({ ...card, id: 'other' })).toBe(false);
  });

  it('assigns wallet purchases, blocks duplicate activities, reflects amount edits and rejects out-of-range activity', async () => {
    const vehicle = await parking.saveVehicle(input());
    const session = await parking.parkVehicle({
      vehicleId: vehicle.id,
      placeName: 'Mall',
      startTimestamp: start(),
    });
    await parking.closeParking(session.id, new Date().toISOString());
    const date = parking.localDate(session.startTimestamp);
    sql.exec(
      "INSERT INTO consumer_wallets(id,provider_id,wallet_kind,payload,created_at,updated_at) VALUES('wallet','fastag','STANDARD','{}','now','now')",
    );
    sql
      .prepare(
        "INSERT INTO consumer_wallet_events(id,wallet_id,event_type,event_date,amount_minor,balance_delta_minor,payload,created_at,updated_at) VALUES('purchase','wallet','PURCHASE',?,100,-100,'{}','2099-01-01','now')",
      )
      .run(date);
    sql.exec(
      "INSERT INTO consumer_wallet_events(id,wallet_id,event_type,event_date,amount_minor,balance_delta_minor,payload,created_at,updated_at) VALUES('old','wallet','PURCHASE','2000-01-01',100,-100,'{}','now','now')",
    );
    await expect(
      parking.assignCharge(session.id, { kind: 'CONSUMER_WALLET_EVENT', sourceId: 'old' }),
    ).rejects.toThrow('available');
    const ledgerBefore = sql.prepare('SELECT * FROM consumer_wallet_events ORDER BY id').all();
    await parking.assignCharge(session.id, { kind: 'CONSUMER_WALLET_EVENT', sourceId: 'purchase' });
    expect(sql.prepare('SELECT * FROM consumer_wallet_events ORDER BY id').all()).toEqual(
      ledgerBefore,
    );
    const next = await parking.parkVehicle({
      vehicleId: vehicle.id,
      placeName: 'Other',
      startTimestamp: start(),
    });
    await parking.closeParking(next.id, new Date().toISOString());
    await expect(
      parking.assignCharge(next.id, { kind: 'CONSUMER_WALLET_EVENT', sourceId: 'purchase' }),
    ).rejects.toThrow('already assigned');
    const event: ConsumerWalletEvent = {
      id: 'purchase',
      walletId: 'wallet',
      eventType: 'PURCHASE',
      eventDate: date,
      amountMinor: 250,
      balanceDeltaMinor: -250,
      merchant: 'Updated merchant',
      createdAt: 'now',
      updatedAt: 'now',
    };
    events.set([event]);
    expect(
      parking.chargeActivity(parking.history().find((record) => record.id === session.id)!)
        ?.amountMinor,
    ).toBe(250);
    await parking.deleteHistory(session.id);
    expect(
      sql.prepare("SELECT id FROM consumer_wallet_events WHERE id='purchase'").get(),
    ).toBeDefined();
  });
});
