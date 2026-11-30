import { useRef, useState } from "preact/hooks";
import { api } from "../api.js";
import { Section } from "../components.jsx";

const EXAMPLES = ["*IDN?", "MEAS:FAN1:RPM?", "CONF:FAN1?", "SYS:WIFI:STATUS?", "SYS:I2C:SCAN?", "SYS:ONEWIRE:SENSORS?", "SYS:MEM?", "SYS:UPTIME?"];

export function Console() {
  const [cmd, setCmd] = useState("");
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const out = useRef();

  async function run(c) {
    if (!c.trim()) return;
    setBusy(true);
    try {
      const r = await api.command(c);
      setLog(l => [...l.slice(-49), { cmd: c, out: r.output, status: r.status }]);
    } catch (e) {
      setLog(l => [...l.slice(-49), { cmd: c, out: e.message, status: "error" }]);
    } finally {
      setBusy(false);
      setCmd("");
      setTimeout(() => out.current?.scrollTo(0, 1e9), 0);
    }
  }

  return (
    <div class="stack">
      <header class="item-head"><div><h1>Advanced</h1>
        <p class="muted">Runs one of upstream's commands directly. Everything here can also be done from the other pages. This is a fallback for the rare setting the UI doesn't cover yet. See <a href="https://github.com/tjko/fanpico/blob/main/commands.md" target="_blank" rel="noreferrer">commands.md</a>.</p></div></header>
      <Section title="Command">
        <form class="row" onSubmit={e => { e.preventDefault(); run(cmd); }}>
          <input class="mono grow" value={cmd} placeholder="e.g. SYS:I2C:SCAN?" aria-label="Command" onInput={e => setCmd(e.currentTarget.value)} spellcheck={false} autocomplete="off" />
          <button class="primary" disabled={busy}>{busy ? "Running…" : "Run"}</button>
        </form>
        <div class="checks">{EXAMPLES.map(x => <button type="button" class="chip" onClick={() => run(x)}>{x}</button>)}</div>
      </Section>
      {log.length > 0 && (
        <Section title="Output" aside={<button type="button" class="ghost small" onClick={() => setLog([])}>Clear</button>}>
          <pre class="console" ref={out}>{log.map(e => (
            <>
              <span class="prompt">&gt; {e.cmd}</span>{e.status !== 0 && <span class="err"> [{e.status}]</span>}{"\n"}
              {e.out}{e.out?.endsWith("\n") ? "" : "\n"}
            </>
          ))}</pre>
        </Section>
      )}
    </div>
  );
}
