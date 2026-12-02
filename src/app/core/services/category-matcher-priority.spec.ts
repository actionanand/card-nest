import { DEFAULT_CATEGORIES } from '../data/category-definitions';
import { CATEGORY_RULES, CustomCategoryRule, suggestCategory } from './category-matcher';

describe('Custom category rule precedence', () => {
  const rules: readonly CustomCategoryRule[] = [
    { id: 'a', text: 'synthetic market', field: 'EITHER', categoryId: 'dining' },
    { id: 'z', text: 'synthetic market', field: 'MERCHANT', categoryId: 'groceries' },
  ];

  it('prefers a field-specific rule over Either when phrases have equal specificity', () => {
    expect(
      suggestCategory(
        { purpose: 'PURCHASE', merchant: 'Synthetic market' },
        DEFAULT_CATEGORIES,
        [],
        CATEGORY_RULES,
        rules,
      ),
    ).toBe('groceries');
  });

  it('preserves explicit choices, inherited splits and mandatory accounting categories', () => {
    expect(
      suggestCategory(
        { purpose: 'PURCHASE', merchant: 'Synthetic market', explicitId: 'other' },
        DEFAULT_CATEGORIES,
        [],
        CATEGORY_RULES,
        rules,
      ),
    ).toBe('other');
    expect(
      suggestCategory(
        { purpose: 'ADJUSTMENT', merchant: 'Synthetic market', inheritedId: 'dining' },
        DEFAULT_CATEGORIES,
        [],
        CATEGORY_RULES,
        rules,
      ),
    ).toBe('dining');
    expect(
      suggestCategory(
        { purpose: 'PAYMENT', merchant: 'Synthetic market' },
        DEFAULT_CATEGORIES,
        [],
        CATEGORY_RULES,
        rules,
      ),
    ).toBe('payment');
  });
});
