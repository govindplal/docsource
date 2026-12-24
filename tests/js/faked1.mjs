// D1 over Node's own SQLite, with the real schema: enough of the API the site uses
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

export class FakeD1 {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec(readFileSync(new URL("../../schema/search.sql", import.meta.url), "utf8"));
  }
  prepare(sql) {
    const db = this.db;
    const make = (args) => ({
      bind: (...a) => make(a),
      run_: () => {
        if (args.length > 100) throw new Error("too many SQL variables");
        const named = Object.fromEntries(args.map((v, i) => [String(i + 1), v]));
        const st = db.prepare(sql);
        const params = /\?\d/.test(sql) ? [Object.fromEntries(Object.entries(named).map(([k, v]) => [`?${k}`, v]))] : args;
        return /^\s*(select|with|insert[\s\S]*returning)/i.test(sql) ? { results: st.all(...params).map((r) => ({ ...r })), success: true } : (st.run(...params), { results: [], success: true });
      },
      async all() { return this.run_(); },
      async run() { return this.run_(); },
      async first() { return this.run_().results[0] || null; },
    });
    return make([]);
  }
  async batch(list) { return list.map((s) => s.run_()); }
}
