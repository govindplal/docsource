// The headings on the home screen (site/days.js)
import assert from "node:assert/strict";
import { byDay, dayName, dayStart, EARLIER } from "../../site/days.js";

const on = (back, n = 1, hour = 12) => { const d = new Date(); return Array.from({ length: n }, () => ({ saved_at: new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, hour).getTime() / 1000 })); };
const heads = (list, all = list) => { const of = byDay(list, all); return of && [...new Set(list.map(of))].sort((a, b) => a - b); };
const key = (back) => -dayStart(on(back)[0].saved_at);

// Nothing for days: the last four with saves all the same, newest first, then the rest
const quiet = [...on(5, 2), ...on(6, 4), ...on(7), ...on(20), ...on(21), ...on(90)];
assert.deepEqual(heads(quiet), [key(5), key(6), key(7), key(20), EARLIER]);
// Something new today takes its place
assert.deepEqual(heads([...on(0), ...quiet]), [key(0), key(5), key(6), key(7), EARLIER]);
// Both ends of a day are that day
assert.deepEqual(heads([...on(3, 1, 0), ...on(3, 1, 23)]), [key(3)]);
// The day a library was brought in isn't a day of saving, nor is anything before it, whatever is filtered
const brought = [...on(1, 2), ...on(4, 201), ...on(9)];
assert.deepEqual(heads(brought), [key(1), EARLIER]);
assert.deepEqual(heads(on(4, 200)), [key(4)]);
assert.equal(byDay(on(4, 5), brought), null);
// No date, or nothing at all
assert.deepEqual(heads([...on(2), {}]), [key(2), EARLIER]);
assert.equal(byDay([{}], [{}]), null);
assert.equal(byDay([], []), null);

assert.deepEqual([key(0), key(1), EARLIER].map(dayName), ["Today", "Yesterday", "Earlier"]);
assert.ok(dayName(key(400)).includes(String(new Date(-key(400) * 1000).getFullYear())), "another year says which");
console.log("days ok");
