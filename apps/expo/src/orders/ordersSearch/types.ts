export type OrdersSearchProps = {
  draft: string;
  invalid: boolean;
  canSearchCustomer: boolean;
  onDraftChange: (text: string) => void;
  /** Runs the one explicit search for the current draft; the keyboard and the button share it. */
  onSubmit: () => void;
  onClear: () => void;
};
