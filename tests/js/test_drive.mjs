// The Drive script sends what's in the docsource folder and nothing else. Google is a stand-in here
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const PDF = "application/pdf", DOC = "application/vnd.google-apps.document";
const list = (a) => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
const file = (id, mime, trashed = false) => ({ getId: () => id, getMimeType: () => mime, isTrashed: () => trashed, getName: () => `${id}.pdf`, getSize: () => 9,
  getUrl: () => "", getLastUpdated: () => new Date(5), getDateCreated: () => new Date(5), getParents: () => list([]), getBlob: () => blob });
const folder = (files, subs = [], trashed = false) => ({ getFiles: () => list(files), getFolders: () => list(subs), isTrashed: () => trashed });
const blob = { getBytes: () => [1], setName: () => blob };

function run(folders, here = { docs: {}, waiting: [] }) {
  const sent = [], asked = [];
  const box = { console: { log() {}, warn(m) { throw new Error(m); } }, LockService: { getScriptLock: () => ({ tryLock: () => true }) },
    ScriptApp: { getOAuthToken: () => "t" }, PropertiesService: { getScriptProperties: () => ({ getProperty: () => "t" }) },
    DriveApp: { searchFolders: (q) => { asked.push(q); return list(folders); } }, // nothing else in Drive may be looked at
    UrlFetchApp: { fetch: (url, o = {}) => {
      if (o.payload) sent.push(JSON.parse(o.payload.meta).id);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(here), getBlob: () => blob };
    } } };
  vm.runInNewContext(readFileSync(new URL("../../site/drive-sync.gs", import.meta.url), "utf8") + "\nsync()", box);
  return { sent, asked };
}

const tree = [folder([file("a", PDF), file("b", DOC), file("photo", "image/png"), file("old", PDF, true)], [folder([file("c", DOC)]), folder([file("d", PDF)], [], true)])];
let r = run(tree);
assert.deepEqual(r.sent, ["gd:a", "gd:b", "gd:c"]); // its files and its folders', not the bin or a picture
assert.match(r.asked[0], /title = 'docsource' and 'me' in owners/);
assert.deepEqual(run(tree, { docs: { a: "5", b: "4" }, waiting: ["c"] }).sent, ["gd:b"]); // only what changed
assert.throws(() => run([]), /Make a folder named "docsource"/);
console.log("drive ok");
