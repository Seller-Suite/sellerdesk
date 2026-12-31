import type { CatalogReadRefusalKind } from './types';

/** Thrown inside a catalog read snapshot when the actor is no longer allowed; the route maps it to one error envelope. */
export class CatalogReadRefusal extends Error {
  readonly kind: CatalogReadRefusalKind;

  /** Records which refusal this is, without carrying any tenant data. */
  constructor(kind: CatalogReadRefusalKind) {
    super(kind);
    this.name = 'CatalogReadRefusal';
    this.kind = kind;
  }
}
