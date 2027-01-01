import type { Permission } from '@repo/contracts';
import type { IconName } from '@repo/ui';

export type ReportSourceCategory = 'all' | 'orders' | 'inventory' | 'customers';

export type ReportSource = Readonly<{
  key: 'orders' | 'products' | 'inventory' | 'customers';
  category: Exclude<ReportSourceCategory, 'all'>;
  title: string;
  description: string;
  icon: IconName;
  href: '/orders' | '/products' | '/inventory' | '/customers';
  permission: Permission;
}>;

/**
 * These are source destinations, not computed reports. The permissions mirror the existing
 * mounted destination readers. No report/export authorizer, financial calculation or read API
 * is introduced here. The destinations still check access themselves.
 */
export const REPORT_SOURCES: readonly ReportSource[] = [
  {
    key: 'orders',
    category: 'orders',
    title: 'Orders and payment history',
    description:
      'Open orders and select an order to review its recorded payments and refunds. These are order records, not a revenue or settlement report.',
    icon: 'fileText',
    href: '/orders',
    permission: 'orders.read',
  },
  {
    key: 'products',
    category: 'inventory',
    title: 'Products',
    description: 'Review the product catalog and its variants in the existing Products screen.',
    icon: 'layers',
    href: '/products',
    permission: 'products.read',
  },
  {
    key: 'inventory',
    category: 'inventory',
    title: 'Inventory and stock movements',
    description:
      'Open Inventory to inspect a stock item and its recorded movements. No inventory total is calculated here.',
    icon: 'package',
    href: '/inventory',
    permission: 'products.read',
  },
  {
    key: 'customers',
    category: 'customers',
    title: 'Customer directory',
    description: 'Open the existing directory to review authorized customer records.',
    icon: 'users',
    href: '/customers',
    permission: 'inbox.read',
  },
];

export const REPORT_SOURCE_CATEGORIES: readonly {
  key: ReportSourceCategory;
  label: string;
}[] = [
  { key: 'all', label: 'All sources' },
  { key: 'orders', label: 'Orders & payments' },
  { key: 'inventory', label: 'Catalog & stock' },
  { key: 'customers', label: 'Customers' },
];

export function visibleReportSources(
  permissions: readonly Permission[],
  category: ReportSourceCategory = 'all'
): ReportSource[] {
  return REPORT_SOURCES.filter(
    (item) =>
      permissions.includes(item.permission) && (category === 'all' || item.category === category)
  );
}
