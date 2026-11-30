// Tiny global store: subscribe/useStore hook, no dependencies.
import { useEffect, useState } from "preact/hooks";

const state = {
  info: null,
  status: null,
  config: null,
  history: {},          // key -> array of recent values (sparklines)
  offline: false,
  unsaved: false,       // applied live but not saved to flash
  rebootRequired: false,
  toast: null,
  auth: null,           // null | {mode: "login"|"setup", resolve}
};
const subs = new Set();

export function get() { return state; }
export function set(patch) {
  Object.assign(state, typeof patch === "function" ? patch(state) : patch);
  subs.forEach(fn => fn());
}
export function useStore(sel = s => s) {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force(n => n + 1);
    subs.add(fn);
    return () => subs.delete(fn);
  }, []);
  return sel(state);
}

let toastTimer;
export function toast(text, kind = "ok") {
  clearTimeout(toastTimer);
  set({ toast: { text, kind } });
  toastTimer = setTimeout(() => set({ toast: null }), kind === "err" ? 6000 : 3000);
}

const HIST = 90; // samples (~3 min at 2 s)
export function pushHistory(status) {
  const h = { ...state.history };
  const add = (k, v) => {
    if (typeof v !== "number") return;
    const a = h[k] ? h[k].slice(-(HIST - 1)) : [];
    a.push(v);
    h[k] = a;
  };
  status.fans?.forEach(f => { add(`fan${f.id}`, f.rpm); add(`fanduty${f.id}`, f.duty); });
  status.mbfans?.forEach(f => { add(`mbfan${f.id}`, f.rpm); add(`mbduty${f.id}`, f.duty); });
  status.sensors?.forEach(s => add(`sensor${s.id}`, s.temperature));
  status.vsensors?.forEach(s => add(`vsensor${s.id}`, s.temperature));
  return h;
}
