// Option lists mirroring upstream firmware semantics (src/config.c, commands.md).

export const PWM_SOURCES = [
  ["fixed", "Fixed"], ["mbfan", "MB fan"], ["sensor", "Sensor"], ["vsensor", "Virtual sensor"], ["fan", "Other fan"],
];
export const TACHO_SOURCES = [
  ["fixed", "Fixed RPM"], ["fan", "Fan"], ["min", "Slowest of"], ["max", "Fastest of"], ["avg", "Average of"],
];
export const VS_MODES = [
  ["manual", "Manual"], ["max", "Max of"], ["min", "Min of"], ["avg", "Average of"], ["delta", "Delta"],
  ["onewire", "1-Wire"], ["i2c", "I²C"],
];
export const RPM_MODES = [["tacho", "Tachometer"], ["lra", "Locked rotor alarm"]];
export const FILTERS = [["none", "None"], ["lossypeak", "Lossy peak"], ["sma", "Moving average"]];
export const SENSOR_TYPES = [[0, "Internal (RP2 die)"], [1, "Thermistor"]];
export const I2C_TYPES = ["ADT7410","AHT1x","AHT2x","AM2320","AS621x","BMP180","BMP280","DPS310","HDC302x","HTS221",
  "HTU21D","HTU31D","LPSxx","MCP9808","MPL115A2","MPL3115A2","MS5611","MS8607","PCT2075","SHTC3","SHT3x","SHT4x",
  "SI7021","STTS22H","TC74","TMP102","TMP117"];
export const LED_MODES = [[0, "Slow blink"], [1, "Always on"], [2, "Off"]];
export const LOG_LEVELS = [[0,"Emergency"],[1,"Alert"],[2,"Critical"],[3,"Error"],[4,"Warning"],[5,"Notice"],[6,"Info"],[7,"Debug"]];
export const WIFI_AUTH = ["default", "WPA3_WPA2", "WPA3", "WPA2", "WPA2_WPA", "WPA", "OPEN"];
export const WIFI_MODES = [[0, "Asynchronous (default)"], [1, "Synchronous"]];

export const kindLabel = { fans: "Fan", mbfans: "MB fan", sensors: "Sensor", vsensors: "Virtual sensor" };

// Human description of what drives a fan / mbfan.
export function fanSourceText(f, cfg) {
  const id = f.source_id;
  switch (f.source_type) {
    case "fixed": return `Fixed ${id}%`;
    case "mbfan": return `← ${cfg?.mbfans?.[id]?.name || `MB fan ${id + 1}`}`;
    case "sensor": return `← ${cfg?.sensors?.[id]?.name || `Sensor ${id + 1}`}`;
    case "vsensor": return `← ${cfg?.vsensors?.[id]?.name || `Virtual ${id + 1}`}`;
    case "fan": return `← ${cfg?.fans?.[id]?.name || `Fan ${id + 1}`}`;
  }
  return f.source_type;
}
export function mbSourceText(m, cfg) {
  const id = m.source_id;
  if (m.source_type === "fixed") return `Fixed ${id} rpm`;
  if (m.source_type === "fan") return `← ${cfg?.fans?.[id]?.name || `Fan ${id + 1}`}`;
  const n = (m.sources || []).length;
  return `${m.source_type} of ${n} fan${n === 1 ? "" : "s"}`;
}

// Bitmask strings ("1-4,6") <-> sets, 1-based like upstream.
export function maskToSet(str) {
  const s = new Set();
  (str || "").split(",").forEach(part => {
    const [a, b] = part.split("-").map(x => parseInt(x, 10));
    if (!isNaN(a)) for (let i = a; i <= (isNaN(b) ? a : b); i++) s.add(i);
  });
  return s;
}
export function setToMask(set) {
  return [...set].sort((a, b) => a - b).join(",");
}
