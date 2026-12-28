# Active catalog reads

All active workspace roles receive the `products.read` permission. The shared order picker needs sale price and available stock regardless of the seller's assigned workspace role.

- `GET /api/workspaces/:workspaceId/products`: active products; search by product details or active variant SKU/label.
- `GET /api/workspaces/:workspaceId/products/variants`: active variants of active products, optionally filtered by `productId`; search by product name, SKU or variant label.
- Both accept optional literal substring `q` (max 200 characters), UUID `cursor` (exclusive by ascending ID), and `limit` (1–100, default 25). The response includes `items` and the next `cursor` or null. Keep search/filter inputs unchanged while paging.
- Variant data includes sale price in integer minor units with workspace currency, tax basis points, current on-hand/reserved/available quantities, and version. Purchase cost and unrelated tenant data are not returned. Availability is informational: order confirmation must revalidate stock transactionally.

The module has no catalog writes, changes to stock, order writes, uploads, or provider dependencies. The API mounts `createProductRoutes` at `/` alongside other workspace routers before the generic workspace router, using the existing server database, session reader and active membership finder. The composition test verifies both read endpoints, authentication and inaccessible-workspace behavior.
