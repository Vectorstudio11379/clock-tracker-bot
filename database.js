const fs = require('fs');
const path = require('path');

const dbPath = path.join(__dirname, 'clock_tracker.json');

let data = {
  workers: [],
  clock_records: [],
  used_photo_hashes: [],
  admins: [],
  defaults: [],
  report_schedule: {},
};

if (fs.existsSync(dbPath)) {
  try {
    data = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (e) {
    console.warn('Could not load db, starting fresh');
  }
}
data.report_schedule = data.report_schedule || {};

function save() {
  fs.writeFileSync(dbPath, JSON.stringify(data, null, 2));
}

let workerId = 1 + Math.max(0, ...(data.workers.map((w) => w.id || 0) || [0]));
let recordId = 1 + Math.max(0, ...(data.clock_records.map((r) => r.id || 0) || [0]));
let defaultId = 1 + Math.max(0, ...(data.defaults.map((d) => d.id || 0) || [0]));

const db = {
  prepare(sql) {
    return {
      run(...params) {
        const q = parseQuery(sql, params);
        if (q.table === 'workers' && q.type === 'INSERT') {
          data.workers.push({
            id: workerId++,
            telegram_id: params[0],
            username: params[1] || '',
            full_name: params[2] || 'Unknown',
            created_at: new Date().toISOString(),
          });
        } else if (q.table === 'clock_records' && q.type === 'INSERT') {
          data.clock_records.push({
            id: recordId++,
            worker_id: params[0],
            type: params[1],
            photo_hash: params[2],
            photo_file_id: params[3],
            timestamp: params[4] || new Date().toISOString(),
          });
        } else if (q.table === 'used_photo_hashes' && q.type === 'INSERT') {
          const exists = data.used_photo_hashes.some(
            (h) => h.worker_id === params[0] && h.photo_hash === params[1]
          );
          if (!exists) {
            data.used_photo_hashes.push({
              worker_id: params[0],
              photo_hash: params[1],
              used_at: new Date().toISOString(),
            });
          }
        } else if (q.table === 'admins' && q.type === 'INSERT') {
          if (!data.admins.some((a) => a.telegram_id === params[0])) {
            data.admins.push({ telegram_id: params[0], added_at: new Date().toISOString() });
          }
        } else if (q.table === 'defaults' && q.type === 'INSERT') {
          data.defaults.push({
            id: defaultId++,
            worker_id: params[0],
            type: params[1],
            details: params[2],
            timestamp: new Date().toISOString(),
          });
        } else if (q.table === 'report_schedule' && q.type === 'INSERT') {
          data.report_schedule[params[0]] = params[1];
        }
        save();
      },
      get(...params) {
        const q = parseQuery(sql, params);
        if (q.table === 'admins' && q.type === 'SELECT') {
          return data.admins.some((a) => a.telegram_id === params[0]) ? { 1: 1 } : null;
        }
        if (q.table === 'workers' && q.type === 'SELECT') {
          return data.workers.find((w) => w.telegram_id === params[0]) || null;
        }
        if (q.table === 'used_photo_hashes' && q.type === 'SELECT') {
          return data.used_photo_hashes.find(
            (h) => h.worker_id === params[0] && h.photo_hash === params[1]
          )
            ? { 1: 1 }
            : null;
        }
        if (q.table === 'clock_records' && q.type === 'SELECT') {
          if (sql.includes("type = 'clock_in'") && sql.includes('ORDER BY timestamp DESC')) {
            return [...data.clock_records]
              .filter((r) => r.worker_id === params[0] && r.type === 'clock_in')
              .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0] || null;
          }
          if (sql.includes("type = 'clock_out'") && sql.includes('timestamp >')) {
            const lastIn = params[1];
            return [...data.clock_records]
              .filter(
                (r) =>
                  r.worker_id === params[0] &&
                  r.type === 'clock_out' &&
                  new Date(r.timestamp) > new Date(lastIn)
              )
              .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0] || null;
          }
        }
        if (q.table === 'report_schedule' && q.type === 'SELECT') {
          const v = data.report_schedule[params[0]];
          return v ? { value: v } : null;
        }
        return null;
      },
      all(...params) {
        const q = parseQuery(sql, params);
        if (q.table === 'admins') {
          return data.admins;
        }
        if (q.table === 'workers' && q.type === 'SELECT') {
          return data.workers.sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
        }
        if (q.table === 'clock_records' && q.type === 'SELECT') {
          if (sql.includes('date(c.timestamp)')) {
            const d = params[0];
            return data.clock_records
              .filter((r) => r.timestamp.startsWith(d))
              .map((r) => {
                const w = data.workers.find((w2) => w2.id === r.worker_id);
                return {
                  full_name: w?.full_name || '',
                  type: r.type,
                  timestamp: r.timestamp,
                };
              })
              .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
          }
          if (sql.includes('date(c.timestamp) >= ?') && sql.includes('date(c.timestamp) <= ?')) {
            const start = params[0];
            const end = params[1];
            return data.clock_records
              .filter((r) => {
                const d = r.timestamp.split('T')[0];
                return d >= start && d <= end;
              })
              .map((r) => {
                const w = data.workers.find((w2) => w2.id === r.worker_id);
                return {
                  worker_id: w?.id,
                  full_name: w?.full_name || '',
                  type: r.type,
                  timestamp: r.timestamp,
                };
              })
              .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
          }
        }
        if (q.table === 'defaults' && q.type === 'SELECT') {
          if (sql.includes('date(d.timestamp)')) {
            const start = params[0];
            const end = params[1];
            return data.defaults
              .filter((r) => {
                const d = r.timestamp.split('T')[0];
                return d >= start && d <= end;
              })
              .map((r) => {
                const w = data.workers.find((w2) => w2.id === r.worker_id);
                return {
                  full_name: w?.full_name || '',
                  type: r.type,
                  details: r.details,
                  timestamp: r.timestamp,
                };
              })
              .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
          }
        }
        return [];
      },
    };
  },
  exec() {},
};

function parseQuery(sql, params) {
  const u = sql.toUpperCase();
  let type = 'SELECT';
  if (u.includes('INSERT')) type = 'INSERT';
  let table = '';
  const m = sql.match(/FROM\s+(\w+)|INTO\s+(\w+)|UPDATE\s+(\w+)/i);
  if (m) table = (m[1] || m[2] || m[3] || '').replace(/\s/g, '').toLowerCase();
  return { type, table };
}

module.exports = db;
