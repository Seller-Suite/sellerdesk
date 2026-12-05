/** Longest business category accepted; matches the database check. */
export const BUSINESS_CATEGORY_MAX_LENGTH = 80;

/** Category stored when a workspace is created without a choice (direct inserts only; the API requires one). */
export const DEFAULT_BUSINESS_CATEGORY = 'Other';

/** Suggested business categories; a seller may also type any other label, which is stored as written. */
export const BUSINESS_CATEGORY_OPTIONS = [
  'Clothing & Accessories',
  'Footwear',
  'Jewellery & Watches',
  'Beauty & Personal Care',
  'Health & Wellness',
  'Home & Living',
  'Furniture & Decor',
  'Kitchen & Dining',
  'Food & Beverage',
  'Bakery & Sweets',
  'Groceries',
  'Electronics & Gadgets',
  'Mobile Accessories',
  'Handmade & Crafts',
  'Art & Collectibles',
  'Books & Stationery',
  'Toys & Games',
  'Baby & Kids',
  'Sports & Fitness',
  'Pet Supplies',
  'Plants & Gardening',
  'Gifts & Party Supplies',
  'Automotive Accessories',
  'Services',
  'Other',
] as const;
