# magpie-freebuff

Freebuff reverse-proxy provider plugin for magpie: full 32-model catalog & live Freebucks rates, Ed25519 device signing, multi-session CLI admission, quota/streak readout, and a fail-closed persistent risk guard. **Zero MCP / tool exports. Zero sidebar panel.**

## Features

- **Provider id**: `freebuff`
- **Upstream API**: `https://www.codebuff.com/api/v1` (official Freebuff CLI backend, SDK UA `ai-sdk/openai-compatible/0.0.0-test/codebuff`)
- **Full model catalog (32 models, none hidden)**:
  - 23 primary & experimental models + 6 `fbc/*` conditional free routes + 3 live catalog models (`fbc/deepseek-v4-flash-efficient`, `fbc/flint-1.1`, `fbc/claude-haiku-5.5-100k`)
  - Live `GET /api/v1/freebuff/models` merged with live `freebucks.prices` & `priceNotices` (`1h = 5 FB`, `rate = price / 5`)
  - Accurate multimodal capabilities (`capabilities.input/output` 5-key booleans) preserved across refreshes
- **4 sign-in methods**:
  1. Freebuff CLI browser device-code login (`POST /api/auth/cli/code` + `GET /api/auth/cli/status`)
  2. Freebuff workspace browser login (`/api/workspace/auth/*`)
  3. Import from local official Freebuff CLI (`~/.config/manicode/credentials.json` or `$FREEBUFF_CONFIG_DIR`)
  4. Paste Cookie / Session token (verified via `GET /api/v1/me?fields=id,email` or `/api/auth/session`)
- **Official CLI wire protocol & efficiency**:
  - Persistent per-install Ed25519 device key (`~/.config/magpie/freebuff-device-key.json`, `0600`) + `freebuff-device-v1` signing
  - Multi-session CLI admission (`cli:<uuid>`, `x-freebuff-multi-session`, `x-freebuff-catalog-fetch`) with inflight dedupe & handle caching
  - `POST /api/v1/agent-runs` `runId` registration + `codebuff_metadata` (`cost_mode: "free"`)
  - Automatic gzip request compression (>=1024B, signed before gzip, 10-min plain fallback on refusal)
  - Auto refresh once on `freebuff_catalog_stale`, auto cache clear on `session_expired`/`session_superseded`
- **Anti-ban protection**:
  - Detects `third_party_client_warning` / `free_mode_cli_required` / `account_suspended` / `banned` on **every** endpoint and immediately blocks that account on disk; no automatic short cooldown, no upstream polling, no retry after a warning
  - Refuses to send unsigned chat requests when device registration fails; stable per-account `client_id` / `trace_session_id`; no fabricated terminal environment descriptor; `agent-runs` START and FINISH are paired
  - `auth.usage`, `auth.checkin`, catalog reads and quota actions check the same guard, so a banned account never keeps hitting upstream through "read-only" paths
- **Quota & streak**:
  - `auth.usage` reads `GET /api/v1/freebuff/session` + `GET /api/v1/freebuff/streak` in parallel (60s OK / 5s fail cache): Daily Freebucks (+ streak bonus), Wallet, Daily Sessions, Streak days
  - `auth.checkin` honestly reports `todayUsed` without fabricating claims; no auto-writes on surveys or sponsored earn chat
- **Bundled operations skill**:
  - `skills/magpie-freebuff/SKILL.md` distills the guard decision matrix, incident runbook, auth/quota/stream/catalog operations, install and troubleshooting into an agent-readable skill.
  - `references/guard.md`, `references/troubleshooting.md`, `references/protocol.md` hold the detailed state machine, symptom table and wire-protocol invariants.
  - The skill is shipped in the package (`files` includes `skills`) and guarded by `tests/skill.test.mjs` plus `scripts/check.mjs`.

## Upstream Notice

Freebuff's server-side free-mode completions gate enforces a strict third-party client detector and has confirmed that **free mode is only available through official Freebuff clients**. A reverse proxy cannot be made indistinguishable from an official client by header tuning alone. Since v2.1.0 the plugin therefore fails closed: as soon as a warning or suspension is observed, it stops all upstream calls for that account and stores the block in `~/.config/magpie/freebuff-guard.json` (token-hash keys only). The card action `clear_guard` only clears this local guard; it does not lift an upstream ban. Use an official client or the upstream paid API for verifiable chat.

## Install

```powershell
magpie plugin add github:nircikt/magpie-freebuff
magpie plugin login freebuff
magpie provider on freebuff
```

## Verify

```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
node scripts/verify-release.mjs . v2.2.0 freebuff
```

## Layout

- `index.mjs` single factory assembly (no `tool` exports)
- `src/provider.mjs` 32-model catalog, live row merger, contract shapes
- `src/device.mjs` persistent Ed25519 device key store & `freebuff-device-v1` signer
- `src/auth.mjs` 4 login methods, `/api/v1/me` validation, token-hash lock, terminal expiry
- `src/catalog.mjs` live `/api/v1/freebuff/models` reader, handle resolver & price merger
- `src/session.mjs` multi-session admission, `agent-runs`, snapshot cache & strike breaker
- `src/relay.mjs` relay, gzip compression, watchdogs, stale-handle retry & error normalization
- `src/tasks.mjs` Bearer `/api/v1/freebuff/streak` & Cookie `/api/web/earn/summary` (SHA-256 keys)
- `src/errors.mjs` layered Freebuff error mapping
- `src/guard.mjs` persistent account risk guard, fail-closed block state and token-hash storage
- `skills/magpie-freebuff/` bundled operations skill (guard, troubleshooting, protocol)
