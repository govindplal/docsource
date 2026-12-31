// The library opens with the last few days that something was saved on, under a heading each, however long ago
// they were. The rest is Earlier.

const DAYS = 4;
const IMPORT = 200; // a day with more than this is when a whole library was brought in, not when it was saved
export const EARLIER = 0, PLAIN = 1; // where a post goes otherwise. PLAIN: a grid without headings

export const dayStart = (at = Date.now() / 1000) => { const d = new Date(at * 1000); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000; };

// Which day each post of `list` goes under, or null when there are none to show. A day is minus its start, so the
// newest comes first and Earlier last. `all`: the whole library, to tell an import
export function byDay(list, all) {
  const starts = (its) => its.filter((it) => it.saved_at).map((it) => dayStart(it.saved_at));
  const came = new Map();
  for (const t of starts(all)) came.set(t, (came.get(t) || 0) + 1);
  const days = [...new Set(starts(list))].sort((a, b) => b - a).slice(0, DAYS), imported = days.findIndex((t) => came.get(t) > IMPORT);
  const shown = new Set(imported < 0 ? days : days.slice(0, imported));
  return shown.size ? (it) => (it.saved_at && shown.has(dayStart(it.saved_at)) ? -dayStart(it.saved_at) : EARLIER) : null;
}

export function dayName(k) {
  const today = dayStart(), at = new Date(-k * 1000);
  if (k === EARLIER) return "Earlier";
  if (-k === today) return "Today";
  if (-k === dayStart(today - 1)) return "Yesterday";
  return at.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", ...(at.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
}
