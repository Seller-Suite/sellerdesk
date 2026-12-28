// Report an error that carries field-level detail for the HTTP layer without changing its code.
export class InboxError extends Error {
  readonly fields?: Record<string, string>;

  constructor(code: string, fields?: Record<string, string>) {
    super(code);
    this.fields = fields;
  }
}
