// Turns a Discord data package into per-year statistics.
// Port of ExtractData_v4.py, minus SQLite: one pass over every channel,
// counters bucketed by year so switching years later costs nothing.

const RE_MESSAGES = /(?:^|\/)messages\/([^/]+)\/messages\.(json|csv)$/i;
const RE_CHANNEL = /(?:^|\/)messages\/([^/]+)\/channel\.json$/i;
const RE_INDEX = /(?:^|\/)messages\/index\.json$/i;
const RE_USER = /(?:^|\/)account\/user\.json$/i;
const RE_EMOJI = /(?:^|\/)servers\/.*\/emoji\/(\d+)\.(png|gif|webp|jpe?g)$/i;

const RE_EMOTE = /<a?:([^:<>\s]+):(\d+)>/g;
const RE_EXT = /\.([a-z0-9]{1,10})$/i;

// Older packages used numeric channel types.
const NUMERIC_TYPES = { 0: 'GUILD_TEXT', 1: 'DM', 2: 'GUILD_VOICE', 3: 'GROUP_DM', 5: 'GUILD_ANNOUNCEMENT', 10: 'ANNOUNCEMENT_THREAD', 11: 'PUBLIC_THREAD', 12: 'PRIVATE_THREAD', 15: 'GUILD_FORUM' };

export const isPrivate = (type) => type === 'DM' || type === 'GROUP_DM';

function newYear() {
  return {
    messages: 0,
    withAttachments: 0,
    months: new Array(12).fill(0),
    hours: new Array(24).fill(0),
    weekdays: new Array(7).fill(0),
    days: new Map(), // 'MM-DD' -> count
    channels: new Map(), // channel key -> { count, attachments }
    emotes: new Map(), // emote id -> { name, count, animated }
    fileTypes: new Map(), // extension -> count
  };
}

// Discord writes "2025-03-04 12:34:56" in UTC. Some older packages use ISO strings.
function parseTimestamp(ts) {
  if (typeof ts !== 'string' || ts.length < 19) return null;
  const d = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?$/.test(ts)
    ? new Date(Date.UTC(+ts.slice(0, 4), +ts.slice(5, 7) - 1, +ts.slice(8, 10), +ts.slice(11, 13), +ts.slice(14, 16), +ts.slice(17, 19)))
    : new Date(ts);
  return isNaN(d) ? null : d;
}

