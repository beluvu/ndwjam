# Ash AI — чат на Groq (Worker + статика)

- `public/` — сайт (index.html, app.js, styles.css)
- `worker.js` — отдаёт сайт и проксирует `POST /api/chat` в Groq
- `wrangler.jsonc` — конфиг деплоя

## Деплой (Cloudflare Workers, из GitHub)

Build command — пусто, Deploy command — `npx wrangler deploy` (по умолчанию).

Секрет: Worker → Settings → Variables and Secrets → Add → тип **Secret**,
имя `GROQ_API_KEY`, значение — ключ из console.groq.com. Затем новый деплой.

## Режимы

- **Fast** — `openai/gpt-oss-20b`, короткие ответы, низкое `reasoning_effort`.
- **Code** — `openai/gpt-oss-120b`, код без лишней теории.

Режимы описаны в `worker.js` (объект `MODES`). Клиент присылает только имя режима.

## Смена названия

Название встречается в трёх местах:
- `public/index.html`: `<title>`, текст в шапке (`logo-text`), подпись под полем ввода (`disclaimer`);
- `worker.js`: константа `BRAND` (попадает в системный промпт);
- этот README.
