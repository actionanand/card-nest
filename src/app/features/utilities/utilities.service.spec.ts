import { TestBed } from '@angular/core/testing';
import { DatabaseSession, SqliteDatabase } from '../../core/data/sqlite-database';
import { indiaTodayIso } from '../../core/services/india-date';
import { normalizeIndianMobileNumber } from './utilities.service';
import { UtilitiesService } from './utilities.service';
import { addCalendarDays } from './utilities-calculations';

describe('Indian Utilities phone normalization', () => {
  it('stores optional Indian mobile numbers in normalized +91 form', () => {
    expect(normalizeIndianMobileNumber('9876543210')).toBe('+91-9876543210');
    expect(normalizeIndianMobileNumber('+91 98765 43210')).toBe('+91-9876543210');
    expect(normalizeIndianMobileNumber('+91 (98765) 43210')).toBe('+91-9876543210');
    expect(normalizeIndianMobileNumber('+91-98765-43210')).toBe('+91-9876543210');
    expect(normalizeIndianMobileNumber('')).toBeUndefined();
  });

  it('rejects short, long and non-mobile Indian numbers', () => {
    for (const value of [
      '12345',
      '1234567890',
      '+1 9876543210',
      '+91 0123456789',
      '98765432101',
      'name9876543210',
      '+91 abc 98765 43210',
      '91 98765 43210',
      '+91 98765)43210',
      '0091 9876543210',
    ])
      expect(() => normalizeIndianMobileNumber(value)).toThrow();
  });
});

