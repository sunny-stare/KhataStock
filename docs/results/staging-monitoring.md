# Staging monitoring and public demo rehearsal

The rehearsal ran on 22 December 2026 using KhataStock revision
`bb90549a0d9347e814f525204fc7651d2b63d2af`. The client ran Node 22.14.0 on
Windows build 26300. Client latency is elapsed time through receipt of the
response body, with p50 and p95 calculated by nearest rank. API Gateway
latency is the native `AWS/ApiGateway` metric. Those percentiles describe
time inside API Gateway, including its integration. [AWS HTTP API metrics](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-metrics.html)

| HTTPS workload | Requests | Client p50 | Client p95 | Max | Unexpected errors | HTTP 5xx |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| AWS Test Mode signed webhook duplicates | 40 | 111.21 ms | 3,808.83 ms | 3,996.83 ms | 0 (0%) | 0 (0%) |
| Hosted register workflow and asset checks | 21 | 395.24 ms | 462.13 ms | 476.93 ms | 0 (0%) | 0 (0%) |
| Hosted register read workload | 40 | 400.48 ms | 545.02 ms | 823.82 ms | 0 (0%) | 0 (0%) |
| Hosted register combined | 61 | 400.41 ms | 476.93 ms | 823.82 ms | 0 (0%) | 0 (0%) |

## AWS Test Mode receiver

From 07:05:31 to 07:05:36 UTC, four workers each sent 10 requests to the
public webhook. They alternated 20 signed capture and 20 signed refund
fixtures for the completed ₹105 Test Mode order `order_UEncWYC0gX2rxJ`.
Every request returned HTTP 200 with `duplicate`. The highest four client
latencies came from the first request in each worker. The client sample
includes connection setup. The gateway reported 40 requests, zero 4xx,
zero 5xx, p50 of 44.19 ms and p95 of 3,515.39 ms for the 07:05 UTC minute.

The Mumbai stack used HTTP API `2u4pgl8187`, stage `$default`, the
Node.js 22 Lambda `khatastock-v05-receiver-replay`, and the existing
on-demand DynamoDB rehearsal table. Strongly consistent reads before and
after the workload and alarm drill matched the version-2 item with a
10500-paise capture and refund. The normalized record SHA-256 remained
`ccaec70142238c3d8e3474305a8a08557264709c3fedd5d1181009f535991996`.

## CloudWatch alarm and recovery

`khatastock-staging-http-5xx` monitors `AWS/ApiGateway` `5xx` Sum for the
staging API. One 60-second period with at least one 5xx breaches the alarm.
Missing data is treated as non-breaching. The alarm remains installed
with notification actions disabled. [CloudWatch missing-data behavior](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/alarms-and-missing-data.html)

| UTC time | Observation |
| --- | --- |
| 07:05:23 | Initial alarm state `OK`. |
| 07:06:09 | One GET to a temporary exact route outside Lambda's invoke permission returned HTTP 500. Its 07:06 metric period recorded 1 request and 1 server error. The probe route was deleted. |
| 07:07:23 | CloudWatch changed `OK → ALARM` based on the measured 5xx datapoint of 1. |
| 07:07:32–33 | Four signed capture and refund probes returned HTTP 200 with `duplicate`. The 07:07 period recorded 4 requests and 0 server errors. |
| 07:08:23 | CloudWatch changed `ALARM → OK` based on the measured recovery datapoint of 0. |

## Public HTTPS register demo

The clean checkout ran one in-memory Node/Express demo process with
`fixtures/demo.json`, exposed temporarily by a Cloudflare Quick Tunnel.
The tunnel used HTTP/2 to Cloudflare and the client reached the public
HTTPS hostname. Earlier tunnel readiness checks encountered DNS and
connection failures and were excluded from the measured run. The run
began at 07:08:20 UTC and finished at 07:08:32 UTC. The tunnel and demo
process were stopped after verification.

The 21 serial workflow requests loaded the register assets, previewed
and sold the last sellable rice bag on Khata for ₹105 with ₹5 GST,
retried checkout, dispatched, settled ₹50.05, retried settlement,
reprinted the invoice byte-for-byte and cancelled the sale. The balance
was ₹54.95 after settlement and a ₹50.05 credit after cancellation.
Stock returned to three on hand, two held and one sellable. The register
in the browser showed one cancelled order and the ₹50.05 credit.

The two expected HTTP 409 responses came from repeat dispatch and
oversell. They account for 2 of 61 responses (3.28%). The read workload
used four concurrent workers issuing 10 GETs each for products, customers,
order 1001, and the invoice. The combined status counts were 55 HTTP 200,
four HTTP 201, two HTTP 409 and zero server or transport errors.
