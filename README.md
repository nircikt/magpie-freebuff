# magpie-freebuff

Freebuff reverse-proxy provider plugin for magpie: full 32-model catalog & live Freebucks rates, Ed25519 device signing, multi-session CLI admission, quota/streak readout, and anti-ban strike circuit breaker. **Zero MCP / tool exports. Zero sidebar panel.**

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
  - Detects `third_party_client_warning` / `free_mode_cli_required` and immediately trips an account-scoped circuit breaker so retries never burn the 5-strike suspension limit
- **Quota & streak**:
  - `auth.usage` reads `GET /api/v1/freebuff/session` + `GET /api/v1/freebuff/streak` in parallel (60s OK / 5s fail cache): Daily Freebucks (+ streak bonus), Wallet, Daily Sessions, Streak days
  - `auth.checkin` honestly reports `todayUsed` without fabricating claims; no auto-writes on surveys or sponsored earn chat

## Upstream Notice

Freebuff's server-side free-mode completions gate enforces a strict third-party client detector (`third_party_client_warning`, 5 strikes suspend the account). When triggered, this plugin immediately trips a local circuit breaker to protect your account rather than retrying.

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
node scripts/verify-release.mjs . v2.0.0 freebuff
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
