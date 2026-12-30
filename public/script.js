/**
 * Brivoson site interactivity:
 *  - Mobile navigation toggle
 *  - Accessible FAQ accordion
 *  - Audit / Contact form handler (POSTs to /api/contact with mailto/clipboard fallback)
 *  - Floating AI Assistant widget (proxied via same-origin POST /api/chat/message)
 */

document.addEventListener('DOMContentLoaded', () => {
  initMobileNav();
  initAuthNav();
  initMobileAccountLinks();
  initMysteryChart();
  initFaqAccordion();
  initAuditForm();
  initChatWidget();
});

async function initAuthNav() {
  const loginLink = document.querySelector('.nav-actions a[href="/login"]');
  if (!loginLink) return;
  try {
    const res = await fetch('/api/auth/session', { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data || !data.authenticated || !data.user) return;

    const portalHref = data.user.role === 'admin' ? '/portal/admin' : '/portal';
    loginLink.href = portalHref;
    loginLink.textContent = 'Portal';

    const signOutBtn = document.createElement('button');
    signOutBtn.type = 'button';
    signOutBtn.className = 'btn btn-secondary btn-sm';
    signOutBtn.textContent = 'Sign Out';
    signOutBtn.addEventListener('click', async () => {
      signOutBtn.disabled = true;
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
      loginLink.href = '/login';
      loginLink.textContent = 'Sign In';
      signOutBtn.remove();
    });
    loginLink.insertAdjacentElement('afterend', signOutBtn);
  } catch {
    /* ignore network errors on public navbar */
  }
}

// On phones the header has no room for the account buttons, so mirror them
// into the menu (CSS decides which copy is visible).
function initMobileAccountLinks() {
  const inner = document.querySelector('.navbar__inner');
  const list = document.querySelector('.nav-links');
  const actions = document.querySelector('.nav-actions');
  if (!inner || !list || !actions) return;

  const render = () => {
    list.querySelectorAll('.nav-account').forEach((item) => item.remove());
    actions.querySelectorAll('.btn').forEach((source) => {
      const item = document.createElement('li');
      item.className = source.classList.contains('btn-primary') ? 'nav-account nav-account--primary' : 'nav-account';
      const link = document.createElement('a');
      link.textContent = source.textContent;
      link.href = source.getAttribute('href') || '#';
      if (source.tagName === 'BUTTON') {
        link.addEventListener('click', (event) => {
          event.preventDefault();
          source.click();
        });
      }
      item.append(link);
      list.append(item);
    });
  };

  render();
  inner.classList.add('has-account-menu');
  // initAuthNav swaps Sign In for Portal / Sign Out after the session check.
  new MutationObserver(render).observe(actions, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['href'],
  });
}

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
    'Hi! I’m the Brivoson AI Assistant. Ask about our limited $100 DFW Launch Promo website (reg. $1,000), custom business sites, photo-quote portals, AI chat, local visibility, or spreadsheet-replacement software.';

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
      <button type="button" class="chat-chip" data-prompt="How does the $100 DFW Launch Promo website work?">$100 Launch Promo</button>
      <button type="button" class="chat-chip" data-prompt="What services and add-ons do you offer?">Services &amp; Pricing</button>
      <button type="button" class="chat-chip" data-prompt="How do you compare to DFW agencies & SaaS?">Compare Pricing</button>
      <button type="button" class="chat-chip" data-prompt="How do I get started or book a call?">Get Started</button>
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

  document.querySelectorAll('[data-open-chat]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      setDrawerOpen(true);
    });
  });

  // Detect whether a native Brivoson front-page chatbot is configured.
  fetch('/api/chat/status')
    .then((r) => (r.ok ? r.json() : null))
    .then((status) => {
      if (status && status.mode === 'native' && status.botName) {
        const titleEl = drawer.querySelector('.chat-drawer__title');
        if (titleEl) titleEl.textContent = status.botName;
      }
    })
    .catch(() => {});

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
  if (q.includes('compare') || q.includes('agency') || q.includes('saas') || q.includes('podium') || q.includes('thryv') || q.includes('birdeye')) {
    return 'Over 2 years, SaaS platforms like Podium/Birdeye cost **$14,376** ($599/mo) and typical DFW agencies cost **$9,800+**—often with 12-month contracts and locked sites. Brivoson saves **40%–50% over 2 years**, charges **$0 per-seat fees**, and gives you **100% of your source code** on every build.';
  }
  if (q.includes('add-on') || q.includes('addon') || q.includes('custom') || q.includes('upgrade') || q.includes('service') || q.includes('menu')) {
    return 'Our full menu includes: **Photo-Upload Quote Intake + Tracking ($2,800–$4,800)**, **Scoped AI Website Assistant ($1,800–$3,500)**, **Bilingual EN/ES Upgrade ($900–$1,500)**, **Ballpark Price Estimator ($1,250–$2,200)**, **Post-Job Google Review Funnel ($1,200–$1,800)**, **DFW City SEO Pack ($750–$1,200)**, **Local Visibility Foundation / GBP ($850–$1,500)**, **Past-Customer Reactivation ($650–$1,200)**, **Google Ads / LSA Management ($600–$850 setup + $450–$600/mo)**, and **Custom Portals & Spreadsheet Replacements (starting at $6,500, optional $1,500 Blueprint credited 100%)**. See /services for details!';
  }
  if (q.includes('100') || q.includes('promo') || q.includes('cost') || q.includes('price') || q.includes('pricing') || q.includes('care') || q.includes('plan')) {
    return 'We reserve **3 DFW Launch Promo spots/month** for a clean 1-page starter website at **$100** (regularly **$1,000**) + **$75/mo Starter Care** (SSL hosting, backups, 1 quick edit/mo, cancel anytime). Full 5–8 page custom business websites are **$2,000–$3,800**, and monthly care tiers are **$75/mo Starter**, **$175/mo Growth**, and **$350+/mo Custom App / AI Support**. Full source code is always included.';
  }
  if (q.includes('receptionist') || q.includes('chat') || q.includes('ai') || q.includes('bot')) {
    return 'Our **Scoped AI Website Assistant ($1,800–$3,500 + $75–$150/mo API & tuning)** is trained strictly on your approved services, hours, and DFW zip codes with hard guardrails so it never invents quotes. It captures after-hours leads in English or Spanish and routes structured details straight to you.';
  }
  if (q.includes('example') || q.includes('salas') || q.includes('mechanic') || q.includes('trade') || q.includes('demo')) {
    return 'Example: For **Salas Mobile Mechanic LLC** (Midlothian, TX), Brivoson built a fast website with structured vehicle intake, instant owner alerts, live customer status-tracking links, and a private admin portal.';
  }
  if (q.includes('start') || q.includes('book') || q.includes('audit') || q.includes('contact') || q.includes('call') || q.includes('schedule')) {
    return 'Head to /contact#book to claim one of our 3 monthly $100 DFW Launch Promo spots or book a free 15-minute call, or email phil@brivoson.com directly.';
  }
  return 'Great question! Brivoson offers a limited **$100 DFW Launch Promo** 1-page website (reg. $1,000 + $75/mo care), full custom business sites (**$2,000–$3,800**), modular intake/AI/local visibility tools, and custom spreadsheet-replacement portals (**starting at $6,500**)—always with **100% source code ownership**. Visit /services to browse the full menu!';
}

// Mockup: give each savings bar a random drop. Illustrative only.
function initMysteryChart() {
  document.querySelectorAll('.mystery__bar').forEach((bar) => {
    bar.style.setProperty('--pay', `${45 + Math.round(Math.random() * 27)}%`);
  });
}
