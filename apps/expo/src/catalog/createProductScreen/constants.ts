export const PRODUCT_REVIEW_LABELS = {
  region: 'Product review',
  title: 'Review product',
  edit: 'Edit product',
  confirm: 'Create product',
  review: 'Review product',
  defaultVariant: 'Default',
  none: '—',
  columns: ['Variant', 'SKU', 'Regular price', 'Discount', 'Final price'],
  note: 'The server sets the final price. New variants start with no stock; add stock after the product is created.',
  invalid: 'This product cannot be reviewed. Go back and check the details.',
} as const;

export const PRODUCT_RECOVERY_LABELS = {
  checking: 'Checking for an unconfirmed product request…',
  checkStatus: 'Check status',
  cancelRequest: 'Cancel unconfirmed request',
  confirmCancel: 'Confirm cancel',
  keepWaiting: 'Keep waiting',
  cancelWarning:
    'Cancelling asks the server to refuse this request. If the product was already saved, it stays saved.',
  continue: 'Continue',
  created: 'Product created',
} as const;
