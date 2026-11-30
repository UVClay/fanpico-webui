import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { api, ApiError } from "./api.js";
import { get, set, toast, useStore } from "./store.js";

/* ---------- layout ---------- */

export function Section({ title, aside, children, class: cls = "" }) {
  return (
    <section class={`section ${cls}`}>
      {(title || aside) && <div class="section-head"><h2>{title}</h2>{aside}</div>}
      {children}
    </section>
  );
}

export function Panel({ children, class: cls = "" }) {
  return <div class={`panel ${cls}`}>{children}</div>;
}

export function Grid({ children, min = 220 }) {
  return <div class="grid" style={{ "--min": `${min}px` }}>{children}</div>;
}

/* ---------- form fields ---------- */

let fid = 0;
const useId = () => useMemo(() => `f${++fid}`, []);

export function Field({ label, hint, children, wide }) {
  return (
    <div class={`field${wide ? " wide" : ""}`}>
      <span class="label">{label}</span>
      {children}
      {hint && <small class="hint">{hint}</small>}
    </div>
  );
}

export function Text({ label, hint, value, onInput, placeholder, type = "text", wide, mono, maxLength }) {
  const id = useId();
  return (
    <div class={`field${wide ? " wide" : ""}`}>
      <label class="label" for={id}>{label}</label>
      <input id={id} class={mono ? "mono" : ""} type={type} value={value ?? ""} placeholder={placeholder}
        maxLength={maxLength} autocomplete="off" spellcheck={false}
        onInput={e => onInput(e.currentTarget.value)} />
      {hint && <small class="hint">{hint}</small>}
    </div>
  );
}

export function Num({ label, hint, value, onInput, min, max, step = 1, unit, wide }) {
  const id = useId();
  return (
    <div class={`field${wide ? " wide" : ""}`}>
      <label class="label" for={id}>{label}</label>
      <div class="num-wrap">
        <input id={id} class="mono" type="number" inputMode="decimal" value={value ?? ""} min={min} max={max} step={step}
          onInput={e => { const v = e.currentTarget.value; onInput(v === "" ? "" : Number(v)); }} />
        {unit && <span class="unit">{unit}</span>}
      </div>
      {hint && <small class="hint">{hint}</small>}
    </div>
  );
}

export function Select({ label, hint, value, onChange, options, wide }) {
  const id = useId();
  const opts = options.map(o => (Array.isArray(o) ? o : [o, o]));
  return (
    <div class={`field${wide ? " wide" : ""}`}>
      <label class="label" for={id}>{label}</label>
      <select id={id} value={String(value)} onChange={e => {
        const raw = e.currentTarget.value;
        const hit = opts.find(([v]) => String(v) === raw);
        onChange(hit ? hit[0] : raw);
      }}>
        {opts.map(([v, t]) => <option value={String(v)}>{t}</option>)}
      </select>
      {hint && <small class="hint">{hint}</small>}
    </div>
  );
}

export function Toggle({ label, hint, value, onChange }) {
  const id = useId();
  return (
    <div class="field toggle-field">
      <label class="toggle" for={id}>
        <input id={id} type="checkbox" checked={!!value} onChange={e => onChange(e.currentTarget.checked)} />
        <span class="track"><span class="thumb" /></span>
        <span>{label}</span>
      </label>
      {hint && <small class="hint">{hint}</small>}
    </div>
  );
}

export function Seg({ value, onChange, options, label, small }) {
  return (
    <div class={`seg${small ? " small" : ""}`} role="group" aria-label={label}>
      {options.map(o => {
        const [v, t] = Array.isArray(o) ? o : [o, o];
        return <button type="button" aria-pressed={String(v === value)} onClick={() => onChange(v)}>{t}</button>;
      })}
    </div>
  );
}

export function Checks({ label, hint, options, value, onChange }) {
  const sel = new Set(value || []);
  return (
    <Field label={label} hint={hint} wide>
      <div class="checks">
        {options.map(([v, t]) => (
          <label class={`chip${sel.has(v) ? " on" : ""}`}>
            <input type="checkbox" checked={sel.has(v)} onChange={e => {
              const n = new Set(sel);
              e.currentTarget.checked ? n.add(v) : n.delete(v);
              onChange([...n].sort((a, b) => a - b));
            }} />
            {t}
          </label>
        ))}
      </div>
    </Field>
  );
}

/* ---------- small visuals ---------- */

