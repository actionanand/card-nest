import { computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ParkingMemo } from './parking-memo';
import { ParkingMemoService } from './parking-memo.service';
import { ParkingSession, ParkingVehicle } from './parking-memo-model';
import { SnackbarService } from '../../../core/services/snackbar.service';
import { DateFormatService } from '../../../core/services/date-format.service';

describe('Parking Memo dialogs and sections', () => {
  const vehicles = signal<readonly ParkingVehicle[]>([]);
  const sessions = signal<readonly ParkingSession[]>([]);
  const vehicle: ParkingVehicle = {
    id: 'manual',
    ownerName: 'Driver',
    vehicleType: 'TRUCK',
    displayName: 'Delivery truck',
    registrationNumber: 'INT-123',
    ownership: 'SELF',
    archiveDuration: 'KEEP_ACTIVE',
    archived: false,
    createdAt: '2026-12-12',
    updatedAt: '2026-12-12',
  };
  const service = {
    vehicles,
    sessions,
    activeVehicles: computed(() => vehicles().filter((profile) => !profile.archived)),
    archivedVehicles: computed(() => vehicles().filter((profile) => profile.archived)),
    activeSessions: computed(() => sessions().filter((session) => session.active)),
    history: computed(() => sessions().filter((session) => !session.active)),
    loading: signal(false),
    error: signal<string | null>(null),
    initialise: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    saveVehicle: vi.fn(async () => vehicle),
    parkVehicle: vi.fn(async () => undefined),
    editActiveSession: vi.fn(async () => undefined),
    closeParking: vi.fn(async () => undefined),
    archiveVehicle: vi.fn(async () => undefined),
    deleteVehicle: vi.fn(async () => undefined),
    reactivateVehicle: vi.fn(async () => undefined),
    deleteHistory: vi.fn(async () => undefined),
    assignCharge: vi.fn(async () => undefined),
    vehicleName: (profile: ParkingVehicle) =>
      profile.displayName || profile.registrationNumber || 'Vehicle',
    elapsed: () => '1h',
    eligibleActivities: () => [],
    chargeActivity: () => undefined,
    activityRange: () => ({ from: '2026-12-11', to: '2026-12-13' }),
    isActivityAssigned: vi.fn(() => false),
  };
  beforeEach(() => {
    vi.clearAllMocks();
    vehicles.set([vehicle]);
    sessions.set([]);
    TestBed.configureTestingModule({
      imports: [ParkingMemo],
      providers: [
        { provide: ParkingMemoService, useValue: service },
        { provide: SnackbarService, useValue: { show: vi.fn() } },
        { provide: DateFormatService, useValue: { format: () => '12-12-2026' } },
      ],
    });
  });

  it('opens Active Parking by default and preselects the single available vehicle with current local time', async () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.section()).toBe('ACTIVE');
    fixture.componentInstance.openPark();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.parkForm.controls.vehicleId.value).toBe('manual');
    expect(fixture.componentInstance.parkForm.controls.date.value).toBe(
      fixture.componentInstance.localDate(),
    );
    expect(fixture.nativeElement.querySelector('app-profile-modal')).not.toBeNull();
    fixture.componentInstance.closeParkForm();
    fixture.detectChanges();
    expect(service.parkVehicle).not.toHaveBeenCalled();
  });

  it('validates required owner/type and hides automatic policy and lifecycle actions for FASTag', async () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    const page = fixture.componentInstance;
    page.openVehicle();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(page.vehicleForm.invalid).toBe(true);
    page.vehicleForm.patchValue({ ownerName: '  ', vehicleType: 'BUS' });
    expect(page.vehicleForm.invalid).toBe(true);
    const linked = { ...vehicle, fastagSourceId: 'tag' };
    vehicles.set([linked]);
    page.openVehicle(linked);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('input[formControlName="registrationNumber"]').readOnly,
    ).toBe(true);
    page.vehicleFormOpen.set(false);
    page.section.set('VEHICLES');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Archive vehicle"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Delete vehicle"]')).toBeNull();
  });

  it.each(['archive', 'reactivate', 'delete'] as const)(
    'requires confirmation before manual %s',
    async (action) => {
      const fixture = TestBed.createComponent(ParkingMemo);
      fixture.detectChanges();
      const page = fixture.componentInstance;
      if (action === 'archive') page.archiveVehicle(vehicle);
      else if (action === 'reactivate') page.reactivateVehicle(vehicle);
      else page.deleteVehicle(vehicle);
      fixture.detectChanges();
      await fixture.whenStable();
      const method =
        action === 'archive'
          ? service.archiveVehicle
          : action === 'reactivate'
            ? service.reactivateVehicle
            : service.deleteVehicle;
      expect(method).not.toHaveBeenCalled();
      expect(page.confirmation()?.message).toContain('Delivery truck');
      await page.performConfirmation();
      expect(method).toHaveBeenCalledWith('manual');
    },
  );

  it('opens a closing confirmation and cancellation never closes parking', async () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    const session: ParkingSession = {
      id: 'active',
      vehicleId: 'manual',
      active: true,
      snapshot: { ...vehicle },
      placeName: 'Depot',
      startTimestamp: new Date(Date.now() - 3600000).toISOString(),
      chargeStatus: 'UNASSIGNED',
      createdAt: 'now',
      updatedAt: 'now',
    };
    fixture.componentInstance.openClose(session);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain('Total duration:');
    fixture.componentInstance.closeParkingForm();
    expect(service.closeParking).not.toHaveBeenCalled();
  });

  it('requires explicit final charge acknowledgement and locks free parking in history', async () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    const session: ParkingSession = {
      id: 'complete',
      active: false,
      snapshot: { ...vehicle },
      placeName: 'Depot',
      startTimestamp: '2026-12-12T10:00:00Z',
      closingTimestamp: '2026-12-12T11:00:00Z',
      chargeStatus: 'UNASSIGNED',
      createdAt: 'now',
      updatedAt: 'now',
    };
    const page = fixture.componentInstance;
    page.openCharge(session);
    page.chargeSelection.set('FREE');
    await page.assignCharge();
    expect(service.assignCharge).not.toHaveBeenCalled();
    page.chargeConfirmed.set(true);
    await page.assignCharge();
    expect(service.assignCharge).toHaveBeenCalledWith('complete', { kind: 'FREE' });
    sessions.set([{ ...session, chargeStatus: 'FREE' }]);
    page.section.set('HISTORY');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[aria-label="Assign parking charge"]')).toBeNull();
  });

  it('disables Park Vehicle without an available vehicle and uppercases registrations', async () => {
    vehicles.set([]);
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    await fixture.whenStable();
    const park = [...fixture.nativeElement.querySelectorAll('button')].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === 'Park Vehicle',
    ) as HTMLButtonElement;
    expect(park.disabled).toBe(true);
    const page = fixture.componentInstance;
    page.vehicleForm.controls.registrationNumber.setValue('ka 01 ab 1234');
    page.uppercaseRegistration();
    expect(page.vehicleForm.controls.registrationNumber.value).toBe('KA 01 AB 1234');
  });

  it.each([
    ['Asia/Kolkata', '2026-12-13', '01:30'],
    ['UTC', '2026-12-12', '20:00'],
    ['America/Los_Angeles', '2026-12-12', '12:00'],
    ['Europe/London', '2026-12-12', '20:00'],
  ])(
    'uses the %s device timezone for default and entered parking times',
    async (timeZone, date, time) => {
      const native = Intl.DateTimeFormat.prototype.resolvedOptions;
      vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
        this: Intl.DateTimeFormat,
      ) {
        return { ...native.call(this), timeZone } as Intl.ResolvedDateTimeFormatOptions;
      });
      const fixture = TestBed.createComponent(ParkingMemo);
      fixture.detectChanges();
      const page = fixture.componentInstance;
      const instant = new Date('2026-12-12T20:00:00Z');
      expect(page.localDate(instant)).toBe(date);
      expect(page.localTime(instant)).toBe(time);
      page.openPark();
      page.parkForm.patchValue({ placeName: 'Mall', date, time });
      await page.submitParking();
      expect(service.parkVehicle).toHaveBeenCalledWith(
        expect.objectContaining({ startTimestamp: '2026-12-12T20:00:00.000Z' }),
      );
      vi.restoreAllMocks();
    },
  );

  it('defaults a Self vehicle changing ownership to one week and preserves explicit policies', () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    const page = fixture.componentInstance;
    page.openVehicle(vehicle);
    page.vehicleForm.controls.ownership.setValue('RENTED');
    expect(page.vehicleForm.controls.archiveDuration.value).toBe('1_WEEK');
    page.openVehicle({ ...vehicle, ownership: 'RELATIVE', archiveDuration: '2_WEEKS' });
    expect(page.vehicleForm.controls.archiveDuration.value).toBe('2_WEEKS');
    page.openVehicle({ ...vehicle, ownership: 'RENTED', archiveDuration: 'KEEP_ACTIVE' });
    expect(page.vehicleForm.controls.archiveDuration.value).toBe('KEEP_ACTIVE');
  });

  it('shows automatic archive indicators only for manual Relative/Rented vehicles', () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    const page = fixture.componentInstance;
    const now = Date.now();
    page.elapsedNow.set(now);
    const rented = (deadlineMs: number): ParkingVehicle => ({
      ...vehicle,
      ownership: 'RENTED',
      archiveDuration: '1_WEEK',
      archiveDeadline: new Date(deadlineMs).toISOString(),
    });
    expect(page.archiveIndicator(rented(now + 5 * 86_400_000))).toMatch(/^Archives in [45] days$/);
    expect(page.archiveIndicator(rented(now - 1000))).toBe('Archives today');
    expect(
      page.archiveIndicator({ ...vehicle, ownership: 'RELATIVE', archiveDuration: 'KEEP_ACTIVE' }),
    ).toBe('Keep active');
    expect(page.archiveIndicator(vehicle)).toBeNull();
    expect(
      page.archiveIndicator({ ...rented(now + 86_400_000), fastagSourceId: 'tag' }),
    ).toBeNull();
    sessions.set([
      {
        id: 'parked',
        vehicleId: 'manual',
        active: true,
        snapshot: { ...vehicle },
        placeName: 'Depot',
        startTimestamp: new Date(now - 3600_000).toISOString(),
        chargeStatus: 'UNASSIGNED',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ]);
    expect(page.archiveIndicator(rented(now - 1000))).toBe('Archives after parking closes');
  });

  it('treats manual and FASTag profiles with the same registration as one parked vehicle', () => {
    const manual = { ...vehicle, normalizedRegistration: 'INT123' };
    const tag: ParkingVehicle = {
      ...vehicle,
      id: 'tag-profile',
      fastagSourceId: 'tag',
      normalizedRegistration: 'INT123',
    };
    vehicles.set([manual, tag]);
    sessions.set([
      {
        id: 'parked',
        vehicleId: 'manual',
        active: true,
        snapshot: { ...vehicle },
        placeName: 'Depot',
        startTimestamp: new Date(Date.now() - 60_000).toISOString(),
        chargeStatus: 'UNASSIGNED',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ]);
    const page = TestBed.createComponent(ParkingMemo).componentInstance;
    expect(page.hasActiveParking(tag)).toBe(true);
    expect(page.availableVehicles()).toEqual([]);
  });

  it('shows history as one collapsed summary line with details on expand', async () => {
    sessions.set([
      {
        id: 'done',
        active: false,
        snapshot: { ...vehicle },
        placeName: 'Depot',
        parkingLocation: 'P2',
        startTimestamp: '2026-12-12T10:00:00Z',
        closingTimestamp: '2026-12-12T11:00:00Z',
        chargeStatus: 'UNASSIGNED',
        createdAt: 'now',
        updatedAt: 'now',
      },
    ]);
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.componentInstance.section.set('HISTORY');
    fixture.detectChanges();
    const details = fixture.nativeElement.querySelector(
      'details.history-card',
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('Depot');
    expect(details.querySelector('summary')?.textContent).toContain('Not assigned');
  });

  it('preserves start timestamp seconds on metadata-only parking edits', async () => {
    const fixture = TestBed.createComponent(ParkingMemo);
    fixture.detectChanges();
    const session: ParkingSession = {
      id: 'active',
      vehicleId: 'manual',
      active: true,
      snapshot: { ...vehicle },
      placeName: 'Depot',
      startTimestamp: new Date(Date.now() - 3600123).toISOString(),
      chargeStatus: 'UNASSIGNED',
      createdAt: 'now',
      updatedAt: 'now',
    };
    fixture.componentInstance.openEditParking(session);
    fixture.componentInstance.parkForm.controls.placeName.setValue('Updated depot');
    await fixture.componentInstance.submitParking();
    expect(service.editActiveSession).toHaveBeenCalledWith(
      'active',
      expect.objectContaining({
        startTimestamp: session.startTimestamp,
        placeName: 'Updated depot',
      }),
    );
  });
});
