// Builds the recap page. Port of CreateWebsite_v2.py.
// All text goes in through textContent. Server names, nicknames and emote
// names come from other people, so none of it is ever parsed as HTML.

const fmt = new Intl.NumberFormat();
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString(undefined, { month: 'short' }));
const WEEKDAYS = Array.from({ length: 7 }, (_, i) => new Date(2000, 0, 2 + i).toLocaleString(undefined, { weekday: 'short' }));

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

const pct = (part, whole) => (whole ? (part / whole) * 100 : 0);

function section(title, ...content) {
  return h('section', { class: 'section' }, h('h2', { text: title }), ...content);
}

function bar(name, countText, value, max, note) {
  return h('div', { class: 'bar-item' },
    h('div', { class: 'bar-header' },
      h('span', { class: 'bar-name', text: name }),
      h('span', { class: 'bar-count' }, countText, note && h('span', { class: 'note', text: ` ${note}` })),
    ),
    h('div', { class: 'bar-track' }, h('div', { class: 'bar-fill', style: { width: `${Math.max(pct(value, max), 0.5)}%` } })),
  );
}

function columns(values, labels, title) {
  const max = Math.max(...values, 1);
  const peak = values.indexOf(Math.max(...values));
  return h('div', { class: 'columns', role: 'img', 'aria-label': title },
    values.map((v, i) => h('div', { class: `col${i === peak ? ' peak' : ''}`, title: `${labels[i]}: ${fmt.format(v)}` },
      h('div', { class: 'col-value', text: v ? fmt.format(v) : '' }),
      h('div', { class: 'col-bar', style: { height: `${pct(v, max)}%` } }),
      h('div', { class: 'col-label', text: labels[i] }),
    )),
  );
}

function card(value, label, small = false) {
  return h('div', { class: 'stat-card' }, h('div', { class: `stat-number${small ? ' small' : ''}`, text: value }), h('div', { class: 'stat-label', text: label }));
}

function emoteName(e) {
  return `:${e.name}:`;
}

