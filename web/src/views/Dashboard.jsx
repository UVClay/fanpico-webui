import { useStore } from "../store.js";
import { Meter, Section, Spark } from "../components.jsx";
import { fanSourceText, mbSourceText } from "../schema.js";

const fmt = (v, d = 0) => (typeof v === "number" ? v.toFixed(d) : "–");

function FanTile({ f, cfg, hist, href }) {
  const c = cfg?.fans?.[f.id];
  const stalled = f.duty > 5 && f.rpm === 0;
  return (
    <a class={`tile${stalled ? " warn" : ""}`} href={href}>
      <div class="tile-head"><span class="tile-name">{f.name}</span><span class="tag">{c ? fanSourceText(c, cfg) : ""}</span></div>
      <div class="tile-main">
        <b class="big mono">{fmt(f.rpm)}</b><span class="unit">rpm</span>
        <span class="tile-side mono">{fmt(f.duty)}%</span>
      </div>
      <Meter pct={f.duty} />
      <Spark data={hist} />
      {stalled && <span class="flag">No tach signal</span>}
    </a>
  );
}

function MbTile({ m, cfg, hist, href }) {
  const c = cfg?.mbfans?.[m.id];
  return (
    <a class="tile" href={href}>
      <div class="tile-head"><span class="tile-name">{m.name}</span><span class="tag">{c ? mbSourceText(c, cfg) : ""}</span></div>
      <div class="tile-main">
        <b class="big mono">{fmt(m.duty)}</b><span class="unit">% in</span>
        <span class="tile-side mono">{fmt(m.rpm)} rpm out</span>
      </div>
      <Meter pct={m.duty} />
      <Spark data={hist} />
    </a>
  );
}

function TempTile({ s, hist, href, extra }) {
  return (
    <a class="tile" href={href}>
      <div class="tile-head"><span class="tile-name">{s.name}</span>{extra && <span class="tag">{extra}</span>}</div>
      <div class="tile-main">
        <b class="big mono">{fmt(s.temperature, 1)}</b><span class="unit">°C</span>
        <span class="tile-side mono">{fmt(s.duty)}%</span>
      </div>
      {(s.humidity != null || s.pressure != null) && (
        <div class="tile-sub mono">
          {s.humidity != null && <span>{fmt(s.humidity, 1)}% RH</span>}
          {s.pressure != null && <span>{fmt(s.pressure, 1)} hPa</span>}
        </div>
      )}
      <Spark data={hist} min={Math.min(...(hist || [20])) - 1} />
    </a>
  );
}

export function Dashboard() {
  const { status, config, history, info } = useStore();
  if (!status) return <p class="muted">Loading…</p>;

  const activeV = status.vsensors.filter(v => {
    const c = config?.vsensors?.[v.id];
    return !c || c.mode !== "manual" || v.temperature !== 0 || v.age != null;
  });

  return (
    <div class="stack">
      <Section title="Fans" aside={<span class="muted small mono">{status.fans.length} outputs</span>}>
        <div class="tiles">
          {status.fans.map(f => <FanTile f={f} cfg={config} hist={history[`fan${f.id}`]} href={`#/fans/${f.id}`} />)}
        </div>
      </Section>

      <Section title="Motherboard inputs" aside={<span class="muted small">PWM read from the host, tach sent back</span>}>
        <div class="tiles">
          {status.mbfans.map(m => <MbTile m={m} cfg={config} hist={history[`mbduty${m.id}`]} href={`#/mbfans/${m.id}`} />)}
        </div>
      </Section>

      <Section title="Temperature sensors">
        <div class="tiles">
          {status.sensors.map(s => <TempTile s={s} hist={history[`sensor${s.id}`]} href={`#/sensors/${s.id}`} />)}
        </div>
      </Section>

      <Section title="Virtual sensors" aside={<a class="small" href="#/vsensors">All {status.vsensors.length} →</a>}>
        {activeV.length ? (
          <div class="tiles">
            {activeV.map(s => (
              <TempTile s={s} hist={history[`vsensor${s.id}`]} href={`#/vsensors/${s.id}`}
                extra={s.mode === "manual" ? (s.age != null ? `manual · ${s.age}s ago` : "manual") : s.mode} />
            ))}
          </div>
        ) : <p class="muted">None in use. Virtual sensors can combine sensors or read 1-Wire, I²C or values you push.</p>}
      </Section>

      {status.onewire?.length > 0 && (
        <Section title="1-Wire bus">
          <div class="panel"><table><tbody>
            {status.onewire.map(o => <tr><td class="mono">{o.addr}</td><td class="mono num">{fmt(o.temperature, 1)} °C</td></tr>)}
          </tbody></table></div>
        </Section>
      )}

      {info?.watchdog_reboot && <p class="note warn">The last restart was caused by the watchdog.</p>}
    </div>
  );
}
