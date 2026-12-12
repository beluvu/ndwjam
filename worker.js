// Worker: отдаёт статический сайт из ./public и проксирует POST /api/chat в Groq.
// Секрет GROQ_API_KEY задаётся в Worker: Settings → Variables and Secrets (type: Secret).

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

// Режимы: клиент присылает только имя режима, модель и параметры выбирает сервер.
// Название бота — в BRAND (поменяйте здесь и в index.html, см. README).
const BRAND = 'Ash AI';

const MODES = {
  fast: {
    model: 'openai/gpt-oss-20b',
    reasoning_effort: 'low',
    max_tokens: 4096,
    system: `Ты — ${BRAND}. Отвечай кратко и по делу, на языке пользователя (по умолчанию — русский). Без лишних вступлений.`,
  },
  code: {
    model: 'openai/gpt-oss-120b',
    reasoning_effort: 'medium',
    max_tokens: 8192,
    system: `Ты — ${BRAND}, помощник по коду. Пиши рабочий код быстро, без лишней теории: сначала код, затем короткое пояснение. Код оформляй блоками с указанием языка. Отвечай на языке пользователя (по умолчанию — русский).`,
  },
};

const MAX_MESSAGES = 30;
const MAX_CHARS_PER_MESSAGE = 60000;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function handleChat(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) {
    return json(403, { error: { message: 'Forbidden origin' } });
  }
  if (!env.GROQ_API_KEY) {
    return json(500, { error: { message: 'GROQ_API_KEY is not configured' } });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json(400, { error: { message: 'Invalid JSON' } });
  }

  const { mode, messages } = body || {};
  const cfg = MODES[mode];
  if (!cfg) {
    return json(400, { error: { message: 'Unknown mode' } });
  }
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return json(400, { error: { message: 'Bad messages' } });
  }

  const clean = [];
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') {
      return json(400, { error: { message: 'Bad message format' } });
    }
    if (m.content.length > MAX_CHARS_PER_MESSAGE) {
      return json(400, { error: { message: 'Message too long' } });
    }
    clean.push({ role: m.role, content: m.content });
  }

  const upstream = await fetch(GROQ_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages: [{ role: 'system', content: cfg.system }, ...clean],
      stream: true,
      temperature: 0.7,
      max_tokens: cfg.max_tokens,
      reasoning_effort: cfg.reasoning_effort,
    }),
  });

  if (!upstream.ok) {
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  return new Response(upstream.body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/chat') {
      if (request.method !== 'POST') return json(405, { error: { message: 'Method not allowed' } });
      return handleChat(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
