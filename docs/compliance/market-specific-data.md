# Market-specific data: notification references, concentrations and Responsible Persons

Owner review of Milestone 5 (2026-12-15), items A, B and C. Everything here belongs to the
**draft** regulatory profiles and needs qualified regulatory review before they are approved
(D13). PIF Studio prepares and organises documentation. It never submits a notification, never
invents a reference and makes no safety or compliance determination.

## 1. Notification references (item A)

**Mapping (draft profiles):**

| Market | System | Reference shown as |
|---|---|---|
| Great Britain | SCPN (Submit Cosmetic Product Notification) | "SCPN notification reference" |
| Northern Ireland | CPNP (Cosmetic Products Notification Portal) | "CPNP notification reference" |
| European Union | CPNP | "CPNP notification reference" |

The code lives in `lib/regulatory/notification.ts` and, in SQL, `app.notification_system`. A
record's market is fixed when it is created; customers cannot change it.

**Data.** Wizard step 2 stores two fields:
- `notification_reference`: the reference exactly as typed.
- `notification_system`: the customer's explicit confirmation. The wizard asks for this as a
  checkbox labelled "This is my SCPN/CPNP reference for this product in …".

The wizard labels the reference field with the market's system. No field for the other system is
ever shown.

**Server-side validation.** The database trigger `pif_sections_notification`
(migration `20261215002000`) applies to customers and to the server alike:
- A confirmation for the other market's system is refused (`NOTIFICATION_MARKET_MISMATCH`).
- A newly entered reference that names the other system as a whole word is refused, for example
  "CPNP 123" on a GB PIF or "SCPN-…" on an NI or EU PIF.
- Any other `notification_system` value is refused (`INVALID_INPUT`).
- The step 2 schema accepts only `SCPN`, `CPNP` or empty.

**Status of a reference** (`assessNotification`):

| Status | Meaning | Label in the PIF and draft preview |
|---|---|---|
| `none` | no reference | "SCPN/CPNP notification reference: Not provided" |
| `confirmed` | confirmed for this market's system | "SCPN/CPNP notification reference", with "Recorded by the business … PIF Studio does not submit or check notifications." |
| `unconfirmed` | typed but not confirmed; this includes every reference entered before this change | "Notification reference (not confirmed for this market)", shown as entered |
| `conflict` | names or is confirmed for the other system | "Notification reference (does not match this market)", shown as entered |

A reference is printed under a system's name only when it is `confirmed`. An SCPN reference can
therefore never be presented as a CPNP reference, or the other way round.

**Existing data.**
- No reference is converted or relabelled.
- A save that leaves the reference and the confirmation unchanged is never refused, so customers
  can keep editing other fields.
