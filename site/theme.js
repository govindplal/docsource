// Light or dark, for the app and the landing page alike. It's the device's until someone presses the switch, and the
// device's again once they press back to what the device has. Each page sets it in <head> too, before anything is drawn.
// The button is <button class="theme">: the moon while it's light, the sun while it's dark

const root = document.documentElement, device = matchMedia("(prefers-color-scheme: dark)");
const bars = [...document.querySelectorAll('meta[name="theme-color"]')], own = bars.map((m) => m.content); // light's, then dark's
const ICONS = {
  dark: '<path d="M15.2 11.2A6.6 6.6 0 0 1 6.8 2.8a6.6 6.6 0 1 0 8.4 8.4z"/>',
  light: '<circle cx="9" cy="9" r="3.3"/><path d="M9 1.5v1.7M9 14.8v1.7M1.5 9h1.7M14.8 9h1.7M3.7 3.7l1.2 1.2M13.1 13.1l1.2 1.2M14.3 3.7l-1.2 1.2M4.9 13.1l-1.2 1.2"/>',
};
const isDark = () => (root.dataset.theme ? root.dataset.theme === "dark" : device.matches);

function paint() {
  const to = isDark() ? "light" : "dark";
  for (const b of document.querySelectorAll("button.theme")) {
    b.innerHTML = `<svg class="line" viewBox="0 0 18 18" aria-hidden="true">${ICONS[to]}</svg>`;
    b.title = `Switch to ${to}`;
    b.setAttribute("aria-label", b.title);
  }
  bars.forEach((m, i) => { m.content = root.dataset.theme ? own[+isDark()] : own[i]; });
}

document.addEventListener("click", (e) => {
  if (!e.target.closest("button.theme")) return;
  const to = isDark() ? "light" : "dark", follow = (to === "dark") === device.matches;
  if (follow) delete root.dataset.theme; else root.dataset.theme = to;
  try { if (follow) localStorage.removeItem("theme"); else localStorage.setItem("theme", to); } catch { /* private mode: until the page closes */ }
  paint();
});
device.addEventListener("change", paint);
paint();
