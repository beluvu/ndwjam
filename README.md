# Ash AI — чат на Groq (Worker + статика)

- `public/` — сайт (index.html, app.js, styles.css)
- `worker.js` — отдаёт сайт и проксирует `POST /api/chat` в Groq
- `wrangler.jsonc` — конфиг деплоя

## Деплой (Cloudflare Workers, из GitHub)

Build command — пусто, Deploy command — `npx wrangler deploy` (по умолчанию).

Секрет: Worker → Settings → Variables and Secrets → Add → тип **Secret**,
имя `GROQ_API_KEY`, значение — ключ из console.groq.com. Затем новый деплой.
