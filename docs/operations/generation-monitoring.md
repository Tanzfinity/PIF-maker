# Monitoring of `request_generation` (A1, measurement M3)

29 December 2026. **A1 stays open.** This adds the missing measurement to the application. No alert exists, nothing was measured on a hosted system, and no threshold was calibrated.

## 1. State of the A1 conditions

| No. | Condition | State |
|---|---|---|
| 1 | Both queries named | Done |
| 2 | Monitoring and alerts implemented and validated on staging before D37 | **Open** |
| 3 | Criteria for returning to Option B | Done |
| 4 | Thresholds calibrated on staging | **Open** |
| 5 | Separate owner decision before hosting or D37 | **Open** |

| Measurement | State |
|---|---|
| M1 changes since the last statistics, M2 full reads, M5 automatic maintenance | Read from the database's own counters. Not part of the application; no probe is installed |
| **M3 time of `request_generation`, 95th percentile** | **The application now records each call.** Collecting and alerting: open |
| M4 longest wait for a credit lock | Sampled in the database; no probe is installed. **Calls that ended in a timeout are now counted by the application** |

## 2. What is recorded

One line per call, in the platform's own logs (`lib/observability/generation-request.ts`):

```json
{"source":"metrics","event":"request_generation","duration_ms":84,"result":"accepted","reason":"none"}
```

| Field | Values |
|---|---|
| `duration_ms` | Whole milliseconds from sending the database call to receiving its answer. It includes the network and the data interface, not the checks before it or the PDF itself |
| `result` | `accepted`; `repeated` (nothing new was started); `refused` (a rule said no); `failed` |
| `reason` | `none`, or for `failed`: `lock_timeout`, `statement_timeout`, `deadlock`, `no_answer`, `other` |

- **Never recorded:** documents, extracted text, formulations, ingredients, concentrations, manufacturing instructions, personal data, identifiers of any kind (also shortened or
  hashed), credentials, tokens, payment data, error texts, and which rule refused a request.
- At most 24 combinations of words exist. `tests/unit/generation-request-metric.test.ts` sends marked values of every protected kind through the real function and checks that none
  appears.
- Writing the line cannot fail or change a request.
- **Lock waits:** the database allows both a lock wait and a whole call 8 seconds. A long lock wait can therefore end as either `lock_timeout` or `statement_timeout`: count both.
- The log platform adds its own time and request details. Who may read those logs, and for how long, must be settled before hosting.

## 3. From single times to a valid p95

`scripts/generation-latency.mjs` does this from exported log lines; it sends nothing.

1. Take the **single** times of **all** server instances in a window of 15 minutes.
2. Leave out `refused` (most stop early and would hide slow calls). Keep `failed`, with the time after which it gave up.
3. Below 20 calls there is **no** p95 for that window.
4. Sort, and take the value at position ⌈0.95 × n⌉.

**Not valid:** a p95 estimated from the database's mean or maximum; the average of the p95 of several servers or windows; a p95 from a log that drops or samples lines.

The script uses fixed windows, for calibration. An alert would have to look at the last 15 minutes continuously.

## 4. Still to do on staging

- Choose where the lines are collected and who receives alerts. No service was chosen or paid for.
- Check that the hosted log keeps every line, and what its export looks like. The script expects `timestamp` and `message` in each record.
- Record normal values, then set and test the M3 thresholds. This needs migration 3930 and final generation on staging, which are **not authorised**.
