/**
 * Brivoson site interactivity:
 *  - Mobile navigation toggle
 *  - Accessible FAQ accordion
 *  - Audit / Contact form handler (POSTs to /api/contact with mailto/clipboard fallback)
 *  - Floating AI Assistant widget (proxied via same-origin POST /api/chat/message)
 */

document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  initFaqAccordion();
  initAuditForm();
  initChatWidget();
});

function initMobileNav() {
  const toggle = document.querySelector('.nav-toggle');
  const navLinks = document.querySelector('.nav-links');
  if (!toggle || !navLinks) return;

  toggle.addEventListener('click', () => {
    const isOpen = navLinks.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(isOpen));
  });

  navLinks.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      navLinks.classList.remove('is-open');
      toggle.setAttribute('aria-expanded', 'false');
    });
  });
}

function initFaqAccordion() {
  const triggers = document.querySelectorAll('.faq-trigger');
  triggers.forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const item = trigger.closest('.faq-item');
      if (!item) return;
      const isOpen = item.classList.toggle('is-open');
      trigger.setAttribute('aria-expanded', String(isOpen));
    });
  });
}

function initAuditForm() {
  const form = document.getElementById('audit-form');
  const statusEl = document.getElementById('form-status');
  if (!form || !statusEl) return;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

    const name = (form.querySelector('#name')?.value || '').trim();
    const business = (form.querySelector('#business')?.value || '').trim();
    const email = (form.querySelector('#email')?.value || '').trim();
    const phone = (form.querySelector('#phone')?.value || '').trim();
    const industry = (form.querySelector('#industry')?.value || '').trim();
    const interest = (form.querySelector('#interest')?.value || '').trim();
    const message = (form.querySelector('#message')?.value || '').trim();
    const website = (form.querySelector('input[name="website"]')?.value || '').trim();

    if (!name || !email || !message) {
      renderStatus(statusEl, 'error', 'Please fill in your name, email address, and what you would like to automate.');
      return;
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      renderStatus(statusEl, 'error', 'Please enter a valid email address.');
      return;
    }

    const payload = { name, business, email, phone, industry, interest, message, website };
    const endpoint = (form.getAttribute('data-endpoint') || '/api/contact').trim();

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500) {
          renderStatus(statusEl, 'error', data.error || 'Please check your form details and try again.');
          return;
        }
        throw new Error(data.error || 'Request failed');
      }
      renderStatus(
        statusEl,
        'success',
        `Thanks${data.id ? ` (Ref: ${data.id})` : ''}! Your audit request has been received. Phil will follow up from phil@brivoson.com within one business day.`
      );
      form.reset();
      return;
    } catch (_err) {
      // Fall through to mailto + clipboard confirmation if backend is unreachable.
    }

    const summaryLines = [
      `Name: ${name}`,
      business ? `Business: ${business}` : null,
      `Email: ${email}`,
      phone ? `Phone: ${phone}` : null,
      industry ? `Industry: ${industry}` : null,
      interest ? `Package Interest: ${interest}` : null,
      '',
      'What I want to improve:',
      message,
    ].filter((line) => line !== null);

    const summaryText = summaryLines.join('\n');
    const subject = `DFW AI Audit Request — ${business || name}`;
    const mailtoHref = `mailto:phil@brivoson.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(summaryText)}`;

    window.location.href = mailtoHref;

    renderStatus(
      statusEl,
      'success',
      'Your email draft to phil@brivoson.com is ready. If your email app did not open automatically, copy your details below or click Open Email App.',
      { summaryText, mailtoHref }
    );
  });
}

