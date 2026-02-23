require('dotenv').config();
const { Telegraf } = require('telegraf');
const db = require('./database');
const { getImageHash, downloadImage } = require('./utils');

// Load bot token from environment variable
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_IDS = (process.env.ADMIN_TELEGRAM_IDS || '')
  .split(',')
  .map((id) => parseInt(id.trim(), 10))
  .filter(Boolean);
const WEEKLY_REPORT_DAY = parseInt(process.env.WEEKLY_REPORT_DAY || '1', 10); // 0=Sun, 1=Mon, etc.
const WEEKLY_REPORT_HOUR = parseInt(process.env.WEEKLY_REPORT_HOUR || '9', 10); // Hour (0-23)
const END_OF_DAY_HOUR = parseInt(process.env.END_OF_DAY_HOUR || '18', 10); // Hour to check for missed clock-outs (0-23)

if (!BOT_TOKEN) {
  console.error('Error: TELEGRAM_BOT_TOKEN environment variable is required');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// Pending photo actions: userId -> 'clockin' | 'clockout' (when user sent command without photo)
const pendingPhoto = new Map();

// Helper: Check if user is admin
function isAdmin(telegramId) {
  if (ADMIN_IDS.includes(telegramId)) return true;
  const row = db.prepare('SELECT 1 FROM admins WHERE telegram_id = ?').get(telegramId);
  return !!row;
}

// Helper: Send message to user's DM (private chat) – used when they're in a group so they get a copy
async function sendToUserDM(telegramId, message) {
  try {
    await bot.telegram.sendMessage(telegramId, message);
  } catch (e) {
    console.error('Failed to send DM to user', telegramId, e.message);
  }
}

// Helper: Get all admin Telegram IDs
function getAllAdminIds() {
  const fromTable = db.prepare('SELECT telegram_id FROM admins').all();
  const ids = new Set([...ADMIN_IDS, ...fromTable.map((r) => r.telegram_id)]);
  return Array.from(ids);
}

// Helper: Record default and notify all admins immediately
async function notifyAdminsOfDefault(worker, defaultType, details) {
  db.prepare(
    'INSERT INTO defaults (worker_id, type, details) VALUES (?, ?, ?)'
  ).run(worker.id, defaultType, details);

  const adminIds = getAllAdminIds();
  const msg =
    `🚨 *Default Alert*\n\n` +
    `*Worker:* ${worker.full_name} (@${worker.username || 'n/a'})\n` +
    `*Type:* ${defaultType}\n` +
    `*Details:* ${details}\n` +
    `*Time:* ${new Date().toLocaleString()}`;

  for (const adminId of adminIds) {
    try {
      await bot.telegram.sendMessage(adminId, msg, { parse_mode: 'Markdown' });
    } catch (e) {
      console.error('Failed to notify admin', adminId, e.message);
    }
  }
}

// Helper: Get or create worker
function getWorker(telegramId, username, fullName) {
  let worker = db.prepare('SELECT * FROM workers WHERE telegram_id = ?').get(telegramId);
  if (!worker) {
    db.prepare(
      'INSERT INTO workers (telegram_id, username, full_name) VALUES (?, ?, ?)'
    ).run(telegramId, username || '', fullName || 'Unknown');
    worker = db.prepare('SELECT * FROM workers WHERE telegram_id = ?').get(telegramId);
  }
  return worker;
}

// Helper: Check if photo hash was already used by this worker
function isPhotoReused(workerId, photoHash) {
  const row = db
    .prepare('SELECT 1 FROM used_photo_hashes WHERE worker_id = ? AND photo_hash = ?')
    .get(workerId, photoHash);
  return !!row;
}

// Helper: Get worker's last clock-in record (for current session)
function getLastClockIn(workerId) {
  return db
    .prepare(
      `SELECT * FROM clock_records 
       WHERE worker_id = ? AND type = 'clock_in' 
       ORDER BY timestamp DESC LIMIT 1`
    )
    .get(workerId);
}

// Helper: Check if worker is currently clocked in (has clock_in without matching clock_out)
function isClockedIn(workerId) {
  const lastIn = getLastClockIn(workerId);
  if (!lastIn) return false;
  const lastOut = db
    .prepare(
      `SELECT * FROM clock_records 
       WHERE worker_id = ? AND type = 'clock_out' AND timestamp > ?
       ORDER BY timestamp DESC LIMIT 1`
    )
    .get(workerId, lastIn.timestamp);
  return !lastOut;
}

// Helper: Format date as M/D/YYYY (e.g., 2/20/2026)
function formatDate(date) {
  const d = new Date(date);
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

// Helper: Get user-friendly error message for photo processing
function getPhotoErrorMessage(err) {
  const msg = (err?.message || err?.code || String(err)).toLowerCase();
  if (/econnrefused|etimedout|enotfound|network|timeout|fetch|socket|econnreset/.test(msg)) {
    return '❌ Network error. Please check your connection and try again.';
  }
  if (/invalid|corrupt|format|image|buffer|empty|unsupported/.test(msg)) {
    return '❌ Invalid photo. Please send a valid image (JPG, PNG).';
  }
  return '❌ Failed to process your photo. Please try again.';
}

// Helper: Record used photo hash
function recordUsedPhoto(workerId, photoHash) {
  try {
    db.prepare(
      'INSERT INTO used_photo_hashes (worker_id, photo_hash) VALUES (?, ?)'
    ).run(workerId, photoHash);
  } catch (e) {
    // Ignore duplicate
  }
}

// Start command
bot.start(async (ctx) => {
  const user = ctx.from;
  const worker = getWorker(user.id, user.username, `${user.first_name || ''} ${user.last_name || ''}`.trim());

  await ctx.reply(
    `👋 Welcome, ${worker.full_name}!\n\n` +
      `Each day you send *two photos*:\n` +
      `1. *Clock In* – Send a photo with caption /clockin\n` +
      `2. *Clock Out* – Send a *different* photo with /clockout when you're done (at your own pace)\n\n` +
      `⚠️ *Photo rules:*\n` +
      `• Wear the *same outfit* for both clock-in and clock-out each day\n` +
      `• Take *different* photos – different position, angle, or background for each\n` +
      `• No photo can be reused – each requires a fresh shot`,
    { parse_mode: 'Markdown' }
  );
});

// Clock In
bot.command('clockin', async (ctx) => {
  const user = ctx.from;
  const worker = getWorker(user.id, user.username, `${user.first_name || ''} ${user.last_name || ''}`.trim());

  if (ctx.message.photo) {
    const photo = ctx.message.photo[ctx.message.photo.length - 1];
    const fileId = photo.file_id;

    try {
      const fileLink = await ctx.telegram.getFileLink(fileId);
      const imageBuffer = await downloadImage(fileLink.href);
      const photoHash = getImageHash(imageBuffer);

      // Check if this exact photo was used before (any session)
      if (isPhotoReused(worker.id, photoHash)) {
        await notifyAdminsOfDefault(worker, 'Duplicated photo (clock-in)', 'Attempted to reuse a photo already used for clock-in or clock-out');
        const msg = '❌ Duplicated photo detected. Each clock-in and clock-out requires a different, new photo.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }

      // Check if already clocked in
      if (isClockedIn(worker.id)) {
        await notifyAdminsOfDefault(worker, 'Double clock-in', 'Attempted to clock in while already clocked in');
        const msg = '⚠️ You are already clocked in. Use /clockout first.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO clock_records (worker_id, type, photo_hash, photo_file_id, timestamp) VALUES (?, ?, ?, ?, ?)'
      ).run(worker.id, 'clock_in', photoHash, fileId, now);

      recordUsedPhoto(worker.id, photoHash);

      await ctx.reply(
        `${worker.full_name} has clocked in\n` +
          `${formatDate(now)} • ${new Date(now).toLocaleTimeString()}\n\n` +
          `Remember: Same outfit, but take a different photo for clock-out (different position or background).`,
      );
    } catch (err) {
      console.error('Clock in error:', err);
      await ctx.reply(getPhotoErrorMessage(err));
    }
  } else {
    pendingPhoto.set(user.id, 'clockin');
    await ctx.reply('📸 Please send a photo of yourself now to complete clock-in.');
  }
});

// Clock Out
bot.command('clockout', async (ctx) => {
  const user = ctx.from;
  const worker = getWorker(user.id, user.username, `${user.first_name || ''} ${user.last_name || ''}`.trim());

  if (ctx.message.photo) {
    const photo = ctx.message.photo[ctx.message.photo.length - 1];
    const fileId = photo.file_id;

    try {
      const fileLink = await ctx.telegram.getFileLink(fileId);
      const imageBuffer = await downloadImage(fileLink.href);
      const photoHash = getImageHash(imageBuffer);

      // Check if this exact photo was used before (any session)
      if (isPhotoReused(worker.id, photoHash)) {
        await notifyAdminsOfDefault(worker, 'Duplicated photo (clock-out)', 'Attempted to reuse a photo already used for clock-in or clock-out');
        const msg = '❌ Duplicated photo detected. You must use a different photo for clock-out than you used for clock-in.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }

      // Check if clocked in
      if (!isClockedIn(worker.id)) {
        await notifyAdminsOfDefault(worker, 'Clock-out without clock-in', 'Attempted to clock out without clocking in first');
        const msg = '⚠️ You must clock in first before clocking out.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }

      const lastClockIn = getLastClockIn(worker.id);
      if (lastClockIn && lastClockIn.photo_hash === photoHash) {
        await notifyAdminsOfDefault(worker, 'Duplicated photo (same as clock-in)', 'Attempted to use the same photo for both clock-in and clock-out');
        const msg = '❌ Duplicated photo detected. You must use a different photo for clock-out than you used for clock-in.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }

      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO clock_records (worker_id, type, photo_hash, photo_file_id, timestamp) VALUES (?, ?, ?, ?, ?)'
      ).run(worker.id, 'clock_out', photoHash, fileId, now);

      recordUsedPhoto(worker.id, photoHash);

      const clockInTime = new Date(lastClockIn.timestamp);
      const clockOutTime = new Date(now);
      const durationMs = clockOutTime - clockInTime;
      const hours = Math.floor(durationMs / 3600000);
      const minutes = Math.floor((durationMs % 3600000) / 60000);

      await ctx.reply(
        `${worker.full_name} has clocked out\n` +
          `${formatDate(now)} • ${clockOutTime.toLocaleTimeString()}\n` +
          `Session duration: ${hours}h ${minutes}m`,
      );
    } catch (err) {
      console.error('Clock out error:', err);
      await ctx.reply(getPhotoErrorMessage(err));
    }
  } else {
    pendingPhoto.set(user.id, 'clockout');
    await ctx.reply('📸 Please send a photo of yourself now to complete clock-out (at your own pace – must be different from clock-in).');
  }
});

// Handle photo with "clock in" or "clock out" in caption (e.g. "Clock in 2/20/2026" or "clock in:")
bot.on('photo', async (ctx, next) => {
  const caption = (ctx.message.caption || '').toLowerCase();
  if (/clock\s*in/.test(caption) && !/clock\s*out/.test(caption)) {
    ctx.message.text = '/clockin';
    return bot.handleUpdate({ ...ctx.update, message: { ...ctx.message, text: '/clockin', entities: [{ type: 'bot_command', offset: 0, length: 8 }] } });
  }
  if (/clock\s*out/.test(caption)) {
    ctx.message.text = '/clockout';
    return bot.handleUpdate({ ...ctx.update, message: { ...ctx.message, text: '/clockout', entities: [{ type: 'bot_command', offset: 0, length: 9 }] } });
  }

  const action = pendingPhoto.get(ctx.from.id);
  if (!action) return next();

  pendingPhoto.delete(ctx.from.id);
  // Process as clock in or clock out - create synthetic message with command
  const user = ctx.from;
  const worker = getWorker(user.id, user.username, `${user.first_name || ''} ${user.last_name || ''}`.trim());
  const photo = ctx.message.photo[ctx.message.photo.length - 1];
  const fileId = photo.file_id;

  try {
    const fileLink = await ctx.telegram.getFileLink(fileId);
    const imageBuffer = await downloadImage(fileLink.href);
    const photoHash = getImageHash(imageBuffer);

    if (isPhotoReused(worker.id, photoHash)) {
      await notifyAdminsOfDefault(worker, 'Duplicated photo', `Attempted to reuse a photo already used for clock-in or clock-out`);
      const msg = '❌ Duplicated photo detected. Each clock-in and clock-out requires a different, new photo.';
      await ctx.reply(msg);
      if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
      return;
    }

    if (action === 'clockin') {
      if (isClockedIn(worker.id)) {
        await notifyAdminsOfDefault(worker, 'Double clock-in', 'Attempted to clock in while already clocked in');
        const msg = '⚠️ You are already clocked in. Use /clockout first.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO clock_records (worker_id, type, photo_hash, photo_file_id, timestamp) VALUES (?, ?, ?, ?, ?)'
      ).run(worker.id, 'clock_in', photoHash, fileId, now);
      recordUsedPhoto(worker.id, photoHash);
      await ctx.reply(
        `${worker.full_name} has clocked in\n${formatDate(now)} • ${new Date(now).toLocaleTimeString()}\n\nRemember: Same outfit, but take a different photo for clock-out (different position or background).`,
      );
    } else {
      if (!isClockedIn(worker.id)) {
        await notifyAdminsOfDefault(worker, 'Clock-out without clock-in', 'Attempted to clock out without clocking in first');
        const msg = '⚠️ You must clock in first before clocking out.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }
      const lastClockIn = getLastClockIn(worker.id);
      if (lastClockIn && lastClockIn.photo_hash === photoHash) {
        await notifyAdminsOfDefault(worker, 'Duplicated photo (same as clock-in)', 'Attempted to use the same photo for both clock-in and clock-out');
        const msg = '❌ Duplicated photo detected. You must use a different photo for clock-out than you used for clock-in.';
        await ctx.reply(msg);
        if (ctx.chat.type !== 'private') await sendToUserDM(user.id, msg);
        return;
      }
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO clock_records (worker_id, type, photo_hash, photo_file_id, timestamp) VALUES (?, ?, ?, ?, ?)'
      ).run(worker.id, 'clock_out', photoHash, fileId, now);
      recordUsedPhoto(worker.id, photoHash);
      const durationMs = new Date(now) - new Date(lastClockIn.timestamp);
      const hours = Math.floor(durationMs / 3600000);
      const minutes = Math.floor((durationMs % 3600000) / 60000);
      await ctx.reply(
        `${worker.full_name} has clocked out\n${formatDate(now)} • ${new Date(now).toLocaleTimeString()}\nSession duration: ${hours}h ${minutes}m`,
      );
    }
  } catch (err) {
    console.error('Clock error:', err);
    await ctx.reply(getPhotoErrorMessage(err));
  }
});

// Admin: Add admin
bot.command('addadmin', async (ctx) => {
  if (ctx.chat.type !== 'private') return; // Admin commands only in private chat
  if (!isAdmin(ctx.from.id)) {
    await ctx.reply('❌ You do not have permission to use this command.');
    return;
  }

  const reply = ctx.message.reply_to_message;
  if (!reply || !reply.from) {
    await ctx.reply('Reply to a user\'s message with /addadmin to make them an admin.');
    return;
  }

  const targetId = reply.from.id;
  try {
    db.prepare('INSERT OR IGNORE INTO admins (telegram_id) VALUES (?)').run(targetId);
    await ctx.reply(`✅ ${reply.from.first_name || 'User'} is now an admin.`);
  } catch (e) {
    await ctx.reply('Failed to add admin.');
  }
});

// Admin: Add worker (register worker)
bot.command('addworker', async (ctx) => {
  if (ctx.chat.type !== 'private') return; // Admin commands only in private chat
  if (!isAdmin(ctx.from.id)) {
    await ctx.reply('❌ You do not have permission to use this command.');
    return;
  }

  const reply = ctx.message.reply_to_message;
  if (!reply || !reply.from) {
    await ctx.reply('Reply to a user\'s message with /addworker to register them as a worker.');
    return;
  }

  const user = reply.from;
  getWorker(user.id, user.username, `${user.first_name || ''} ${user.last_name || ''}`.trim());
  await ctx.reply(`✅ ${user.first_name || 'User'} has been registered as a worker.`);
});

// Admin: View today's records
bot.command('records', async (ctx) => {
  if (ctx.chat.type !== 'private') return; // Admin commands only in private chat
  if (!isAdmin(ctx.from.id)) {
    await ctx.reply('❌ You do not have permission to use this command.');
    return;
  }

  const today = new Date().toISOString().split('T')[0];
  const rows = db
    .prepare(
      `SELECT w.full_name, c.type, c.timestamp 
       FROM clock_records c 
       JOIN workers w ON c.worker_id = w.id 
       WHERE date(c.timestamp) = ?
       ORDER BY c.timestamp ASC`
    )
    .all(today);

  if (rows.length === 0) {
    await ctx.reply(`No clock records for today (${formatDate(today)}).`);
    return;
  }

  let text = `📋 *Clock Records - ${formatDate(today)}*\n\n`;
  for (const r of rows) {
    const emoji = r.type === 'clock_in' ? '🟢' : '🔴';
    text += `${emoji} ${r.full_name}: ${r.type.replace('_', ' ')} at ${new Date(r.timestamp).toLocaleTimeString()}\n`;
  }
  await ctx.reply(text, { parse_mode: 'Markdown' });
});

// Admin: Trigger weekly report manually
bot.command('weeklyreport', async (ctx) => {
  if (ctx.chat.type !== 'private') return; // Admin commands only in private chat
  if (!isAdmin(ctx.from.id)) {
    await ctx.reply('❌ You do not have permission to use this command.');
    return;
  }
  try {
    await sendWeeklyReport();
    await ctx.reply('✅ Weekly report sent to all admins.');
  } catch (e) {
    await ctx.reply('❌ Failed to send weekly report.');
  }
});

// Admin: List workers
bot.command('workers', async (ctx) => {
  if (ctx.chat.type !== 'private') return; // Admin commands only in private chat
  if (!isAdmin(ctx.from.id)) {
    await ctx.reply('❌ You do not have permission to use this command.');
    return;
  }

  const rows = db.prepare('SELECT telegram_id, full_name, username FROM workers ORDER BY full_name').all();
  if (rows.length === 0) {
    await ctx.reply('No workers registered.');
    return;
  }

  let text = '👥 *Registered Workers*\n\n';
  for (const r of rows) {
    text += `• ${r.full_name} (@${r.username || 'no_username'})\n`;
  }
  await ctx.reply(text, { parse_mode: 'Markdown' });
});

// Error handling
bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx.reply('An error occurred. Please try again later.').catch(() => {});
});

// Weekly report: send to all admins
async function sendWeeklyReport() {
  const adminIds = getAllAdminIds();
  if (adminIds.length === 0) return;

  const now = new Date();
  const weekAgo = new Date(now);
  weekAgo.setDate(weekAgo.getDate() - 7);
  const startDate = weekAgo.toISOString().split('T')[0];
  const endDate = now.toISOString().split('T')[0];

  // Clock records for the week
  const records = db
    .prepare(
      `SELECT w.id as worker_id, w.full_name, c.type, c.timestamp 
       FROM clock_records c 
       JOIN workers w ON c.worker_id = w.id 
       WHERE date(c.timestamp) >= ? AND date(c.timestamp) <= ?
       ORDER BY c.timestamp ASC`
    )
    .all(startDate, endDate);

  // Hours per worker (sum of clock_in to clock_out durations)
  const workerHours = {};
  const byWorker = {};
  for (const r of records) {
    const key = r.worker_id;
    if (!byWorker[key]) byWorker[key] = { name: r.full_name, evts: [] };
    byWorker[key].evts.push({ type: r.type, timestamp: new Date(r.timestamp) });
  }
  for (const { name, evts } of Object.values(byWorker)) {
    evts.sort((a, b) => a.timestamp - b.timestamp);
    let totalMs = 0;
    for (let i = 0; i < evts.length - 1; i++) {
      if (evts[i].type === 'clock_in' && evts[i + 1].type === 'clock_out') {
        totalMs += evts[i + 1].timestamp - evts[i].timestamp;
      }
    }
    if (totalMs > 0) {
      workerHours[name] = totalMs / 3600000;
    }
  }

  // Defaults for the week
  const defaults = db
    .prepare(
      `SELECT w.full_name, d.type, d.details, d.timestamp 
       FROM defaults d 
       JOIN workers w ON d.worker_id = w.id 
       WHERE date(d.timestamp) >= ? AND date(d.timestamp) <= ?
       ORDER BY d.timestamp DESC`
    )
    .all(startDate, endDate);

  let report =
    `📊 *Weekly Report*\n` +
    `*Period:* ${startDate} to ${endDate}\n\n` +
    `*Summary*\n` +
    `• Total clock-ins: ${clockIns.length}\n` +
    `• Total clock-outs: ${clockOuts.length}\n` +
    `• Defaults/violations: ${defaults.length}\n\n`;

  if (Object.keys(workerHours).length > 0) {
    report += `*Hours by Worker*\n`;
    for (const [name, hours] of Object.entries(workerHours).sort((a, b) => b[1] - a[1])) {
      const h = Math.floor(hours);
      const m = Math.round((hours % 1) * 60);
      report += `• ${name}: ${h}h ${m}m\n`;
    }
    report += '\n';
  }

  if (defaults.length > 0) {
    report += `*Defaults This Week*\n`;
    for (const d of defaults.slice(0, 10)) {
      report += `• ${d.full_name}: ${d.type} (${new Date(d.timestamp).toLocaleString()})\n`;
    }
    if (defaults.length > 10) report += `... and ${defaults.length - 10} more\n`;
  }

  for (const adminId of adminIds) {
    try {
      await bot.telegram.sendMessage(adminId, report, { parse_mode: 'Markdown' });
    } catch (e) {
      console.error('Failed to send weekly report to admin', adminId, e.message);
    }
  }
}

// End of day: alert admins if workers are still clocked in. Returns count of workers alerted.
async function sendEndOfDayAlert() {
  const adminIds = getAllAdminIds();
  if (adminIds.length === 0) return 0;

  const workers = db.prepare('SELECT id, full_name, username FROM workers ORDER BY full_name').all();
  const stillClockedIn = workers.filter((w) => isClockedIn(w.id));

  if (stillClockedIn.length === 0) return 0;

  const lastInMap = {};
  for (const w of stillClockedIn) {
    const last = getLastClockIn(w.id);
    if (last) lastInMap[w.full_name] = new Date(last.timestamp).toLocaleString();
  }

  let msg =
    `⚠️ *End of Day Alert – Missed Clock-Out*\n\n` +
    `The following workers are still clocked in:\n\n`;

  for (const w of stillClockedIn) {
    msg += `• *${w.full_name}* (@${w.username || 'n/a'})\n`;
    msg += `  Clocked in: ${lastInMap[w.full_name] || 'Unknown'}\n\n`;
  }

  msg += `Please remind them to clock out.`;

  for (const adminId of adminIds) {
    try {
      await bot.telegram.sendMessage(adminId, msg, { parse_mode: 'Markdown' });
    } catch (e) {
      console.error('Failed to send end-of-day alert to admin', adminId, e.message);
    }
  }
  return stillClockedIn.length;
}

// Schedule weekly report and end-of-day check (run every hour)
function scheduleTasks() {
  const checkInterval = 60 * 60 * 1000; // 1 hour

  setInterval(async () => {
    const now = new Date();

    // Weekly report
    if (now.getDay() === WEEKLY_REPORT_DAY && now.getHours() === WEEKLY_REPORT_HOUR) {
      const lastSent = db.prepare('SELECT value FROM report_schedule WHERE key = ?').get('last_weekly');
      const thisWeek = now.toISOString().split('T')[0].slice(0, 10);
      if (!lastSent || lastSent.value !== thisWeek) {
        try {
          await sendWeeklyReport();
          db.prepare('INSERT OR REPLACE INTO report_schedule (key, value) VALUES (?, ?)').run('last_weekly', thisWeek);
        } catch (e) {
          console.error('Weekly report error:', e);
        }
      }
    }

    // End of day – workers still clocked in
    if (now.getHours() === END_OF_DAY_HOUR) {
      const today = now.toISOString().split('T')[0];
      const lastSent = db.prepare('SELECT value FROM report_schedule WHERE key = ?').get('last_eod_alert');
      if (!lastSent || lastSent.value !== today) {
        try {
          const alerted = await sendEndOfDayAlert();
          if (alerted > 0) {
            db.prepare('INSERT OR REPLACE INTO report_schedule (key, value) VALUES (?, ?)').run('last_eod_alert', today);
          }
        } catch (e) {
          console.error('End of day alert error:', e);
        }
      }
    }
  }, checkInterval);
}

// Keep-alive HTTP server (for Replit – prevents sleep, responds to health checks)
const http = require('http');
const PORT = process.env.PORT || 3000;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Clock Tracker Bot is running');
});
server.listen(PORT, () => {
  if (process.env.REPL_SLUG) console.log(`Replit: Server listening on port ${PORT}`);
});

// Launch
bot.launch().then(() => {
  console.log('Clock Tracker Bot is running...');
  scheduleTasks();
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
