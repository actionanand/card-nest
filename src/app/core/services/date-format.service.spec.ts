import { TestBed } from '@angular/core/testing';
import { DateFormatService, isCalendarDate, type AppDateFormat } from './date-format.service';
import { SqliteDatabase } from '../data/sqlite-database';

describe('Date format preference', () => {
  let dates: DateFormatService;
  const query = vi.fn();
  const run = vi.fn();

  beforeEach(() => {
    query.mockResolvedValue([]);
    run.mockResolvedValue(1);
    TestBed.configureTestingModule({
      providers: [{ provide: SqliteDatabase, useValue: { ready: () => true, query, run } }],
    });
    dates = TestBed.inject(DateFormatService);
  });

  it.each<[AppDateFormat, string]>([
    ['DD-MM-YYYY', '20-12-2026'],
    ['DD/MM/YYYY', '20/12/2026'],
    ['MM/DD/YYYY', '12/20/2026'],
    ['YYYY-MM-DD', '2026-12-20'],
    ['MMM-DD-YYYY', 'Dec-20-2026'],
    ['DD-MMM-YYYY', '20-Dec-2026'],
  ])('round-trips %s without shifting the ISO day', async (format, label) => {
    await dates.setFormat(format);
    expect(dates.format('2026-12-20')).toBe(label);
    expect(dates.parse(label)).toBe('2026-12-20');
    expect(run).toHaveBeenLastCalledWith(expect.any(String), ['display_date_format', format]);
  });

  it('retains a valid stored choice and restores the default on missing or invalid settings', async () => {
    expect(dates.formatPreference()).toBe('DD-MM-YYYY');
    query.mockResolvedValueOnce([{ encrypted_value: 'MM/DD/YYYY' }]);
    await dates.initialise();
    expect(dates.formatPreference()).toBe('MM/DD/YYYY');
    query.mockResolvedValueOnce([{ encrypted_value: 'invalid' }]);
    await dates.initialise();
    expect(dates.formatPreference()).toBe('DD-MM-YYYY');
    await dates.initialise();
    expect(dates.formatPreference()).toBe('DD-MM-YYYY');
  });

  it('validates leap days and formats an Indian timestamp across midnight', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(dates.parse('29-02-2027')).toBeNull();
    expect(dates.parse('31-04-2028')).toBeNull();
    expect(
      dates.formatDateTime(new Date('2026-12-19T19:30:00Z'), {
        locale: 'en-US',
        timeZone: 'Asia/Kolkata',
      }),
    ).toContain('20-12-2026');
    expect(dates.format('2026-12-19')).toBe('19-12-2026');
  });

  it('formats the timestamp date in the chosen timezone and updates the visible preference', async () => {
    const instant = '2026-12-19T19:00:00Z';
    expect(dates.formatTimestampDate(instant, 'Asia/Kolkata')).toBe('20-12-2026');
    expect(dates.formatTimestampDate(instant, 'America/Los_Angeles')).toBe('19-12-2026');
    await dates.setFormat('DD-MMM-YYYY');
    expect(dates.formatTimestampDate(instant, 'Asia/Kolkata')).toBe('20-Dec-2026');
  });
});
