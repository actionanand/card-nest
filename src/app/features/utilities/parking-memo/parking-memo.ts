import { LoadingService, loadingOperation } from '../../../core/services/loading.service';
import { AppDatePicker } from '../../../shared/app-date-picker';
import { DecimalPipe } from '@angular/common';
import { Component, computed, DestroyRef, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { ProfileModal } from '../../../shared/profile-modal';
import { ConfirmationDialog } from '../../../shared/confirmation-dialog';
import { AppIcon } from '../../../shared/app-icon';
import { AppSelectOption, AppSelectPicker } from '../../../shared/app-select-picker';
import { SnackbarService } from '../../../core/services/snackbar.service';
import { AppDatePipe, DateFormatService } from '../../../core/services/date-format.service';
import {
  calendarDayDifference,
  currentLocalCalendar,
  resolveDeviceTimeZone,
  zonedWallTimeToInstant,
} from '../../../core/services/device-date';
import { ParkingMemoService, EligibleParkingActivity } from './parking-memo.service';
import {
  ParkingArchiveDuration,
  ParkingOwnership,
  ParkingSession,
  ParkingVehicle,
  ParkingVehicleType,
} from './parking-memo-model';

@Component({
  selector: 'app-parking-memo',
  imports: [
    AppDatePipe,
    AppDatePicker,
    ReactiveFormsModule,
    DecimalPipe,
    ProfileModal,
    ConfirmationDialog,
    AppIcon,
    AppSelectPicker,
  ],
  templateUrl: './parking-memo.html',
  styleUrl: './parking-memo.scss',
  host: { '(window:focus)': 'resume()', '(document:visibilitychange)': 'resume()' },
})
export class ParkingMemo implements OnInit, OnDestroy {
  readonly foregroundWork = inject(LoadingService);
  readonly parking = inject(ParkingMemoService);
  private readonly pageLifetime = inject(DestroyRef);
  private readonly snackbar = inject(SnackbarService);
  private readonly dates = inject(DateFormatService);
  readonly section = signal<'ACTIVE' | 'VEHICLES' | 'HISTORY'>('ACTIVE');
  readonly vehicleFormOpen = signal(false);
  readonly editingVehicleId = signal<string | null>(null);
  readonly archivedManualVehicles = computed(() =>
    this.parking.archivedVehicles().filter((vehicle) => !vehicle.fastagSourceId),
  );
  readonly unavailableFastagVehicles = computed(() =>
    this.parking.archivedVehicles().filter((vehicle) => !!vehicle.fastagSourceId),
  );
  readonly editingFastagVehicle = computed(
    () =>
      !!this.parking.vehicles().find((vehicle) => vehicle.id === this.editingVehicleId())
        ?.fastagSourceId,
  );
  readonly availableVehicles = computed(() =>
    this.parking.activeVehicles().filter((vehicle) => !this.hasActiveParking(vehicle)),
  );
  readonly vehicleOptions = computed(() =>
    this.availableVehicles().map((vehicle) => ({
      value: vehicle.id,
      label: this.vehicleName(vehicle),
    })),
  );
  selectedChargeId(): string | undefined {
    const selection = this.chargeSelection();
    return selection && selection !== 'FREE' ? selection.id : undefined;
  }
  readonly parkFormOpen = signal(false);
  readonly closeCandidate = signal<ParkingSession | null>(null);
  readonly chargeCandidate = signal<ParkingSession | null>(null);
  readonly historySearch = signal('');
  readonly historyVehicle = signal('');
  readonly editingSession = signal<ParkingSession | null>(null);
  readonly historyVehicleOptions = computed(() => {
    const profiles = new Map<string, string>();
    for (const session of this.parking.history()) {
      const current = this.parking
        .vehicles()
        .find((vehicle) => vehicle.id === this.historyVehicleKey(session));
      profiles.set(
        this.historyVehicleKey(session),
        (current && this.vehicleName(current)) ||
          session.snapshot.displayName ||
          session.snapshot.registrationNumber ||
          session.snapshot.ownerName ||
          'Vehicle',
      );
    }
    return [
      { value: '', label: 'All vehicles' },
      ...Array.from(profiles, ([value, label]) => ({ value, label })),
    ];
  });
  readonly chargeSearch = signal('');
  readonly chargeSelection = signal<EligibleParkingActivity | 'FREE' | null>(null);
  readonly chargeConfirmed = signal(false);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);
  readonly elapsedNow = signal(Date.now());
  readonly confirmation = signal<{
    title: string;
    message: string;
    confirmLabel: string;
    action: () => Promise<void>;
  } | null>(null);
  private timer: ReturnType<typeof setInterval> | undefined;
  private defaultClosingTimestamp = new Date().toISOString();

  readonly vehicleTypeOptions: readonly AppSelectOption[] = [
    { value: 'TWO_WHEELER', label: 'Two-wheeler' },
    { value: 'FOUR_WHEELER', label: 'Four-wheeler' },
    { value: 'BUS', label: 'Bus' },
    { value: 'TRUCK', label: 'Truck' },
    { value: 'CYCLE', label: 'Cycle' },
  ];
  readonly ownershipOptions: readonly AppSelectOption[] = [
    { value: 'SELF', label: 'Self' },
    { value: 'RELATIVE', label: "Relative's" },
    { value: 'RENTED', label: 'Rented' },
  ];
  readonly archiveDurationOptions: readonly AppSelectOption[] = [
    { value: '1_DAY', label: '1 day' },
    { value: '3_DAYS', label: '3 days' },
    { value: '1_WEEK', label: '1 week' },
    { value: '2_WEEKS', label: '2 weeks' },
    { value: '30_DAYS', label: '30 days' },
    { value: 'KEEP_ACTIVE', label: 'Keep active' },
  ];

  readonly vehicleForm = new FormGroup({
    ownerName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(80)],
    }),
    vehicleType: new FormControl<ParkingVehicleType | ''>('', {
      nonNullable: true,
      validators: Validators.required,
    }),
    registrationNumber: new FormControl('', {
      nonNullable: true,
      validators: Validators.maxLength(40),
    }),
    displayName: new FormControl('', { nonNullable: true, validators: Validators.maxLength(80) }),
    make: new FormControl('', { nonNullable: true, validators: Validators.maxLength(80) }),
    model: new FormControl('', { nonNullable: true, validators: Validators.maxLength(80) }),
    colour: new FormControl('', { nonNullable: true, validators: Validators.maxLength(40) }),
    ownership: new FormControl<ParkingOwnership>('SELF', { nonNullable: true }),
    archiveDuration: new FormControl<ParkingArchiveDuration>('1_WEEK', { nonNullable: true }),
  });

  readonly parkForm = new FormGroup({
    vehicleId: new FormControl('', { nonNullable: true, validators: Validators.required }),
    placeName: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(/\S/), Validators.maxLength(120)],
    }),
    parkingLocation: new FormControl('', {
      nonNullable: true,
      validators: Validators.maxLength(120),
    }),
    note: new FormControl('', { nonNullable: true, validators: Validators.maxLength(300) }),
    date: new FormControl(this.localDate(), { nonNullable: true, validators: Validators.required }),
    time: new FormControl(this.localTime(), { nonNullable: true, validators: Validators.required }),
  });

  readonly closeDate = new FormControl(this.localDate(), {
    nonNullable: true,
    validators: Validators.required,
  });
  readonly closeTime = new FormControl(this.localTime(), {
    nonNullable: true,
    validators: Validators.required,
  });

  readonly historyResults = computed(() => {
    const search = this.historySearch().trim().toLowerCase();
    return this.parking.history().filter((session) => {
      if (this.historyVehicle() && this.historyVehicleKey(session) !== this.historyVehicle())
        return false;
      if (!search) return true;
      const values = [
        session.snapshot.ownerName,
        session.snapshot.registrationNumber,
        session.snapshot.displayName,
        session.placeName,
        session.parkingLocation,
        session.note,
      ];
      return values.some((value) => value?.toLowerCase().includes(search));
    });
  });

  readonly eligibleActivities = computed(() => {
    const session = this.chargeCandidate();
    if (!session) return [] as readonly EligibleParkingActivity[];
    const search = this.chargeSearch().trim().toLowerCase();
    return this.parking
      .eligibleActivities(session)
      .filter(
        (activity) =>
          !search ||
          `${activity.merchant} ${activity.amountMinor / 100} ${activity.currencyCode}`
            .toLowerCase()
            .includes(search),
      );
  });

  ngOnInit(): void {
    void this.foregroundWork.run(
      'Loading Parking Memo…',
      () => this.parking.initialise(),
      this.pageLifetime,
    );
    this.timer = setInterval(() => {
      this.elapsedNow.set(Date.now());
      void this.parking.refresh();
    }, 60000);
  }

  ngOnDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  resume(): void {
    if (document.visibilityState !== 'hidden') {
      this.elapsedNow.set(Date.now());
      void this.parking.refresh();
    }
  }

  /** Linked profiles move sessions to the surviving vehicle; deleted vehicles fall back to the snapshot. */
  historyVehicleKey(session: ParkingSession): string {
    return session.vehicleId ?? session.snapshot.vehicleId ?? session.id;
  }

  /** Same registration under a manual and a FASTag profile is one physical vehicle. */
  hasActiveParking(vehicle: ParkingVehicle): boolean {
    return this.parking.activeSessions().some((session) => {
      if (session.vehicleId === vehicle.id) return true;
      if (!vehicle.normalizedRegistration) return false;
      const parked = this.parking.vehicles().find((item) => item.id === session.vehicleId);
      return parked?.normalizedRegistration === vehicle.normalizedRegistration;
    });
  }

  archiveIndicator(vehicle: ParkingVehicle): string | null {
    if (vehicle.fastagSourceId || vehicle.ownership === 'SELF' || vehicle.archived) return null;
    if (vehicle.archiveDuration === 'KEEP_ACTIVE' || !vehicle.archiveDeadline) return 'Keep active';
    const deadline = new Date(vehicle.archiveDeadline);
    if (deadline.getTime() <= this.elapsedNow())
      return this.hasActiveParking(vehicle) ? 'Archives after parking closes' : 'Archives today';
    const days = calendarDayDifference(
      this.localDate(new Date(this.elapsedNow())),
      this.localDate(deadline),
    );
    if (days <= 0) return 'Archives today';
    if (days === 1) return 'Archives tomorrow';
    return `Archives in ${days} days`;
  }

  matchingFastag(vehicle: ParkingVehicle): ParkingVehicle | undefined {
    return !vehicle.fastagSourceId && vehicle.normalizedRegistration
      ? this.parking
          .vehicles()
          .find(
            (profile) =>
              profile.fastagSourceId &&
              profile.normalizedRegistration === vehicle.normalizedRegistration,
          )
      : undefined;
  }

  linkFastag(vehicle: ParkingVehicle, linked: ParkingVehicle): void {
    this.askLifecycle(
      'Link FASTag vehicle?',
      `Link ${this.vehicleName(vehicle)} to ${this.vehicleName(linked)}? Vehicle metadata and parking history will be preserved. Registration and availability will be controlled from Wallets.`,
      'Link FASTag',
      () => this.parking.linkFastagVehicle(vehicle.id, linked.id),
    );
  }

  /** Parking dates and times are entered and shown in the device's current timezone. */
  localDate(date = new Date()): string {
    return currentLocalCalendar(date).dateIso;
  }

  localTime(date = new Date()): string {
    return currentLocalCalendar(date).timeOfDay.slice(0, 5);
  }

  private deviceTimestamp(date: string, time: string): string {
    const instant = zonedWallTimeToInstant(date, time);
    return Number.isNaN(instant.getTime()) ? '' : instant.toISOString();
  }

  uppercaseRegistration(): void {
    const control = this.vehicleForm.controls.registrationNumber;
    const upper = control.value.toUpperCase();
    if (upper !== control.value) control.setValue(upper);
  }

  vehicleIcon(vehicle: Pick<ParkingVehicle, 'vehicleType'>): string {
    if (vehicle.vehicleType === 'TWO_WHEELER') return 'motorbike';
    if (vehicle.vehicleType === 'BUS') return 'bus';
    if (vehicle.vehicleType === 'TRUCK') return 'truck';
    if (vehicle.vehicleType === 'CYCLE') return 'bike';
    return 'car';
  }

  vehicleName(vehicle: ParkingVehicle): string {
    return this.parking.vehicleName(vehicle);
  }

  openVehicle(vehicle?: ParkingVehicle): void {
    this.editingVehicleId.set(vehicle?.id ?? null);
    this.error.set(null);
    this.vehicleForm.reset({
      ownerName: vehicle?.ownerName ?? '',
      vehicleType: vehicle?.vehicleType ?? '',
      registrationNumber: vehicle?.registrationNumber ?? '',
      displayName: vehicle?.displayName ?? '',
      make: vehicle?.make ?? '',
      model: vehicle?.model ?? '',
      colour: vehicle?.colour ?? '',
      ownership: vehicle?.ownership ?? 'SELF',
      archiveDuration:
        !vehicle || vehicle.ownership === 'SELF' || vehicle.fastagSourceId
          ? '1_WEEK'
          : vehicle.archiveDuration,
    });
    this.vehicleFormOpen.set(true);
  }

  closeVehicleForm(): void {
    if (!this.saving()) this.vehicleFormOpen.set(false);
  }

  @loadingOperation('Saving vehicle…')
  async saveVehicle(): Promise<void> {
    if (this.saving()) return;
    if (this.vehicleForm.invalid) {
      this.vehicleForm.markAllAsTouched();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.parking.saveVehicle(
        this.vehicleForm.getRawValue(),
        this.editingVehicleId() ?? undefined,
      );
      this.vehicleFormOpen.set(false);
      this.snackbar.show(
        this.editingVehicleId() ? 'Vehicle updated.' : 'Vehicle registered.',
        'SUCCESS',
      );
    } catch (error: unknown) {
      this.reportError(error, 'The vehicle could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  openPark(vehicle?: ParkingVehicle): void {
    if (vehicle && (!vehicle.ownerName.trim() || !vehicle.vehicleType)) {
      this.openVehicle(vehicle);
      return;
    }
    this.editingSession.set(null);
    const eligible = this.availableVehicles();
    const selected =
      vehicle && eligible.some((item) => item.id === vehicle.id)
        ? vehicle
        : eligible.length === 1
          ? eligible[0]
          : undefined;
    this.error.set(null);
    const now = new Date();
    this.parkForm.reset({
      vehicleId: selected?.id ?? '',
      placeName: '',
      parkingLocation: '',
      note: '',
      date: this.localDate(now),
      time: this.localTime(now),
    });
    this.parkFormOpen.set(true);
  }

  closeParkForm(): void {
    if (!this.saving()) this.parkFormOpen.set(false);
  }

  @loadingOperation('Saving parking session…')
  async submitParking(): Promise<void> {
    if (this.saving()) return;
    if (this.parkForm.invalid) {
      this.parkForm.markAllAsTouched();
      return;
    }
    const value = this.parkForm.getRawValue();
    this.saving.set(true);
    this.error.set(null);
    try {
      const editing = this.editingSession();
      const originalStart = editing ? new Date(editing.startTimestamp) : undefined;
      const input = {
        vehicleId: value.vehicleId,
        placeName: value.placeName,
        parkingLocation: value.parkingLocation || undefined,
        note: value.note || undefined,
        startTimestamp:
          editing &&
          originalStart &&
          value.date === this.localDate(originalStart) &&
          value.time === this.localTime(originalStart)
            ? editing.startTimestamp
            : this.deviceTimestamp(value.date, value.time),
      };
      if (editing) await this.parking.editActiveSession(editing.id, input);
      else await this.parking.parkVehicle(input);
      this.parkFormOpen.set(false);
      this.section.set('ACTIVE');
      this.snackbar.show(editing ? 'Parking updated.' : 'Parking started.', 'SUCCESS');
    } catch (error: unknown) {
      this.reportError(error, 'Parking could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  openClose(session: ParkingSession): void {
    this.error.set(null);
    const now = new Date();
    this.defaultClosingTimestamp = now.toISOString();
    this.closeCandidate.set(session);
    this.closeDate.setValue(this.localDate(now));
    this.closeTime.setValue(this.localTime(now));
  }

  closeParkingForm(): void {
    if (!this.saving()) this.closeCandidate.set(null);
  }

  @loadingOperation('Closing parking session…')
  async confirmClose(): Promise<void> {
    if (this.saving()) return;
    const session = this.closeCandidate();
    if (!session) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      await this.parking.closeParking(session.id, this.closingTimestamp());
      this.closeCandidate.set(null);
      this.snackbar.show('Parking closed.', 'SUCCESS');
    } catch (error: unknown) {
      this.reportError(error, 'Parking could not be closed.');
    } finally {
      this.saving.set(false);
    }
  }

  askLifecycle(
    title: string,
    message: string,
    confirmLabel: string,
    action: () => Promise<void>,
  ): void {
    this.error.set(null);
    this.confirmation.set({ title, message, confirmLabel, action });
  }

  archiveVehicle(vehicle: ParkingVehicle): void {
    this.askLifecycle(
      'Archive vehicle?',
      `Archive ${this.vehicleName(vehicle)}? The active parking session must be closed first.`,
      'Archive',
      () => this.parking.archiveVehicle(vehicle.id),
    );
  }

  reactivateVehicle(vehicle: ParkingVehicle): void {
    this.askLifecycle(
      'Reactivate vehicle?',
      `Reactivate ${this.vehicleName(vehicle)}?`,
      'Reactivate',
      () => this.parking.reactivateVehicle(vehicle.id),
    );
  }

  deleteVehicle(vehicle: ParkingVehicle): void {
    this.askLifecycle(
      'Delete vehicle?',
      `Permanently delete ${this.vehicleName(vehicle)}? Existing parking history will be preserved.`,
      'Delete permanently',
      () => this.parking.deleteVehicle(vehicle.id),
    );
  }

  @loadingOperation('Updating Parking Memo…')
  async performConfirmation(): Promise<void> {
    if (this.saving()) return;
    const candidate = this.confirmation();
    if (!candidate) return;
    this.saving.set(true);
    try {
      await candidate.action();
      this.confirmation.set(null);
      this.snackbar.show(candidate.confirmLabel + ' complete.', 'SUCCESS');
    } catch (error: unknown) {
      this.reportError(error, 'The action could not be completed.');
    } finally {
      this.saving.set(false);
    }
  }

  openCharge(session: ParkingSession): void {
    this.error.set(null);
    this.chargeCandidate.set(session);
    this.chargeSelection.set(null);
    this.chargeConfirmed.set(false);
    this.chargeSearch.set('');
  }

  @loadingOperation('Assigning parking charge…')
  async assignCharge(): Promise<void> {
    if (this.saving()) return;
    const session = this.chargeCandidate();
    const selection = this.chargeSelection();
    if (!session || !selection || !this.chargeConfirmed()) return;
    if (selection !== 'FREE' && this.parking.isActivityAssigned(selection, session.id)) return;
    this.saving.set(true);
    try {
      await this.parking.assignCharge(
        session.id,
        selection === 'FREE' ? { kind: 'FREE' } : { kind: selection.kind, sourceId: selection.id },
      );
      this.chargeCandidate.set(null);
      this.snackbar.show('Parking charge assigned.', 'SUCCESS');
    } catch (error: unknown) {
      this.reportError(error, 'The charge could not be assigned.');
    } finally {
      this.saving.set(false);
    }
  }

  deleteHistory(session: ParkingSession): void {
    this.askLifecycle(
      'Delete history?',
      `Delete this parking record for ${session.snapshot.displayName || session.snapshot.registrationNumber || 'the vehicle'}? Associated financial transactions will be preserved.`,
      'Delete',
      () => this.parking.deleteHistory(session.id),
    );
  }

  optionLabel(options: readonly AppSelectOption[], value: string): string {
    return options.find((option) => option.value === value)?.label ?? '';
  }

  /** Accepts an ISO calendar date or a full timestamp; timestamps use the device calendar. */
  formatDate(value?: string): string {
    if (!value) return '';
    return this.dates.format(value.length > 10 ? this.localDate(new Date(value)) : value);
  }

  chargeState(session: ParkingSession): 'UNASSIGNED' | 'FREE' | 'ASSIGNED' | 'UNAVAILABLE' {
    if (session.chargeStatus === 'UNASSIGNED' || session.chargeStatus === 'FREE')
      return session.chargeStatus;
    return this.parking.chargeActivity(session) ? 'ASSIGNED' : 'UNAVAILABLE';
  }

  chargeSummary(session: ParkingSession): string {
    const state = this.chargeState(session);
    if (state === 'UNASSIGNED') return 'Not assigned';
    if (state === 'FREE') return 'Free parking';
    if (state === 'UNAVAILABLE') return 'Charge unavailable';
    const activity = this.parking.chargeActivity(session)!;
    return `${(activity.amountMinor / 100).toFixed(2)} ${activity.currencyCode}`;
  }

  elapsed(session: ParkingSession): string {
    return this.parking.elapsed(session, this.elapsedNow());
  }

  formatTimestamp(value?: string): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const time = date.toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone: resolveDeviceTimeZone(),
    });
    return `${this.dates.format(this.localDate(date))} ${time}`;
  }

  private reportError(error: unknown, fallback: string): void {
    const message = error instanceof Error ? error.message : fallback;
    this.error.set(message);
    this.snackbar.show(message, 'WARNING');
  }

  openEditParking(session: ParkingSession): void {
    this.error.set(null);
    this.editingSession.set(session);
    const start = new Date(session.startTimestamp);
    this.parkForm.reset({
      vehicleId: session.vehicleId ?? '',
      placeName: session.placeName,
      parkingLocation: session.parkingLocation ?? '',
      note: session.note ?? '',
      date: this.localDate(start),
      time: this.localTime(start),
    });
    this.parkFormOpen.set(true);
  }

  closingDuration(session: ParkingSession): string {
    const timestamp = new Date(this.closingTimestamp()).getTime();
    return Number.isNaN(timestamp) ? '' : this.parking.elapsed(session, timestamp);
  }

  private closingTimestamp(): string {
    const initial = new Date(this.defaultClosingTimestamp);
    return this.closeDate.value === this.localDate(initial) &&
      this.closeTime.value === this.localTime(initial)
      ? this.defaultClosingTimestamp
      : this.deviceTimestamp(this.closeDate.value, this.closeTime.value);
  }

  formatDuration(session: ParkingSession): string {
    if (!session.closingTimestamp) return this.elapsed(session);
    const start = new Date(session.startTimestamp).getTime();
    const end = new Date(session.closingTimestamp).getTime();
    const minutes = Math.max(0, Math.floor((end - start) / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    const remainder = minutes % 60;
    if (days) return `${days}d ${hours}h${remainder ? ` ${remainder}m` : ''}`;
    if (hours) return `${hours}h${remainder ? ` ${remainder}m` : ''}`;
    return `${remainder}m`;
  }
}
