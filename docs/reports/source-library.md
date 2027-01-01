# Reports source-record library

This candidate supplies the /reports route and source-category filter only. It addresses the
Figma report-library and source-record navigation areas, not a reporting calculation or export.
The verified implementation renders from the existing shared UI components. The shell registry
links only this source library from the desktop sidebar and the mobile More menu. Native still
shows the explicit connection-unavailable state described below.

## Supported source records

| Source                        | Existing destination                               | Existing read grant |
| ----------------------------- | -------------------------------------------------- | ------------------- |
| Orders and payment history    | /orders, then select an order and view its history | orders.read         |
| Products                      | /products                                          | products.read       |
| Inventory and stock movements | /inventory, then inspect an item and its history   | products.read       |
| Customer directory            | /customers                                         | inbox.read          |

The library requests only the existing current-actor, no-store workspace write-capabilities
reader. It uses the returned member ID and exact grant set only as a coherent membership proof;
it ignores the write flags. The reports route does not request, aggregate, cache, copy,
download or export any source record. Opening a destination is not authorization for its read
or write; the destination applies its own checks. No actor/workspace IDs or records are
passed in the navigation URL.

Links are absent until the root session, selected workspace, connection/focus generation and
current capability all match. A refusal remains latched across temporary loss of connection;
only an explicit guarded retry is offered for transient failures. Retained actions from older
renders, workspaces, sessions or connection/focus generations do not open a route. The source
category filter is local and selects destinations, never date ranges or transaction rows.
Native displays an explicit unavailable notice on the current base until a verified native
connection proof is integrated into this consumer; the browser uses its existing proof.

## Remaining P1-06 product decisions (not implemented)

The roadmap's report endpoint, metric definition, status/event inclusion, date/timezone,
currency, refund/tax/shipping treatment, report permission and export policy are still unapproved.
The library must not claim real aggregate totals, chart values, recognized revenue,
settlement outcomes or date-filtered analytics. It shows a truthful reporting and export
unavailable state. No export affordance, fake zero or synthetic business result is presented.