describe('Indian Utilities service', () => {
  let utilities: UtilitiesService;
  const database = {
    ready: () => true,
    query: vi.fn(async () => []),
    run: vi.fn(async () => 1),
    atomic: vi.fn(async (work: (tx: DatabaseSession) => Promise<unknown>) =>
      work({
        run: async () => 1,
        query: async <T extends Record<string, unknown>>(
          statement: string,
          values: readonly unknown[] = [],
        ) => {
          const records = statement.includes('utility_profiles')
            ? utilities
                .lpgProfiles()
                .filter((profile) => profile.id === values[0])
                .map((profile) => ({
                  id: profile.id,
                  archived: profile.archived ? 1 : 0,
                  payload: JSON.stringify(profile),
                }))
            : statement.includes('tv_profiles')
              ? utilities
                  .tvProfiles()
                  .filter((profile) => profile.id === values[0] && !profile.archived)
                  .map((profile) => ({ id: profile.id, payload: JSON.stringify(profile) }))
              : statement.includes('tv_recharges')
                ? (statement.includes('WHERE id=')
                    ? utilities.tvRecharges().filter((recharge) => recharge.id === values[0])
                    : utilities.tvRechargesFor(String(values[0]))
                  ).map((recharge) => ({ id: recharge.id, payload: JSON.stringify(recharge) }))
                : utilities
                    .lpgEvents()
                    .filter((event) =>
                      statement.includes('WHERE id=')
                        ? event.id === values[0]
                        : event.profileId === values[0],
                    )
                    .map((event) => ({ payload: JSON.stringify(event) }));
          return records as unknown as T[];
        },
      }),
    ),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      providers: [UtilitiesService, { provide: SqliteDatabase, useValue: database }],
    });
    utilities = TestBed.inject(UtilitiesService);
  });

  it('schedules 28-day mobile and 25-day LPG reminders immediately after saving records', async () => {
    const today = '2026-10-26';
    await utilities.setUtilityReminders(true);
    const mobile = await utilities.saveMobileProfile({
      personName: 'Fictional User',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
    });
    const plan = await utilities.saveRecharge({
      profileId: mobile.id,
      planType: 'VOICE_DATA',
      startDate: today,
      validityDays: 28,
    });
    const lpg = await utilities.saveLpgProfile({
      connectionName: 'Fictional home',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'NORMAL',
      estimatedUsageDays: 25,
    });
    await utilities.saveLpgEvent({ profileId: lpg.id, eventType: 'STARTED', eventDate: today });

    const targets = utilities.reminderTargets(today);
    const mobileTargets = targets.filter((target) => target.kind === 'MOBILE_VOICE');
    const lpgTargets = targets.filter((target) => target.kind === 'LPG_ESTIMATE');
    expect(mobileTargets.map((target) => target.scheduleDate)).toEqual([
      addCalendarDays(plan.endDate, -7),
      addCalendarDays(plan.endDate, -3),
      addCalendarDays(plan.endDate, -1),
      plan.endDate,
    ]);
    expect(mobileTargets.every((target) => target.eventDate === plan.endDate)).toBe(true);
    const estimatedCheckDate = addCalendarDays(today, 24);
    expect(lpgTargets.map((target) => target.scheduleDate)).toEqual([
      addCalendarDays(estimatedCheckDate, -7),
      addCalendarDays(estimatedCheckDate, -3),
      addCalendarDays(estimatedCheckDate, -1),
      estimatedCheckDate,
    ]);
    expect(lpgTargets.every((target) => target.title === 'Estimated LPG check')).toBe(true);
    expect(lpgTargets.every((target) => target.body.includes('estimate only'))).toBe(true);
  });

  it('uses the LPG connection cylinder size when a stale event submits another size', async () => {
    const profile = await utilities.saveLpgProfile({
      connectionName: 'Fictional home',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'SMALL',
      estimatedUsageDays: 25,
    });
    const saved = await utilities.saveLpgEvent({
      profileId: profile.id,
      eventType: 'STARTED',
      eventDate: '2026-10-26',
      cylinderSize: 'NORMAL',
    });
    expect(saved.cylinderSize).toBe('SMALL');
  });

  it('validates TV provider, optional Indian mobile and editable recharge history without finance writes', async () => {
    await expect(
      utilities.saveTvProfile({ displayName: 'Living room', provider: 'OTHER' }),
    ).rejects.toThrow('provider name');
    await expect(
      utilities.saveTvProfile({
        displayName: 'Living room',
        provider: 'SUN',
        mobileNumber: '1234567890',
      }),
    ).rejects.toThrow('ten-digit Indian mobile');
    const profile = await utilities.saveTvProfile({
      displayName: 'Living room',
      provider: 'OTHER',
      otherProviderName: 'Synthetic Cable',
      customerId: '00004567',
      mobileNumber: '9876543210',
    });
    expect(profile).toMatchObject({
      kind: 'TV',
      otherProviderName: 'Synthetic Cable',
      customerId: '00004567',
      mobileNumber: '+91-9876543210',
    });
    const start = addCalendarDays(indiaTodayIso(), -5);
    const recharge = await utilities.saveTvRecharge({
      profileId: profile.id,
      amountMinor: 25000,
      startDate: start,
      durationDays: 30,
      notes: 'Synthetic recharge',
    });
    expect(recharge).toMatchObject({
      profileId: profile.id,
      startDate: start,
      endDate: addCalendarDays(start, 29),
      amountMinor: 25000,
    });
    const extendedEnd = addCalendarDays(start, 67);
    const extended = await utilities.saveTvRecharge({
      ...recharge,
      endDate: extendedEnd,
    });
    expect(extended.id).toBe(recharge.id);
    expect(extended.endDate).toBe(extendedEnd);
    await expect(
      utilities.saveTvRecharge({
        profileId: profile.id,
        startDate: addCalendarDays(start, 1),
        endDate: start,
      }),
    ).rejects.toThrow('on or after');
    expect(database.atomic).toHaveBeenCalled();
    expect(database.run).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO tv_recharges'),
      expect.any(Array),
    );
  });

  it('prevents a second current/scheduled TV recharge, keeps expired history read-only, and allows explicit removal', async () => {
    const profile = await utilities.saveTvProfile({
      displayName: 'Synthetic TV',
      provider: 'SUN',
    });
    const today = indiaTodayIso();
    const active = await utilities.saveTvRecharge({
      profileId: profile.id,
      startDate: today,
      durationDays: 30,
    });
    await expect(
      utilities.saveTvRecharge({
        profileId: profile.id,
        startDate: addCalendarDays(today, 30),
        durationDays: 30,
      }),
    ).rejects.toThrow('active or scheduled recharge already exists');
    const extended = await utilities.saveTvRecharge({
      ...active,
      endDate: addCalendarDays(today, 44),
    });
    expect(extended.id).toBe(active.id);
    await utilities.deleteTvRecharge(active.id);
    expect(utilities.tvRechargesFor(profile.id)).toHaveLength(0);
    const next = await utilities.saveTvRecharge({
      profileId: profile.id,
      startDate: today,
      durationDays: 15,
    });
    expect(next.id).not.toBe(active.id);
  });

  it('rejects editing expired TV history and prevents overlapping scheduled recharge intervals', async () => {
    const profile = await utilities.saveTvProfile({
      displayName: 'Synthetic scheduled TV',
      provider: 'SUN',
    });
    const today = indiaTodayIso();
    const expired = await utilities.saveTvRecharge({
      profileId: profile.id,
      startDate: addCalendarDays(today, -30),
      endDate: addCalendarDays(today, -1),
    });
    await expect(utilities.saveTvRecharge({ ...expired, endDate: today })).rejects.toThrow(
      'history is read-only',
    );
    const scheduled = await utilities.saveTvRecharge({
      profileId: profile.id,
      startDate: addCalendarDays(today, 5),
      durationDays: 20,
    });
    await expect(
      utilities.saveTvRecharge({
        profileId: profile.id,
        startDate: addCalendarDays(today, 10),
        durationDays: 10,
      }),
    ).rejects.toThrow('active or scheduled recharge already exists');
    await expect(
      utilities.saveTvRecharge({
        ...scheduled,
        startDate: addCalendarDays(today, 6),
        endDate: addCalendarDays(today, 30),
      }),
    ).resolves.toMatchObject({ id: scheduled.id });
    expect(utilities.tvRechargesFor(profile.id)).toContainEqual(expired);
  });

  it('schedules only uninterrupted voice coverage and supports Data-only plan reminders', async () => {
    const today = '2026-10-26';
    await utilities.setUtilityReminders(true);
    const mobile = await utilities.saveMobileProfile({
      personName: 'Fictional User',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
    });
    const firstPlan = await utilities.saveRecharge({
      profileId: mobile.id,
      planType: 'VOICE_DATA',
      startDate: today,
      validityDays: 28,
    });
    const queuedPlan = await utilities.saveRecharge({
      profileId: mobile.id,
      planType: 'VOICE_ONLY',
      startDate: addCalendarDays(firstPlan.endDate, 1),
      validityDays: 28,
    });
    const dataPlan = await utilities.saveRecharge({
      profileId: mobile.id,
      planType: 'DATA_ONLY',
      startDate: today,
      validityDays: 40,
    });

    const targets = utilities.reminderTargets(today);
    expect(
      targets.filter((target) => target.kind === 'MOBILE_VOICE').map((target) => target.eventDate),
    ).toEqual([queuedPlan.endDate, queuedPlan.endDate, queuedPlan.endDate, queuedPlan.endDate]);
    expect(
      targets.filter((target) => target.kind === 'MOBILE_VOICE').map((target) => target.eventDate),
    ).not.toContain(firstPlan.endDate);
    expect(
      targets.filter((target) => target.kind === 'MOBILE_PLAN').map((target) => target.eventDate),
    ).toEqual([dataPlan.endDate, dataPlan.endDate, dataPlan.endDate, dataPlan.endDate]);
  });

  it('schedules queued-only voice reminders without notifying before the plan starts', async () => {
    const today = '2026-10-26';
    await utilities.setUtilityReminders(true);
    const mobile = await utilities.saveMobileProfile({
      personName: 'Fictional User',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
    });
    const plan = await utilities.saveRecharge({
      profileId: mobile.id,
      planType: 'VOICE_ONLY',
      startDate: addCalendarDays(today, 25),
      validityDays: 3,
    });

    const targets = utilities
      .reminderTargets(today)
      .filter((target) => target.kind === 'MOBILE_VOICE');
    expect(targets.map((target) => target.scheduleDate)).toEqual([
      addCalendarDays(plan.endDate, -1),
      plan.endDate,
    ]);
    expect(targets.every((target) => target.scheduleDate >= plan.startDate)).toBe(true);
  });

  it('validates optional numbers when saving mobile and LPG profiles', async () => {
    const mobile = await utilities.saveMobileProfile({
      personName: 'Fictional User',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
      mobileNumber: '+91 98765 43210',
    });
    expect(mobile.mobileNumber).toBe('+91-9876543210');
    const mobileWithoutNumber = await utilities.saveMobileProfile({
      personName: 'No Number User',
      subscriptionType: 'PREPAID',
      operator: 'JIO',
      mobileNumber: '',
    });
    expect(mobileWithoutNumber.mobileNumber).toBeUndefined();
    await expect(
      utilities.saveMobileProfile({
        personName: 'Another User',
        subscriptionType: 'POSTPAID',
        operator: 'AIRTEL',
        mobileNumber: 'Sam 9876543210',
      }),
    ).rejects.toThrow();
    const lpg = await utilities.saveLpgProfile({
      connectionName: 'Fictional home',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'NORMAL',
      estimatedUsageDays: 25,
      distributorContact: '+91-98765-43210',
    });
    expect(lpg.distributorContact).toBe('+91-98765-43210');
    const lpgWithoutContact = await utilities.saveLpgProfile({
      connectionName: 'No contact home',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'NORMAL',
      estimatedUsageDays: 25,
    });
    expect(lpgWithoutContact.distributorContact).toBeUndefined();
    const internationalContact = await utilities.saveLpgProfile({
      connectionName: 'International contact',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'NORMAL',
      estimatedUsageDays: 25,
      distributorContact: '+1 (800) 555-0199',
      distributorWhatsApp: '+44 20 7946 0958',
    });
    expect(internationalContact.distributorContact).toBe('+1 (800) 555-0199');
    expect(internationalContact.distributorWhatsApp).toBe('+44 20 7946 0958');
    const tollFree = await utilities.saveLpgProfile({
      connectionName: 'Toll free contact',
      provider: 'INDANE',
      commercial: false,
      cylinderSize: 'NORMAL',
      estimatedUsageDays: 25,
      distributorContact: '1800-123-4567',
    });
    expect(tollFree.distributorContact).toBe('1800-123-4567');
    const longContact = '1800-1234-5678-9012-3456';
    const longProfile = await utilities.saveLpgProfile({
      ...tollFree,
      distributorContact: longContact,
      distributorWhatsApp: longContact,
    });
    expect(longProfile.distributorContact).toBe(longContact);
    expect(longProfile.distributorWhatsApp).toBe(longContact);
    await expect(
      utilities.saveLpgProfile({
        connectionName: 'Another home',
        provider: 'INDANE',
        commercial: false,
        cylinderSize: 'NORMAL',
        estimatedUsageDays: 25,
        distributorWhatsApp: 'Call 9876543210',
      }),
    ).rejects.toThrow();
    await expect(
      utilities.saveLpgProfile({
        connectionName: 'Invalid international contact',
        provider: 'INDANE',
        commercial: false,
        cylinderSize: 'NORMAL',
        estimatedUsageDays: 25,
        distributorContact: 'Call 1800-123-4567',
      }),
    ).rejects.toThrow('valid contact number');
  });
});
