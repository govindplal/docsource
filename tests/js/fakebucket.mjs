// A small in-memory R2 bucket for tests
export class FakeBucket {
  constructor(files = {}) { this.files = new Map(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)])); }
  async get(key) {
    if (!this.files.has(key)) return null;
    const v = this.files.get(key);
    return { size: v.length, httpEtag: '"e"', writeHttpMetadata() {}, body: new Blob([v]).stream(), httpMetadata: { contentType: "x" }, json: async () => JSON.parse(v), text: async () => v, arrayBuffer: async () => new TextEncoder().encode(v).buffer };
  }
  async head(key) { return this.files.has(key) ? { key, uploaded: new Date() } : null; }
  async put(key, value, opts = {}) {
    if (opts.onlyIf?.get?.("if-none-match") === "*" && this.files.has(key)) return null;
    if (value instanceof ReadableStream) value = await new Response(value).text();
    else if (value instanceof ArrayBuffer) value = new TextDecoder().decode(value);
    this.files.set(key, String(value));
    return { key };
  }
  async delete(keys) { for (const k of [].concat(keys)) this.files.delete(k); }
  async list({ prefix = "", limit = 1000 } = {}) {
    return { objects: [...this.files.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((key) => ({ key })), truncated: false };
  }
  json(key) { return this.files.has(key) ? JSON.parse(this.files.get(key)) : undefined; }
}
