import { indiaTodayIso } from './india-date';
import { DestroyRef, inject, Service, signal } from '@angular/core';

const IST_TIME_ZONE = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60_000;

export interface LocalCalendar {
  readonly timeZone: string;
  readonly dateIso: string;
  readonly monthIso: string;
  readonly timeOfDay: string;
}

/** Trust a supported device timezone, including UTC. Never infer it from the UTC offset. */
export function resolveDeviceTimeZone(): string {
  try {
    const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof timeZone !== 'string' || !timeZone.trim()) return IST_TIME_ZONE;
    // Validate the reported identifier without reading another current instant.
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
    return timeZone;
  } catch {
    return IST_TIME_ZONE;
  }
}

/** One instant and one freshly resolved timezone for a current-calendar decision. */
export function currentLocalCalendar(instant = new Date()): LocalCalendar {
  if (!Number.isFinite(instant.getTime())) throw new RangeError('Invalid calendar instant.');
  const timeZone = resolveDeviceTimeZone();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      calendar: 'gregory',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
    const part = (type: Intl.DateTimeFormatPartTypes): string => {
      const value = parts.find((item) => item.type === type)?.value;
      if (!value) throw new RangeError('Calendar parts are unavailable.');
      return value;
    };
    const monthIso = `${part('year')}-${part('month')}`;
    return {
      timeZone,
      dateIso: `${monthIso}-${part('day')}`,
      monthIso,
      timeOfDay: `${part('hour')}:${part('minute')}:${part('second')}`,
    };
  } catch {
    // Keep the approved fixed IST fallback usable even when Intl itself is unavailable.
    const shifted = new Date(instant.getTime() + IST_OFFSET_MS);
    const two = (value: number) => String(value).padStart(2, '0');
    const monthIso = `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${two(shifted.getUTCMonth() + 1)}`;
    return {
      timeZone: IST_TIME_ZONE,
      dateIso: `${monthIso}-${two(shifted.getUTCDate())}`,
      monthIso,
      timeOfDay: `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}:${two(shifted.getUTCSeconds())}`,
    };
  }
}

function timeZoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second'),
  );
  return wall - Math.floor(instant / 1000) * 1000;
}

/**
 * Converts a wall-clock date/time in a timezone to an instant. Repeated DST times resolve to the
 * earlier instant; skipped DST times move forward by the transition gap.
 */
export function zonedWallTimeToInstant(
  dateIso: string,
  time: string,
  timeZone = resolveDeviceTimeZone(),
): Date {
  const [year, month, day] = dateIso.split('-').map(Number);
  const [hour, minute, second = 0] = time.split(':').map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(wall)) return new Date(Number.NaN);
  try {
    const dayMs = 86_400_000;
    const offsets = [
      timeZoneOffsetMs(wall - dayMs, timeZone),
      timeZoneOffsetMs(wall + dayMs, timeZone),
    ];
    const valid = offsets
      .map((offset) => wall - offset)
      .filter((candidate, index) => timeZoneOffsetMs(candidate, timeZone) === offsets[index]);
    return new Date(valid.length ? Math.min(...valid) : wall - Math.min(...offsets));
  } catch {
    return new Date(wall - IST_OFFSET_MS);
  }
}

/** Whole calendar days from one ISO date to another, independent of DST. */
export function calendarDayDifference(fromIso: string, toIso: string): number {
  const toUtc = (iso: string) => {
    const [year, month, day] = iso.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((toUtc(toIso) - toUtc(fromIso)) / 86_400_000);
}

/** ISO calendar date shifted by whole days, independent of DST. */
export function addIsoCalendarDays(iso: string, days: number): string {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

@Service()
export class DeviceCalendarClock {
  readonly calendar = signal(currentLocalCalendar());
  readonly indiaDate = signal(indiaTodayIso());
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    const refresh = () => this.refresh();
    const interval = globalThis.setInterval(refresh, 60_000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refresh);
    if (typeof window !== 'undefined') window.addEventListener('focus', refresh);
    this.destroyRef.onDestroy(() => {
      globalThis.clearInterval(interval);
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', refresh);
      if (typeof window !== 'undefined') window.removeEventListener('focus', refresh);
    });
  }

  refresh(): void {
    const now = new Date();
    const next = currentLocalCalendar(now);
    this.indiaDate.set(indiaTodayIso(now));
    const previous = this.calendar();
    if (next.dateIso !== previous.dateIso || next.timeZone !== previous.timeZone)
      this.calendar.set(next);
  }
}
