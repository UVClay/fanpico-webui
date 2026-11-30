import { useState } from "preact/hooks";
import { useStore, toast } from "../store.js";
import { api } from "../api.js";
import { ApplyBar, Checks, FilterField, Grid, Num, Section, Select, Seg, Text, useDraft } from "../components.jsx";
import { CurveEditor } from "../curve.jsx";
import { I2C_TYPES, SENSOR_TYPES, VS_MODES } from "../schema.js";
import { ItemTabs } from "./Fans.jsx";

function tempDomain(map, live) {
  const xs = (map || []).map(p => p[0]).concat(live != null ? [live] : []);
  const lo = Math.min(0, ...xs), hi = Math.max(60, ...xs);
  return [Math.floor(lo / 10) * 10, Math.ceil(hi / 10) * 10];
}

export function Sensors({ id }) {
  const { config, status } = useStore();
  const sid = Number.isInteger(id) ? id : 0;
  const d = useDraft("sensors", sid);
  if (!config || !d.original) return <p class="muted">Loading…</p>;
  const s = d.draft;
  const live = status?.sensors?.[sid];

  return (
    <div class="stack">
      <ItemTabs kind="sensors" items={config.sensors} current={sid} label="Sensors" />
      <header class="item-head">
        <div>
          <h1>{d.original.name}</h1>
          <p class="muted">Sensor input {sid + 1}{live ? <> · <span class="mono">{live.temperature} °C</span> → <span class="mono">{live.duty}%</span></> : null}</p>
        </div>
      </header>

      <Section title="General">
        <Grid>
          <Text label="Name" value={s.name} maxLength={63} onInput={v => d.update("name", v)} />
          <Select label="Sensor type" value={s.sensor_type} options={SENSOR_TYPES} onChange={v => d.update("sensor_type", v)} />
        </Grid>
      </Section>

      {s.sensor_type === 1 && (
        <Section title="Thermistor">
          <Grid>
            <Num label="Nominal resistance" unit="Ω" min={0} value={s.thermistor_nominal} onInput={v => d.update("thermistor_nominal", v)} hint="Usually 10000 (10K NTC)." />
            <Num label="Nominal temperature" unit="°C" step={0.1} value={s.temperature_nominal} onInput={v => d.update("temperature_nominal", v)} />
            <Num label="Beta coefficient" min={0} value={s.beta_coefficient} onInput={v => d.update("beta_coefficient", v)} hint="From the thermistor datasheet, e.g. 3950." />
          </Grid>
        </Section>
      )}

      <Section title="Calibration">
        <Grid>
          <Num label="Offset" unit="°C" step={0.1} value={s.temp_offset} onInput={v => d.update("temp_offset", v)} />
          <Num label="Coefficient" step={0.001} value={s.temp_coefficient} onInput={v => d.update("temp_coefficient", v)} />
          <FilterField value={s.filter} onChange={v => d.update("filter", v)} />
        </Grid>
      </Section>

      <Section title="Temperature curve" aside={<span class="muted small">°C → % for fans using this sensor</span>}>
        <CurveEditor points={s.temp_map} onChange={p => d.update("temp_map", p)}
          xDomain={tempDomain(s.temp_map, live?.temperature)} yDomain={[0, 100]} xLabel="Temperature" yLabel="Output"
          xUnit="°C" yUnit="%" xStep={0.5} live={live?.temperature} />
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}

function ManualWrite({ n }) {
  const [v, setV] = useState("");
  async function send() {
    try { await api.vsensor(n, Number(v)); toast(`Wrote ${v} °C`); }
    catch (e) { toast(e.message, "err"); }
  }
  return (
    <div class="row wrap">
      <input class="mono" style={{ width: "8em" }} type="number" step="0.1" value={v} placeholder="°C" aria-label="Temperature to write" onInput={e => setV(e.currentTarget.value)} />
      <button type="button" disabled={v === ""} onClick={send}>Write value now</button>
    </div>
  );
}

export function VSensors({ id }) {
  const { config, status } = useStore();
  const vid = Number.isInteger(id) ? id : 0;
  const d = useDraft("vsensors", vid);
  if (!config || !d.original) return <p class="muted">Loading…</p>;
  const s = d.draft;
  const live = status?.vsensors?.[vid];
  const srcOpts = [
    ...config.sensors.map(x => [x.id + 1, x.name]),
    ...config.vsensors.filter(x => x.id !== vid).map(x => [101 + x.id, x.name]),
  ];

  function setMode(mode) {
    d.update("mode", mode);
    if (["max", "min", "avg", "delta"].includes(mode) && !s.sensors?.length) d.update("sensors", [1, 2]);
    if (mode === "manual" && s.timeout == null) { d.update("timeout", 30); d.update("default_temp", 0); }
    if (mode === "i2c" && !s.i2c_type) { d.update("i2c_type", "TMP117"); d.update("i2c_addr", 0x48); }
  }

  return (
    <div class="stack">
      <ItemTabs kind="vsensors" items={config.vsensors} current={vid} label="Virtual sensors" />
      <header class="item-head">
        <div>
          <h1>{d.original.name}</h1>
          <p class="muted">Virtual sensor {vid + 1}{live ? <> · <span class="mono">{live.temperature} °C</span>{live.humidity != null && <> · <span class="mono">{live.humidity}% RH</span></>}</> : null}</p>
        </div>
      </header>

      <Section title="General">
        <Grid><Text label="Name" value={s.name} maxLength={63} onInput={v => d.update("name", v)} /></Grid>
      </Section>

      <Section title="Where the value comes from">
        <Seg label="Mode" value={s.mode} options={VS_MODES} onChange={setMode} />
        {s.mode === "manual" && (
          <>
            <Grid>
              <Num label="Default temperature" unit="°C" step={0.1} value={s.default_temp} onInput={v => d.update("default_temp", v)} hint="Used when no value has been written recently." />
              <Num label="Timeout" unit="s" min={0} value={s.timeout} onInput={v => d.update("timeout", v)} hint="0 = written values never expire." />
            </Grid>
            <p class="note">Push values over MQTT, the API (<code>POST /api/vsensor/{vid + 1}</code>) or here:</p>
            <ManualWrite n={vid + 1} />
          </>
        )}
        {["max", "min", "avg", "delta"].includes(s.mode) && (
          <Checks label={s.mode === "delta" ? "Sources (first minus second)" : "Sources"} options={srcOpts} value={s.sensors} onChange={v => d.update("sensors", v)} />
        )}
        {s.mode === "onewire" && (
          <Grid>
            {status?.onewire?.length
              ? <Select label="1-Wire device" value={s.onewire_addr || ""} options={[["", "Select…"], ...status.onewire.map(o => [o.addr, `${o.addr} (${o.temperature} °C)`])]} onChange={v => d.update("onewire_addr", v)} />
              : <Text label="1-Wire address" mono value={s.onewire_addr} onInput={v => d.update("onewire_addr", v)} hint="No devices found. Is 1-Wire enabled under Hardware?" />}
          </Grid>
        )}
        {s.mode === "i2c" && (
          <Grid>
            <Select label="Sensor chip" value={s.i2c_type} options={I2C_TYPES} onChange={v => d.update("i2c_type", v)} />
            <Text label="I²C address" mono value={"0x" + Number(s.i2c_addr || 0).toString(16)} onInput={v => { const n = parseInt(v, 16); if (!isNaN(n)) d.update("i2c_addr", n); }} hint="Hex, e.g. 0x48. Applies after reboot." />
          </Grid>
        )}
        <Grid><FilterField value={s.filter} onChange={v => d.update("filter", v)} /></Grid>
      </Section>

      <Section title="Temperature curve" aside={<span class="muted small">°C → % for fans using this sensor</span>}>
        <CurveEditor points={s.temp_map} onChange={p => d.update("temp_map", p)}
          xDomain={tempDomain(s.temp_map, live?.temperature)} yDomain={[0, 100]} xLabel="Temperature" yLabel="Output"
          xUnit="°C" yUnit="%" xStep={0.5} live={live?.temperature} />
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}
