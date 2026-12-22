# Platform administrator recovery and factor pinning (N10-1, OQ-2)

**Status:** migration 3880 is accepted as part of the accepted Batch 2 baseline (`0cbccae`) and is
contained in the accepted Batch 2B baseline (`fe51451`) (owner confirmation, 2026-12-21). It is
tested on disposable local stacks and in CI only and is **not applied** to any hosted database. AV-4 (hosted access to `auth.*`) has not
been run. Specification: `docs/reviews/n10-1-platform-admin-identity-specification.md` §8.

Every step below that changes the registry needs the **database owner credential**. There is no
self-service path, no Admin Console path and no `service_role` path. Every step leaves a record in
`platform_admin_changes` or `audit_logs`.

## 1. First pin (after migration 3880)

All existing administrators start unpinned, so every privileged call is refused until step 1.6.

1. The administrator enrols a TOTP factor and verifies it (a genuine `aal2` session).
2. The owner confirms the administrator's identity through the second trusted channel. Record a
   reference only, never the content, in the reason.
3. As the database owner:
   `select app.pin_platform_admin_factor('<user id>', '<factor id>', '<reason>');`
   The factor must be verified, TOTP, and belong to that user.
4. The administrator makes one privileged call and the owner checks its `admin.privileged_call`
   audit row.

Granting and revoking: `app.grant_platform_admin('<user>', '<reason>')`,
`app.revoke_platform_admin('<user>', '<reason>')`. Reasons are 3–500 characters.

## 2. Recovery (lost device, suspected compromise, staff change)

1. **Suspend:** `select app.unpin_platform_admin_factor('<user>', '<reason>');` Every privileged
   call fails closed at once.
2. **Revoke the old factor:** delete it through the Auth admin API (or as the owner). If still
   pinned, the foreign key clears the pin and the history records `factor_deleted`.
3. **Invalidate sessions:** delete the user's `auth.sessions` rows or sign the user out globally.
   Required even after step 2: a session verified with another factor stays `aal2` (S0-3). Old
   access tokens stay accepted by the Data API until they expire, but the database refuses them
   because it checks the live session row (S0-2).
4. **Verify identity independently** through the owner's second trusted channel. Recorded by
   reference only.
5. **Enrol and verify** a new TOTP factor as the administrator.
6. **Re-pin:** `app.pin_platform_admin_factor(...)`. It refuses a factor created before the latest
   suspension (`PIN_STALE`), an unverified or foreign factor (`PIN_INVALID`), and an already pinned
   user (`ALREADY_PINNED`; suspend first).
7. **Confirm** with one privileged call and its audit row.
8. **Review** periodically: compare `platform_admins.totp_factor_id` with `auth.mfa_factors`. The
   review changes nothing.

## 3. Things to know

- A credit adjustment also needs a TOTP verification in the last 15 minutes; the other four
  operations need only the pinned `aal2` session.
- Password-reset and magic-link sign-ins do not bypass the pin: they reach `aal2` only by verifying
  a factor, and the session's factor must be the pinned one.
- Through the Data API a call that waits more than 8 s for a lock (for example while the owner
  holds the registry row) fails with `55P03` or `57014` and changes nothing. Keep owner
  transactions on `platform_admins` short.
- MFA recovery codes were not tested (specification §7 item 7, residual risk).
- The rollback of 3880 is for development and pre-production only; it refuses while pins or N10
  history exist unless the owner sets `pif.n10_rollback_ack = 'development-discard'`.
