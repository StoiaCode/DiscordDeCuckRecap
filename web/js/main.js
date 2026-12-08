import { fromZip, fromFileList, fromDroppedEntries } from './sources.js';
import { analyze, summarize } from './analyze.js';
import { renderRecap, startConfetti } from './render.js';

const $ = (id) => document.getElementById(id);
const landing = $('landing');
const recap = $('recap');
const drop = $('drop');
const status = $('status');
const fmt = new Intl.NumberFormat();

let source = null;
let result = null;
const emojiUrls = new Map(); // emote id -> blob: URL (or null when missing)

function setStatus(text, kind = '') {
  status.textContent = text;
  status.className = `status ${kind}`;
  status.hidden = !text;
}

function busy(on) {
  drop.classList.toggle('busy', on);
  for (const b of landing.querySelectorAll('button, input')) b.disabled = on;
}

async function loadEmojis(ids) {
  for (const id of ids) {
    if (emojiUrls.has(id)) continue;
    const path = result.emojiFiles.get(id);
    if (!path) { emojiUrls.set(id, null); continue; }
    const ext = path.split('.').pop().toLowerCase();
    const type = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
    try {
      emojiUrls.set(id, URL.createObjectURL(await source.blob(path, type)));
    } catch {
      emojiUrls.set(id, null);
    }
  }
}

async function showYear(year) {
  const stats = summarize(result, year);
  await loadEmojis(stats.emotes.slice(0, 30).map((e) => e.id));
  const years = [...result.years.keys()].sort((a, b) => b - a);
  renderRecap(recap, stats, {
    years,
    emojiUrl: (id) => emojiUrls.get(id) || null,
    onYear: showYear,
    onReset: reset,
  });
  landing.hidden = true;
  recap.hidden = false;
  scrollTo(0, 0);
}

function reset() {
  for (const url of emojiUrls.values()) if (url) URL.revokeObjectURL(url);
  emojiUrls.clear();
  source = null;
  result = null;
  startConfetti([]);
  recap.replaceChildren();
  recap.hidden = true;
  landing.hidden = false;
  $('zip-input').value = '';
  $('folder-input').value = '';
  setStatus('');
}

async function run(getSource) {
  busy(true);
  setStatus('Opening your package…');
  const started = performance.now();
  try {
    source = await getSource();
    result = await analyze(source, ({ done, total, messages }) => {
      setStatus(`Reading channel ${fmt.format(done)} of ${fmt.format(total)} · ${fmt.format(messages)} messages so far`);
    });
    if (!result.years.size) throw new Error('Found the Messages folder, but none of the messages had a date this page could read.');

    const thisYear = new Date().getFullYear();
    const years = [...result.years.keys()];
    const year = result.years.has(thisYear) ? thisYear : Math.max(...years);
    console.info(`Analysed ${result.channelCount} channels in ${((performance.now() - started) / 1000).toFixed(1)}s, ${result.errors} skipped.`);
    await showYear(year);
    setStatus('');
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), 'error');
    source = null;
    result = null;
  } finally {
    busy(false);
  }
}

// --- inputs -----------------------------------------------------------------

$('zip-input').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) run(() => fromZip(file));
});

$('folder-input').addEventListener('change', (e) => {
  if (e.target.files.length) run(async () => fromFileList(e.target.files));
});

$('pick-zip').addEventListener('click', () => $('zip-input').click());
$('pick-folder').addEventListener('click', () => $('folder-input').click());

for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add('over'); });
}
for (const type of ['dragleave', 'drop']) {
  drop.addEventListener(type, () => drop.classList.remove('over'));
}
// Stop the browser from opening a file that misses the drop zone.
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => e.preventDefault());

drop.addEventListener('drop', (e) => {
  e.preventDefault();
  const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);

  if (entries.length === 1 && entries[0].isFile) {
    const file = items[0].getAsFile();
    if (!/\.zip$/i.test(file.name)) {
      setStatus('Drop the .zip Discord sent you, or the folder you extracted it to.', 'error');
      return;
    }
    run(() => fromZip(file));
  } else if (entries.length) {
    run(() => fromDroppedEntries(entries));
  }
});
