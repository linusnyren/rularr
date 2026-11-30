# Contributing

Thanks for helping! Rularr has no build step and no dependencies.

```bash
git clone https://github.com/linusnyren/rularr.git && cd rularr
docker build -t rularr:dev . && docker run --rm -p 8585:8585 rularr:dev
```

Or run directly with Node 22: `DATA_DIR=./data node server.js`.

## Guidelines

- Keep it dependency-free (Node built-ins and browser APIs only).
- Test playback changes in **Safari** – that's what the player is for.
- Don't commit secrets, API keys, `.env`, `data/` or screenshots showing personal data.
- `node --check` must pass for every JS file (CI does this).

## Translations

The interface is in Swedish. If you'd like to add English or another language, open an issue first so we can agree
on the approach (a small `i18n` table in `public/`).
