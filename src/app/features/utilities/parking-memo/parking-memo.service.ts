import { computed, DestroyRef, effect, inject, signal, Service, untracked } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { DatabaseSession, SqliteDatabase } from '../../../core/data/sqlite-database';
import { PARKING_RETENTION_SQL } from '../../../core/data/migrations';
import { CardNestStore } from '../../../core/services/card-nest-store';
import { ConsumerWalletService } from '../../../core/services/consumer-wallet.service';
import { APP_ENVIRONMENT } from '../../../core/services/app-environment';
import { addIsoCalendarDays, currentLocalCalendar } from '../../../core/services/device-date';
import { CardTransaction, ConsumerWalletEvent, PaymentSource } from '../../../core/models/domain';
import {
  ParkingArchiveDuration,
  ParkingSession,
  ParkingSessionInput,
  ParkingVehicle,
  ParkingVehicleInput,
} from './parking-memo-model';

interface VehicleRow extends Record<string, unknown> {
  id: string;
  fastag_source_id: string | null;
  normalized_registration: string | null;
  archived: number;
  payload: string;
  created_at: string;
  updated_at: string;
}

interface SessionRow extends Record<string, unknown> {
  id: string;
  vehicle_id: string | null;
  active: number;
  start_timestamp: string;
  closing_timestamp: string | null;
  charge_status: ParkingSession['chargeStatus'];
  charge_source_type: ParkingSession['chargeSourceType'];
  charge_source_id: string | null;
  vehicle_snapshot: string;
  payload: string;
  created_at: string;
  updated_at: string;
}

export interface EligibleParkingActivity {
  readonly kind: 'CARD_TRANSACTION' | 'CONSUMER_WALLET_EVENT';
  readonly id: string;
  readonly merchant: string;
  readonly amountMinor: number;
  readonly currencyCode: string;
  readonly date: string;
  readonly time?: string;
  readonly method: string;
  /** Card transaction a wallet purchase was recorded against, if any. */
  readonly linkedTransactionId?: string;
}

@Service()
export class ParkingMemoService {
  private readonly database = inject(SqliteDatabase);
  private readonly store = inject(CardNestStore);
  private readonly wallets = inject(ConsumerWalletService);
  private readonly environment = inject(APP_ENVIRONMENT);
  private initialized = false;
  private refreshTask: Promise<void> | undefined;

