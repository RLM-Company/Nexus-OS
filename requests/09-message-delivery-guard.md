# Request 09 — Stars message delivery guard wiring

- **From:** executor 09 (communications)
- **To:** executor 03 / 01 (Stars mission routes owner / integration)
- **Consumer:** `apps/api/src/stars-mission-routes.ts`,
  `POST /:id/execution/apply-message`
- **Change included:** a minimal 6-line guard after the message lookup: a
  supplied `author_id` must match `identity.actor_id`, or the caller must be
  the mission owner (`ownerAccount` + `owner_id === owner`). Otherwise 403
  `STARS_CROSS_DELIVERY`. No contract, schema or route shape changed.
- **Reason:** COMMON_RU forbids trusting supplied `from`/`owner_id`/`role`.
  A delegated editor could otherwise apply a stored message authored by a
  different agent to a shared mission node.
- **Compatibility:** owner and author behaviour unchanged; only cross-author
  apply attempts are refused. Existing `STARS_MESSAGE_ACCESS_REVOKED` check
  for agent-authored messages still applies to the owner path.
