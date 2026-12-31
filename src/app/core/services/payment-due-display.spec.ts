import { TestBed } from '@angular/core/testing';
import { UiPreferencesService, paymentDueLabel } from './ui-preferences.service';

describe('Payment due display', () => {
  it.each([
    [0, 'Due today', 'Due today'],
    [1, '1 day left', 'Due tomorrow'],
    [7, '7 days left', 'Due in 7 days'],
    [-1, '1 day overdue', 'Overdue by 1 day'],
    [-2, '2 days overdue', 'Overdue by 2 days'],
  ] as const)('formats %d calendar days', (days, normal, relative) => {
    expect(paymentDueLabel(days, 'DAYS_LEFT')).toBe(normal);
    expect(paymentDueLabel(days, 'RELATIVE')).toBe(relative);
  });
  it('persists appearance changes and applies them immediately', () => {
    const key = 'cardnest_payment_due_display';
    localStorage.removeItem(key);
    try {
      const preferences = TestBed.inject(UiPreferencesService);
      expect(preferences.dueLabel(1)).toBe('1 day left');
      preferences.setPaymentDueDisplay('RELATIVE');
      expect(preferences.dueLabel(1)).toBe('Due tomorrow');
      expect(localStorage.getItem(key)).toBe('RELATIVE');
    } finally {
      localStorage.removeItem(key);
    }
  });
});
