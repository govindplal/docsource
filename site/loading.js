// What shows while something is on its way, and reading the library before all of it is here

const SHAPES = [0.75, 0, 1.2, 0.95, 0, 1.35, 0.62]; // how tall a picture is for its width; 0 is a clipping
const lines = (n) => '<i class="bone"></i>'.repeat(n);

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const bones = (n = 3) => `<div class="bones" role="status"><span class="sr">Loading</span>${lines(n)}</div>`;
const card = (k) => { const h = SHAPES[k % SHAPES.length]; return h ? `<div class="bones card"><div class="bone" style="aspect-ratio: 1 / ${h}"></div>${lines(2)}</div>` : `<div class="bones clip">${lines(6)}</div>`; };
export const boneGrid = (cols, rows) => `<div class="grid" aria-hidden="true">${Array.from({ length: cols }, (_, i) => `<div class="col">${Array.from({ length: rows }, (_, k) => card(i * 2 + k)).join("")}</div>`).join("")}</div>`;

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
