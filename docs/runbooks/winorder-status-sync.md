# WinOrder status synchronization runbook

## Authoritative contract boundary

DeliveryWays exposes the branch-scoped WinOrder EShop endpoints below. They require the connection's HTTP Basic credentials and, when a Store ID is configured, the matching Store ID route.

- `GET /api/v1/winorder/{storeId}/GetNewOrders`
- `POST /api/v1/winorder/{storeId}/SendTrackingStatus`

The WinOrder EShop Specification v1.8.14 (2024-04-10), previously reviewed for this integration, defines status `0` as export acknowledgement only, `1` as accepted/confirmed, `2-4` as preparation progress, `5` as out for delivery, `6` as completion by order type, `7` as rejection, `9` as import failure, and `10` as cancellation. A WinOrder 2026 v11.0.0.22 Development recording on 2026-12-22 additionally proves that saving an imported online-shop order emits the named status `SAVED`. DeliveryWays treats `SAVED` as import/export acknowledgement, like `0`/`OK`; it does not infer a customer-visible lifecycle transition. Public legacy WSDL evidence names the required callback fields `OrdersID` and `TrackingStatus`; the REST specification fixtures use `ordersid` and `trackingstatus`. DeliveryWays accepts only those two evidenced casing variants. JSON and standard form-urlencoded POST bodies are supported by the Nest/Express transport. Unknown fields remain rejected by the global validation allowlist.

DeliveryWays never confirms an order from successful polling/export, acknowledgement status `0`/`OK`/`SAVED`, an item/VAT mapping prompt, or a duplicate-import warning. A lifecycle callback (status `1-7/10`) is required. There is no evidenced WinOrder status dedicated to DeliveryWays READY; statuses `2-4` therefore remain PREPARING rather than guessing a READY transition.

## WinOrder 9 versus WinOrder 11 symptom

Observed WinOrder 9 Professional v9.0.0.12 installations progressed customer tracking after acceptance. In the reported WinOrder 11 Subscription v11.0.0.16 flow, WinOrder saved the online order and reported it as already accepted, while DeliveryWays remained PLACED. The earlier screenshots did not expose an HTTP callback body or response, so they did not prove a new numeric status or a changed field name. The 2026-12-22 recording supersedes that narrow uncertainty for the status value: its WinOrder footer reports `Tracking-Status "SAVED" konnte nicht gesendet werden ... HTTP/1.1 400 Bad Request` for order `cmxydsyz3000t07p9cwi31rrx` at 08:27 local time. It still does not expose the serialized field casing or response body. The footer's `Lieferando REST v1.1` state and unknown-item/VAT dialogs are not acceptance signals.

The discriminating evidence is in `GET /api/v1/admin/integrations/winorder/health/{branchId}`:

- an ACKNOWLEDGED export plus status `0`, but no lifecycle event, returns `WINORDER_STATUS_CALLBACK_MISSING`;
- no recent callback means the active WinOrder EShop/REST interface must be configured to POST the displayed `callbackUrl` with the same Basic credentials used for polling;
- a failed event includes the processing error and is safe for WinOrder to retry;
- a status `1` event with the order still PLACED can be replayed and will repair the state idempotently.

WinOrder 11's exact UI label for enabling lifecycle callbacks is not present in the supplied evidence or public documentation. Do not guess it. Ask the WinOrder vendor/operator to enable **SendTrackingStatus/lifecycle status transmission** for the same EShop/REST connection, and capture the request method, URL, Content-Type, field names, HTTP status, and response body if the diagnostic persists. The `Lieferando REST v1.1` interface is a separate provider indicator unless the vendor confirms it owns this EShop callback.

## Safe acceptance test

Use Development or a local database only. Never invoke a live WinOrder connection for this test.

1. Create a test order after the connection activation cutoff and poll it once. Confirm it remains PLACED.
2. POST status `0`, then repeat with `SAVED`; confirm the export becomes ACKNOWLEDGED, replay is idempotent, and the order remains PLACED.
3. POST status `1` using either the lower-case REST fixture or the PascalCase legacy fixture; confirm exactly one PLACED→CONFIRMED transition and one tracking publication.
4. Replay status `1`; confirm no duplicate lifecycle event. If the order was deliberately reset to PLACED in the isolated fixture, the replay repairs it.
5. Send statuses out of order (for example `5` from PLACED); confirm the monotonic integration transition path reaches OUT_FOR_DELIVERY without regression.
6. Replay older statuses and send an unknown status; confirm no regression and unknown states return 400.
7. Verify wrong credentials, wrong Store ID, another branch's order ID, and unknown order IDs are rejected.
