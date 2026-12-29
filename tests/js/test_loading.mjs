// The first posts of a library that's still arriving: only whole ones, wherever it's cut
import assert from "node:assert/strict";
import { arrived } from "../../site/loading.js";

const items = [{ id: "x:1", text: 'She said "}]" \\', media: [{ key: "a" }, { key: "b" }] }, { id: "x:2", text: "{[", quote: { text: "日本" } }, { id: "x:3" }];
const all = JSON.stringify({ generated_at: 1, items });
let most = 0;
for (let cut = 0; cut <= all.length; cut++) {
  const got = arrived(all.slice(0, cut));
  assert.deepEqual(got, items.slice(0, got.length));
  assert.ok(got.length >= most);
  most = got.length;
}
assert.equal(most, 3);
assert.deepEqual(arrived('{"items":[]}'), []);
console.log("loading ok");

// Every script of the site can be read as one (a name used twice stops the whole page)
const { execFileSync } = await import("node:child_process"), { readdirSync, readFileSync } = await import("node:fs");
const SITE = new URL("../../site/", import.meta.url);
for (const f of readdirSync(SITE).filter((n) => n.endsWith(".js"))) execFileSync(process.execPath, ["--input-type=module", "--check"], { input: readFileSync(new URL(f, SITE)) });