  constructor() {
    const document = inject(DOCUMENT);
    const refresh = () => {
      if (this.initialized && document.visibilityState !== 'hidden') void this.refresh();
    };
    document.addEventListener('visibilitychange', refresh);
    document.defaultView?.addEventListener('focus', refresh);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', refresh);
      document.defaultView?.removeEventListener('focus', refresh);
    });
    effect(() => {
      this.store.paymentSources();
      if (this.initialized && this.database.ready()) untracked(() => void this.refresh());
    });
  }

  readonly vehicles = signal<readonly ParkingVehicle[]>([]);
  readonly sessions = signal<readonly ParkingSession[]>([]);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);

  readonly activeVehicles = computed(() => this.vehicles().filter((vehicle) => !vehicle.archived));
  readonly archivedVehicles = computed(() => this.vehicles().filter((vehicle) => vehicle.archived));
  readonly activeSessions = computed(() => this.sessions().filter((session) => session.active));
  readonly history = computed(() =>
    this.sessions()
      .filter((session) => !session.active && session.closingTimestamp)
      .slice()
      .sort(
        (left, right) =>
          right.closingTimestamp!.localeCompare(left.closingTimestamp!) ||
          right.id.localeCompare(left.id),
      ),
  );

  async initialise(): Promise<void> {
    if (this.refreshTask) return this.refreshTask;
    this.refreshTask = this.initializeData();
    try {
      await this.refreshTask;
    } finally {
      this.refreshTask = undefined;
    }
  }

  private async initializeData(): Promise<void> {
    if (!this.database.ready()) return;
    this.initialized = true;
    this.loading.set(true);
    this.error.set(null);
    try {
      await this.syncFastagVehicles();
      await this.evaluateAutomaticArchiving();
      await this.database.atomic((tx) => this.enforceHistoryRetention(tx));
      await this.load();
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : 'Parking data could not be loaded.');
    } finally {
      this.loading.set(false);
    }
  }

  async refresh(): Promise<void> {
    await this.initialise();
  }

  private parseVehicle(row: VehicleRow): ParkingVehicle {
    const payload = JSON.parse(row.payload) as Omit<
      ParkingVehicle,
      'id' | 'fastagSourceId' | 'normalizedRegistration' | 'archived' | 'createdAt' | 'updatedAt'
    >;
    return {
      ...payload,
      id: row.id,
      fastagSourceId: row.fastag_source_id ?? undefined,
      normalizedRegistration: row.normalized_registration ?? undefined,
      archived: row.archived === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private parseSession(row: SessionRow): ParkingSession {
    const payload = JSON.parse(row.payload) as Omit<
      ParkingSession,
      | 'id'
      | 'vehicleId'
      | 'active'
      | 'snapshot'
      | 'startTimestamp'
      | 'closingTimestamp'
      | 'chargeStatus'
      | 'chargeSourceType'
      | 'chargeSourceId'
      | 'createdAt'
      | 'updatedAt'
    >;
    return {
      ...payload,
      id: row.id,
      vehicleId: row.vehicle_id ?? undefined,
      active: row.active === 1,
      snapshot: JSON.parse(row.vehicle_snapshot) as ParkingSession['snapshot'],
      startTimestamp: row.start_timestamp,
      closingTimestamp: row.closing_timestamp ?? undefined,
      chargeStatus: row.charge_status,
      chargeSourceType: row.charge_source_type ?? undefined,
      chargeSourceId: row.charge_source_id ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private async load(): Promise<void> {
    await this.database.atomic(async (tx) => {
      const vehicleRows = await tx.query<VehicleRow>(
        'SELECT * FROM parking_vehicles ORDER BY archived,updated_at DESC,id',
      );
      const sessionRows = await tx.query<SessionRow>(
        'SELECT * FROM parking_sessions ORDER BY start_timestamp DESC,id',
      );
      this.vehicles.set(vehicleRows.map((row) => this.parseVehicle(row)));
      this.sessions.set(sessionRows.map((row) => this.parseSession(row)));
    });
  }

  private normalizeRegistration(value?: string): string | undefined {
    if (!value) return undefined;
    const normalized = value
      .normalize('NFKC')
      .toUpperCase()
      .replace(/[\s\p{P}]/gu, '');
    return normalized || undefined;
  }

  private displayVehicleName(vehicle: ParkingVehicle): string {
    return (
      vehicle.displayName?.trim() ||
      vehicle.registrationNumber?.trim() ||
      `${vehicle.vehicleType.toLowerCase().replace('_', '-')} vehicle`
    );
  }

  private snapshot(vehicle: ParkingVehicle): ParkingSession['snapshot'] {
    return {
      vehicleId: vehicle.id,
      ownerName: vehicle.ownerName,
      vehicleType: vehicle.vehicleType,
      registrationNumber: vehicle.registrationNumber,
      displayName: vehicle.displayName,
      make: vehicle.make,
      model: vehicle.model,
      colour: vehicle.colour,
      fastagSourceId: vehicle.fastagSourceId,
    };
  }

  private archiveDeadline(
    duration: ParkingArchiveDuration,
    now = new Date().toISOString(),
  ): string | undefined {
    if (duration === 'KEEP_ACTIVE') return undefined;
    const date = new Date(now);
    const days =
      duration === '1_DAY'
        ? 1
        : duration === '3_DAYS'
          ? 3
          : duration === '1_WEEK'
            ? 7
            : duration === '2_WEEKS'
              ? 14
              : 30;
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString();
  }

  async syncFastagVehicles(): Promise<void> {
    await this.database.atomic(async (tx) => {
      const preferences = await tx.query<{ encrypted_value: string }>(
        "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
      );
      const sources = (
        JSON.parse(preferences[0]?.encrypted_value ?? '[]') as PaymentSource[]
      ).filter((source) => source.kind === 'FASTAG');
      const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles');
      const vehicles = rows.map((row) => this.parseVehicle(row));

      for (const source of sources) {
        const normalized = this.normalizeRegistration(source.vehicleNumber);
        const vehicle = vehicles.find((item) => item.fastagSourceId === source.id);

        if (vehicle) {
          if (
            vehicle.registrationNumber ===
              (source.vehicleNumber?.trim().toUpperCase() || undefined) &&
            vehicle.archived === source.archived &&
            vehicle.archiveDuration === 'KEEP_ACTIVE' &&
            !vehicle.archiveDeadline
          )
            continue;
          const timestamp = new Date().toISOString();
          const payload = {
            ...vehicle,
            fastagSourceId: source.id,
            registrationNumber: source.vehicleNumber?.trim().toUpperCase() || undefined,
            normalizedRegistration: normalized,
            ownership: vehicle.ownership,
            archiveDuration: 'KEEP_ACTIVE' as const,
            archiveDeadline: undefined,
            archived: source.archived,
          };
          await tx.run(
            'UPDATE parking_vehicles SET fastag_source_id=?,normalized_registration=?,archived=?,payload=?,updated_at=? WHERE id=?',
            [
              source.id,
              normalized ?? null,
              source.archived ? 1 : 0,
              JSON.stringify(payload),
              timestamp,
              vehicle.id,
            ],
          );
        } else {
          const timestamp = new Date().toISOString();
          const id = crypto.randomUUID();
          const vehicle: ParkingVehicle = {
            id,
            fastagSourceId: source.id,
            ownerName: '',
            vehicleType: '',
            registrationNumber: source.vehicleNumber?.trim().toUpperCase() || undefined,
            normalizedRegistration: normalized,
            displayName: source.nickname?.trim() || undefined,
            ownership: 'SELF',
            archiveDuration: 'KEEP_ACTIVE',
            archived: source.archived,
            createdAt: timestamp,
            updatedAt: timestamp,
          };
          await tx.run(
            'INSERT INTO parking_vehicles(id,fastag_source_id,normalized_registration,archived,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
            [
              id,
              source.id,
              normalized ?? null,
              source.archived ? 1 : 0,
              JSON.stringify(vehicle),
              timestamp,
              timestamp,
            ],
          );
        }
      }

      for (const vehicle of vehicles) {
        if (!vehicle.fastagSourceId) continue;
        const source = sources.find((item) => item.id === vehicle.fastagSourceId);
        if (!source) {
          await tx.run('UPDATE parking_vehicles SET archived=1,updated_at=? WHERE id=?', [
            new Date().toISOString(),
            vehicle.id,
          ]);
        }
      }
    });
  }

  async saveVehicle(input: ParkingVehicleInput, editingId?: string): Promise<ParkingVehicle> {
    const ownerName = input.ownerName.trim();
    if (!ownerName) throw new Error('Owner / User name is required.');
    if (!['TWO_WHEELER', 'FOUR_WHEELER', 'BUS', 'TRUCK', 'CYCLE'].includes(input.vehicleType))
      throw new Error('Vehicle type is required.');
    if (!['SELF', 'RELATIVE', 'RENTED'].includes(input.ownership))
      throw new Error('Choose valid ownership.');
    if (
      !['1_DAY', '3_DAYS', '1_WEEK', '2_WEEKS', '30_DAYS', 'KEEP_ACTIVE'].includes(
        input.archiveDuration,
      )
    )
      throw new Error('Choose a valid archive duration.');

    return this.database
      .atomic(async (tx) => {
        const existingRows = editingId
          ? await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id=?', [editingId])
          : [];
        const existing = existingRows[0] ? this.parseVehicle(existingRows[0]) : undefined;
        if (editingId && !existing) throw new Error('Vehicle not found.');

        const fastagLinked = !!existing?.fastagSourceId;
        const normalized = fastagLinked
          ? existing.normalizedRegistration
          : this.normalizeRegistration(input.registrationNumber);
        if (!fastagLinked && normalized) {
          const duplicate = await tx.query<{ id: string }>(
            'SELECT id FROM parking_vehicles WHERE normalized_registration=? AND id<>? LIMIT 1',
            [normalized, editingId ?? ''],
          );
          if (duplicate.length)
            throw new Error('A vehicle with this registration number already exists.');
        }

        const timestamp = new Date().toISOString();
        const policyChanged =
          existing &&
          (existing.ownership !== input.ownership ||
            (!fastagLinked && existing.archiveDuration !== input.archiveDuration));
        const archiveDuration = fastagLinked
          ? 'KEEP_ACTIVE'
          : input.ownership === 'SELF'
            ? 'KEEP_ACTIVE'
            : input.archiveDuration;
        const archiveDeadline = fastagLinked
          ? undefined
          : archiveDuration === 'KEEP_ACTIVE'
            ? undefined
            : policyChanged || !existing
              ? this.archiveDeadline(archiveDuration, timestamp)
              : existing.archiveDeadline;

        const vehicle: ParkingVehicle = {
          id: existing?.id ?? crypto.randomUUID(),
          fastagSourceId: existing?.fastagSourceId,
          ownerName,
          vehicleType: input.vehicleType,
          registrationNumber: fastagLinked
            ? existing.registrationNumber
            : input.registrationNumber?.trim().toUpperCase() || undefined,
          normalizedRegistration: normalized,
          displayName: input.displayName?.trim() || undefined,
          make: input.make?.trim() || undefined,
          model: input.model?.trim() || undefined,
          colour: input.colour?.trim() || undefined,
          ownership: fastagLinked ? input.ownership : input.ownership,
          archiveDuration,
          archiveDeadline,
          archived: existing?.archived ?? false,
          createdAt: existing?.createdAt ?? timestamp,
          updatedAt: timestamp,
        };

        if (existing) {
          await tx.run(
            'UPDATE parking_vehicles SET normalized_registration=?,archived=?,payload=?,updated_at=? WHERE id=?',
            [
              normalized ?? null,
              existing.archived ? 1 : 0,
              JSON.stringify(vehicle),
              timestamp,
              existing.id,
            ],
          );
        } else {
          await tx.run(
            'INSERT INTO parking_vehicles(id,fastag_source_id,normalized_registration,archived,payload,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
            [
              vehicle.id,
              null,
              normalized ?? null,
              0,
              JSON.stringify(vehicle),
              timestamp,
              timestamp,
            ],
          );
        }
        return vehicle;
      })
      .then(async (vehicle) => {
        await this.load();
        return vehicle;
      });
  }

  async evaluateAutomaticArchiving(): Promise<void> {
    await this.database.atomic((tx) => this.archiveExpired(tx));
  }

  private async archiveExpired(tx: DatabaseSession): Promise<void> {
    const now = Date.now();
    const rows = await tx.query<VehicleRow>(
      'SELECT * FROM parking_vehicles WHERE archived=0 AND fastag_source_id IS NULL',
    );
    for (const row of rows) {
      const vehicle = this.parseVehicle(row);
      if (!vehicle.archiveDeadline || new Date(vehicle.archiveDeadline).getTime() > now) continue;
      const active = await tx.query<{ id: string }>(
        'SELECT id FROM parking_sessions WHERE vehicle_id=? AND active=1 LIMIT 1',
        [vehicle.id],
      );
      if (active.length) continue;
      const timestamp = new Date().toISOString();
      const archived = { ...vehicle, archived: true, updatedAt: timestamp };
      await tx.run('UPDATE parking_vehicles SET archived=1,payload=?,updated_at=? WHERE id=?', [
        JSON.stringify(archived),
        timestamp,
        vehicle.id,
      ]);
    }
  }

  async archiveVehicle(id: string): Promise<void> {
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id=?', [id]);
      const vehicle = rows[0] ? this.parseVehicle(rows[0]) : undefined;
      if (!vehicle) throw new Error('Vehicle not found.');
      if (vehicle.fastagSourceId)
        throw new Error('FASTag-linked vehicles are controlled from the wallet section.');
      const active = await tx.query<{ id: string }>(
        'SELECT id FROM parking_sessions WHERE vehicle_id=? AND active=1 LIMIT 1',
        [id],
      );
      if (active.length)
        throw new Error('Close the active parking session before archiving this vehicle.');
      const timestamp = new Date().toISOString();
      await tx.run('UPDATE parking_vehicles SET archived=1,payload=?,updated_at=? WHERE id=?', [
        JSON.stringify({ ...vehicle, archived: true, updatedAt: timestamp }),
        timestamp,
        id,
      ]);
    });
    await this.load();
  }

  async reactivateVehicle(id: string): Promise<void> {
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id=?', [id]);
      const vehicle = rows[0] ? this.parseVehicle(rows[0]) : undefined;
      if (!vehicle) throw new Error('Vehicle not found.');
      if (vehicle.fastagSourceId)
        throw new Error('FASTag-linked vehicles are controlled from the wallet section.');
      const timestamp = new Date().toISOString();
      const archiveDeadline =
        vehicle.ownership === 'SELF' || vehicle.archiveDuration === 'KEEP_ACTIVE'
          ? undefined
          : this.archiveDeadline(vehicle.archiveDuration, timestamp);
      await tx.run('UPDATE parking_vehicles SET archived=0,payload=?,updated_at=? WHERE id=?', [
        JSON.stringify({ ...vehicle, archived: false, archiveDeadline, updatedAt: timestamp }),
        timestamp,
        id,
      ]);
    });
    await this.load();
  }

  async deleteVehicle(id: string): Promise<void> {
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id=?', [id]);
      const vehicle = rows[0] ? this.parseVehicle(rows[0]) : undefined;
      if (!vehicle) throw new Error('Vehicle not found.');
      if (vehicle.fastagSourceId)
        throw new Error('FASTag-linked vehicles cannot be deleted from Parking Memo.');
      const active = await tx.query<{ id: string }>(
        'SELECT id FROM parking_sessions WHERE vehicle_id=? AND active=1 LIMIT 1',
        [id],
      );
      if (active.length)
        throw new Error('Close the active parking session before deleting this vehicle.');
      await tx.run('DELETE FROM parking_vehicles WHERE id=?', [id]);
    });
    await this.load();
  }

  async parkVehicle(input: ParkingSessionInput): Promise<ParkingSession> {
    const placeName = input.placeName.trim();
    if (!placeName) throw new Error('Place name is required.');
    const start = new Date(input.startTimestamp);
    if (Number.isNaN(start.getTime()) || start.getTime() > Date.now())
      throw new Error('Parking start time cannot be in the future.');

    return this.database
      .atomic(async (tx) => {
        const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id=?', [
          input.vehicleId,
        ]);
        const vehicle = rows[0] ? this.parseVehicle(rows[0]) : undefined;
        if (!vehicle || vehicle.archived) throw new Error('Choose an active vehicle.');
        if (
          !vehicle.fastagSourceId &&
          vehicle.archiveDeadline &&
          Date.parse(vehicle.archiveDeadline) <= Date.now()
        )
          throw new Error(
            'This vehicle archive policy has expired. Refresh Parking Memo before parking.',
          );
        if (vehicle.fastagSourceId) {
          const preferences = await tx.query<{ encrypted_value: string }>(
            "SELECT encrypted_value FROM app_preferences WHERE key='payment_sources'",
          );
          const sources = JSON.parse(preferences[0]?.encrypted_value ?? '[]') as PaymentSource[];
          if (
            !sources.some(
              (source) =>
                source.id === vehicle.fastagSourceId &&
                source.kind === 'FASTAG' &&
                !source.archived,
            )
          )
            throw new Error('This FASTag vehicle is unavailable. Manage it from Wallets.');
        }
        if (!vehicle.ownerName.trim() || !vehicle.vehicleType)
          throw new Error('Complete the vehicle details before parking.');
        const existing = await tx.query<{ id: string }>(
          'SELECT id FROM parking_sessions WHERE vehicle_id=? AND active=1 LIMIT 1',
          [input.vehicleId],
        );
        if (existing.length) throw new Error('This vehicle already has an active parking session.');
        if (vehicle.normalizedRegistration) {
          const samePhysicalVehicle = await tx.query<{ id: string }>(
            `SELECT s.id FROM parking_sessions s JOIN parking_vehicles v ON v.id=s.vehicle_id
             WHERE s.active=1 AND v.normalized_registration=? LIMIT 1`,
            [vehicle.normalizedRegistration],
          );
          if (samePhysicalVehicle.length)
            throw new Error(
              'A vehicle with this registration number is already parked under another profile.',
            );
        }

        const timestamp = new Date().toISOString();
        const id = crypto.randomUUID();
        const payload = {
          placeName,
          parkingLocation: input.parkingLocation?.trim() || undefined,
          note: input.note?.trim() || undefined,
        };
        await tx.run(
          "INSERT INTO parking_sessions(id,vehicle_id,active,start_timestamp,closing_timestamp,charge_status,charge_source_type,charge_source_id,vehicle_snapshot,payload,created_at,updated_at) VALUES(?,?,?,?,NULL,'UNASSIGNED',NULL,NULL,?,?,?,?)",
          [
            id,
            input.vehicleId,
            1,
            start.toISOString(),
            JSON.stringify(this.snapshot(vehicle)),
            JSON.stringify(payload),
            timestamp,
            timestamp,
          ],
        );
        const session: ParkingSession = {
          id,
          vehicleId: input.vehicleId,
          active: true,
          snapshot: this.snapshot(vehicle),
          placeName,
          parkingLocation: input.parkingLocation?.trim() || undefined,
          note: input.note?.trim() || undefined,
          startTimestamp: start.toISOString(),
          chargeStatus: 'UNASSIGNED',
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        return session;
      })
      .then(async (session) => {
        await this.load();
        return session;
      });
  }

  async editActiveSession(
    id: string,
    input: { placeName: string; parkingLocation?: string; note?: string; startTimestamp: string },
  ): Promise<void> {
    const start = new Date(input.startTimestamp);
    if (!input.placeName.trim()) throw new Error('Place name is required.');
    if (Number.isNaN(start.getTime()) || start.getTime() > Date.now())
      throw new Error('Parking start time cannot be in the future.');
    await this.database.atomic(async (tx) => {
      const row = await tx.query<SessionRow>(
        'SELECT * FROM parking_sessions WHERE id=? AND active=1',
        [id],
      );
      if (!row[0]) throw new Error('Active parking session not found.');
      const payload = {
        placeName: input.placeName.trim(),
        parkingLocation: input.parkingLocation?.trim() || undefined,
        note: input.note?.trim() || undefined,
      };
      await tx.run(
        'UPDATE parking_sessions SET start_timestamp=?,payload=?,updated_at=? WHERE id=?',
        [start.toISOString(), JSON.stringify(payload), new Date().toISOString(), id],
      );
    });
    await this.load();
  }

  async closeParking(id: string, closingTimestamp: string): Promise<void> {
    const closing = new Date(closingTimestamp);
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<SessionRow>(
        'SELECT * FROM parking_sessions WHERE id=? AND active=1',
        [id],
      );
      const row = rows[0];
      if (!row) throw new Error('Active parking session not found.');
      const start = new Date(row.start_timestamp);
      if (
        Number.isNaN(closing.getTime()) ||
        closing.getTime() < start.getTime() ||
        closing.getTime() > Date.now()
      )
        throw new Error('Closing time must be between the start time and now.');
      await tx.run(
        'UPDATE parking_sessions SET active=0,closing_timestamp=?,updated_at=? WHERE id=?',
        [closing.toISOString(), new Date().toISOString(), id],
      );
      await this.enforceHistoryRetention(tx);
      await this.archiveExpired(tx);
    });
    await this.load();
  }

  private async enforceHistoryRetention(tx: DatabaseSession): Promise<void> {
    const limit = Math.max(0, this.environment.parkingHistoryLimit ?? 100);
    await tx.run(PARKING_RETENTION_SQL, [limit]);
  }

  async deleteHistory(id: string): Promise<void> {
    await this.database.atomic(async (tx) => {
      await tx.run('DELETE FROM parking_sessions WHERE id=? AND active=0', [id]);
    });
    await this.load();
  }

  eligibleActivities(session: ParkingSession): readonly EligibleParkingActivity[] {
    const startDate = this.localDate(session.startTimestamp);
    const endDate = this.localDate(session.closingTimestamp ?? session.startTimestamp);
    const earliest = this.addLocalDays(startDate, -1);
    const latest = this.addLocalDays(endDate, 1);

    const card = this.store
      .transactions()
      .filter(
        (transaction) =>
          transaction.type === 'PURCHASE' && transaction.paymentMethod !== 'WALLET_LOADING',
      )
      .filter(
        (transaction) =>
          transaction.transactionDate >= earliest && transaction.transactionDate <= latest,
      )
      .map((transaction) => this.cardActivity(transaction));

    const seenWalletReferences = new Set<string>();
    const wallet = this.wallets
      .events()
      .filter((event) => event.eventType === 'PURCHASE')
      .filter((event) => event.eventDate >= earliest && event.eventDate <= latest)
      .filter((event) => {
        if (!event.sourceTransactionId) return true;
        if (seenWalletReferences.has(event.sourceTransactionId)) return false;
        seenWalletReferences.add(event.sourceTransactionId);
        return true;
      })
      .map((event) => this.walletActivity(event));

    const walletReferences = new Set(
      this.wallets
        .events()
        .filter((event) => event.eventType === 'PURCHASE')
        .map((event) => event.sourceTransactionId),
    );
    return [...card.filter((activity) => !walletReferences.has(activity.id)), ...wallet].sort(
      (left, right) =>
        Number(/park|garage/i.test(right.merchant)) - Number(/park|garage/i.test(left.merchant)) ||
        right.date.localeCompare(left.date),
    );
  }

  /** Calendar date on the device for an instant, matching recorded transaction dates. */
  localDate(timestamp: string): string {
    return currentLocalCalendar(new Date(timestamp)).dateIso;
  }

  activityRange(session: ParkingSession): { from: string; to: string } {
    return {
      from: addIsoCalendarDays(this.localDate(session.startTimestamp), -1),
      to: addIsoCalendarDays(this.localDate(session.closingTimestamp ?? session.startTimestamp), 1),
    };
  }

  private addLocalDays(date: string, days: number): string {
    return addIsoCalendarDays(date, days);
  }

  /** True when another retained parking session already uses this financial activity. */
  isActivityAssigned(activity: EligibleParkingActivity, exceptSessionId?: string): boolean {
    return this.sessions().some(
      (session) =>
        session.id !== exceptSessionId &&
        session.chargeStatus === 'ASSIGNED' &&
        ((session.chargeSourceType === activity.kind && session.chargeSourceId === activity.id) ||
          (!!activity.linkedTransactionId &&
            session.chargeSourceType === 'CARD_TRANSACTION' &&
            session.chargeSourceId === activity.linkedTransactionId) ||
          (activity.kind === 'CARD_TRANSACTION' &&
            session.chargeSourceType === 'CONSUMER_WALLET_EVENT' &&
            this.wallets
              .events()
              .some(
                (event) =>
                  event.id === session.chargeSourceId && event.sourceTransactionId === activity.id,
              ))),
    );
  }

  private cardActivity(transaction: CardTransaction): EligibleParkingActivity {
    const source = this.store.paymentSources().find((item) => item.id === transaction.cardId);
    const card = this.store.cards().find((item) => item.id === transaction.cardId);
    return {
      kind: 'CARD_TRANSACTION',
      id: transaction.id,
      merchant: transaction.merchant?.trim() || transaction.notes?.trim() || 'Recorded purchase',
      amountMinor: transaction.amountMinor,
      currencyCode: transaction.currencyCode,
      date: transaction.transactionDate,
      time: transaction.transactionTime,
      method: card?.nickname || source?.nickname || 'Card / bank purchase',
    };
  }

  private walletActivity(event: ConsumerWalletEvent): EligibleParkingActivity {
    const wallet = this.wallets.wallets().find((item) => item.id === event.walletId);
    return {
      kind: 'CONSUMER_WALLET_EVENT',
      id: event.id,
      merchant:
        event.merchant?.trim() || event.notes?.trim() || event.memo?.trim() || 'Wallet purchase',
      amountMinor: event.amountMinor,
      currencyCode: 'INR',
      date: event.eventDate,
      time: event.eventTime,
      method: wallet?.nickname || wallet?.customName || 'Consumer wallet',
      linkedTransactionId: event.sourceTransactionId,
    };
  }

  async assignCharge(
    id: string,
    selection:
      { kind: 'FREE' } | { kind: 'CARD_TRANSACTION' | 'CONSUMER_WALLET_EVENT'; sourceId: string },
  ): Promise<void> {
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<SessionRow>(
        'SELECT * FROM parking_sessions WHERE id=? AND active=0',
        [id],
      );
      if (!rows[0]) throw new Error('Completed parking session not found.');
      const session = this.parseSession(rows[0]);
      if (session.chargeStatus === 'FREE')
        throw new Error('This parking charge is already finalized.');
      if (session.chargeSourceType && session.chargeSourceId) {
        const table =
          session.chargeSourceType === 'CARD_TRANSACTION'
            ? 'card_transactions'
            : 'consumer_wallet_events';
        const previous = await tx.query<{ id: string }>(`SELECT id FROM ${table} WHERE id=?`, [
          session.chargeSourceId,
        ]);
        if (previous.length) throw new Error('This parking charge is already finalized.');
      }

      if (selection.kind === 'FREE') {
        await tx.run(
          'UPDATE parking_sessions SET charge_status=?,charge_source_type=NULL,charge_source_id=NULL,updated_at=? WHERE id=?',
          ['FREE', new Date().toISOString(), id],
        );
      } else {
        const sourceType = selection.kind;
        const duplicate = await tx.query<{ id: string }>(
          "SELECT id FROM parking_sessions WHERE charge_status='ASSIGNED' AND charge_source_type=? AND charge_source_id=? AND id<>? LIMIT 1",
          [sourceType, selection.sourceId, id],
        );
        if (duplicate.length)
          throw new Error(
            'This financial activity is already assigned to another parking session.',
          );
        if (sourceType === 'CONSUMER_WALLET_EVENT') {
          const reference = await tx.query<{ source_transaction_id: string | null }>(
            'SELECT source_transaction_id FROM consumer_wallet_events WHERE id=?',
            [selection.sourceId],
          );
          if (reference[0]?.source_transaction_id) {
            const represented = await tx.query<{ id: string }>(
              `SELECT s.id FROM parking_sessions s
              LEFT JOIN consumer_wallet_events e ON s.charge_source_type='CONSUMER_WALLET_EVENT' AND e.id=s.charge_source_id
              WHERE s.active=0 AND s.charge_status='ASSIGNED' AND s.id<>? AND
              ((s.charge_source_type='CARD_TRANSACTION' AND s.charge_source_id=?) OR e.source_transaction_id=?) LIMIT 1`,
              [id, reference[0].source_transaction_id, reference[0].source_transaction_id],
            );
            if (represented.length)
              throw new Error(
                'This financial activity is already assigned to another parking session.',
              );
          }
        }
        const range = this.activityRange(session);
        const exists =
          sourceType === 'CARD_TRANSACTION'
            ? await tx.query<{ id: string }>(
                "SELECT id FROM card_transactions WHERE id=? AND type='PURCHASE' AND transaction_date BETWEEN ? AND ? AND COALESCE(json_extract(payload,'$.paymentMethod'),'')<>'WALLET_LOADING' AND NOT EXISTS(SELECT 1 FROM consumer_wallet_events WHERE event_type='PURCHASE' AND source_transaction_id=card_transactions.id)",
                [selection.sourceId, range.from, range.to],
              )
            : await tx.query<{ id: string }>(
                "SELECT id FROM consumer_wallet_events WHERE id=? AND event_type='PURCHASE' AND event_date BETWEEN ? AND ?",
                [selection.sourceId, range.from, range.to],
              );
        if (!exists.length)
          throw new Error('The selected financial activity is no longer available.');
        await tx.run(
          'UPDATE parking_sessions SET charge_status=?,charge_source_type=?,charge_source_id=?,updated_at=? WHERE id=?',
          ['ASSIGNED', sourceType, selection.sourceId, new Date().toISOString(), id],
        );
      }
    });
    await this.load();
  }

  chargeActivity(session: ParkingSession): EligibleParkingActivity | undefined {
    if (session.chargeSourceType === 'CARD_TRANSACTION') {
      const record = this.store
        .transactions()
        .find((transaction) => transaction.id === session.chargeSourceId);
      return record ? this.cardActivity(record) : undefined;
    }
    if (session.chargeSourceType === 'CONSUMER_WALLET_EVENT') {
      const record = this.wallets.events().find((event) => event.id === session.chargeSourceId);
      return record ? this.walletActivity(record) : undefined;
    }
    return undefined;
  }

  async linkFastagVehicle(manualId: string, linkedId: string): Promise<void> {
    await this.database.atomic(async (tx) => {
      const rows = await tx.query<VehicleRow>('SELECT * FROM parking_vehicles WHERE id IN (?,?)', [
        manualId,
        linkedId,
      ]);
      const manual = rows.find((row) => row.id === manualId);
      const linked = rows.find((row) => row.id === linkedId);
      if (!manual || manual.fastag_source_id || !linked?.fastag_source_id)
        throw new Error('Choose a manual vehicle and a FASTag profile.');
      if (
        !manual.normalized_registration ||
        manual.normalized_registration !== linked.normalized_registration
      )
        throw new Error('Only vehicles with the same registration number can be linked.');
      const active = await tx.query<{ id: string }>(
        'SELECT id FROM parking_sessions WHERE active=1 AND vehicle_id IN (?,?)',
        [manualId, linkedId],
      );
      if (active.length) throw new Error('Close active parking before linking these profiles.');
      const profile = this.parseVehicle(manual);
      const discovered = this.parseVehicle(linked);
      await tx.run('UPDATE parking_sessions SET vehicle_id=? WHERE vehicle_id=?', [
        manualId,
        linkedId,
      ]);
      await tx.run('DELETE FROM parking_vehicles WHERE id=?', [linkedId]);
      const timestamp = new Date().toISOString();
      const next: ParkingVehicle = {
        ...profile,
        ownerName: profile.ownerName.trim() || discovered.ownerName,
        vehicleType: profile.vehicleType || discovered.vehicleType,
        displayName: profile.displayName || discovered.displayName,
        make: profile.make || discovered.make,
        model: profile.model || discovered.model,
        colour: profile.colour || discovered.colour,
        fastagSourceId: discovered.fastagSourceId,
        registrationNumber: discovered.registrationNumber,
        normalizedRegistration: discovered.normalizedRegistration,
        archiveDuration: 'KEEP_ACTIVE',
        archiveDeadline: undefined,
        archived: discovered.archived,
        updatedAt: timestamp,
      };
      await tx.run(
        'UPDATE parking_vehicles SET fastag_source_id=?,normalized_registration=?,archived=?,payload=?,updated_at=? WHERE id=?',
        [
          linked.fastag_source_id,
          linked.normalized_registration,
          linked.archived,
          JSON.stringify(next),
          timestamp,
          manualId,
        ],
      );
    });
    await this.load();
  }

  vehicleName(vehicle: ParkingVehicle): string {
    return this.displayVehicleName(vehicle);
  }

  elapsed(session: ParkingSession, now = Date.now()): string {
    const minutes = Math.max(
      0,
      Math.floor((now - new Date(session.startTimestamp).getTime()) / 60000),
    );
    if (minutes < 1) return 'Just now';
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const remainder = minutes % 60;
    if (days)
      return `${days} day${days === 1 ? '' : 's'} ${hours ? `${hours}h` : ''}${remainder ? ` ${remainder}m` : ''}`.trim();
    if (hours) return `${hours}h${remainder ? ` ${remainder}m` : ''}`;
    return `${remainder}m`;
  }
}