function fileExtensions(attachments) {
  if (!attachments) return [];
  const list = Array.isArray(attachments) ? attachments : String(attachments).split(/[\s,]+/);
  const out = [];
  for (const raw of list) {
    const url = typeof raw === 'string' ? raw : raw?.url || raw?.filename || '';
    if (!url) continue;
    const m = url.split(/[?#]/)[0].match(RE_EXT);
    if (m) out.push(m[1].toLowerCase());
  }
  return out;
}

// Small CSV reader for pre-2023 packages (messages.csv with ID,Timestamp,Contents,Attachments).
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function cleanDmLabel(label) {
  if (!label || label === 'None') return null;
  let name = label.startsWith('Direct Message with ') ? label.slice('Direct Message with '.length) : label;
  if (name.endsWith('#0')) name = name.slice(0, -2);
  return name;
}

async function readJson(source, path) {
  try {
    return JSON.parse(await source.text(path));
  } catch {
    return null;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/**
 * @param source   see sources.js
 * @param onProgress ({ done, total, messages, label }) => void
 */
export async function analyze(source, onProgress = () => {}) {
  const folders = new Map(); // folder name -> { messages, channel }
  const emojiFiles = new Map(); // emote id -> path
  let indexPath = null, userPath = null;

  for (const path of source.paths()) {
    let m;
    if ((m = path.match(RE_MESSAGES))) {
      const f = folders.get(m[1]) || {};
      // Prefer JSON if a folder somehow has both.
      if (!f.messages || m[2].toLowerCase() === 'json') f.messages = path;
      folders.set(m[1], f);
    } else if ((m = path.match(RE_CHANNEL))) {
      const f = folders.get(m[1]) || {};
      f.channel = path;
      folders.set(m[1], f);
    } else if (RE_INDEX.test(path)) indexPath = path;
    else if (RE_USER.test(path)) userPath = path;
    else if ((m = path.match(RE_EMOJI))) emojiFiles.set(m[1], path);
  }

  if (folders.size === 0) {
    throw new Error("Couldn't find a Messages folder in there. Is this the package Discord emailed you?");
  }

  const index = (indexPath && (await readJson(source, indexPath))) || {};

  // Account/user.json gives us your ID and, often, your friends' usernames.
  const usernames = new Map();
  let self = null;
  if (userPath) {
    const user = await readJson(source, userPath);
    if (user) {
      self = { id: String(user.id ?? ''), name: user.global_name || user.username || null };
      for (const rel of user.relationships || []) {
        const u = rel.user || rel;
        const id = String(u.id ?? rel.id ?? '');
        const name = rel.nickname || u.global_name || u.username;
        if (id && name) usernames.set(id, name);
      }
    }
  }

  const years = new Map();
  const channels = new Map(); // key -> info
  const recipientTally = new Map(); // for guessing your ID when user.json is missing
  const total = folders.size;
  let done = 0, messageTotal = 0, errors = 0;
  let lastReport = 0;

  for (const [folder, paths] of folders) {
    done++;
    if (!paths.messages) continue;

    try {
      const channel = paths.channel ? (await readJson(source, paths.channel)) || {} : {};
      let type = channel.type ?? 'UNKNOWN';
      if (typeof type === 'number') type = NUMERIC_TYPES[type] || `TYPE_${type}`;
      const channelId = String(channel.id ?? folder.replace(/^c/, ''));
      const recipients = (channel.recipients || []).map(String);
      const info = {
        id: channelId,
        type,
        name: channel.name || null,
        serverId: channel.guild?.id ? String(channel.guild.id) : null,
        serverName: channel.guild?.name || null,
        recipients,
        label: index[channelId] || null,
      };
      channels.set(folder, info);
      if (isPrivate(type)) for (const r of recipients) recipientTally.set(r, (recipientTally.get(r) || 0) + 1);

      const raw = await source.text(paths.messages);
      const messages = paths.messages.toLowerCase().endsWith('.csv') ? parseCsv(raw) : JSON.parse(raw);
      if (!Array.isArray(messages)) continue;

      for (const msg of messages) {
        const date = parseTimestamp(msg.Timestamp ?? msg.timestamp);
        if (!date) continue;
        const year = date.getFullYear();
        let y = years.get(year);
        if (!y) years.set(year, (y = newYear()));

        y.messages++;
        y.months[date.getMonth()]++;
        y.hours[date.getHours()]++;
        y.weekdays[date.getDay()]++;
        const dayKey = `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
        y.days.set(dayKey, (y.days.get(dayKey) || 0) + 1);

        let c = y.channels.get(folder);
        if (!c) y.channels.set(folder, (c = { count: 0, attachments: 0 }));
        c.count++;

        const content = msg.Contents ?? msg.contents;
        if (content && content.includes('<')) {
          for (const [full, name, id] of content.matchAll(RE_EMOTE)) {
            const e = y.emotes.get(id);
            if (e) { e.count++; e.name = name; } else y.emotes.set(id, { name, count: 1, animated: full.startsWith('<a:') });
          }
        }

        const exts = fileExtensions(msg.Attachments ?? msg.attachments);
        if (exts.length) {
          y.withAttachments++;
          c.attachments++;
          for (const ext of exts) y.fileTypes.set(ext, (y.fileTypes.get(ext) || 0) + 1);
        }
      }
      messageTotal += messages.length;
    } catch (err) {
      errors++;
      console.warn(`Skipped ${folder}:`, err);
    }

    const now = performance.now();
    if (now - lastReport > 50 || done === total) {
      lastReport = now;
      onProgress({ done, total, messages: messageTotal });
      await tick(); // let the page repaint
    }
  }

  // No user.json: you're the one person who shows up in every DM.
  if (!self?.id && recipientTally.size) {
    const [id] = [...recipientTally].sort((a, b) => b[1] - a[1])[0];
    self = { id, name: null };
  }

  // DM labels from index.json fill in names user.json didn't have.
  for (const info of channels.values()) {
    if (info.type !== 'DM') continue;
    const other = info.recipients.find((r) => r !== self?.id);
    const name = cleanDmLabel(info.label);
    if (other && name && !usernames.has(other)) usernames.set(other, name);
  }

  return { years, channels, usernames, self, emojiFiles, errors, channelCount: total };
}

/** Collapse the raw counters for one year into what the recap page shows. */
export function summarize(result, year) {
  const y = result.years.get(year);
  if (!y) return null;
  const { channels, usernames, self } = result;
  const nameOf = (id) => usernames.get(id) || null;

  const servers = new Map();
  const dms = [];
  const groups = [];
  const topChannels = [];
  const breakdown = new Map();

  for (const [key, c] of y.channels) {
    const info = channels.get(key);
    if (!info) continue;
    const b = breakdown.get(info.type) || { type: info.type, channels: 0, messages: 0 };
    b.channels++;
    b.messages += c.count;
    breakdown.set(info.type, b);

    if (info.type === 'DM') {
      const other = info.recipients.find((r) => r !== self?.id) || info.recipients[0] || null;
      dms.push({ userId: other, name: (other && nameOf(other)) || cleanDmLabel(info.label), ...c });
    } else if (info.type === 'GROUP_DM') {
      const members = info.recipients.filter((r) => r !== self?.id);
      groups.push({
        name: info.name,
        memberCount: info.recipients.length,
        members: members.map(nameOf).filter(Boolean),
        ...c,
      });
    } else {
      const sid = info.serverId || 'unknown';
      const s = servers.get(sid) || { id: sid, name: info.serverName || 'Unknown server', count: 0, attachments: 0, channels: 0 };
      s.count += c.count;
      s.attachments += c.attachments;
      s.channels++;
      servers.set(sid, s);
      topChannels.push({ name: info.name || 'unknown', server: info.serverName || 'Unknown server', ...c });
    }
  }

  const byCount = (a, b) => b.count - a.count;
  const busiestDay = [...y.days].sort((a, b) => b[1] - a[1])[0] || null;

  return {
    year,
    totalMessages: y.messages,
    totalAttachments: y.withAttachments,
    activeDays: y.days.size,
    busiestDay: busiestDay && { date: `${year}-${busiestDay[0]}`, count: busiestDay[1] },
    months: y.months,
    hours: y.hours,
    weekdays: y.weekdays,
    servers: [...servers.values()].sort(byCount),
    dms: dms.sort(byCount),
    groups: groups.sort(byCount),
    topChannels: topChannels.sort(byCount),
    emotes: [...y.emotes].map(([id, e]) => ({ id, ...e })).sort(byCount),
    fileTypes: [...y.fileTypes].map(([ext, count]) => ({ ext, count })).sort(byCount),
    breakdown: [...breakdown.values()].sort((a, b) => b.messages - a.messages),
  };
}
