# Evaluating the single-store demo

## Provenance and terms

KhataStock v0 is based on [ShopLedger at 6ea281a](https://github.com/sunny-stare/ShopLedger/tree/6ea281ad330bce2e13dba6d66e1a36bec7e9a1da).
ShopLedger derives from [JayanGupta/ShopLedger](https://github.com/JayanGupta/ShopLedger).
The [original manifest](https://github.com/JayanGupta/ShopLedger/blob/93a89c3/package.json)
declares ISC. The inherited tree at `68c85a9` had no separate license file.
Its Git history credits Rohit (contractor), Vikram Deshmukh and Neha.
The [ISC text](../LICENSE) uses a collective contributor notice for this
distribution. Retain the notice and permission text with copies.

The ShopLedger fork contributors created [demo.json](../fixtures/demo.json)
for Phase A under the same ISC terms. Four hand-selected products cover the
configured 5%, 12% and 18% slabs. Two fictional accounts have round credit
limits. Quantities and prices exercise the final unit, a wholesale hold and a
capped coupon. No random seed, external dataset or customer records are needed.
The sample rates describe test inputs, not tax advice.

The source repository’s inherited database has no verified dataset grant
or confirmed synthetic provenance. KhataStock ships without that database
and uses only the synthetic fixture for demos and tests.

## Repeatable evaluation

Use the [clean installation](../README.md) and run `npm test`. The demo suite
starts fresh loopback processes on OS-assigned ports. It runs the following
sequence twice. Each run starts with empty orders and settlements. Compare
financial amounts, IDs and status codes, ignoring wall-clock timestamps.

| Action | Expected result | Sellable rice | Retail balance |
|---|---|---:|---:|
| Start | Two held units out of three | 1 | ₹0 |
| Place one rice on pending Khata | 201, order 1001, ₹5 GST | 0 | ₹105 |
| Dispatch once | 200 | 0 | ₹105 |
| Repeat dispatch, attempt another sale, submit invalid settlement | 409, 409, 400 | 0 | ₹105 |
| Settle ₹50.05 | 201 | 0 | ₹54.95 |
| Cancel order 1001 | 200, customer credit retained | 1 | −₹50.05 |

For a manual check, run `npm run demo`, use Demo Retail and Demo rice, and
follow the README. Stop and restart to reset. In a separate cart, two Demo oil
jars with SAVE10 should show ₹2,240 subtotal, ₹150 discount, ₹104.50 GST
and ₹2,194.50 total. Treat any variance as a failed check.

For each evaluation record the Git revision, Node and npm versions, OS,
command, exit status and test output. Keep authorization headers and exported
records out of logs. This scenario measures correctness, not throughput.
