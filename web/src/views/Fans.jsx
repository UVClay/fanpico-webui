import { useStore } from "../store.js";
import { ApplyBar, FilterField, Grid, Num, Section, Select, Seg, Text, useDraft, Checks } from "../components.jsx";
import { CurveEditor } from "../curve.jsx";
import { PWM_SOURCES, RPM_MODES, TACHO_SOURCES } from "../schema.js";

export function ItemTabs({ kind, items, current, label }) {
  return (
    <nav class="itemtabs" aria-label={label}>
      {items.map(it => (
        <a href={`#/${kind}/${it.id}`} aria-current={it.id === current ? "page" : undefined}>
          <span class="mono muted">{it.id + 1}</span> {it.name}
        </a>
      ))}
    </nav>
  );
}

function sourceOptions(cfg, type) {
  const list = { mbfan: cfg.mbfans, sensor: cfg.sensors, vsensor: cfg.vsensors, fan: cfg.fans }[type] || [];
  return list.map(x => [x.id, `${x.id + 1}. ${x.name}`]);
}

function liveInput(status, f) {
  if (!status) return null;
  const id = f.source_id;
  switch (f.source_type) {
    case "fixed": return id;
    case "mbfan": return status.mbfans[id]?.duty;
    case "sensor": return status.sensors[id]?.duty;
    case "vsensor": return status.vsensors[id]?.duty;
    case "fan": return status.fans[id]?.duty;
  }
  return null;
}

