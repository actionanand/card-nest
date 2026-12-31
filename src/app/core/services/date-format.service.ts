import { Pipe, PipeTransform, Service, inject, signal } from '@angular/core';
import { DeviceCalendarClock } from './device-date';
import { SqliteDatabase } from '../data/sqlite-database';

export type AppDateFormat =
  'DD-MM-YYYY' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'YYYY-MM-DD' | 'MMM-DD-YYYY' | 'DD-MMM-YYYY';

const DATE_FORMAT_KEY = 'display_date_format';
const DEFAULT_DATE_FORMAT: AppDateFormat = 'DD-MM-YYYY';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

@Service()
export class DateFormatService {
  private readonly database = inject(SqliteDatabase);
  private readonly calendar = inject(DeviceCalendarClock);
  readonly formatPreference = signal<AppDateFormat>(DEFAULT_DATE_FORMAT);
  readonly options: readonly { value: AppDateFormat; label: string }[] = [
    { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY — 15-01-2026' },
    { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY — 15/01/2026' },
    { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY — 01/15/2026' },
    { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD — 2026-01-15' },
    { value: 'MMM-DD-YYYY', label: 'MMM-DD-YYYY — Jan-15-2026' },
    { value: 'DD-MMM-YYYY', label: 'DD-MMM-YYYY — 15-Jan-2026' },
  ];

  async initialise(): Promise<void> {
    if (!this.database.ready()) return;
    const rows = await this.database.query<{ encrypted_value: string }>(
      'SELECT encrypted_value FROM app_preferences WHERE key = ?',
      [DATE_FORMAT_KEY],
    );
    const stored = rows[0]?.encrypted_value;
    this.formatPreference.set(this.isDateFormat(stored) ? stored : DEFAULT_DATE_FORMAT);
  }

  async setFormat(value: AppDateFormat): Promise<void> {
    if (!this.isDateFormat(value)) return;
    if (!this.database.ready()) {
      this.formatPreference.set(value);
      return;
    }
    await this.database.run(
      `INSERT INTO app_preferences (key, encrypted_value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET encrypted_value = excluded.encrypted_value`,
      [DATE_FORMAT_KEY, value],
    );
    this.formatPreference.set(value);
  }

  format(value: string | Date | null | undefined): string {
    if (!value) return '';
    let iso: string;
    if (typeof value === 'string') {
      iso = value.slice(0, 10);
      if (!isCalendarDate(iso)) return value;
    } else {
      if (!Number.isFinite(value.getTime())) return '';
      const day = String(value.getDate()).padStart(2, '0');
      const month = String(value.getMonth() + 1).padStart(2, '0');
      iso = [String(value.getFullYear()).padStart(4, '0'), month, day].join('-');
    }
    const [year, month, day] = iso.split('-');
    const monthName = MONTHS[Number(month) - 1];
    switch (this.formatPreference()) {
      case 'DD/MM/YYYY':
        return `${day}/${month}/${year}`;
      case 'MM/DD/YYYY':
        return `${month}/${day}/${year}`;
      case 'YYYY-MM-DD':
        return `${year}-${month}-${day}`;
      case 'MMM-DD-YYYY':
        return `${monthName}-${day}-${year}`;
      case 'DD-MMM-YYYY':
        return `${day}-${monthName}-${year}`;
      default:
        return `${day}-${month}-${year}`;
    }
  }

  parse(value: string): string | null {
    const format = this.formatPreference();
    const parts = value.trim().split(/[-/]/);
    const tokens = format.split(/[-/]/);
    if (parts.length !== 3) return null;
    const day = parts[tokens.indexOf('DD')];
    const year = parts[tokens.indexOf('YYYY')];
    const monthNameIndex = tokens.indexOf('MMM');
    const month =
      monthNameIndex === -1
        ? parts[tokens.indexOf('MM')]
        : String(
            MONTHS.findIndex((name) => name.toLowerCase() === parts[monthNameIndex].toLowerCase()) +
              1,
          );
    if (!/^\d{1,2}$/.test(day) || !/^\d{1,2}$/.test(month) || !/^\d{4}$/.test(year)) return null;
    const separator = format.includes('/') ? '/' : '-';
    if (parts.join(separator) !== value.trim()) return null;
    const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
    return isCalendarDate(iso) ? iso : null;
  }

  formatTimestampDate(value: string | Date, timeZone = this.calendar.calendar().timeZone): string {
    const date = typeof value === 'string' ? new Date(value) : value;
    if (!Number.isFinite(date.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      timeZone,
    }).formatToParts(date);
    const calendar = ['year', 'month', 'day']
      .map((type) => parts.find((part) => part.type === type)?.value)
      .join('-');
    return this.format(calendar);
  }

  formatDateTime(
    date: Date,
    options: { locale?: string; timeZone?: string; timeStyle?: 'short' | 'medium' } = {},
  ): string {
    if (!Number.isFinite(date.getTime())) return '';
    const { locale, timeZone = this.calendar.calendar().timeZone, timeStyle = 'short' } = options;
    return (
      this.formatTimestampDate(date, timeZone) +
      ' · ' +
      date.toLocaleTimeString(locale, { timeStyle, timeZone })
    );
  }

  private isDateFormat(value: string | undefined): value is AppDateFormat {
    return this.options.some((option) => option.value === value);
  }
}

@Pipe({ name: 'appDate', pure: false })
export class AppDatePipe implements PipeTransform {
  private readonly dates = inject(DateFormatService);

  transform(value: string | Date | null | undefined, kind?: 'timestamp'): string {
    return kind === 'timestamp' && value
      ? this.dates.formatTimestampDate(value)
      : this.dates.format(value);
  }
}
