import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { SqliteDatabase } from '../core/data/sqlite-database';
import { DateFormatService } from '../core/services/date-format.service';
import { AppDatePicker } from './app-date-picker';

@Component({
  imports: [ReactiveFormsModule, AppDatePicker],
  template:
    '<app-date-picker label="From date" min="2024-02-01" max="2024-03-01" [formControl]="date" />',
})
class DateForm {
  readonly date = new FormControl('', { nonNullable: true });
}

it('renders a reactive date format while editing, validating, clearing and submitting ISO values', async () => {
  TestBed.configureTestingModule({
    providers: [{ provide: SqliteDatabase, useValue: { ready: () => false } }],
  });
  const fixture = TestBed.createComponent(DateForm);
  fixture.detectChanges();
  const el: HTMLElement = fixture.nativeElement;
  const trigger = el.querySelector<HTMLButtonElement>('.date-trigger')!;
  expect(trigger.textContent).toContain('DD-MM-YYYY');
  const dates = TestBed.inject(DateFormatService);
  await dates.setFormat('DD/MM/YYYY');
  fixture.detectChanges();
  expect(trigger.textContent).toContain('DD/MM/YYYY');
  trigger.click();
  fixture.detectChanges();
  const input = el.querySelector<HTMLInputElement>('.manual-date input')!;
  const enter = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();
  };
  enter('02/03/2024');
  expect(el.querySelector('[role=alert]')).not.toBeNull();
  expect(fixture.componentInstance.date.value).toBe('');
  enter('29/02/2024');
  expect(fixture.componentInstance.date.value).toBe('2024-02-29');
  expect(trigger.textContent).toContain('29/02/2024');
  trigger.click();
  fixture.detectChanges();
  [...el.querySelectorAll('button')]
    .find((button) => button.textContent?.trim() === 'Clear')!
    .click();
  fixture.detectChanges();
  expect(fixture.componentInstance.date.value).toBe('');
  expect(document.activeElement).toBe(trigger);
});
