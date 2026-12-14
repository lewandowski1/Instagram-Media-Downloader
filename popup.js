// The toolbar panel: whether the extension is working on the tab in front, the button's settings, and the
// support, website and X links. "Copy details" copies how the page is built (element names and counts only, see layout() in
// content.js) for reporting a problem.
const ext = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

const LINKS = {
  donate: 'https://nikma.xyz/donate/',
  website: 'https://nikma.xyz',
  contact: 'https://x.com/xnikma',
};
for (const [id, url] of Object.entries(LINKS)) $(id).href = url;

// ---------- the button's settings ----------

const { KEY, normalize } = globalThis.IMS_SETTINGS;
let settings = normalize(null);

function showSettings() {
  for (const input of document.querySelectorAll('input[name="corner"], input[name="show"]')) {
    input.checked = settings[input.name] === input.value;
  }
  $('show-hint').textContent =
    settings.show === 'hover' ? 'It shows while the pointer is on the photo or video.' : 'It shows on every photo and video, all the time.';
}

ext.storage.sync.get(KEY).then((stored) => {
  settings = normalize(stored[KEY]);
  showSettings();
});
for (const input of document.querySelectorAll('input[name="corner"], input[name="show"]')) {
  input.addEventListener('change', () => {
    settings = normalize({ ...settings, [input.name]: input.value });
    ext.storage.sync.set({ [KEY]: settings }); // content.js picks it up on open Instagram tabs
    showSettings();
  });
}
showSettings();
$('version').textContent = ext.runtime.getManifest().version;

function show(state, status, hint = '') {
  $('status').dataset.state = state;
  $('status-text').textContent = status;
  $('hint').textContent = hint;
}

async function look() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  let answer = null;
  try {
    answer = await ext.tabs.sendMessage(tab.id, { type: 'status' });
  } catch {
    // no content script there
  }
  if (!answer) {
    // A tab that was open before the extension was installed or updated doesn't have it yet.
    show('off', "It isn't running on this tab.", 'It works on www.instagram.com. If this is Instagram, reload the tab.');
    $('reload').hidden = false;
    $('reload').addEventListener('click', () => {
      ext.tabs.reload(tab.id);
      window.close();
    });
    return;
  }
  const { counts, details } = answer;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const found = [
    counts.post && plural(counts.post, 'photo or video', 'photos and videos'),
    counts.story && 'a story',
    counts.avatar && 'a profile picture',
    counts.highlight && plural(counts.highlight, 'highlight', 'highlights'),
  ].filter(Boolean);
  if (found.length) {
    const list = found.length > 1 ? `${found.slice(0, -1).join(', ')} and ${found.at(-1)}` : found[0];
    show('found', `Found ${list} to save here.`, 'Point at one: the button is in its corner.');
  } else if (details.bigMedia) {
    show('missing', "There are photos here, but no download button.", 'Instagram may be built differently than expected. Copy the details below and send them to the developer.');
    $('trouble').open = true;
  } else {
    show('none', 'Nothing to save on this page yet.', 'Scroll to a post, open a story or a profile, and open this again.');
  }
  $('trouble').hidden = false;
  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(details));
      $('copied').textContent = 'Copied';
    } catch {
      $('copied').textContent = "Couldn't copy";
    }
  });
}

look();
