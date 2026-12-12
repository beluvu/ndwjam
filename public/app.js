/* Ash AI — чат через /api/chat (Cloudflare Pages Function → Groq) */

const CHAT_ENDPOINT = '/api/chat';

// Режимы. Сервер (worker.js) сам выбирает модель по имени режима.
const MODES = {
  fast: { label: 'Fast', title: 'Быстрые короткие ответы' },
  code: { label: 'Code', title: 'Код быстро, без лишней теории' },
};

const MAX_HISTORY = 12;             // сообщений из истории уходит в модель
const MAX_FILES = 5;
const MAX_FILE_BYTES = 40 * 1024;   // ~10k токенов текста на файл
const MAX_CHATS = 30;
const TEXT_EXT = /\.(txt|md|csv|tsv|json|js|jsx|ts|tsx|py|html?|css|scss|xml|ya?ml|log|sql|java|c|h|cpp|hpp|cs|go|rs|php|rb|sh|ini|toml|vue|svelte|kt|swift|r|tex)$/i;

const CHATS_KEY = 'neuro.chats';
const MODE_KEY = 'neuro.mode';

const input = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const modeSwitch = document.getElementById('modeSwitch');
const messagesEl = document.getElementById('messages');
const welcomeEl = document.getElementById('welcome');
const chatArea = document.getElementById('chatArea');
const sidebar = document.getElementById('sidebar');
const overlay = document.getElementById('overlay');
const fileInput = document.getElementById('fileInput');
const fileChips = document.getElementById('fileChips');
const fileError = document.getElementById('fileError');

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* приватный режим */ } },
};

function loadChats() {
  try {
    const v = JSON.parse(store.get(CHATS_KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

let chats = loadChats();
let currentChat = null;      // объект чата или null (новый)
let pendingFiles = [];       // [{name, size, text}]
let controller = null;
let busy = false;

let currentMode = store.get(MODE_KEY) || 'fast';
if (!MODES[currentMode]) currentMode = 'fast';

/* ---------- Helpers ---------- */

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSize(n) {
  if (n < 1024) return n + ' Б';
  return (n / 1024).toFixed(1) + ' КБ';
}

function saveChats() {
  store.set(CHATS_KEY, JSON.stringify(chats.slice(0, MAX_CHATS)));
}

// Автоскролл: следим за тем, у низа ли пользователь. Если отмотал вверх — не дёргаем.
let stickToBottom = true;
let ignoreScrollUntil = 0;
const jumpBtn = document.getElementById('jumpBtn');

function updateJumpBtn() {
  if (!jumpBtn) return;
  const show = !stickToBottom && messagesEl.classList.contains('visible');
  jumpBtn.hidden = !show;
}

chatArea.addEventListener('scroll', () => {
  if (Date.now() < ignoreScrollUntil) return;
  const dist = chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight;
  stickToBottom = dist < 80;
  updateJumpBtn();
}, { passive: true });

function scrollToBottom(force) {
  if (force) stickToBottom = true;
  if (stickToBottom) chatArea.scrollTop = chatArea.scrollHeight;
  updateJumpBtn();
}

function jumpToBottom() {
  stickToBottom = true;
  ignoreScrollUntil = Date.now() + 700;
  chatArea.scrollTo({ top: chatArea.scrollHeight, behavior: 'smooth' });
  updateJumpBtn();
}

// Markdown с подсветкой блоков кода, кнопками «Копировать» и «Запустить» для HTML.
function renderMarkdown(src) {
  const codeBlocks = [];
  const text = String(src).replace(/```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    codeBlocks.push({ lang: lang.trim().toLowerCase(), code: code.replace(/\n$/, '') });
    return `\u0000CODE${codeBlocks.length - 1}\u0000`;
  });

  const inline = s => s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');

  const codeHtml = ({ lang, code }) => {
    const isHtml = lang === 'html' || lang === 'htm' || (!lang && /<html|<!doctype html/i.test(code));
    return `<div class="code-block">
      <div class="code-head">
        <span>${escapeHtml(lang || 'code')}</span>
        <div class="code-actions">
          ${isHtml ? '<button class="cb-btn run-btn" type="button">▶ Запустить</button>' : ''}
          <button class="cb-btn copy-btn" type="button">Копировать</button>
        </div>
      </div>
      <pre><code>${escapeHtml(code)}</code></pre>
    </div>`;
  };

  const out = [];
  let para = [];
  let listTag = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${para.join('<br>')}</p>`); para = []; } };
  const closeList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = null; } };
  const openList = tag => { if (listTag !== tag) { closeList(); out.push(`<${tag}>`); listTag = tag; } };

  for (const line of escapeHtml(text).split('\n')) {
    const code = line.match(/^\u0000CODE(\d+)\u0000$/);
    if (code) { flushPara(); closeList(); out.push(codeHtml(codeBlocks[+code[1]])); continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { flushPara(); closeList(); out.push(`<h4>${inline(h[2])}</h4>`); continue; }
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    if (ul) { flushPara(); openList('ul'); out.push(`<li>${inline(ul[1])}</li>`); continue; }
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ol) { flushPara(); openList('ol'); out.push(`<li>${inline(ol[1])}</li>`); continue; }
    if (!line.trim()) { flushPara(); closeList(); continue; }
    closeList();
    para.push(inline(line));
  }
  flushPara();
  closeList();
  return out.join('');
}

