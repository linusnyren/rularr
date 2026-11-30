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

The interface is written in Swedish and translated at display time by a small engine (`public/i18n.js`) using a
dictionary keyed by the Swedish text: `public/i18n-en.js` for the app and `installer/web/i18n-en.js` for the
installer (also used by its terminal mode).

- `exact` – whole texts: `'Spela på tv': 'Play on TV'`
- `patterns` – texts with variable parts: `['{0} säsonger', '{0} seasons']` (captured parts are translated too)

To add a language, copy `i18n-en.js` to e.g. `i18n-de.js`, translate the values, load it in `index.html` and add the
code to `SUPPORTED` in `i18n.js`. To find untranslated text, switch the language in the user menu and look for
Swedish – or grep for `å|ä|ö`. New UI text should be added to the dictionaries in the same pull request.
