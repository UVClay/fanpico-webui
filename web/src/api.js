// REST client for the fanpico-webui firmware API.

const TOKEN_KEY = "fanpico-token";

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
}
export function setToken(t) {
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
}
export const hasToken = () => !!getToken();

export class ApiError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

let onAuthNeeded = () => {};
export function setAuthHandler(fn) { onAuthNeeded = fn; }

async function request(method, path, body, { retry = true } = {}) {
  const headers = {};
  const tok = getToken();
  if (tok) headers.Authorization = `Bearer ${tok}`;
  let opts = { method, headers, cache: "no-store" };
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body ?? {});
  }
  let res;
  try {
    res = await fetch(path, opts);
  } catch (e) {
    throw new ApiError(0, "offline", "Can't reach the FanPico");
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (res.status === 503 && retry) {
    // device busy (one write at a time): retry once shortly
    await new Promise(r => setTimeout(r, 400));
    return request(method, path, body, { retry: false });
  }
  if (!res.ok) {
    const code = data?.error || "http_" + res.status;
    if (res.status === 401 && !path.startsWith("/api/auth/")) {
      setToken("");
      const ok = await onAuthNeeded(code);
      if (ok && retry) return request(method, path, body, { retry: false });
    }
    throw new ApiError(res.status, code, data?.message || res.statusText);
  }
  return data;
}

export const api = {
  info: () => request("GET", "/api/info"),
  status: () => request("GET", "/api/status"),
  config: () => request("GET", "/api/config"),
  defaultConfig: () => request("GET", "/api/config/default"),
  patch: (p) => request("POST", "/api/config", p),
  replace: (c) => request("POST", "/api/config/replace", c),
  save: () => request("POST", "/api/config/save"),
  revert: () => request("POST", "/api/config/revert"),
  defaults: () => request("POST", "/api/config/defaults"),
  reboot: () => request("POST", "/api/reboot"),
  command: (command) => request("POST", "/api/command", { command }),
  keys: () => request("POST", "/api/keys/list"),
  keyCreate: (name, scope) => request("POST", "/api/keys/create", { name, scope }),
  keyDelete: (id) => request("POST", "/api/keys/delete", { id }),
  tls: () => request("GET", "/api/tls"),
  tlsSet: (type, pem) => request("POST", "/api/tls", { type, pem }),
  tlsDelete: (type) => request("POST", "/api/tls", { type, delete: true }),
  vsensor: (n, temperature) => request("POST", `/api/vsensor/${n}`, { temperature }),
  login: async (password) => { const r = await request("POST", "/api/auth/login", { password }); setToken(r.token); return r; },
  setup: async (password) => { const r = await request("POST", "/api/auth/setup", { password }); setToken(r.token); return r; },
  password: async (old, password) => { const r = await request("POST", "/api/auth/password", { old, password }); setToken(r.token); return r; },
  check: () => request("POST", "/api/auth/check"),
  logout: async () => { try { await request("POST", "/api/auth/logout"); } finally { setToken(""); } },
};
