# Brivoson (`brivoson.com`)

Static website for **Brivoson** — AI Automation & Custom Web Systems for Dallas–Fort Worth (DFW) local businesses, founded by Phil Breedlove in Midlothian, TX.

Configured in `Projects/dashboard/config.js` as a pure static site (`static: true`), served directly by nginx from `/home/apps/brivoson-website` with zero build step or npm dependencies.

## Files

- `index.html` — DFW value proposition, package preview, live production portfolio (`salasmobilemechanic.com`, Multi-Bot AI Hub, `unboundedtales.com`), 3-step process
- `services.html` — Detailed fixed-price packages, optional care plan, target DFW industries, interactive FAQ accordion
- `about.html` — Founder background (15+ years mission-critical engineering + commercial platforms) and engineering principles
- `contact.html` — 15-minute AI Audit intake form, direct contact (`phil@brivoson.com`), evening/weekend DFW consultation details
- `styles.css` — Precision-engineering theme and responsive layout
- `script.js` — Mobile nav toggle, FAQ accordion, audit form validation + `mailto:`/clipboard fallback, and floating AI Assistant preview widget

## Quick Customization Checklist

1. **Booking Calendar Link (`contact.html`):**
   Search for `TODO` in `contact.html` and replace `href="#audit-form"` on the **Schedule 15-Min Consultation** button with your Cal.com or Calendly link (evening/Saturday slots).
2. **Form Backend Endpoint (optional, `contact.html`):**
   The `#audit-form` works immediately on static nginx via `mailto:phil@brivoson.com` + clipboard copy. To submit silently via `fetch()`, add `data-endpoint="https://your-api-or-formspree-url"` to `<form id="audit-form">`.
3. **Live AI Chat Widget (`script.js` + `chat.brivoson.com`):**
   `script.js` is wired to `https://chat.brivoson.com/api/public/brivoson/*` (and `http://127.0.0.1:3013` when previewed locally on `localhost` / `127.0.0.1`), with an automatic fallback to local demo replies if the bot isn't online yet. To activate the live LLM bot in `chat.brivoson.com`:
   - Create a bot named **Brivoson** (slug `brivoson`) and assign a fast text model.
   - In **Memory**, uncheck **Enable Mem0 long-term memory** (keeps public visitor sessions isolated) and keep **Time-aware** unchecked in **Identity**.
   - In **Access → Public website widget**, add allowed origins:
     ```
     https://brivoson.com
     https://www.brivoson.com
     http://127.0.0.1:4173
     ```
   - Optional: enable the **Lead Webhook** skill under **Skills** if you want the bot to submit leads directly to a webhook.

## Deployment

Push changes to the `brivoson-website` repo and trigger a pull from the VPS Dashboard (`Projects/dashboard`), or pull directly into `/home/apps/brivoson-website`.
