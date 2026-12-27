const crypto = require('crypto');

module.exports = {
  port: Number(process.env.PORT) || 3014,
  host: process.env.HOST || '127.0.0.1',
  chatBaseUrl: (process.env.CHAT_BASE_URL || 'http://127.0.0.1:3013').replace(/\/+$/, ''),
  chatBotToken: (process.env.CHAT_BOT_TOKEN || '').trim(),
  dashboardBaseUrl: (process.env.DASHBOARD_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, ''),
  dashboardDeployApiKey: (process.env.DASHBOARD_DEPLOY_API_KEY || '').trim(),
  cookieSecret: process.env.COOKIE_SECRET || crypto.randomBytes(32).toString('hex'),
  ownerEmail: process.env.OWNER_EMAIL || 'phil@brivoson.com',
  discord: {
    botToken: (process.env.DISCORD_BOT_TOKEN || '').trim(),
    channelId: (process.env.DISCORD_CHANNEL_ID || '').trim(),
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || 'phil@brivoson.com',
  },
};
