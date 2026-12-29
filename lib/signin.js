// Signing in with Google. Google sends its answer, signed, to /login: it's checked here against Google's own keys, and
// carries a number made from a cookie in this browser, so an answer meant for another browser or another site doesn't
// work. No secret is needed for this, only the client ID (GOOGLE_CLIENT_ID in wrangler.toml), which isn't one.

const COOKIE = "ds_google";
const enc = new TextEncoder();
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const part = (jwt, n) => JSON.parse(new TextDecoder().decode(bytes(String(jwt).split(".")[n])));
const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
const nonceFor = async (n) => hex(await crypto.subtle.digest("SHA-256", enc.encode(n)));

// Off to Google, remembering in this browser that it asked, and the page it was on the way to
export async function toGoogle(clientId, origin, next) {
  const n = hex(crypto.getRandomValues(new Uint8Array(16)));
  const to = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  to.search = new URLSearchParams({ client_id: clientId, redirect_uri: `${origin}/login`, response_type: "id_token", response_mode: "form_post",
    scope: "openid email", prompt: "select_account", nonce: await nonceFor(n) });
  // SameSite=None: the answer arrives from Google's page
  return new Response(null, { status: 303, headers: { location: to.href, "cache-control": "no-store",
    "set-cookie": `${COOKIE}=${n}.${next.length < 3000 ? encodeURIComponent(next) : ""}; Path=/login; Max-Age=600; HttpOnly; Secure; SameSite=None` } });
}

// jane.doe+x@gmail.com and janedoe@gmail.com are one account
export const plain = (email) => {
  const [name, host] = String(email || "").trim().toLowerCase().split("@");
  return ["gmail.com", "googlemail.com"].includes(host) ? `${name.split("+")[0].replaceAll(".", "")}@gmail.com` : `${name}@${host}`;
};

// Whose answer is it? { email, next: the page they were on the way to } or { why } it isn't good. `keys` is Google's
// list of public keys
export async function fromGoogle(clientId, token, cookies, keys = googleKeys) {
  const again = "Google's answer couldn't be checked. Try again";
  const [, n, next] = String(cookies || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{32})\\.([^;]*)`)) || [];
  if (!n) return { why: "That took too long, or this browser blocks cookies. Try again" };
  try {
    const head = part(token, 0), said = part(token, 1), now = Date.now() / 1000;
    const jwk = head.alg === "RS256" && (await keys()).find((k) => k.kid === head.kid);
    if (!jwk) return { why: again };
    const [a, b, signature] = token.split(".");
    const alg = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, alg, false, ["verify"]);
    const good = await crypto.subtle.verify(alg, key, bytes(signature), enc.encode(`${a}.${b}`))
      && clientId && said.aud === clientId && ["https://accounts.google.com", "accounts.google.com"].includes(said.iss)
      && said.exp > now && said.iat < now + 300 && said.nonce === await nonceFor(n) && said.email_verified === true;
    return good ? { email: said.email, next: decodeURIComponent(next) || "/" } : { why: again };
  } catch { return { why: again }; }
}
const googleKeys = async () => (await (await fetch("https://www.googleapis.com/oauth2/v3/certs", { cf: { cacheTtl: 3600 } })).json()).keys;