export function Spark({ data, max, min = 0, height = 28 }) {
  if (!data || data.length < 2) return <svg class="spark" viewBox="0 0 100 28" preserveAspectRatio="none" />;
  const hi = max ?? Math.max(...data, min + 1);
  const lo = Math.min(min, ...data);
  const span = hi - lo || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${height - 2 - ((v - lo) / span) * (height - 4)}`).join(" ");
  return (
    <svg class="spark" viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

export function Meter({ pct }) {
  const p = Math.max(0, Math.min(100, pct || 0));
  return <div class="meter"><i style={{ width: `${p}%` }} /></div>;
}

export function Modal({ title, children, onClose }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    return () => d?.open && d.close();
  }, []);
  return (
    <dialog ref={ref} class="modal" onCancel={e => { e.preventDefault(); onClose?.(); }}>
      <h3>{title}</h3>
      {children}
    </dialog>
  );
}

/* ---------- draft editing ---------- */

const clone = o => JSON.parse(JSON.stringify(o ?? {}));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Edit a config object (top-level keys or one array item).
 * kind: null for top level, or "fans" | "mbfans" | "sensors" | "vsensors".
 */
export function useDraft(kind, id, keys) {
  const config = useStore(s => s.config);
  const original = useMemo(() => {
    if (!config) return null;
    if (kind) return config[kind]?.find(x => x.id === id) || null;
    const o = {};
    keys.forEach(k => { o[k] = config[k]; });
    return o;
  }, [config, kind, id, keys?.join()]);
  const [draft, setDraft] = useState(() => clone(original));
  const [busy, setBusy] = useState(false);

  useEffect(() => { setDraft(clone(original)); }, [original]);

  const changed = original ? Object.keys({ ...original, ...draft }).filter(k => !same(original[k], draft[k])) : [];
  const update = (k, v) => setDraft(d => ({ ...d, [k]: v }));
  const reset = () => setDraft(clone(original));

  async function apply() {
    if (!changed.length) return;
    const delta = {};
    changed.forEach(k => { delta[k] = draft[k] === undefined ? null : draft[k]; });
    const patch = kind ? { [kind]: [{ id, ...delta }] } : delta;
    setBusy(true);
    try {
      const r = await api.patch(patch);
      set(s => ({ config: r.config || s.config, unsaved: true, rebootRequired: s.rebootRequired || r.reboot_required }));
      toast(r.reboot_required ? "Applied. Some changes take effect after a reboot." : "Applied. Save to keep after reboot.");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : String(e), "err");
    } finally {
      setBusy(false);
    }
  }

  return { draft, original, update, reset, apply, changed, dirty: changed.length > 0, busy };
}

export function ApplyBar({ d }) {
  if (!d.dirty) return null;
  return (
    <div class="applybar" role="region" aria-label="Unapplied changes">
      <span>{d.changed.length} unapplied change{d.changed.length === 1 ? "" : "s"}</span>
      <div class="row">
        <button type="button" class="ghost" onClick={d.reset} disabled={d.busy}>Discard</button>
        <button type="button" class="primary" onClick={d.apply} disabled={d.busy}>{d.busy ? "Applying…" : "Apply"}</button>
      </div>
    </div>
  );
}

/* ---------- filter editor (shared) ---------- */

export function FilterField({ value, onChange }) {
  const f = value || { name: "none" };
  const args = (f.args || "").split(",");
  const setArgs = a => onChange({ name: f.name, args: a.join(",") });
  return (
    <>
      <Select label="Input filter" value={f.name}
        options={[["none", "None"], ["lossypeak", "Lossy peak detector"], ["sma", "Moving average"]]}
        onChange={n => onChange(n === "none" ? { name: "none" } : n === "sma" ? { name: "sma", args: "4" } : { name: "lossypeak", args: "1,5" })}
        hint={f.name === "none" ? "Smooths a noisy input before it's used." : null} />
      {f.name === "sma" && (
        <Num label="Window" unit="samples" min={2} max={32} value={Number(args[0]) || 4} onInput={v => setArgs([v])} />
      )}
      {f.name === "lossypeak" && (
        <>
          <Num label="Decay" unit="/s" step={0.1} min={0} value={Number(args[0]) || 0} onInput={v => setArgs([v, args[1] || 0])} />
          <Num label="Delay" unit="s" step={0.5} min={0} value={Number(args[1]) || 0} onInput={v => setArgs([args[0] || 0, v])} />
        </>
      )}
    </>
  );
}
