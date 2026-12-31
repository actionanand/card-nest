import {
  Component,
  ElementRef,
  booleanAttribute,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  AbstractControl,
  ControlValueAccessor,
  NG_VALIDATORS,
  NG_VALUE_ACCESSOR,
  ValidationErrors,
  Validator,
} from '@angular/forms';
import { DateFormatService, isCalendarDate } from '../core/services/date-format.service';
import { indiaCurrentMonth, indiaTodayIso } from '../core/services/india-date';
import { AppIcon } from './app-icon';

interface CalendarCell {
  readonly value: string;
  readonly day: number;
  readonly selected: boolean;
  readonly today: boolean;
}

@Component({
  selector: 'app-date-picker',
  imports: [AppIcon],
  providers: [
    { provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => AppDatePicker), multi: true },
    { provide: NG_VALIDATORS, useExisting: forwardRef(() => AppDatePicker), multi: true },
  ],
  template: `
    <span class="field-label">{{ label() }}</span>
    <button
      #trigger
      type="button"
      class="date-trigger"
      aria-haspopup="dialog"
      [attr.aria-expanded]="open()"
      [attr.aria-label]="label() + ': ' + selectedLabel()"
      [disabled]="disabled()"
      (click)="show()"
    >
      <span>{{ selectedLabel() }}</span>
      <app-icon name="schedule" />
    </button>

    @if (open()) {
      <div
        #backdrop
        class="date-backdrop"
        role="dialog"
        aria-modal="true"
        [attr.aria-label]="label()"
        tabindex="-1"
        (click)="closeFromBackdrop($event)"
        (keydown)="handleKey($event)"
      >
        <section tabindex="-1">
          <header>
            <button type="button" aria-label="Previous month" (click)="moveMonth(-1)">
              <app-icon name="back" />
            </button>
            <strong>{{ monthLabel() }}</strong>
            <button type="button" aria-label="Next month" (click)="moveMonth(1)">
              <app-icon name="chevron_right" />
            </button>
          </header>
          <div class="weekdays" aria-hidden="true">
            @for (day of weekdays; track day) {
              <span>{{ day }}</span>
            }
          </div>
          <div class="calendar" role="group" aria-label="Days of the month">
            @for (blank of leadingBlanks(); track $index) {
              <span></span>
            }
            @for (cell of calendarCells(); track cell.value) {
              <button
                type="button"
                [class.selected]="cell.selected"
                [class.today]="cell.today"
                [attr.aria-label]="dateLabel(cell.value)"
                [attr.aria-pressed]="cell.selected"
                [disabled]="!allowed(cell.value)"
                (click)="choose(cell.value)"
              >
                {{ cell.day }}
              </button>
            }
          </div>
          <label class="manual-date">
            Enter date ({{ dates.formatPreference() }})
            <input
              type="text"
              autocomplete="off"
              [placeholder]="dates.formatPreference()"
              [value]="entry()"
              [attr.aria-invalid]="entryError() ? 'true' : null"
              (input)="editDate($event)"
              (keydown.enter)="submitEntry($event)"
            />
          </label>
          @if (entryError()) {
            <small class="date-error" role="alert">{{ entryError() }}</small>
          }
          <footer>
            @if (!required() && selected()) {
              <button type="button" (click)="choose('')">Clear</button>
            }
            <button type="button" [disabled]="!allowed(today())" (click)="choose(today())">
              Today
            </button>
            <button type="button" (click)="close()">Cancel</button>
            <button type="button" class="today-button" (click)="submitEntry()">Set date</button>
          </footer>
        </section>
      </div>
    }
  `,
  styleUrl: './app-date-picker.scss',
  host: { '(window:cardnest:back)': 'back($event)' },
})
export class AppDatePicker implements ControlValueAccessor, Validator {
  readonly label = input('Date');
  readonly value = input('');
  readonly min = input('');
  readonly max = input('');
  readonly required = input(false, { transform: booleanAttribute });
  readonly disabled = signal(false);
  readonly dates = inject(DateFormatService);
  readonly entry = signal('');
  readonly entryError = signal('');
  private readonly controlValue = signal<string | null>(null);
  readonly selected = computed(() => this.controlValue() ?? this.value());
  private readonly trigger = viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly backdrop = viewChild<ElementRef<HTMLElement>>('backdrop');
  private changed: (value: string) => void = () => undefined;
  private touched: () => void = () => undefined;
  private validateAgain: () => void = () => undefined;

