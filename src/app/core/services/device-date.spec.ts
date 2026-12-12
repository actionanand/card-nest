import { TestBed } from '@angular/core/testing';
import {
  addIsoCalendarDays,
  calendarDayDifference,
  currentLocalCalendar,
  DeviceCalendarClock,
  resolveDeviceTimeZone,
  zonedWallTimeToInstant,
} from './device-date';

describe('device wall-clock conversion', () => {
  const nativeOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['Asia/Kolkata', '2026-12-13', '01:30', '2026-12-12T20:00:00.000Z'],
    ['UTC', '2026-12-13', '01:30', '2026-12-13T01:30:00.000Z'],
    ['America/Los_Angeles', '2026-12-12', '17:00', '2026-12-13T01:00:00.000Z'],
    ['America/New_York', '2026-07-01', '09:15', '2026-07-01T13:15:00.000Z'],
    // Skipped spring-forward times move forward; repeated fall-back times use the earlier instant.
    ['America/New_York', '2026-03-08', '02:30', '2026-03-08T07:30:00.000Z'],
    ['America/New_York', '2026-11-01', '01:30', '2026-11-01T05:30:00.000Z'],
    ['Europe/London', '2026-03-29', '01:30', '2026-03-29T01:30:00.000Z'],
    ['Europe/London', '2026-10-25', '01:30', '2026-10-25T00:30:00.000Z'],
  ])('converts %s %s %s to one unambiguous instant', (timeZone, date, time, expected) => {
    expect(zonedWallTimeToInstant(date, time, timeZone).toISOString()).toBe(expected);
  });

  it('defaults to the device timezone and round-trips with the device calendar', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return {
        ...nativeOptions.call(this),
        timeZone: 'America/Los_Angeles',
      } as Intl.ResolvedDateTimeFormatOptions;
    });
    const instant = zonedWallTimeToInstant('2026-12-31', '23:45');
    expect(instant.toISOString()).toBe('2027-01-01T07:45:00.000Z');
    expect(currentLocalCalendar(instant)).toMatchObject({
      dateIso: '2026-12-31',
      timeOfDay: '23:45:00',
    });
    expect(Number.isNaN(zonedWallTimeToInstant('', '').getTime())).toBe(true);
  });

  it('does calendar-day arithmetic without DST drift', () => {
    expect(addIsoCalendarDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addIsoCalendarDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addIsoCalendarDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(calendarDayDifference('2026-03-07', '2026-03-09')).toBe(2);
    expect(calendarDayDifference('2026-11-02', '2026-10-31')).toBe(-2);
  });
});

