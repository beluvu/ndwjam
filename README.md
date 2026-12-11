# Neuro — чат на Groq, деплой на Cloudflare Pages

Фронтенд (`index.html`, `styles.css`, `app.js`) + серверная функция `functions/api/chat.js`.
Ключ Groq лежит только в секрете Cloudflare и никогда не попадает в браузер.

## Деплой

1. Залейте папку в GitHub-репозиторий и в Cloudflare: **Workers & Pages → Create → Pages → Connect to Git**.
   Настройки сборки: Framework preset — None, Build command — пусто, Build output directory — `/` (точка или пусто).
   Или напрямую: `npx wrangler pages deploy . --project-name=neuro`.
2. Добавьте секрет: **Pages-проект → Settings → Variables and Secrets → Add → Type: Secret**,
   имя `GROQ_API_KEY`, значение — ключ из https://console.groq.com/keys.
3. Перезапустите деплой (Deployments → Retry / новый деплой), чтобы секрет подхватился.

Проверка: откройте сайт, выберите модель и отправьте сообщение.

## Защита

- Модели ограничены allowlist'ом в `functions/api/chat.js`.
- Лимиты: до 30 сообщений, 8000 символов на сообщение, 2048 токенов ответа.
- Запросы с чужих сайтов (другой Origin) отклоняются.
- Этого недостаточно от злоупотреблений: в Cloudflare включите Rate Limiting Rule
  на путь `/api/chat` (Security → WAF → Rate limiting rules), например 20 запросов в минуту с одного IP.
- Посмотрите лимиты вашего плана Groq: при большом трафике запросы начнут получать 429.

## Модели

Список в `app.js` (`MODELS`) и в `functions/api/chat.js` (`ALLOWED_MODELS`) должен совпадать.
Если Groq уберёт модель, поправьте оба места.

## Структура

```
neuro-pages/
├── index.html
├── styles.css
├── app.js
├── functions/api/chat.js   — серверный прокси в Groq (Pages Function)
└── README.md
```
