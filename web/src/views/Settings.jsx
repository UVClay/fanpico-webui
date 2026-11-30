import { useEffect, useState } from "preact/hooks";
import { useStore, set, toast } from "../store.js";
import { api } from "../api.js";
import { ApplyBar, Checks, Grid, Num, Section, Select, Text, Toggle, useDraft, Modal } from "../components.jsx";
import { LED_MODES, LOG_LEVELS, WIFI_AUTH, WIFI_MODES, maskToSet, setToMask } from "../schema.js";

const NET_KEYS = ["hostname", "wifi_ssid", "wifi_passwd", "wifi_country", "wifi_auth_mode", "wifi_mode", "ip", "netmask",
  "gateway", "dns_servers", "ntp_active", "ntp_servers", "syslog_active", "syslog_server", "timezone",
  "http_active", "http_port", "https_port"];

const listStr = a => (a || []).join(", ");
const strList = s => s.split(/[,\s]+/).map(x => x.trim()).filter(Boolean);


function CommandButton({ label, command, hint }) {
  const [out, setOut] = useState(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try { const r = await api.command(command); setOut(r.output || "(no output)"); }
    catch (e) { toast(e.message, "err"); }
    finally { setBusy(false); }
  }
  return (
    <div class="field wide">
      <div class="row wrap"><button type="button" onClick={run} disabled={busy}>{busy ? "Scanning…" : label}</button>{hint && <span class="hint">{hint}</span>}</div>
      {out != null && <pre class="console">{out}</pre>}
    </div>
  );
}

function TlsFiles() {
  const [st, setSt] = useState(null);
  useEffect(() => { api.tls().then(setSt).catch(() => {}); }, []);
  async function upload(type, e) {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!f) return;
    try { setSt(await api.tlsSet(type, await f.text())); toast(`${type === "cert" ? "Certificate" : "Private key"} installed. Reboot to use it.`); set({ rebootRequired: true }); }
    catch (err) { toast(err.message, "err"); }
  }
  async function remove(type) {
    try { setSt(await api.tlsDelete(type)); toast("Removed"); set({ rebootRequired: true }); }
    catch (err) { toast(err.message, "err"); }
  }
  if (!st) return null;
  if (!st.tls) return <p class="muted">This firmware was built without TLS support.</p>;
  const Row = ({ type, label, has }) => (
    <div class="actions">
      <div><b>{label}</b><p class="muted small">{has ? "Installed." : "Not installed."} PEM format.</p></div>
      <div class="row">
        {has && <button type="button" class="ghost" onClick={() => remove(type)}>Remove</button>}
        <label class="button">{has ? "Replace" : "Upload"}<input type="file" accept=".pem,.crt,.key,.cer,text/plain" hidden onChange={e => upload(type, e)} /></label>
      </div>
    </div>
  );
  return (
    <>
      <Row type="cert" label="Certificate" has={st.cert} />
      <Row type="key" label="Private key" has={st.key} />
      <p class="note">HTTPS and MQTT over TLS use these. The private key can be written but never read back.</p>
    </>
  );
}

function SetClock({ info }) {
  async function setNow() {
    const d = new Date(), p = n => String(n).padStart(2, "0");
    const s = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
    try { const r = await api.command(`SYS:TIME ${s}`); if (r.status) throw new Error("Device rejected the time"); toast(`Clock set to ${s}`); }
    catch (e) { toast(e.message, "err"); }
  }
  return (
    <div class="actions">
      <div><b>Clock</b><p class="muted small">{info?.time_str ? <>Device time: <span class="mono">{info.time_str}</span></> : "Device clock not set."} Without NTP the clock resets on reboot.</p></div>
      <button type="button" onClick={setNow}>Set from this browser</button>
    </div>
  );
}

