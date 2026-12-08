/** Raised when stored billing data cannot be trusted; the request fails closed and the error handler returns a 500. */
export class PlanConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanConfigurationError';
  }
}
