import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Category } from '../../core/models/domain';
import { CustomCategoryRule } from '../../core/services/category-matcher';
import { CardNestStore } from '../../core/services/card-nest-store';
import { SnackbarService } from '../../core/services/snackbar.service';
import { CategoriesPage } from './categories';

describe('Category Rules management', () => {
  const rules = signal<readonly CustomCategoryRule[]>([]);
  const store = {
    categories: signal<readonly Category[]>([
      { id: 'other', name: 'Other', icon: 'other', appliesTo: 'BOTH', archived: false },
      {
        id: 'groceries',
        name: 'Groceries',
        icon: 'groceries',
        appliesTo: 'EXPENSE',
        archived: false,
      },
    ]),
    customCategoryRules: rules,
    categoryMigrationRecords: signal([]),
    transactions: signal([]),
    categoryProtected: () => false,
    saveCustomCategoryRule: vi.fn(async (rule: CustomCategoryRule) =>
      rules.update((items) => [...items.filter((item) => item.id !== rule.id), rule]),
    ),
    deleteCustomCategoryRule: vi.fn(async (id: string) =>
      rules.update((items) => items.filter((item) => item.id !== id)),
    ),
  };
  const snackbar = { show: vi.fn() };

  beforeEach(() => {
    rules.set([]);
    vi.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [CategoriesPage],
      providers: [
        { provide: CardNestStore, useValue: store },
        { provide: SnackbarService, useValue: snackbar },
      ],
    });
  });

  it('creates, edits, cancels deletion and deletes a rule only after confirmation', async () => {
    const fixture = TestBed.createComponent(CategoriesPage);
    const page = fixture.componentInstance;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Category Rules');

    page.openRule();
    page.ruleForm.patchValue({ text: 'MILKBASKET', categoryId: 'groceries' });
    await page.saveRule();
    expect(store.saveCustomCategoryRule).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'MILKBASKET', field: 'MERCHANT', categoryId: 'groceries' }),
    );
    expect(snackbar.show).toHaveBeenCalledWith('Category rule created successfully.');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('MILKBASKET');
    expect(fixture.nativeElement.textContent).toContain('Groceries');

    const rule = rules()[0];
    page.openRule(rule);
    page.ruleForm.controls.categoryId.setValue('other');
    await page.saveRule();
    expect(rules()[0]).toMatchObject({ id: rule.id, categoryId: 'other' });
    expect(snackbar.show).toHaveBeenCalledWith('Category rule updated successfully.');

    page.deleteRuleCandidate.set(rules()[0]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Delete matching rule?');
    page.deleteRuleCandidate.set(null);
    expect(store.deleteCustomCategoryRule).not.toHaveBeenCalled();

    page.deleteRuleCandidate.set(rules()[0]);
    await page.deleteRule();
    expect(store.deleteCustomCategoryRule).toHaveBeenCalledWith(rule.id);
    expect(rules()).toEqual([]);
    expect(snackbar.show).toHaveBeenCalledWith('Category rule deleted successfully.');
    fixture.destroy();
  });

  it('rejects whitespace-only text and reports duplicate rules from the store', async () => {
    const fixture = TestBed.createComponent(CategoriesPage);
    const page = fixture.componentInstance;
    page.openRule();
    page.ruleForm.patchValue({ text: '   ' });
    await page.saveRule();
    expect(store.saveCustomCategoryRule).not.toHaveBeenCalled();
    expect(page.ruleError()).toBe('Enter a merchant name or keyword.');

    store.saveCustomCategoryRule.mockRejectedValueOnce(
      new Error('A matching rule with this text already exists.'),
    );
    page.ruleForm.patchValue({ text: 'milkbasket' });
    await page.saveRule();
    expect(page.ruleError()).toBe('A matching rule with this text already exists.');
    expect(page.ruleFormOpen()).toBe(true);
    fixture.destroy();
  });
});