function ApiKeys() {
  const [keys, setKeys] = useState(null);
  const [name, setName] = useState(""), [scope, setScope] = useState("vsensor");
  const [created, setCreated] = useState(null);
  const load = () => api.keys().then(r => setKeys(r.keys)).catch(e => e.status !== 401 && toast(e.message, "err"));
  async function create(e) {
    e.preventDefault();
    try { const r = await api.keyCreate(name || "key", scope); setCreated(r.key); setName(""); load(); }
    catch (err) { toast(err.message, "err"); }
  }
  async function remove(k) {
    try { await api.keyDelete(k.id); toast(`Deleted "${k.name}"`); load(); }
    catch (err) { toast(err.message, "err"); }
  }
  if (keys == null) {
    return (
      <div class="actions">
        <div><b>API keys</b><p class="muted small">Long-lived keys for Home Assistant and scripts.</p></div>
        <button type="button" onClick={load}>Manage keys</button>
      </div>
    );
  }
  return (
    <div class="panel" style={{ padding: "12px 14px", display: "grid", gap: "12px" }}>
      <b>API keys</b>
      {keys.length ? (
        <table><thead><tr><th>Name</th><th>Key</th><th>Access</th><th /></tr></thead><tbody>
          {keys.map(k => <tr><td>{k.name}</td><td class="mono">{k.prefix}…</td><td>{k.scope === "vsensor" ? "Push sensor values only" : "Full"}</td>
            <td class="num"><button type="button" class="ghost small danger" onClick={() => remove(k)}>Delete</button></td></tr>)}
        </tbody></table>
      ) : <p class="muted small">No keys yet.</p>}
      <form class="row wrap" onSubmit={create}>
        <input style={{ maxWidth: "14em" }} placeholder="Name, e.g. home-assistant" aria-label="Key name" value={name} maxLength={31} onInput={e => setName(e.currentTarget.value)} />
        <select style={{ maxWidth: "16em" }} aria-label="Access" value={scope} onChange={e => setScope(e.currentTarget.value)}>
          <option value="vsensor">Push sensor values only</option>
          <option value="full">Full access</option>
        </select>
        <button class="primary">Create key</button>
      </form>
      <p class="muted small">Send as <code>Authorization: Bearer &lt;key&gt;</code>. "Push sensor values only" keys can call <code>POST /api/vsensor/&lt;n&gt;</code> and nothing else.</p>
      {created && (
        <Modal title="New API key" onClose={() => setCreated(null)}>
          <p>Copy it now. It won't be shown again.</p>
          <input class="mono" readOnly value={created} onFocus={e => e.currentTarget.select()} aria-label="API key" />
          <div class="row end" style={{ marginTop: "12px" }}>
            <button type="button" onClick={() => navigator.clipboard?.writeText(created).then(() => toast("Copied"))}>Copy</button>
            <button type="button" class="primary" onClick={() => setCreated(null)}>Done</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function Network() {
  const d = useDraft(null, null, NET_KEYS);
  const info = useStore(s => s.info);
  if (!d.original) return <p class="muted">Loading…</p>;
  const c = d.draft;
  const n = info?.network;
  const isStatic = c.ip && c.ip !== "0.0.0.0";

  return (
    <div class="stack">
      <header class="item-head"><div><h1>Network</h1>
        <p class="muted">{n ? <>{n.status} · <span class="mono">{n.ip}</span> · {n.hostname} · <span class="mono">{n.mac}</span></> : "No network status"}</p></div></header>
      <p class="note">Network changes take effect after saving and rebooting.</p>

      <Section title="Wi-Fi">
        <Grid>
          <Text label="Network (SSID)" value={c.wifi_ssid} onInput={v => d.update("wifi_ssid", v)} />
          <Text label="Password" type="password" value={c.wifi_passwd} onInput={v => d.update("wifi_passwd", v)} hint="Leave as is to keep the current password." />
          <Text label="Country code" mono maxLength={3} value={c.wifi_country} onInput={v => d.update("wifi_country", v.toUpperCase())} hint="Two letters, e.g. US. XX = worldwide." />
          <Select label="Security" value={c.wifi_auth_mode || "default"} options={WIFI_AUTH} onChange={v => d.update("wifi_auth_mode", v)} />
          <Select label="Connect mode" value={c.wifi_mode ?? 0} options={WIFI_MODES} onChange={v => d.update("wifi_mode", v)} />
          <Text label="Hostname" mono value={c.hostname} onInput={v => d.update("hostname", v)} />
        </Grid>
      </Section>

      <Section title="Addressing">
        <Toggle label="Static IP address" value={isStatic} onChange={on => {
          if (on) { d.update("ip", n?.ip || "192.168.1.50"); d.update("netmask", n?.netmask || "255.255.255.0"); d.update("gateway", n?.gateway || ""); }
          else { d.update("ip", "0.0.0.0"); d.update("netmask", "0.0.0.0"); d.update("gateway", "0.0.0.0"); }
        }} hint="Off = DHCP." />
        {isStatic && (
          <Grid>
            <Text label="IP address" mono value={c.ip} onInput={v => d.update("ip", v)} />
            <Text label="Netmask" mono value={c.netmask} onInput={v => d.update("netmask", v)} />
            <Text label="Gateway" mono value={c.gateway} onInput={v => d.update("gateway", v)} />
            <Text label="DNS servers" mono value={listStr(c.dns_servers)} onInput={v => d.update("dns_servers", strList(v))} hint="Comma separated." />
          </Grid>
        )}
      </Section>

      <Section title="Time and logging">
        <Grid>
          <Toggle label="NTP time sync" value={c.ntp_active} onChange={v => d.update("ntp_active", v ? 1 : 0)} />
          {!!c.ntp_active && <Text label="NTP servers" mono value={listStr(c.ntp_servers)} onInput={v => d.update("ntp_servers", strList(v))} hint="Blank = from DHCP." />}
          <Text label="Timezone (POSIX TZ)" mono value={c.timezone} onInput={v => d.update("timezone", v)} hint="e.g. PST8PDT,M3.2.0,M11.1.0" />
          <Toggle label="Remote syslog" value={c.syslog_active} onChange={v => d.update("syslog_active", v ? 1 : 0)} />
          {!!c.syslog_active && <Text label="Syslog server" mono value={c.syslog_server} onInput={v => d.update("syslog_server", v)} />}
        </Grid>
      </Section>

      <Section title="Clock"><SetClock info={info} /></Section>

      <Section title="TLS certificate"><TlsFiles /></Section>

      <Section title="Web server">
        <Grid>
          <Num label="HTTP port" min={1} max={65535} value={c.http_port || 80} onInput={v => d.update("http_port", v)} />
          <Num label="HTTPS port" min={1} max={65535} value={c.https_port || 443} onInput={v => d.update("https_port", v)} hint="Needs a TLS certificate installed." />
        </Grid>
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}

const MQTT_KEYS = ["mqtt_server", "mqtt_port", "mqtt_tls", "mqtt_user", "mqtt_pass", "mqtt_allow_scpi", "mqtt_ha_discovery_prefix",
  "mqtt_status_topic", "mqtt_status_interval", "mqtt_cmd_topic", "mqtt_resp_topic",
  "mqtt_temp_topic", "mqtt_temp_mask", "mqtt_temp_interval", "mqtt_vtemp_topic", "mqtt_vtemp_mask",
  "mqtt_vhumidity_topic", "mqtt_vhumidity_mask", "mqtt_vpressure_topic", "mqtt_vpressure_mask", "mqtt_vsensor_interval",
  "mqtt_fan_rpm_topic", "mqtt_fan_rpm_mask", "mqtt_rpm_interval", "mqtt_fan_duty_topic", "mqtt_fan_duty_mask", "mqtt_duty_interval",
  "mqtt_mbfan_rpm_topic", "mqtt_mbfan_rpm_mask", "mqtt_mbfan_duty_topic", "mqtt_mbfan_duty_mask",
  "snmp_active", "snmp_community", "snmp_community_write", "snmp_contact", "snmp_location",
  "snmp_community_trap", "snmp_trap_dst", "snmp_auth_traps"];

function MaskField({ label, d, k, items }) {
  const sel = maskToSet(d.draft[k]);
  return <Checks label={label} options={items.map(x => [x.id + 1, x.name])} value={[...sel]} onChange={v => d.update(k, setToMask(v))} />;
}

function TopicRow({ d, label, topic, mask, items, hint }) {
  return (
    <>
      <Text label={`${label} topic`} mono wide value={d.draft[topic]} onInput={v => d.update(topic, v)} hint={hint} />
      {mask && items && <MaskField label={`${label}: publish for`} d={d} k={mask} items={items} />}
    </>
  );
}

export function Integrations() {
  const d = useDraft(null, null, MQTT_KEYS);
  const config = useStore(s => s.config);
  if (!d.original || !config) return <p class="muted">Loading…</p>;
  const c = d.draft;

  return (
    <div class="stack">
      <header class="item-head"><div><h1>Integrations</h1><p class="muted">MQTT (with Home Assistant discovery) and SNMP. Changes apply after a reboot.</p></div></header>

      <Section title="MQTT broker">
        <Grid>
          <Text label="Server" mono value={c.mqtt_server} onInput={v => d.update("mqtt_server", v)} hint="Blank = MQTT off." />
          <Num label="Port" min={1} max={65535} value={c.mqtt_port || (c.mqtt_tls ? 8883 : 1883)} onInput={v => d.update("mqtt_port", v)} />
          <Text label="Username" value={c.mqtt_user} onInput={v => d.update("mqtt_user", v)} />
          <Text label="Password" type="password" value={c.mqtt_pass} onInput={v => d.update("mqtt_pass", v)} />
          <Toggle label="Use TLS" value={c.mqtt_tls} onChange={v => d.update("mqtt_tls", v ? 1 : 0)} />
          <Text label="Home Assistant discovery prefix" mono value={c.mqtt_ha_discovery_prefix} onInput={v => d.update("mqtt_ha_discovery_prefix", v)} hint="Usually homeassistant. Blank = off." />
        </Grid>
      </Section>

      <Section title="Status and commands">
        <Grid min={260}>
          <TopicRow d={d} label="Status" topic="mqtt_status_topic" />
          <Num label="Status interval" unit="s" min={0} value={c.mqtt_status_interval} onInput={v => d.update("mqtt_status_interval", v)} />
          <TopicRow d={d} label="Command" topic="mqtt_cmd_topic" />
          <TopicRow d={d} label="Response" topic="mqtt_resp_topic" />
          <Toggle label="Accept commands over MQTT" value={c.mqtt_allow_scpi} onChange={v => d.update("mqtt_allow_scpi", v ? 1 : 0)} />
        </Grid>
      </Section>

      <Section title="Published values" aside={<span class="muted small">Topics may use %d for the item number</span>}>
        <Grid min={260}>
          <TopicRow d={d} label="Sensor temperature" topic="mqtt_temp_topic" mask="mqtt_temp_mask" items={config.sensors} />
          <Num label="Sensor interval" unit="s" min={0} value={c.mqtt_temp_interval} onInput={v => d.update("mqtt_temp_interval", v)} />
          <TopicRow d={d} label="Virtual sensor temperature" topic="mqtt_vtemp_topic" mask="mqtt_vtemp_mask" items={config.vsensors} />
          <TopicRow d={d} label="Virtual sensor humidity" topic="mqtt_vhumidity_topic" mask="mqtt_vhumidity_mask" items={config.vsensors} />
          <TopicRow d={d} label="Virtual sensor pressure" topic="mqtt_vpressure_topic" mask="mqtt_vpressure_mask" items={config.vsensors} />
          <Num label="Virtual sensor interval" unit="s" min={0} value={c.mqtt_vsensor_interval} onInput={v => d.update("mqtt_vsensor_interval", v)} />
          <TopicRow d={d} label="Fan RPM" topic="mqtt_fan_rpm_topic" mask="mqtt_fan_rpm_mask" items={config.fans} />
          <TopicRow d={d} label="MB fan RPM" topic="mqtt_mbfan_rpm_topic" mask="mqtt_mbfan_rpm_mask" items={config.mbfans} />
          <Num label="RPM interval" unit="s" min={0} value={c.mqtt_rpm_interval} onInput={v => d.update("mqtt_rpm_interval", v)} />
          <TopicRow d={d} label="Fan duty" topic="mqtt_fan_duty_topic" mask="mqtt_fan_duty_mask" items={config.fans} />
          <TopicRow d={d} label="MB fan duty" topic="mqtt_mbfan_duty_topic" mask="mqtt_mbfan_duty_mask" items={config.mbfans} />
          <Num label="Duty interval" unit="s" min={0} value={c.mqtt_duty_interval} onInput={v => d.update("mqtt_duty_interval", v)} />
        </Grid>
      </Section>

      <Section title="SNMP">
        <Toggle label="SNMP agent" value={c.snmp_active} onChange={v => d.update("snmp_active", v ? 1 : 0)} />
        {!!c.snmp_active && (
          <Grid>
            <Text label="Read community" mono value={c.snmp_community} onInput={v => d.update("snmp_community", v)} />
            <Text label="Write community" mono type="password" value={c.snmp_community_write} onInput={v => d.update("snmp_community_write", v)} />
            <Text label="Contact" value={c.snmp_contact} onInput={v => d.update("snmp_contact", v)} />
            <Text label="Location" value={c.snmp_location} onInput={v => d.update("snmp_location", v)} />
            <Text label="Trap community" mono value={c.snmp_community_trap} onInput={v => d.update("snmp_community_trap", v)} />
            <Text label="Trap destination" mono value={c.snmp_trap_dst} onInput={v => d.update("snmp_trap_dst", v)} />
            <Toggle label="Authentication traps" value={c.snmp_auth_traps} onChange={v => d.update("snmp_auth_traps", v ? 1 : 0)} />
          </Grid>
        )}
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}

const HW_KEYS = ["name", "display_type", "display_theme", "display_logo", "display_layout_r", "led_mode", "spi_active",
  "serial_active", "onewire_active", "i2c_speed", "adc_vref", "log_level", "syslog_level", "debug"];

export function Hardware() {
  const d = useDraft(null, null, HW_KEYS);
  if (!d.original) return <p class="muted">Loading…</p>;
  const c = d.draft;
  return (
    <div class="stack">
      <header class="item-head"><div><h1>Hardware</h1><p class="muted">Display, buses and indicators. Most of these apply after a reboot.</p></div></header>

      <Section title="Device">
        <Grid>
          <Text label="Device name" value={c.name} onInput={v => d.update("name", v)} hint="Shown on the display and in MQTT." />
          <Select label="Status LED" value={c.led_mode ?? 0} options={LED_MODES} onChange={v => d.update("led_mode", v)} />
        </Grid>
      </Section>

      <Section title="Display">
        <Grid>
          <Text label="Display options" mono wide value={c.display_type} onInput={v => d.update("display_type", v)}
            hint="Comma separated: default, none, 128x64, 128x128, 132x64, flip, invert, brightness=50, rotate=90, swapcolors, spifreq=48, 16bit" />
          <Text label="LCD theme" mono value={c.display_theme} onInput={v => d.update("display_theme", v)} hint="default or custom" />
          <Text label="LCD boot logo" mono value={c.display_logo} onInput={v => d.update("display_logo", v)} hint="default or custom" />
          <Text label="OLED right column layout" mono wide value={c.display_layout_r} onInput={v => d.update("display_layout_r", v)}
            hint="Rows like M1,M2,-,S1,S2,V1 (M=MB fan, S=sensor, V=virtual, - = line, Ltext = label). Blank = default." />
        </Grid>
      </Section>

      <Section title="Buses">
        <Grid>
          <Toggle label="SPI (LCD / expansion)" value={c.spi_active} onChange={v => d.update("spi_active", v ? 1 : 0)} />
          <Toggle label="Serial console (UART)" value={c.serial_active} onChange={v => d.update("serial_active", v ? 1 : 0)} />
          <Toggle label="1-Wire bus" value={c.onewire_active} onChange={v => d.update("onewire_active", v ? 1 : 0)} />
          <Num label="I²C speed" unit="Hz" min={0} step={1000} value={c.i2c_speed} onInput={v => d.update("i2c_speed", v)} hint="0 = I²C off. 100000 or 400000 typical." />
          <Num label="ADC reference" unit="V" step={0.0001} value={c.adc_vref} onInput={v => d.update("adc_vref", v)} />
          <CommandButton label="Scan I²C bus" command="SYS:I2C:SCAN?" hint="Lists devices found on the I²C bus." />
          {!!d.original.onewire_active && <CommandButton label="List 1-Wire sensors" command="SYS:ONEWIRE:SENSORS?" />}
        </Grid>
      </Section>

      <Section title="Logging">
        <Grid>
          <Select label="Console log level" value={c.log_level ?? 4} options={LOG_LEVELS} onChange={v => d.update("log_level", v)} />
          <Select label="Syslog level" value={c.syslog_level ?? 4} options={LOG_LEVELS} onChange={v => d.update("syslog_level", v)} />
          <Num label="Debug level" min={0} max={3} value={c.debug ?? 0} onInput={v => d.update("debug", v)} />
        </Grid>
      </Section>

      <ApplyBar d={d} />
    </div>
  );
}

function PasswordForm({ onDone }) {
  const [old, setOld] = useState(""), [pw, setPw] = useState(""), [pw2, setPw2] = useState("");
  async function submit(e) {
    e.preventDefault();
    if (pw !== pw2) return toast("Passwords don't match", "err");
    try { await api.password(old, pw); toast("Password changed"); onDone(); }
    catch (err) { toast(err.message, "err"); }
  }
  return (
    <form onSubmit={submit} class="stack-sm">
      <Text label="Current password" type="password" value={old} onInput={setOld} />
      <Text label="New password" type="password" value={pw} onInput={setPw} hint="6 to 64 characters." />
      <Text label="Repeat new password" type="password" value={pw2} onInput={setPw2} />
      <div class="row end"><button type="button" class="ghost" onClick={onDone}>Cancel</button><button class="primary">Change</button></div>
    </form>
  );
}

export function System() {
  const { info, config, unsaved } = useStore();
  const [pwOpen, setPwOpen] = useState(false);
  const [confirm, setConfirm] = useState(null);

  async function act(fn, msg, after) {
    try {
      const r = await fn();
      if (msg) toast(msg);
      after?.(r);
    } catch (e) { toast(e.message, "err"); }
  }
  const reload = async () => set({ config: await api.config() });

  function download() {
    api.config().then(c => {
      const blob = new Blob([JSON.stringify(c, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `fanpico-${(c.name || "config").replace(/\W+/g, "-")}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  }
  function upload(e) {
    const file = e.currentTarget.files?.[0];
    if (!file) return;
    file.text().then(t => {
      let json;
      try { json = JSON.parse(t); } catch { return toast("That file isn't valid JSON", "err"); }
      act(() => api.replace(json), "Configuration loaded. Save to keep it.", async () => { await reload(); set({ unsaved: true, rebootRequired: true }); });
    });
    e.currentTarget.value = "";
  }

  const mem = info?.memory;
  return (
    <div class="stack">
      <header class="item-head"><div><h1>System</h1>
        <p class="muted">{info ? <>FanPico-{info.model} · {info.mcu} · firmware <span class="mono">{info.version}</span> ({info.firmware})</> : ""}</p></div></header>

      <Section title="Configuration">
        <div class="actions">
          <div><b>Save to flash</b><p class="muted small">Changes apply live right away. Saving keeps them after a reboot.{unsaved ? " You have unsaved changes." : ""}</p></div>
          <button type="button" class="primary" onClick={() => act(api.save, "Saved to flash", () => set({ unsaved: false }))}>Save</button>
        </div>
        <div class="actions">
          <div><b>Revert to saved</b><p class="muted small">Throw away live changes and reload what's in flash.</p></div>
          <button type="button" onClick={() => act(api.revert, "Reverted to saved configuration", async () => { await reload(); set({ unsaved: false }); })}>Revert</button>
        </div>
        <div class="actions">
          <div><b>Backup</b><p class="muted small">Download the configuration as JSON. Passwords are left out.</p></div>
          <button type="button" onClick={download}>Download</button>
        </div>
        <div class="actions">
          <div><b>Restore</b><p class="muted small">Load a configuration file. It's applied live; save afterwards to keep it.</p></div>
          <label class="button">Choose file<input type="file" accept="application/json,.json" hidden onChange={upload} /></label>
        </div>
        <div class="actions">
          <div><b>Factory defaults</b><p class="muted small">Load the board's default configuration. Nothing is saved until you press Save.</p></div>
          <button type="button" class="danger" onClick={() => setConfirm({ title: "Load factory defaults?", body: "All settings, including Wi-Fi, go back to the board defaults. Nothing is written to flash until you save.", go: () => act(api.defaults, "Defaults loaded (not saved)", async () => { await reload(); set({ unsaved: true, rebootRequired: true }); }) })}>Load defaults</button>
        </div>
      </Section>

      <Section title="Device">
        <div class="actions">
          <div><b>Reboot</b><p class="muted small">Unsaved changes are lost.</p></div>
          <button type="button" onClick={() => setConfirm({ title: "Reboot now?", body: unsaved ? "You have unsaved changes. They'll be lost." : "The page reconnects on its own when the FanPico is back.", go: () => act(api.reboot, "Rebooting…", () => set({ rebootRequired: false, unsaved: false })) })}>Reboot</button>
        </div>
        <div class="actions">
          <div><b>Web password</b><p class="muted small">Needed to change settings from this page.</p></div>
          <button type="button" onClick={() => setPwOpen(true)}>Change password</button>
        </div>
        <ApiKeys />
        <div class="actions">
          <div><b>Sign out</b><p class="muted small">Forget this browser's session.</p></div>
          <button type="button" class="ghost" onClick={() => act(api.logout, "Signed out")}>Sign out</button>
        </div>
      </Section>

      {info && (
        <Section title="About">
          <div class="panel"><table class="kv"><tbody>
            <tr><th>Model</th><td>FanPico-{info.model} ({info.counts.fans} fans, {info.counts.mbfans} MB inputs, {info.counts.sensors} sensors)</td></tr>
            <tr><th>MCU</th><td>{info.mcu}{info.wifi ? " with Wi-Fi" : ""}</td></tr>
            <tr><th>Firmware</th><td class="mono">{info.version} {info.build}</td></tr>
            <tr><th>Uptime</th><td class="mono">{fmtUptime(info.uptime)}</td></tr>
            {info.time_str && <tr><th>Clock</th><td class="mono">{info.time_str}</td></tr>}
            {mem && <tr><th>Memory</th><td class="mono">{Math.round(mem.heap_free / 1024)} of {Math.round((mem.heap_total || mem.heap_free) / 1024)} KB heap free{mem.fs_size ? ` · flash fs ${Math.round(mem.fs_free / 1024)} of ${Math.round(mem.fs_size / 1024)} KB free` : ""}</td></tr>}
            <tr><th>Telnet / SSH</th><td>{info.features.telnet || info.features.ssh ? "enabled in this build" : "removed in this build"}</td></tr>
            <tr><th>Classic page</th><td><a href="/classic.shtml">/classic.shtml</a> · <a href="/status.json">/status.json</a> · <a href="/status.csv">/status.csv</a></td></tr>
          </tbody></table></div>
        </Section>
      )}

      {pwOpen && <Modal title="Change web password" onClose={() => setPwOpen(false)}><PasswordForm onDone={() => setPwOpen(false)} /></Modal>}
      {confirm && (
        <Modal title={confirm.title} onClose={() => setConfirm(null)}>
          <p>{confirm.body}</p>
          <div class="row end">
            <button type="button" class="ghost" onClick={() => setConfirm(null)}>Cancel</button>
            <button type="button" class="primary" onClick={() => { const g = confirm.go; setConfirm(null); g(); }}>Continue</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function fmtUptime(s) {
  if (s == null) return "–";
  const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
  return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m}m ${s % 60}s`;
}