- Existing references are flagged for confirmation in three places: the wizard notice, the
  completeness record ("Confirm that the notification reference entered is your … reference for
  …") and the PIF label. In the local development database, 6 GB records hold an existing
  reference: all 6 are now flagged unconfirmed, and none names the wrong system.

**Historical versions.**
- Snapshots of generated versions are immutable and were not changed.
- Snapshots taken before this change have no `notification` field. A re-render shows them with
  their original label, "Notification reference".

**Completeness.**
- `BUSINESS.NOTIFICATION` is now the custom check `notification_reference_market`. It stays
  **info** (non-blocking), so generation eligibility is unchanged.
- It passes only for a confirmed reference.
- The rules version is now `completeness-v2`.

**Charging.** The notification reference is not a material field. Changing or confirming it is a
free minor revision, as before.

**Not done (D40).** PIF Studio does not check the format of a reference: there is no authoritative
format to rely on. It also does not prevent a GB-only reference in an EU PIF unless the text names
the other system. That is why a reference must be confirmed.

## 2. D39: quantified concentrations (item B, approved)

Recognised quantified expressions count as a **supplied** concentration for the presence check
`FORMULATION.CONCENTRATIONS`, even when they are not one number. The rule stays a **warning**
(non-blocking).

The grammar (`lib/regulatory/concentration.ts`, `concentration-grammar-v1`) is strict. Whitespace
between tokens is optional and units are case-insensitive:

```
expression := exact | limit | range
exact      := number [unit]                       0.5   4,5 %   120 ppm
limit      := ("<" | "≤" | "<=") number [unit]    <0.03 %   ≤ 0,1 % w/w
range      := number [unit] sep number [unit]     1-2 %   0,5 – 1,0 % w/w   1 to 2 %
sep        := "-" | "–" | "to"
number     := digits [ ("." | ",") digits ]       one decimal point or comma; no sign,
                                                  exponent or thousands separator
unit       := "%" | "% w/w" | "% v/v" | "ppm" | "mg/kg"
```

| Result | Rule | Examples |
|---|---|---|
| **supplied** | a numeric value is stored, or the typed value matches the grammar with a usable unit and possible values | `70`, `<0.03 %`, `≤0,1 % w/w`, `1–2 %`, `120 ppm` |
| missing | empty | `""` |
| unquantified (not supplied) | anything outside the grammar | `trace`, `low`, `as required`, `q.s.`, `>0.1 %`, `approx. 2 %`, `0.5 % or 1 %` |
| ambiguous (not supplied) | unit unknown or contradicting the recorded unit; a comma that could be a thousands separator; a unit on only the low end of a range, or two different units | `1,000 ppm`, `120 ppm` recorded as `%`, `0.5` with no unit, `1 % - 2` |
| invalid (not supplied) | above 100 % or 1 000 000 ppm or mg/kg; a limit of zero; a reversed or empty range | `120 %`, `<0 %`, `2-1 %` |

- When no unit is typed, the ingredient's recorded unit applies. A typed "%" is compatible with a
  recorded "% w/w" or "% v/v".
- The value is always kept and printed exactly as entered. No number is derived from a limit or a
  range, nothing is written back, and snapshots are unchanged.
- This is a presence decision, not a safety assessment.
- The tests (`tests/unit/concentration.test.ts`) cover accepted, rejected, ambiguous and invalid
  input.

## 3. Responsible Person and market arrangements (item C): findings, no change made

The NI and EU sample PDFs show a Responsible Person with an address in Great Britain. The
platform accepts this without comment. Findings:

1. **Model.** `responsible_persons` holds a name, an address, a two-letter `country`, email,
   phone and `market_scope` (the markets the customer says the person acts for). A PIF record
   points to exactly one Responsible Person. There is no field for an importer, distributor or
   other market-specific arrangement, and no record of where the person is established beyond the
   address country.
2. **Wizard.** The step 2 selector marks a Responsible Person whose `market_scope` does not
   include the PIF's market as "— not set for this market". This is a label only: selection is
   allowed and nothing else checks it.
3. **Default.** In Organisation (formerly My Business), a new Responsible Person has **all three markets ticked by
   default**. A GB-based person is therefore declared for NI and the EU unless the customer
   unticks them.
4. **Completeness.** `BUSINESS.RESPONSIBLE_PERSON` checks only that a name, address and country
   are present. It does not compare the country, or `market_scope`, with the PIF's market.
5. **PIF.** The Responsible Person is printed as recorded, with no market-specific statement.
   Section 2 repeats the retention text for "the address shown in this document".
6. **Samples.** The fixture's GB Responsible Person was deliberately left unchanged for the NI and
   EU samples. This keeps the issue visible for review; it is not an endorsement of the
   arrangement.

PIF Studio does **not** decide whether a given arrangement is valid for a market. No customer
record was changed. The options are recorded as D41 and need qualified regulatory review. For
example:
- a non-blocking notice when the country or `market_scope` does not include the PIF's market;
- no markets ticked by default;
- profile-level parameters for where a Responsible Person must be established;
- fields for market-specific arrangements.