describe('device-local calendar with IST fallback', () => {
  const nativeOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
  const deviceZone = (timeZone: string | undefined) =>
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...nativeOptions.call(this), timeZone } as Intl.ResolvedDateTimeFormatOptions;
    });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    ['Asia/Kolkata', '2026-11-01', '2026-11', '00:30:00'],
    ['UTC', '2026-10-31', '2026-10', '19:00:00'],
    ['America/New_York', '2026-10-31', '2026-10', '15:00:00'],
    ['Pacific/Kiritimati', '2026-11-01', '2026-11', '09:00:00'],
  ])('uses the valid device timezone %s', (timeZone, dateIso, monthIso, timeOfDay) => {
    deviceZone(timeZone);
    expect(resolveDeviceTimeZone()).toBe(timeZone);
    expect(currentLocalCalendar(new Date('2026-10-31T19:00:00.000Z'))).toEqual({
      timeZone,
      dateIso,
      monthIso,
      timeOfDay,
    });
  });

  it.each([undefined, '', 'Invalid/Timezone'])(
    'falls back to IST for unavailable or invalid timezone %s',
    (timeZone) => {
      deviceZone(timeZone);
      expect(resolveDeviceTimeZone()).toBe('Asia/Kolkata');
      expect(currentLocalCalendar(new Date('2026-10-31T19:00:00.000Z'))).toEqual({
        timeZone: 'Asia/Kolkata',
        dateIso: '2026-11-01',
        monthIso: '2026-11',
        timeOfDay: '00:30:00',
      });
    },
  );

  it('falls back when timezone resolution throws', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => {
      throw new Error('Synthetic timezone resolution failure');
    });
    expect(resolveDeviceTimeZone()).toBe('Asia/Kolkata');
    expect(currentLocalCalendar(new Date('2026-12-31T19:00:00.000Z'))).toMatchObject({
      timeZone: 'Asia/Kolkata',
      dateIso: '2027-01-01',
      monthIso: '2027-01',
    });
  });

  it('can derive the IST calendar when Intl is unavailable', () => {
    vi.stubGlobal('Intl', undefined);
    expect(currentLocalCalendar(new Date('2028-02-28T19:00:00.000Z'))).toEqual({
      timeZone: 'Asia/Kolkata',
      dateIso: '2028-02-29',
      monthIso: '2028-02',
      timeOfDay: '00:30:00',
    });
  });

  it('uses IST if timezone-aware formatting throws', () => {
    deviceZone('America/New_York');
    vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockImplementation(() => {
      throw new Error('Synthetic formatting failure');
    });
    expect(currentLocalCalendar(new Date('2026-10-31T19:00:00.000Z'))).toEqual({
      timeZone: 'Asia/Kolkata',
      dateIso: '2026-11-01',
      monthIso: '2026-11',
      timeOfDay: '00:30:00',
    });
  });

  it.each([
    ['2026-03-08T06:59:00Z', '2026-03-08', '01:59:00'],
    ['2026-03-08T07:00:00Z', '2026-03-08', '03:00:00'],
    ['2026-11-01T05:30:00Z', '2026-11-01', '01:30:00'],
    ['2026-11-01T06:30:00Z', '2026-11-01', '01:30:00'],
  ])('uses the actual New York DST offset at %s', (instant, dateIso, timeOfDay) => {
    deviceZone('America/New_York');
    expect(currentLocalCalendar(new Date(instant))).toMatchObject({ dateIso, timeOfDay });
  });

  it.each([
    ['2026-12-31T18:29:59Z', '2026-12-31'],
    ['2026-12-31T18:30:00Z', '2027-01-01'],
    ['2028-02-28T18:30:00Z', '2028-02-29'],
    ['2028-02-29T18:30:00Z', '2028-03-01'],
    ['2027-02-28T18:30:00Z', '2027-03-01'],
  ])('handles India calendar boundaries at %s', (instant, dateIso) => {
    deviceZone('Asia/Kolkata');
    expect(currentLocalCalendar(new Date(instant)).dateIso).toBe(dateIso);
  });

  it('resolves time and timezone afresh without a module reload', () => {
    const zone = deviceZone('Asia/Kolkata');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-31T18:29:59Z'));
    expect(currentLocalCalendar().dateIso).toBe('2026-10-31');
    vi.setSystemTime(new Date('2026-10-31T18:30:00Z'));
    expect(currentLocalCalendar().dateIso).toBe('2026-11-01');
    zone.mockReturnValue({ ...nativeOptions.call(new Intl.DateTimeFormat()), timeZone: 'UTC' });
    expect(currentLocalCalendar()).toMatchObject({ timeZone: 'UTC', dateIso: '2026-10-31' });
  });

  it('does not silently replace an invalid supplied instant with the current date', () => {
    expect(() => currentLocalCalendar(new Date('invalid'))).toThrow(RangeError);
  });
  it('refreshes the device calendar while an app remains open across local midnight', async () => {
    deviceZone('Asia/Kolkata');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-12-31T18:29:00Z'));
    const clock = TestBed.inject(DeviceCalendarClock);
    expect(clock.calendar()).toMatchObject({ dateIso: '2026-12-31', monthIso: '2026-12' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clock.calendar()).toMatchObject({ dateIso: '2027-01-01', monthIso: '2027-01' });
  });
  it.each(['visibilitychange', 'focus'])(
    'resolves a changed device timezone on %s without restart',
    (event) => {
      const zone = deviceZone('America/New_York');
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date('2026-11-01T03:59:00Z'));
      const clock = TestBed.inject(DeviceCalendarClock);
      expect(clock.calendar().monthIso).toBe('2026-10');
      zone.mockReturnValue({ ...nativeOptions.call(new Intl.DateTimeFormat()), timeZone: 'UTC' });
      if (event === 'focus') window.dispatchEvent(new Event(event));
      else document.dispatchEvent(new Event(event));
      expect(clock.calendar()).toMatchObject({
        timeZone: 'UTC',
        dateIso: '2026-11-01',
        monthIso: '2026-11',
      });
    },
  );
  it('does not advance the calendar date twice during a repeated DST hour', async () => {
    deviceZone('America/New_York');
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-11-01T05:59:00Z'));
    const clock = TestBed.inject(DeviceCalendarClock);
    const before = clock.calendar();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(currentLocalCalendar().timeOfDay).toBe('01:00:00');
    expect(clock.calendar()).toBe(before);
    expect(clock.calendar().monthIso).toBe('2026-11');
  });
});
