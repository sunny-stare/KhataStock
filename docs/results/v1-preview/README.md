# v1.0 synthetic preview evidence

The [public showcase](https://k4v4es2ib2.execute-api.ap-south-1.amazonaws.com/)
served `1.0.0-rc.1` from `f9286e040554c17ce0be42099e8d53b0fe36ac73`
in the refreshed preview rehearsal documented here.
It has its own synthetic DynamoDB session table and HTTPS API in Mumbai.
The initial deployment and monitoring drills used
`401c8fa2e7885d868c3b56e1592a3307b1658b71`. [Initial build Verification](https://github.com/sunny-stare/KhataStock/actions/runs/53174364767)

## Walkthrough

1. In **New Order**, enter `DEMO-01` and press Enter. The register adds the
   last sellable bag of rice. Select **Demo Retail**, **Khata (Customer
   Credit)** and **Pending Dispatch**. The receipt preview totals ₹105
   with ₹5 GST. [Checkout screenshot](../../images/v1-preview-checkout.png)
2. Place the order and dispatch order 1001. The register shows zero
   sellable bags and preserves the two held units.
3. Record a ₹50.05 settlement. Khata shows ₹54.95 due. Reprint the invoice
   from Order History and verify it shows ₹105. [Khata screenshot](../../images/v1-preview-khata.jpg) · [Invoice screenshot](../../images/v1-preview-invoice.jpg)
4. Open a private window. Its fixture starts with one sellable bag and
   zero Khata balance. The automated verifier checks that the fresh
   session cannot retrieve the previous session's order.

## Restart and monitoring

Both verification runs checked the badge, full revision headers,
DynamoDB readiness, export denial, checkout and settlement replay,
invoice bytes, cancellation and fresh-session isolation.

| HTTPS run on 1 January 2027 UTC | Requests | p95 | Unexpected errors | Evidence |
| --- | ---: | ---: | ---: | --- |
| 17:39:15, before restart | 63 | 1,657.94 ms | 0 | [Samples](before-restart.json) |
| 17:41:57, after restart | 63 | 495.89 ms | 0 | [Samples](after-restart.json) |
| 17:58:07, refreshed build | 63 | 1,401.91 ms | 0 | [Samples](refreshed-build.json) |

The fault drill directed the preview's readiness check at an unavailable
synthetic table. The known build returned HTTP 503 at 17:40:41 UTC.
Redeployment restored the original table configuration and returned HTTP
200 on the same build **44.192 seconds** later. The API Gateway 5xx
alarm entered `ALARM` at 17:42:02 UTC and returned to `OK` at 17:43:02
UTC. The alarm is available to the preview operator for inspection.
[Alarm evidence](monitoring.json)

The refreshed build hides the staff sign-out button in a synthetic session.
The browser still showed the ₹54.95 balance and ₹50.05 receipt recorded before
the update. The version badge remained `v1.0.0-rc.1`.

A separate synthetic invocation of the active Test Mode receiver
returned HTTP 401 with an invalid fixture signature. Its matching
Lambda log tail contained an execution report and did not contain either
the unique body marker or the signature marker. This sample covers the
rejected request path. [Webhook log check](webhook-log-check.json)

## Clean-checkout recovery

A fresh checkout at `21eb85bd6942ffcb46d75325258d346ad9c748c7` used
Node 22.14.0, npm 10.9.2, Chrome and disposable PostgreSQL 17.12. The
locked install, all 42 tests, desktop and mobile keyboard workflows,
the two-till offline race and the stale-session checks passed. The
matching GitHub run also executes the recovery drills and uploads their
reports. [Verification on the recovery checkpoint](https://github.com/sunny-stare/KhataStock/actions/runs/53174922028)

The coordinated restores took **4.046 seconds** and **3.743 seconds**.
With the earlier checkpoint restored after simulated unplanned source
loss, the pre-fault window measured **4.308 seconds**. The drill
identified the one acknowledged ₹25 settlement after that checkpoint,
recorded it once with the original key, and verified that replay had no
additional effect. Recovery plus reconciliation took **4.656 seconds**.
These figures cover one synthetic backup interval and the documented
disposable environment. [Coordinated reports](coordinated-recovery.json) · [Unplanned recovery](unexpected-recovery.json)

## Test Mode payment and deployment recovery

Two native DynamoDB restores at the clean-checkout SHA completed in
**217.529 seconds** and **111.949 seconds**. Each restored item matched
the fenced source with one ₹105 capture and one ₹105 refund. Signed
fixture replays returned duplicates and preserved the records.
[Payment recovery](payment-recovery.json)

The private deployment drill moved the candidate alias to a controlled
HTTP 503, then moved it back to the published v0.9.0 build at
`40b182f`. Healthy service returned in **86 ms** and stock, Khata,
invoice and original checkout and settlement receipts reconciled in
**1.325 seconds**. The drill used a separate DynamoDB table and cleaned
up its function and stack. [Deployment rollback](deployment-rollback.json)

## PostgreSQL load verification

The same clean checkout ran three fresh two-store workloads at 15
requests per second. All 8,100 requests returned their expected statuses.
Every run matched the expected stock, held quantities and Khata balances,
preserved the comparison store and passed the reference-sale checks.

| Run | Read p95 | Write p95 | Evidence |
| --- | ---: | ---: | --- |
| 1 | 29.95 ms | 79.46 ms | [Report](load/run-1.json) · [Samples](load/run-1.jsonl.gz) |
| 2 | 45.98 ms | 130.91 ms | [Report](load/run-2.json) · [Samples](load/run-2.jsonl.gz) |
| 3 | 45.44 ms | 131.90 ms | [Report](load/run-3.json) · [Samples](load/run-3.jsonl.gz) |