export function Fans({ id }) {
  const { config, status } = useStore();
  const fid = Number.isInteger(id) ? id : 0;
  const d = useDraft("fans", fid);
  if (!config || !d.original) return <p class="muted">Loading…</p>;
  const f = d.draft;
  const live = status?.fans?.[fid];
  const input = liveInput(status, f);
  const srcLink = { mbfan: "mbfans", sensor: "sensors", vsensor: "vsensors", fan: "fans" }[f.source_type];

  return (
    <div class="stack">
      <ItemTabs kind="fans" items={config.fans} current={fid} label="Fans" />

      <header class="item-head">
        <div>
          <h1>{d.original.name}</h1>
          <p class="muted">Fan output {fid + 1}{live ? <> · <span class="mono">{live.rpm} rpm</span> at <span class="mono">{live.duty}%</span></> : null}</p>
        </div>
      </header>

      <Section title="General">
        <Grid>
          <Text label="Name" value={f.name} maxLength={63} onInput={v => d.update("name", v)} />
        </Grid>
      </Section>

      <Section title="What controls this fan">
        <Seg label="Source type" value={f.source_type} options={PWM_SOURCES}
          onChange={v => { d.update("source_type", v); d.update("source_id", v === "fixed" ? 50 : 0); }} />
        <Grid>
          {f.source_type === "fixed"
            ? <Num label="Fixed speed" unit="%" min={0} max={100} value={f.source_id} onInput={v => d.update("source_id", v)} />
            : <Select label="Source" value={f.source_id} options={sourceOptions(config, f.source_type)} onChange={v => d.update("source_id", v)}
                hint={srcLink && <a href={`#/${srcLink}/${f.source_id}`}>Edit this source →</a>} />}
        </Grid>
        {(f.source_type === "sensor" || f.source_type === "vsensor") && (
          <p class="note">The sensor's own curve turns temperature into a percentage. The curve below then maps that percentage to this fan's output.</p>
        )}
      </Section>

      <Section title="Response curve" aside={<span class="muted small">input % → output %</span>}>
        <CurveEditor points={f.pwm_map} onChange={p => d.update("pwm_map", p)}
          xDomain={[0, 100]} yDomain={[0, 100]} xLabel="Input" yLabel="Output" xUnit="%" yUnit="%" live={input} />
      </Section>

      <Section title="Output limits">
        <Grid>
          <Num label="Minimum" unit="%" min={0} max={100} value={f.min_pwm} onInput={v => d.update("min_pwm", v)} hint="Never run slower than this." />
          <Num label="Maximum" unit="%" min={0} max={100} value={f.max_pwm} onInput={v => d.update("max_pwm", v)} />
          <Num label="Coefficient" step={0.01} min={0} value={f.pwm_coefficient} onInput={v => d.update("pwm_coefficient", v)} hint="Multiplier applied after the curve." />
          <Num label="PWM hysteresis" unit="%" step={0.1} min={0} value={f.pwm_hyst} onInput={v => d.update("pwm_hyst", v)} />
        </Grid>
      </Section>

      <Section title="Tachometer">
        <Seg label="RPM signal" value={f.rpm_mode} options={RPM_MODES} onChange={v => d.update("rpm_mode", v)} small />
        <Grid>
          <Num label="Pulses per revolution" min={1} max={8} value={f.rpm_factor} onInput={v => d.update("rpm_factor", v)} hint="Most PC fans send 2." />
          <Num label="Tach hysteresis" unit="%" step={0.1} min={0} value={f.tach_hyst} onInput={v => d.update("tach_hyst", v)} />
          {f.rpm_mode === "lra" && <>
            <Num label="LRA low" unit="rpm" min={0} value={f.lra_low} onInput={v => d.update("lra_low", v)} />
            <Num label="LRA high" unit="rpm" min={0} value={f.lra_high} onInput={v => d.update("lra_high", v)} />
          </>}
          <FilterField value={f.filter} onChange={v => d.update("filter", v)} />
        </Grid>
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}

export function MbFans({ id }) {
  const { config, status } = useStore();
  const mid = Number.isInteger(id) ? id : 0;
  const d = useDraft("mbfans", mid);
  if (!config || !d.original) return <p class="muted">Loading…</p>;
  const m = d.draft;
  const live = status?.mbfans?.[mid];
  const fanOpts = config.fans.map(x => [x.id + 1, x.name]);
  const maxRpm = Math.max(1000, ...(m.rpm_map || []).map(p => p[0]), ...(m.rpm_map || []).map(p => p[1]));

  let input = null;
  if (status) {
    if (m.source_type === "fixed") input = m.source_id;
    else if (m.source_type === "fan") input = status.fans[m.source_id]?.rpm;
    else {
      const vals = (m.sources || []).map(n => status.fans[n - 1]?.rpm).filter(v => v != null);
      if (vals.length) input = m.source_type === "min" ? Math.min(...vals) : m.source_type === "max" ? Math.max(...vals) : vals.reduce((a, b) => a + b, 0) / vals.length;
    }
  }

  return (
    <div class="stack">
      <ItemTabs kind="mbfans" items={config.mbfans} current={mid} label="Motherboard inputs" />
      <header class="item-head">
        <div>
          <h1>{d.original.name}</h1>
          <p class="muted">Motherboard fan header {mid + 1}{live ? <> · host asks <span class="mono">{live.duty}%</span>, reporting <span class="mono">{live.rpm} rpm</span></> : null}</p>
        </div>
      </header>

      <Section title="General">
        <Grid><Text label="Name" value={m.name} maxLength={63} onInput={v => d.update("name", v)} /></Grid>
      </Section>

      <Section title="Tach signal sent to the motherboard">
        <Seg label="Source type" value={m.source_type} options={TACHO_SOURCES}
          onChange={v => { d.update("source_type", v); d.update("source_id", v === "fixed" ? 1000 : 0); if (["min","max","avg"].includes(v) && !m.sources?.length) d.update("sources", [1]); }} />
        <Grid>
          {m.source_type === "fixed" && <Num label="Fixed speed" unit="rpm" min={0} max={50000} value={m.source_id} onInput={v => d.update("source_id", v)} />}
          {m.source_type === "fan" && <Select label="Fan" value={m.source_id} options={config.fans.map(x => [x.id, `${x.id + 1}. ${x.name}`])} onChange={v => d.update("source_id", v)} />}
        </Grid>
        {["min", "max", "avg"].includes(m.source_type) && (
          <Checks label="Fans" options={fanOpts} value={m.sources} onChange={v => d.update("sources", v)} />
        )}
      </Section>

      <Section title="RPM mapping" aside={<span class="muted small">fan rpm → reported rpm</span>}>
        <CurveEditor points={m.rpm_map} onChange={p => d.update("rpm_map", p)}
          xDomain={[0, Math.ceil(maxRpm / 1000) * 1000]} yDomain={[0, Math.ceil(maxRpm / 1000) * 1000]}
          xLabel="Measured" yLabel="Reported" xUnit="rpm" yUnit="rpm" xStep={10} yStep={10} live={input} />
      </Section>

      <Section title="Limits and signal">
        <Grid>
          <Num label="Minimum" unit="rpm" min={0} value={m.min_rpm} onInput={v => d.update("min_rpm", v)} />
          <Num label="Maximum" unit="rpm" min={0} value={m.max_rpm} onInput={v => d.update("max_rpm", v)} />
          <Num label="Coefficient" step={0.01} min={0} value={m.rpm_coefficient} onInput={v => d.update("rpm_coefficient", v)} />
          <Num label="Pulses per revolution" min={1} max={8} value={m.rpm_factor} onInput={v => d.update("rpm_factor", v)} />
          <FilterField value={m.filter} onChange={v => d.update("filter", v)} />
        </Grid>
        <Seg label="Signal type" value={m.rpm_mode} options={RPM_MODES} onChange={v => d.update("rpm_mode", v)} small />
        {m.rpm_mode === "lra" && (
          <Grid>
            <Num label="LRA threshold" unit="rpm" min={0} value={m.lra_treshold} onInput={v => d.update("lra_treshold", v)} />
            <Select label="LRA polarity" value={m.lra_invert ? 1 : 0} options={[[0, "Normal"], [1, "Inverted"]]} onChange={v => d.update("lra_invert", v)} />
          </Grid>
        )}
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}
