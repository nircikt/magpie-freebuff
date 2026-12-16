# magpie-freebuff

Freebuff reverse-proxy provider plugin: full model catalog and rates, session admission, quota readout, read-only streak and earn summary. **No MCP / tool exports.**

- Provider id: `freebuff`
- Upstream API: `https://www.codebuff.com/api/v1` (same backend as the Freebuff CLI)
- Login: browser CLI device-code flow, workspace browser flow, paste Cookie / Session token
- Models: 23 primary models + 6 `fbc/*` conditional free routes; price unit Freebucks, `1h = 5 FB`, rate = `price / 5`
- Session: before `chat/completions`, auto `POST /freebuff/session/admission`; reuse `instanceId` for the same model
- Quota: `GET /freebuff/session` reads daily / wallet Freebucks
- Tasks: read-only `GET /api/web/streak` and `GET /api/web/earn/summary`; survey and earn chat are never auto-written

## Install

```powershell
magpie plugin add github:nircikt/magpie-freebuff
magpie provider on freebuff
```

## Verify

```powershell
node --test tests/*.test.mjs
node scripts/check.mjs
magpie provider test freebuff
```

Release gate: `node scripts/verify-release.mjs <repoDir> <tag> [spec substring]`.

## Layout

- `index.mjs` assembly (single plugin factory)
- `src/provider.mjs` model catalog and contract shapes
- `src/auth.mjs` credential normalization, login methods, account lock, terminal expiry
- `src/session.mjs` session admission and instanceId reuse
- `src/relay.mjs` relay, watchdogs, error normalization
- `src/catalog.mjs` dynamic catalog cache with static fallback
- `src/tasks.mjs` read-only streak / earn summary
- `src/errors.mjs` error layering
- `page/` local panel