/* ---------- Basic UI ---------- */

input.addEventListener('input', updateSendState);

function updateSendState() {
  sendBtn.disabled = busy || (!input.value.trim() && pendingFiles.length === 0);
}

function autoResize(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
}

function handleKey(e) {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
}

function toggleSidebar() {
  sidebar.classList.toggle('open');
  overlay.classList.toggle('visible');
}

overlay.addEventListener('click', () => {
  sidebar.classList.remove('open');
  overlay.classList.remove('visible');
});

function switchTab(tabName) {
  document.querySelectorAll('.nav-item[data-tab]').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-content').forEach(el => {
    el.classList.toggle('active', el.id === 'tab-' + tabName);
  });
  if (tabName === 'search') renderSearch(document.getElementById('searchInput').value);
  updateJumpBtn();
  if (tabName === 'library') renderLibrary();
  sidebar.classList.remove('open');
  overlay.classList.remove('visible');
}

/* ---------- Mode switch (Fast / Code) ---------- */

function setMode(mode) {
  if (!MODES[mode]) return;
  currentMode = mode;
  store.set(MODE_KEY, mode);
  modeSwitch.querySelectorAll('.mode-btn').forEach(b => {
    const on = b.dataset.mode === mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function setupModeSwitch() {
  modeSwitch.querySelectorAll('.mode-btn').forEach(b => {
    b.setAttribute('title', MODES[b.dataset.mode].title);
    b.addEventListener('click', () => setMode(b.dataset.mode));
  });
  setMode(currentMode);
}

/* ---------- Sidebar: saved chats ---------- */

function renderSidebar() {
  const list = document.getElementById('recentList');
  list.innerHTML = '';
  if (!chats.length) {
    list.innerHTML = '<div class="empty-note">Пока нет чатов</div>';
    return;
  }
  chats.slice(0, MAX_CHATS).forEach(c => {
    const el = document.createElement('div');
    el.className = 'chat-history-item' + (currentChat && currentChat.id === c.id ? ' active' : '');
    el.textContent = c.title || 'Новый чат';
    el.title = c.title || '';
    el.addEventListener('click', () => openChat(c.id));
    list.appendChild(el);
  });
}

function openChat(id) {
  const chat = chats.find(c => c.id === id);
  if (!chat) return;
  abortCurrent();
  currentChat = chat;
  setMode(chat.mode || currentMode);
  pendingFiles = [];
  renderFileChips();
  renderConversation();
  renderSidebar();
  switchTab('chats');
}

function newChat() {
  abortCurrent();
  currentChat = null;
  pendingFiles = [];
  renderFileChips();
  renderConversation();
  input.value = '';
  input.style.height = 'auto';
  updateSendState();
  renderSidebar();
  switchTab('chats');
}

function abortCurrent() {
  if (controller) controller.abort();
  controller = null;
  busy = false;
}

function renderConversation() {
  messagesEl.innerHTML = '';
  const msgs = currentChat ? currentChat.messages : [];
  if (msgs.length) {
    welcomeEl.style.display = 'none';
    messagesEl.classList.add('visible');
    msgs.forEach(m => addMessage(m.role, m.content, m.files));
  } else {
    welcomeEl.style.display = 'flex';
    messagesEl.classList.remove('visible');
  }
  scrollToBottom();
}

/* ---------- Messages ---------- */

function addMessage(role, text, files) {
  welcomeEl.style.display = 'none';
  messagesEl.classList.add('visible');

  const div = document.createElement('div');
  div.className = `message ${role}`;

  const avatar = document.createElement('div');
  avatar.className = 'message-avatar';
  if (role === 'user') avatar.textContent = 'Ю';
  else avatar.innerHTML = '<img src="logo.png" alt="" class="brand-img" />';

  const content = document.createElement('div');
  content.className = 'message-content';

  if (role === 'user') {
    let html = '';
    if (files && files.length) {
      html += '<div class="msg-files">' + files.map(f =>
        `<span class="file-chip static">📄 ${escapeHtml(f)}</span>`).join('') + '</div>';
    }
    if (text) html += `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;
    content.innerHTML = html;
  } else {
    content.innerHTML = text ? renderMarkdown(text) : '<div class="typing"><span></span><span></span><span></span></div>';
  }

  div.appendChild(avatar);
  div.appendChild(content);
  messagesEl.appendChild(div);
  scrollToBottom();
  return content;
}

// Кнопки «Копировать» и «Запустить» в блоках кода.
messagesEl.addEventListener('click', e => {
  const block = e.target.closest('.code-block');
  if (!block) return;
  const code = block.querySelector('code').textContent;

  if (e.target.closest('.copy-btn')) {
    const btn = e.target.closest('.copy-btn');
    navigator.clipboard.writeText(code).then(() => {
      btn.textContent = 'Скопировано';
      setTimeout(() => { btn.textContent = 'Копировать'; }, 1500);
    }).catch(() => {});
    return;
  }

  if (e.target.closest('.run-btn')) {
    const btn = e.target.closest('.run-btn');
    const existing = block.querySelector('.preview-wrap');
    if (existing) {
      existing.remove();
      btn.textContent = '▶ Запустить';
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = 'preview-wrap';
    const bar = document.createElement('div');
    bar.className = 'preview-bar';
    const openBtn = document.createElement('button');
    openBtn.className = 'cb-btn';
    openBtn.type = 'button';
    openBtn.textContent = 'Открыть в новой вкладке';
    openBtn.addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/html' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
    bar.appendChild(openBtn);
    const frame = document.createElement('iframe');
    // Без allow-same-origin: код из ответа модели не получает доступ к сайту и его данным.
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
    frame.className = 'preview-frame';
    frame.srcdoc = code;
    wrap.appendChild(bar);
    wrap.appendChild(frame);
    block.appendChild(wrap);
    btn.textContent = 'Скрыть';
  }
});

/* ---------- Files ---------- */

function renderFileChips() {
  fileChips.innerHTML = '';
  pendingFiles.forEach((f, i) => {
    const chip = document.createElement('div');
    chip.className = 'file-chip';
    chip.innerHTML = `<span>📄 ${escapeHtml(f.name)} <small>${formatSize(f.size)}</small></span>`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'chip-remove';
    rm.setAttribute('aria-label', 'Убрать файл');
    rm.textContent = '✕';
    rm.addEventListener('click', () => {
      pendingFiles.splice(i, 1);
      renderFileChips();
      updateSendState();
    });
    chip.appendChild(rm);
    fileChips.appendChild(chip);
  });
  updateSendState();
}

function showFileError(msg) {
  fileError.textContent = msg;
  fileError.hidden = !msg;
}

async function handleFiles(list) {
  showFileError('');
  for (const file of Array.from(list)) {
    if (pendingFiles.length >= MAX_FILES) { showFileError(`Можно прикрепить до ${MAX_FILES} файлов.`); break; }
    if (!TEXT_EXT.test(file.name)) {
      showFileError(`«${file.name}» — пока поддерживаются только текстовые файлы (код, txt, md, csv, json, html…). Картинки и PDF не читаются.`);
      continue;
    }
    if (file.size > MAX_FILE_BYTES) {
      showFileError(`«${file.name}» больше ${MAX_FILE_BYTES / 1024} КБ. Разбейте файл или вставьте нужный кусок текстом.`);
      continue;
    }
    try {
      const text = await file.text();
      pendingFiles.push({ name: file.name, size: file.size, text });
    } catch {
      showFileError(`Не удалось прочитать «${file.name}».`);
    }
  }
  renderFileChips();
}

fileInput.addEventListener('change', e => {
  handleFiles(e.target.files);
  e.target.value = '';
});

// Перетаскивание файлов в окно чата
['dragenter', 'dragover'].forEach(ev => chatArea.addEventListener(ev, e => {
  e.preventDefault();
  chatArea.classList.add('drop-active');
}));
['dragleave', 'drop'].forEach(ev => chatArea.addEventListener(ev, e => {
  e.preventDefault();
  if (ev === 'dragleave' && chatArea.contains(e.relatedTarget)) return;
  chatArea.classList.remove('drop-active');
}));
chatArea.addEventListener('drop', e => {
  if (e.dataTransfer && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
});

/* ---------- Chat flow ---------- */

function errorText(err, status) {
  if (status === 401) return 'Сервер не смог авторизоваться в Groq (401). Проверьте секрет GROQ_API_KEY в Cloudflare.';
  if (status === 403) return 'Доступ запрещён (403). Возможно, ключ не имеет доступа к этой модели.';
  if (status === 404) return 'Модель не найдена на Groq (404). Выберите другую модель.';
  if (status === 413 || status === 400) return 'Запрос отклонён сервером: ' + ((err && err.message) || 'слишком большой или некорректный.');
  if (status === 429) return 'Лимит запросов Groq исчерпан (429). Подождите немного или выберите другую модель.';
  if (err && err.name === 'TypeError') return 'Нет связи с сервером. Проверьте интернет.';
  return 'Ошибка: ' + ((err && err.message) || 'неизвестная ошибка');
}

async function streamChat(messages, mode, onDelta, signal) {
  const res = await fetch(CHAT_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, messages }),
    signal,
  });

  if (!res.ok) {
    let msg = '';
    try {
      const j = await res.json();
      msg = (j.error && j.error.message) || j.message || '';
    } catch { /* не JSON */ }
    const err = new Error(msg || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finish = null;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return finish;
      try {
        const json = JSON.parse(data);
        const choice = json.choices && json.choices[0];
        if (choice && choice.delta && choice.delta.content) onDelta(choice.delta.content);
        if (choice && choice.finish_reason) finish = choice.finish_reason;
      } catch { /* битый кусок */ }
    }
  }
  return finish;
}

// Печать по словам: принятый из сети текст показывается порциями, по словам.
function createTypewriter(el) {
  let target = '';
  let shown = 0;
  let timer = null;
  let finished = false;
  let resolveDone = null;
  const done = new Promise(r => { resolveDone = r; });

  const advance = (from, words) => {
    let pos = from;
    for (let w = 0; w < words && pos < target.length; w++) {
      while (pos < target.length && /\s/.test(target[pos])) pos++;
      while (pos < target.length && !/\s/.test(target[pos])) pos++;
    }
    return pos;
  };

  const render = () => {
    const caret = (finished && shown >= target.length) ? '' : '<span class="caret"></span>';
    el.innerHTML = (shown ? renderMarkdown(target.slice(0, shown)) : '') + caret;
    scrollToBottom();
  };

  const tick = () => {
    timer = null;
    const backlog = target.length - shown;
    if (backlog <= 0) {
      render();
      if (finished) resolveDone();
      return;
    }
    const words = finished ? 8 : backlog > 300 ? 5 : backlog > 80 ? 2 : 1;
    shown = advance(shown, words);
    render();
    timer = setTimeout(tick, finished ? 12 : 35);
  };

  const kick = () => { if (!timer) timer = setTimeout(tick, 0); };

  return {
    push(text) { target += text; kick(); },
    finish() { finished = true; kick(); return done; },
    stop() {
      clearTimeout(timer); timer = null;
      el.innerHTML = renderMarkdown(target);
      resolveDone();
    },
  };
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      const e = new Error('aborted'); e.name = 'AbortError';
      reject(e);
    }, { once: true });
  });
}

async function sendMessage() {
  if (busy) return;
  const text = input.value.trim();
  if (!text && pendingFiles.length === 0) return;

  if (!currentChat) {
    currentChat = { id: Date.now().toString(36), title: '', mode: currentMode, messages: [], updatedAt: 0 };
    chats.unshift(currentChat);
  }
  const chat = currentChat;
  chat.mode = currentMode;

  const files = pendingFiles.slice();
  const filesPart = files.map(f =>
    `=== Файл: ${f.name} ===\n${f.text}\n=== Конец файла: ${f.name} ===`);
  const apiContent = [...filesPart, text || 'Проанализируй прикреплённые файлы.'].join('\n\n');

  chat.messages.push({ role: 'user', content: text, apiContent, files: files.map(f => f.name) });
  if (!chat.title) chat.title = (text || files[0].name).slice(0, 60);
  chat.updatedAt = Date.now();
  saveChats();

  stickToBottom = true;
  addMessage('user', text, files.map(f => f.name));
  input.value = '';
  input.style.height = 'auto';
  pendingFiles = [];
  renderFileChips();

  busy = true;
  sendBtn.disabled = true;
  renderSidebar();

  const contentEl = addMessage('assistant', '');
  const messages = chat.messages.slice(-MAX_HISTORY).map(m => ({
    role: m.role,
    content: m.apiContent || m.content,
  }));

  controller = new AbortController();
  const thisController = controller;
  let full = '';
  const tw = createTypewriter(contentEl);

  try {
    // Code: короткая пауза, как будто модель «думает».
    if (chat.mode === 'code') await delay(700, controller.signal);

    const finish = await streamChat(messages, chat.mode, delta => {
      full += delta;
      tw.push(delta);
    }, controller.signal);

    await tw.finish();
    if (!full) full = '_(пустой ответ модели)_';
    else if (finish === 'length') full += '\n\n_⚠ Ответ обрезан по лимиту длины._';
    contentEl.innerHTML = renderMarkdown(full);
    chat.messages.push({ role: 'assistant', content: full });
  } catch (err) {
    tw.stop();
    if (err.name === 'AbortError') {
      if (full) chat.messages.push({ role: 'assistant', content: full });
    } else {
      contentEl.innerHTML = `<p class="error-text">${escapeHtml(errorText(err, err.status))}</p>`;
      chat.messages.pop();
    }
  } finally {
    if (controller === thisController) controller = null;
    busy = false;
    if (chat.messages.length === 0) chats = chats.filter(c => c !== chat);
    saveChats();
    renderSidebar();
    updateSendState();
    scrollToBottom();
  }
}

function ask(text) {
  switchTab('chats');
  input.value = text;
  autoResize(input);
  updateSendState();
  sendMessage();
}

/* ---------- Search & library ---------- */

function openChatFromList(id) {
  openChat(id);
}

let searchTimer = null;

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Подсветка совпадений; текст экранируется, поэтому HTML из чатов не выполнится.
function highlightText(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const re = new RegExp(escapeRegExp(escapeHtml(query)), 'gi');
  return safe.replace(re, m => `<mark>${m}</mark>`);
}

function countMatches(text, query) {
  if (!query) return 0;
  const t = text.toLowerCase();
  let n = 0, i = 0;
  while ((i = t.indexOf(query, i)) !== -1) { n++; i += query.length; }
  return n;
}

function snippetAround(text, query, radius) {
  const i = text.toLowerCase().indexOf(query);
  if (i < 0) return text.slice(0, radius * 2);
  const start = Math.max(0, i - radius);
  const end = Math.min(text.length, i + query.length + radius);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
}

function formatDate(ts) {
  if (!ts) return '';
  try { return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  catch { return ''; }
}

function renderSearch(q) {
  const box = document.getElementById('searchResults');
  box.innerHTML = '';
  const query = (q || '').trim().toLowerCase();

  if (!chats.length) {
    box.innerHTML = '<div class="empty-note">Здесь появятся ваши чаты</div>';
    return;
  }

  const results = [];
  for (const c of chats) {
    const title = c.title || 'Новый чат';
    const msgs = c.messages || [];
    if (!query) {
      results.push({ c, title, count: 0, snippet: (msgs[0] && msgs[0].content) || '' });
      continue;
    }
    let count = countMatches(title, query);
    let snippet = null;
    if (count) snippet = title;
    for (const m of msgs) {
      const text = (m.content || '') + ' ' + ((m.files || []).join(' '));
      const n = countMatches(text, query);
      if (n) {
        count += n;
        if (snippet === null || snippet === title) snippet = snippetAround(text, query, 60);
      }
    }
    if (count) results.push({ c, title, count, snippet: snippet || title });
  }

  if (!results.length) {
    box.innerHTML = '<div class="empty-note">Ничего не найдено</div>';
    return;
  }

  const head = document.createElement('div');
  head.className = 'search-count';
  head.textContent = query
    ? `Найдено чатов: ${results.length}`
    : `Чатов: ${results.length}`;
  box.appendChild(head);

  results.slice(0, 100).forEach(r => {
    const el = document.createElement('div');
    el.className = 'search-item';
    const meta = [formatDate(r.c.updatedAt), query ? `совпадений: ${r.count}` : ''].filter(Boolean).join(' · ');
    el.innerHTML = `
      <strong>${highlightText(r.title, query)}</strong>
      <div class="search-meta">${escapeHtml(meta)}</div>
      <div class="search-snippet">${highlightText(r.snippet, query)}</div>`;
    el.addEventListener('click', () => openChatFromList(r.c.id));
    box.appendChild(el);
  });
}

function onSearchInput(v) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => renderSearch(v), 120);
}

const searchInputEl = document.getElementById('searchInput');
if (searchInputEl) {
  searchInputEl.addEventListener('input', e => onSearchInput(e.target.value));
  searchInputEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const first = document.querySelector('#searchResults .search-item');
      if (first) first.click();
    }
    if (e.key === 'Escape') { searchInputEl.value = ''; renderSearch(''); }
  });
}

function renderLibrary() {
  const grid = document.getElementById('libraryGrid');
  grid.innerHTML = '';
  const seen = [];
  chats.forEach(c => c.messages.forEach(m => (m.files || []).forEach(name => {
    seen.push({ name, chatId: c.id, chat: c.title });
  })));
  if (!seen.length) {
    grid.innerHTML = '<div class="empty-note">Здесь появятся файлы, которые вы прикрепили к чатам</div>';
    return;
  }
  seen.slice(0, 100).forEach(f => {
    const el = document.createElement('div');
    el.className = 'lib-card';
    el.innerHTML = `<div class="lib-icon">📄</div><div class="lib-name">${escapeHtml(f.name)}</div><div class="lib-meta">${escapeHtml(f.chat || 'Новый чат')}</div>`;
    el.addEventListener('click', () => openChatFromList(f.chatId));
    grid.appendChild(el);
  });
}

/* ---------- Init ---------- */

setupModeSwitch();
renderSidebar();
renderFileChips();
renderConversation();
updateSendState();