function renderStatus(container, kind, text, options = {}) {
  container.className = `form-status is-visible form-status--${kind}`;
  container.innerHTML = '';

  const msg = document.createElement('p');
  msg.textContent = text;
  container.appendChild(msg);

  if (options.summaryText && options.mailtoHref) {
    const actions = document.createElement('div');
    actions.className = 'form-status__actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-sm';
    copyBtn.textContent = 'Copy Request Details';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(options.summaryText);
        copyBtn.textContent = 'Copied!';
      } catch (_err) {
        copyBtn.textContent = 'Copy Failed — Use Email Link';
      }
    });

    const mailLink = document.createElement('a');
    mailLink.className = 'btn btn-primary btn-sm';
    mailLink.href = options.mailtoHref;
    mailLink.textContent = 'Open Email App';

    actions.appendChild(copyBtn);
    actions.appendChild(mailLink);
    container.appendChild(actions);
  }
}

function initChatWidget() {
  const DEFAULT_GREETING =
    'Hi! I’m the Brivoson AI Assistant. Ask about our $100 starter websites, $30/mo hosting plan (with 2 free edits), or add-ons like inquiry forms, customer tracking, and AI chat.';

  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'chat-fab';
  fab.setAttribute('aria-expanded', 'false');
  fab.setAttribute('aria-controls', 'brivoson-chat-drawer');
  fab.innerHTML = '<span class="chat-fab__dot" aria-hidden="true"></span><span>Ask Brivoson AI</span>';

  const drawer = document.createElement('aside');
  drawer.id = 'brivoson-chat-drawer';
  drawer.className = 'chat-drawer';
  drawer.setAttribute('aria-label', 'Brivoson AI Assistant');
  drawer.innerHTML = `
    <div class="chat-drawer__header">
      <div>
        <div class="chat-drawer__title">Brivoson AI Assistant</div>
        <div class="chat-drawer__sub">Powered by Brivoson Chat · DFW AI &amp; Web</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        <button type="button" class="chat-drawer__close" id="chat-reset-btn" title="Start a new chat" style="width:auto;padding:0 8px;font-size:0.75rem;">New</button>
        <button type="button" class="chat-drawer__close" aria-label="Close assistant">×</button>
      </div>
    </div>
    <div class="chat-drawer__messages" id="chat-messages">
      <div class="chat-msg chat-msg--bot">${DEFAULT_GREETING}</div>
    </div>
    <div class="chat-quick">
      <button type="button" class="chat-chip" data-prompt="How does the $100 website + $30/mo plan work?">$100 Website</button>
      <button type="button" class="chat-chip" data-prompt="What custom add-ons do you offer?">Custom Add-Ons</button>
      <button type="button" class="chat-chip" data-prompt="How do you compare to DFW agencies & SaaS?">Compare Pricing</button>
      <button type="button" class="chat-chip" data-prompt="How do I get started?">Get Started</button>
    </div>
    <form class="chat-drawer__form" id="chat-widget-form">
      <input type="text" id="chat-widget-input" placeholder="Ask a question..." maxlength="1500" autocomplete="off" />
      <button type="submit" class="btn btn-primary btn-sm">Send</button>
    </form>
  `;

  document.body.appendChild(fab);
  document.body.appendChild(drawer);

  const closeBtn = drawer.querySelector('.chat-drawer__close[aria-label="Close assistant"]');
  const resetBtn = drawer.querySelector('#chat-reset-btn');
  const messagesEl = drawer.querySelector('#chat-messages');
  const form = drawer.querySelector('#chat-widget-form');
  const input = drawer.querySelector('#chat-widget-input');

  function setDrawerOpen(open) {
    drawer.classList.toggle('is-open', open);
    fab.setAttribute('aria-expanded', String(open));
    if (open) input?.focus();
  }

  fab.addEventListener('click', () => {
    setDrawerOpen(!drawer.classList.contains('is-open'));
  });

  closeBtn?.addEventListener('click', () => setDrawerOpen(false));

  resetBtn?.addEventListener('click', async () => {
    await fetch('/api/chat/reset', { method: 'POST' }).catch(() => {});
    if (messagesEl) {
      messagesEl.innerHTML = `<div class="chat-msg chat-msg--bot">${DEFAULT_GREETING}</div>`;
    }
  });

  drawer.querySelectorAll('.chat-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt') || '';
      if (prompt) handleUserMessage(prompt);
    });
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = (input?.value || '').trim();
    if (!text) return;
    input.value = '';
    handleUserMessage(text);
  });

  let sending = false;

  async function handleUserMessage(text) {
    if (sending) return;
    sending = true;
    appendMessage('user', text);
    const pendingBubble = appendMessage('bot', 'Thinking...');

    try {
      const res = await fetch('/api/chat/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setMessageContent(pendingBubble, 'bot', data.error || 'Please wait a moment before sending another message.');
        return;
      }
      if (res.status === 503 && data.error === 'chat_unconfigured') {
        setMessageContent(pendingBubble, 'bot', getDemoReply(text));
        return;
      }
      if (!res.ok || !data.reply) {
        setMessageContent(
          pendingBubble,
          'bot',
          data.error || 'Sorry, I ran into an issue replying right now. Please try again or email phil@brivoson.com.'
        );
        return;
      }
      setMessageContent(pendingBubble, 'bot', data.reply);
    } catch (_err) {
      setMessageContent(pendingBubble, 'bot', getDemoReply(text));
    } finally {
      sending = false;
      if (messagesEl) messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  function appendMessage(role, text) {
    if (!messagesEl) return null;
    const bubble = document.createElement('div');
    bubble.className = `chat-msg chat-msg--${role}`;
    setMessageContent(bubble, role, text);
    messagesEl.appendChild(bubble);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return bubble;
  }
}

function setMessageContent(el, role, text) {
  if (!el) return;
  if (role === 'bot') {
    el.innerHTML = renderChatMarkdown(text);
  } else {
    el.textContent = text;
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeUrl(url) {
  return /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(url);
}

function renderInlineMarkdown(escapedText) {
  const placeholders = [];
  const stash = (html) => {
    const token = `\x00MD${placeholders.length}\x00`;
    placeholders.push(html);
    return token;
  };

  let out = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => stash(`<code>${code}</code>`));

  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (match, label, rawUrl) => {
    const url = rawUrl.replace(/&amp;/g, '&');
    if (!isSafeUrl(url)) return match;
    const isExternal = /^https?:\/\//i.test(url);
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
    return stash(`<a href="${escapeHtml(url)}"${attrs}>${formatEmphasis(label)}</a>`);
  });

  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^<.,:;"')\]\s])/g, (_m, lead, rawUrl) => {
    const url = rawUrl.replace(/&amp;/g, '&');
    return `${lead}${stash(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${rawUrl}</a>`)}`;
  });

  out = out.replace(/(^|[\s(])([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})(?=[\s).,!?:;]|$)/g, (_m, lead, email) => {
    return `${lead}${stash(`<a href="mailto:${email}">${email}</a>`)}`;
  });

  out = out.replace(/(^|[\s(])(\/(?:services|about|contact)(?:#[a-zA-Z0-9_-]+)?)(?=[\s).,!?:;]|$)/g, (_m, lead, route) => {
    return `${lead}${stash(`<a href="${route}">${route}</a>`)}`;
  });

  out = formatEmphasis(out);

  return out.replace(/\x00MD(\d+)\x00/g, (_m, idx) => placeholders[Number(idx)] || '');
}

function formatEmphasis(text) {
  return text
    .replace(/\*\*(\S(?:[^*\n]*?\S)?)\*\*/g, '<strong>$1</strong>')
    .replace(/__(\S(?:[^_\n]*?\S)?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(\S(?:[^*\n]*?\S)?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/(^|[\s(])_(\S(?:[^_\n]*?\S)?)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
}

function renderChatMarkdown(raw) {
  const normalized = String(raw ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';

  const codeBlocks = [];
  const withCodePlaceholders = normalized.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code) => {
    const token = `\x00CB${codeBlocks.length}\x00`;
    codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\n${token}\n`;
  });

  const lines = withCodePlaceholders.split('\n');
  const blocks = [];
  let paragraphLines = [];
  let listType = null;
  let listItems = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    blocks.push(`<p>${paragraphLines.map((line) => renderInlineMarkdown(escapeHtml(line))).join('<br>')}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    blocks.push(`<${listType}>${listItems.map((item) => `<li>${renderInlineMarkdown(escapeHtml(item))}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }

    const cbMatch = trimmed.match(/^\x00CB(\d+)\x00$/);
    if (cbMatch) {
      flushParagraph();
      flushList();
      blocks.push(codeBlocks[Number(cbMatch[1])] || '');
      continue;
    }

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      flushList();
      blocks.push(`<p class="chat-md-heading"><strong>${renderInlineMarkdown(escapeHtml(headingMatch[1]))}</strong></p>`);
      continue;
    }

    const ulMatch = line.match(/^\s*[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(ulMatch[1]);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(olMatch[1]);
      continue;
    }

    flushList();
    paragraphLines.push(trimmed);
  }

  flushParagraph();
  flushList();

  return blocks.join('');
}

function getDemoReply(input) {
  const q = input.toLowerCase();
  if (q.includes('compare') || q.includes('agency') || q.includes('saas') || q.includes('podium') || q.includes('thryv')) {
    return 'Unlike DFW agencies charging **$2,500–$10,000+** or SaaS platforms charging **$150–$599/mo** with per-seat fees and leased sites, Brivoson starts at **$100** (+ **$30/mo** w/ 2 free alterations), prices custom upgrades transparently (**$150–$4,000**), and gives you **100% of your source code** on every build.';
  }
  if (q.includes('add-on') || q.includes('addon') || q.includes('custom') || q.includes('upgrade') || q.includes('feature')) {
    return 'Popular modular add-ons include **Photo Quote Intake + Customer Tracking ($495–$750)**, **Bilingual EN/ES Pages & Scoped AI Chat ($295–$495)**, **Ballpark Price Estimators ($350–$600)**, **Post-Job Review Funnels ($395–$595)**, **DFW City Page Packs ($150–$250)**, and **Spreadsheet-Replacement Portals ($1,500–$4,000)**—all with full source code.';
  }
  if (q.includes('100') || q.includes('cost') || q.includes('price') || q.includes('pricing') || q.includes('much') || q.includes('plan')) {
    return 'A **Starter Static Website** is **$100 one-time** (+ **$30/mo** hosting & upkeep, which includes **2 free alterations per month** for text, photos, hours, or promos). You own your domain and receive **full source code** on every service, with month-to-month hosting you can cancel anytime.';
  }
  if (q.includes('receptionist') || q.includes('chat') || q.includes('ai') || q.includes('bot')) {
    return 'Our optional AI website chat widget (**$295–$495**) supports English & Spanish and is scoped strictly to your approved services, DFW service area, and policies—it answers visitor FAQs after hours, collects structured job details, and hands pricing quotes directly to you.';
  }
  if (q.includes('example') || q.includes('salas') || q.includes('mechanic') || q.includes('trade') || q.includes('demo')) {
    return 'Example: For Salas Mobile Mechanic LLC (Midlothian, TX), Brivoson built a fast website with structured service-request intake, instant owner alerts, live customer status-tracking links, and a private admin portal.';
  }
  if (q.includes('start') || q.includes('book') || q.includes('audit') || q.includes('contact') || q.includes('call') || q.includes('schedule')) {
    return 'Head to /contact#book to start your $100 website or book a free 15-minute call, or email phil@brivoson.com directly. Consultations and best-effort support are handled on weekday evenings and weekends across DFW.';
  }
  return 'Great question! Brivoson builds **$100 custom-URL static websites** (+ $30/mo hosting with 2 free monthly alterations) plus modular DFW custom tools—photo quote intake, customer tracking, bilingual AI chat, price estimators, and spreadsheet-replacement portals—always with **full source code** included. Visit /services#addons to browse the menu!';
}
