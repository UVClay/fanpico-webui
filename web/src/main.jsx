import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./style.css";
import { api, setAuthHandler, ApiError } from "./api.js";
import { get, set, toast, useStore, pushHistory } from "./store.js";
import { Modal, Text } from "./components.jsx";
import { Dashboard } from "./views/Dashboard.jsx";
import { Fans, MbFans } from "./views/Fans.jsx";
import { Sensors, VSensors } from "./views/Sensors.jsx";
import { Network, Integrations, Hardware, System, fmtUptime } from "./views/Settings.jsx";
import { Console } from "./views/Console.jsx";

const NAV = [
  ["", "Overview"], ["fans", "Fans"], ["mbfans", "MB inputs"], ["sensors", "Sensors"], ["vsensors", "Virtual sensors"],
  ["network", "Network"], ["integrations", "Integrations"], ["hardware", "Hardware"], ["system", "System"], ["advanced", "Advanced"],
];

function useRoute() {
  const parse = () => {
    const [page = "", id] = location.hash.replace(/^#\/?/, "").split("/");
    return { page, id: id != null && id !== "" ? Number(id) : null };
  };
  const [r, setR] = useState(parse);
  useEffect(() => {
    const fn = () => { setR(parse()); window.scrollTo(0, 0); };
    addEventListener("hashchange", fn);
    return () => removeEventListener("hashchange", fn);
  }, []);
  return r;
}

/* ---------- polling ---------- */

let pollTimer, infoTimer;
async function pollStatus() {
  clearTimeout(pollTimer);
  if (document.hidden) { pollTimer = setTimeout(pollStatus, 5000); return; }
  try {
    const st = await api.status();
    const wasOffline = get().offline;
    set({ status: st, history: pushHistory(st), offline: false });
    if (wasOffline) { loadAll(); }
  } catch (e) {
    set({ offline: e instanceof ApiError && e.status === 0 ? true : get().offline });
  }
  pollTimer = setTimeout(pollStatus, 2000);
}
async function pollInfo() {
  clearTimeout(infoTimer);
  try { set({ info: await api.info() }); } catch {}
  infoTimer = setTimeout(pollInfo, 15000);
}
async function loadAll() {
  try { set({ config: await api.config() }); } catch (e) { toast(e.message, "err"); }
  pollInfo();
}

/* ---------- auth ---------- */

setAuthHandler(code => new Promise(resolve => {
  set({ auth: { mode: code === "setup_required" ? "setup" : "login", resolve } });
}));

function AuthDialog() {
  const auth = useStore(s => s.auth);
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  if (!auth) return null;
  const setup = auth.mode === "setup";
  const close = ok => { set({ auth: null }); setPw(""); setPw2(""); setErr(""); auth.resolve(ok); };

  async function submit(e) {
    e.preventDefault();
    setErr("");
    if (setup && pw !== pw2) return setErr("Passwords don't match.");
    setBusy(true);
    try {
      setup ? await api.setup(pw) : await api.login(pw);
      close(true);
    } catch (e2) {
      if (e2.code === "setup_required") { set({ auth: { ...auth, mode: "setup" } }); setErr(""); }
      else setErr(e2.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal title={setup ? "Set a web password" : "Sign in"} onClose={() => close(false)}>
      <form onSubmit={submit} class="stack-sm">
        <p class="muted">{setup ? "Viewing stays open to everyone on your network. Changing settings needs this password." : "Enter the web password to change settings."}</p>
        <Text label="Password" type="password" value={pw} onInput={setPw} hint={setup ? "6 to 64 characters." : null} />
        {setup && <Text label="Repeat password" type="password" value={pw2} onInput={setPw2} />}
        {err && <p class="error">{err}</p>}
        <div class="row end">
          <button type="button" class="ghost" onClick={() => close(false)}>Cancel</button>
          <button class="primary" disabled={busy || !pw}>{busy ? "…" : setup ? "Set password" : "Sign in"}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- shell ---------- */

function Banner() {
  const { unsaved, rebootRequired, offline } = useStore();
  const [busy, setBusy] = useState(false);
  if (offline) return <div class="banner bad" role="status"><span>Can't reach the FanPico. Retrying…</span></div>;
  if (!unsaved && !rebootRequired) return null;
  async function save() {
    setBusy(true);
    try { await api.save(); set({ unsaved: false }); toast("Saved to flash"); } catch (e) { toast(e.message, "err"); }
    finally { setBusy(false); }
  }
  async function reboot() {
    setBusy(true);
    try {
      if (get().unsaved) { await api.save(); }
      await api.reboot();
      set({ unsaved: false, rebootRequired: false, offline: true });
      toast("Rebooting…");
    } catch (e) { toast(e.message, "err"); }
    finally { setBusy(false); }
  }
  return (
    <div class="banner" role="status">
      <span>{unsaved ? "Changes are live but not saved to flash." : ""}{rebootRequired ? " Some changes need a reboot." : ""}</span>
      <div class="row">
        {unsaved && <button type="button" class="primary small" disabled={busy} onClick={save}>Save</button>}
        {rebootRequired && <button type="button" class="small" disabled={busy} onClick={reboot}>{unsaved ? "Save & reboot" : "Reboot"}</button>}
      </div>
    </div>
  );
}

function ThemeButton() {
  const [t, setT] = useState(() => { try { return localStorage.getItem("fanpico-theme") || ""; } catch { return ""; } });
  useEffect(() => {
    t ? document.documentElement.setAttribute("data-theme", t) : document.documentElement.removeAttribute("data-theme");
    try { t ? localStorage.setItem("fanpico-theme", t) : localStorage.removeItem("fanpico-theme"); } catch {}
  }, [t]);
  const next = { "": "dark", dark: "light", light: "" }[t];
  const label = { "": "Auto", dark: "Dark", light: "Light" }[t];
  return <button type="button" class="ghost small" onClick={() => setT(next)} title="Theme" aria-label={`Theme: ${label}`}>{label}</button>;
}

function App() {
  const route = useRoute();
  const { info, status, toast: t, offline } = useStore();
  const [navOpen, setNavOpen] = useState(false);

  useEffect(() => { loadAll(); pollStatus(); document.addEventListener("visibilitychange", pollStatus); }, []);
  useEffect(() => { setNavOpen(false); }, [route.page, route.id]);
  useEffect(() => { document.title = info?.name ? `${info.name} · FanPico` : "FanPico"; }, [info?.name]);

  let view;
  switch (route.page) {
    case "fans": view = <Fans id={route.id} />; break;
    case "mbfans": view = <MbFans id={route.id} />; break;
    case "sensors": view = <Sensors id={route.id} />; break;
    case "vsensors": view = <VSensors id={route.id} />; break;
    case "network": view = <Network />; break;
    case "integrations": view = <Integrations />; break;
    case "hardware": view = <Hardware />; break;
    case "system": view = <System />; break;
    case "advanced": view = <Console />; break;
    default: view = <Dashboard />;
  }

  return (
    <div class="app">
      <header class="top">
        <button type="button" class="ghost menu" aria-expanded={String(navOpen)} aria-controls="nav" onClick={() => setNavOpen(o => !o)}>Menu</button>
        <a class="brand" href="#/">
          <span class={`dot${offline ? " off" : ""}`} aria-hidden="true" />
          <span class="brand-name">{info?.name || "FanPico"}</span>
          {info && <span class="muted small mono hide-sm">{info.model} · {info.version}</span>}
        </a>
        <div class="top-right">
          {status && <span class="muted small mono hide-sm">up {fmtUptime(status.uptime)}</span>}
          {info?.network?.ip && <span class="muted small mono hide-sm">{info.network.ip}</span>}
          <ThemeButton />
        </div>
      </header>
      <div class="body">
        <nav id="nav" class={`side${navOpen ? " open" : ""}`} aria-label="Sections">
          {NAV.map(([k, label]) => (
            <a href={`#/${k}`} aria-current={route.page === k ? "page" : undefined}>{label}</a>
          ))}
        </nav>
        <main class="main">
          <Banner />
          {view}
        </main>
      </div>
      {t && <div class={`toast ${t.kind}`} role="status">{t.text}</div>}
      <AuthDialog />
    </div>
  );
}

render(<App />, document.getElementById("app"));
