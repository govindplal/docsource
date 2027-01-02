// What shows while something is on its way, and reading the library before all of it is here

const SHAPES = [1.33, 0.75, 1.6, 1, 1.25, 0.8, 1.5]; // how wide a picture is for its height
const lines = (n) => '<i class="bone"></i>'.repeat(n);

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const bones = (n = 3) => `<div class="bones" role="status"><span class="sr">Loading</span>${lines(n)}</div>`;
const card = (k) => { const r = SHAPES[k % SHAPES.length]; return `<div class="bones" style="--ar: ${r}"><div class="bone" style="aspect-ratio: ${r}"></div>${lines(2)}</div>`; };
const some = (n, from = 0) => Array.from({ length: n }, (_, k) => card(from + k)).join("");
// In columns, or in rows when there are none (app.js columnCount)
export const boneGrid = (cols, rows) => `<div class="grid${cols ? "" : " rows"}" aria-hidden="true">${cols ? Array.from({ length: cols }, (_, i) => `<div class="col">${some(rows, i * 2)}</div>`).join("") : some(rows * 4)}</div>`;

// The posts that are all there in a library that's still arriving: {"generated_at":1,"items":[{…},{…},{"id":"x:1","te
export function arrived(text) {
  const from = text.indexOf('"items":[') + 9;
  if (from < 9) return [];
  let depth = 0, quoted = false, end = from;
  for (let i = from; i < text.length && depth >= 0; i++) {
    const c = text[i];
    if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) end = i + 1;
  }
  return JSON.parse(`[${text.slice(from, end)}]`);
}