  constructor() {
    let initial = true;
    effect(() => {
      this.min();
      this.max();
      this.required();
      // The form validates at attachment. Only subsequent constraint changes invalidate it.
      if (!initial) untracked(() => this.validateAgain());
      initial = false;
    });
    effect(() => {
      const panel = this.backdrop()?.nativeElement;
      if (panel) panel.focus();
    });
  }

  writeValue(value: string | null): void {
    this.controlValue.set(value ?? '');
  }
  registerOnChange(callback: (value: string) => void): void {
    this.changed = callback;
  }
  registerOnTouched(callback: () => void): void {
    this.touched = callback;
  }
  registerOnValidatorChange(callback: () => void): void {
    this.validateAgain = callback;
  }
  setDisabledState(value: boolean): void {
    this.disabled.set(value);
  }
  validate(control: AbstractControl): ValidationErrors | null {
    const value: unknown = control.value;
    if (!value) return this.required() ? { required: true } : null;
    return typeof value === 'string' && this.allowed(value) ? null : { calendarDate: true };
  }
  readonly valueChange = output<string>();
  readonly open = signal(false);
  readonly viewMonth = signal(indiaCurrentMonth());
  readonly weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
  readonly today = signal(indiaTodayIso());

  back(event: Event): void {
    if (!this.open() || event.defaultPrevented) return;
    event.preventDefault();
    this.close();
  }

  readonly selectedLabel = computed(() =>
    this.selected() ? this.dateLabel(this.selected()) : this.dates.formatPreference(),
  );
  readonly monthLabel = computed(() => {
    const [year, month] = this.viewMonth().split('-').map(Number);
    return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric' }).format(
      new Date(year, month - 1, 1),
    );
  });
  readonly leadingBlanks = computed(() => {
    const [year, month] = this.viewMonth().split('-').map(Number);
    return Array.from({ length: new Date(year, month - 1, 1).getDay() });
  });
  readonly calendarCells = computed<readonly CalendarCell[]>(() => {
    const [year, month] = this.viewMonth().split('-').map(Number);
    const count = new Date(year, month, 0).getDate();
    return Array.from({ length: count }, (_, index) => {
      const day = index + 1;
      const value = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { value, day, selected: value === this.selected(), today: value === this.today() };
    });
  });

  show(): void {
    if (this.disabled()) return;
    const selected = this.selected();
    this.today.set(indiaTodayIso());
    const start = isCalendarDate(selected)
      ? selected
      : this.min() > this.today()
        ? this.min()
        : this.max() && this.max() < this.today()
          ? this.max()
          : this.today();
    this.viewMonth.set(start.slice(0, 7));
    this.entry.set(isCalendarDate(selected) ? this.dateLabel(selected) : '');
    this.entryError.set('');
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
    this.touched();
    this.trigger()?.nativeElement.focus();
  }

  closeFromBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close();
  }

  handleKey(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
    }
    if (event.key !== 'Tab') return;
    const panel = this.backdrop()?.nativeElement;
    const controls = panel?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled)',
    );
    if (!panel || !controls?.length) return;
    const first = controls[0];
    const last = controls[controls.length - 1];
    const focused = panel.ownerDocument.activeElement;
    if (event.shiftKey && (focused === panel || focused === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && focused === last) {
      event.preventDefault();
      first.focus();
    }
  }

  moveMonth(offset: number): void {
    const [year, month] = this.viewMonth().split('-').map(Number);
    const next = new Date(year, month - 1 + offset, 1);
    this.viewMonth.set(`${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`);
  }

  allowed(value: string): boolean {
    return (
      isCalendarDate(value) &&
      (!this.min() || value >= this.min()) &&
      (!this.max() || value <= this.max())
    );
  }

  editDate(event: Event): void {
    this.entry.set((event.target as HTMLInputElement).value);
    this.entryError.set('');
  }

  submitEntry(event?: Event): void {
    event?.preventDefault();
    event?.stopPropagation();
    const picked = this.dates.parse(this.entry());
    if (picked && this.allowed(picked)) this.choose(picked);
    else this.entryError.set('Enter a valid date in the displayed format and allowed range.');
  }

  choose(value: string): void {
    if (value ? !this.allowed(value) : this.required()) return;
    if (this.controlValue() !== null) this.controlValue.set(value);
    this.changed(value);
    this.valueChange.emit(value);
    this.close();
  }

  dateLabel(value: string): string {
    return this.dates.format(value);
  }
}
