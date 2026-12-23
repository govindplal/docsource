/**
 * Sends your Google Drive documents to docsource, every hour. It runs in your own Google account
 * (script.google.com), only reads your Drive, and only sends to your own site.
 *
 * What it sends:
 *   - every Google Doc, Sheet and Slides file you own
 *   - PDFs, Word, PowerPoint, Excel, EPUB, Markdown, text and CSV files, only from a Drive folder named
 *     "docsource" (and folders inside it), so scans of IDs and bills elsewhere stay out.
 *     Set ALL_FILES to true to send those from everywhere
 *
 * Set up, once: copy this from docsource (⋯ menu, Agents and sources, Google Drive), which fills in the token
 * below. Paste it at script.google.com, run the function `start` and allow it. It then runs every hour.
 *
 * To stop: run `stop`. A file you delete in Drive stays in docsource until you bin it there.
 */
const SITE = "https://docsource.pages.dev";
const TOKEN = ""; // or a script property named TOKEN
const FOLDER = "docsource";
const ALL_FILES = false;
const MAX_BYTES = 25 * 1024 * 1024;

const NATIVE = {
  "application/vnd.google-apps.document": { type: "Google Doc", ext: "md", url: (id) => `https://docs.google.com/document/d/${id}/export?format=md` },
  "application/vnd.google-apps.spreadsheet": { type: "Google Sheet", ext: "xlsx", url: (id) => `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx` },
  "application/vnd.google-apps.presentation": { type: "Google Slides", ext: "pptx", url: (id) => `https://docs.google.com/presentation/d/${id}/export/pptx` },
};
const FILES = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/epub+zip": "epub", "text/markdown": "md", "text/plain": "txt", "text/csv": "csv",
};

function start() {
  stop();
  ScriptApp.newTrigger("sync").timeBased().everyHours(1).create();
  sync();
}

function stop() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "sync").forEach((t) => ScriptApp.deleteTrigger(t));
}

function sync() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // the last run is still going
  const until = Date.now() + 4.5 * 60 * 1000; // Google stops a script after 6 minutes: the rest goes next hour
  const here = JSON.parse(ask("get").getContentText());
  const waiting = new Set(here.waiting);
  const seen = new Set();
  let sent = 0, failed = 0, finished = true;

  for (const file of candidates()) {
    const id = file.getId();
    if (seen.has(id)) continue;
    seen.add(id);
    if (waiting.has(id) || here.docs[id] === String(file.getLastUpdated().getTime())) continue;
    if (Date.now() > until) { finished = false; break; }
    try { if (send(file)) sent++; } catch (e) { failed++; console.warn(`${id}: ${e.message}`); }
  }
  console.log(`Sent ${sent}, couldn't send ${failed}${finished ? "" : ". There's more: it goes on next hour"}`);
}

function* candidates() {
  const types = (list) => list.map((m) => `mimeType = '${m}'`).join(" or ");
  yield* each(DriveApp.searchFiles(`'me' in owners and trashed = false and (${types(Object.keys(NATIVE))})`));
  if (ALL_FILES) {
    yield* each(DriveApp.searchFiles(`'me' in owners and trashed = false and (${types(Object.keys(FILES))})`));
    return;
  }
  for (const folder of each(DriveApp.getFoldersByName(FOLDER))) yield* inside(folder);
}

function* inside(folder) {
  for (const f of each(folder.getFiles())) if (NATIVE[f.getMimeType()] || FILES[f.getMimeType()]) yield f;
  for (const sub of each(folder.getFolders())) yield* inside(sub);
}

function* each(iterator) { while (iterator.hasNext()) yield iterator.next(); }

function send(file) {
  const id = file.getId(), mime = file.getMimeType(), native = NATIVE[mime];
  let blob;
  if (native) {
    const res = UrlFetchApp.fetch(native.url(id), { headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error(`Google wouldn't export it (${res.getResponseCode()})`);
    blob = res.getBlob();
  } else {
    if (file.getSize() > MAX_BYTES) throw new Error("over 25 MB");
    blob = file.getBlob();
  }
  const ext = native ? native.ext : FILES[mime];
  if (!blob.getBytes().length) return false;
  if (blob.getBytes().length > MAX_BYTES) throw new Error("over 25 MB");
  const title = native ? file.getName() : file.getName().replace(/\.[^.]+$/, "");
  const parents = file.getParents();
  const meta = {
    id: `gd:${id}`, title, url: file.getUrl(), path: parents.hasNext() ? parents.next().getName() : "", type: native ? native.type : "",
    name: `file.${ext}`, version: String(file.getLastUpdated().getTime()),
    created_at: Math.floor(file.getDateCreated().getTime() / 1000), modified_at: Math.floor(file.getLastUpdated().getTime() / 1000),
  };
  ask("post", { meta: JSON.stringify(meta), file: blob.setName(`file.${ext}`) });
  return true;
}

function ask(method, payload) {
  const token = TOKEN || PropertiesService.getScriptProperties().getProperty("TOKEN");
  if (!token) throw new Error("Copy the script again from docsource (Agents and sources, Google Drive): it comes with its token");
  const res = UrlFetchApp.fetch(`${SITE}/api/ingest`, { method, headers: { Authorization: `Bearer ${token}` }, muteHttpExceptions: true, ...(payload ? { payload } : {}) });
  if (res.getResponseCode() !== 200) throw new Error(`docsource said ${res.getResponseCode()}: ${res.getContentText().slice(0, 200)}`);
  return res;
}