export function renderRecap(root, stats, { years, emojiUrl, onYear, onReset }) {
  root.replaceChildren();
  const directChats = stats.dms.length + stats.groups.length;
  const peakHour = stats.hours.indexOf(Math.max(...stats.hours));
  const busiest = stats.busiestDay && new Date(`${stats.busiestDay.date}T12:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' });

  const yearPicker = h('select', { id: 'year', 'aria-label': 'Year', onchange: (e) => onYear(Number(e.target.value)) },
    years.map((y) => h('option', { value: String(y), text: String(y), selected: y === stats.year ? '' : null })));

  root.append(
    h('header', { class: 'recap-header' },
      h('h1', {}, 'Discord Stats ', yearPicker),
      h('p', { class: 'subtitle', text: 'Your year in review. The one Discord said it wasn’t allowed to make.' }),
    ),
    h('div', { class: 'stats-grid' },
      card(fmt.format(stats.totalMessages), 'Messages'),
      card(fmt.format(stats.activeDays), 'Days you showed up'),
      card(fmt.format(stats.servers.length), 'Servers'),
      card(fmt.format(directChats), 'Direct chats'),
      card(fmt.format(stats.totalAttachments), 'Messages with files'),
      busiest && card(busiest, `Busiest day (${fmt.format(stats.busiestDay.count)} msgs)`, true),
    ),
  );

  root.append(section('📅 Month by month', columns(stats.months, MONTHS, 'Messages per month')));
  root.append(section('🕐 When you type',
    h('p', { class: 'hint', text: `Peak hour: ${String(peakHour).padStart(2, '0')}:00 local time.` }),
    columns(stats.hours, stats.hours.map((_, i) => String(i)), 'Messages per hour of day'),
    columns(stats.weekdays, WEEKDAYS, 'Messages per weekday'),
  ));

  if (stats.servers.length) {
    const max = stats.servers[0].count;
    root.append(section('🏆 Top servers', stats.servers.slice(0, 15).map((s) =>
      bar(s.name, `${fmt.format(s.count)} messages`, s.count, max, `(${pct(s.attachments, s.count).toFixed(1)}% with files)`))));
  }

  if (stats.topChannels.length) {
    const max = stats.topChannels[0].count;
    root.append(section('#️⃣ Top channels', stats.topChannels.slice(0, 10).map((c) =>
      bar(`#${c.name}`, `${fmt.format(c.count)} messages`, c.count, max, `in ${c.server}`))));
  }

  if (stats.dms.length) {
    root.append(section('💬 Top direct messages', h('div', { class: 'dm-list' }, stats.dms.slice(0, 15).map((dm) =>
      h('div', { class: 'dm-item' },
        h('div', {},
          h('div', { class: 'bar-name', text: dm.name || `User ${dm.userId ?? 'unknown'}` }),
          dm.name && dm.userId && h('div', { class: 'dm-id', text: `ID ${dm.userId}` }),
        ),
        h('div', { class: 'dm-stats' },
          h('div', { class: 'dm-count', text: fmt.format(dm.count) }),
          h('div', { class: 'note', text: `📎 ${fmt.format(dm.attachments)} (${pct(dm.attachments, dm.count).toFixed(1)}%)` }),
        ),
      )))));
  }

  if (stats.groups.length) {
    const max = stats.groups[0].count;
    root.append(section('👥 Group chats', stats.groups.slice(0, 10).map((g, i) => {
      let name = g.name;
      if (!name && g.members.length) {
        name = g.members.length <= 3 ? `Group with ${g.members.join(', ')}` : `Group with ${g.members.slice(0, 3).join(', ')} and ${g.members.length - 3} others`;
      }
      return bar(`${name || `Group chat #${i + 1}`} (${g.memberCount} members)`, `${fmt.format(g.count)} messages`, g.count, max);
    })));
  }

  if (stats.emotes.length) {
    root.append(section('😀 Most used emotes', h('div', { class: 'emote-grid' }, stats.emotes.slice(0, 30).map((e) => {
      const url = emojiUrl(e.id);
      return h('div', { class: 'emote-item' },
        h('div', { class: 'emote-display' },
          url && h('img', { class: 'emote-image', src: url, alt: emoteName(e), title: emoteName(e) }),
          h('span', { class: 'emote-name', text: emoteName(e) }),
        ),
        h('span', { class: 'pill', text: fmt.format(e.count) }),
      );
    }))));
  }

  if (stats.fileTypes.length) {
    root.append(section('📎 Attachment types', h('div', { class: 'file-type-grid' }, stats.fileTypes.slice(0, 20).map((f) =>
      h('div', { class: 'file-type-item' }, h('div', { class: 'file-ext', text: `.${f.ext}` }), h('div', { class: 'file-count', text: `${fmt.format(f.count)} files` }))))));
  }

  root.append(h('footer', { class: 'recap-footer' },
    h('p', { text: 'Worked out in this browser tab. Nothing was uploaded anywhere.' }),
    h('button', { class: 'button ghost', type: 'button', onclick: onReset }, 'Load a different package'),
  ));

  startConfetti(stats.emotes.slice(0, 30).map((e) => emojiUrl(e.id)).filter(Boolean));
}

let confettiTimers = [];
export function startConfetti(urls) {
  const container = document.getElementById('confetti');
  confettiTimers.forEach(clearTimeout);
  confettiTimers = [];
  container.replaceChildren();
  if (!urls.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  for (let i = 0; i < 25; i++) {
    confettiTimers.push(setTimeout(() => {
      const img = h('img', { class: 'confetti', src: urls[Math.floor(Math.random() * urls.length)], alt: '' });
      img.style.left = `${Math.random() * 100}%`;
      img.style.animationDuration = `${8 + Math.random() * 12}s`;
      img.style.animationDelay = `${Math.random() * 5}s`;
      img.addEventListener('animationiteration', () => { img.style.left = `${Math.random() * 100}%`; });
      container.append(img);
    }, i * 200));
  }
}
