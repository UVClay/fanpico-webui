#!/usr/bin/env python3
"""Mock FanPico REST API for UI development (no hardware needed).

Implements the same endpoints and merge semantics as src/api/*.c, with a
simulated fan controller. Serves web/dist too, so `npm run build` output can
be tested as it would run on the device.

    python3 tools/mock_api.py [--port 8088] [--board 0804D] [--password secret]
"""

import argparse
import base64
import copy
import json
import math
import pathlib
import random
import secrets
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
SECRET_MASK = "********"
SECRET_KEYS = ["wifi_passwd", "mqtt_pass", "telnet_pwhash", "ssh_pwhash", "snmp_community_write"]
B64_KEYS = ["wifi_passwd", "mqtt_pass"]
REBOOT_KEYS = {"display_type", "display_theme", "display_logo", "display_layout_r", "spi_active", "serial_active",
               "onewire_active", "i2c_speed", "hostname", "wifi_country", "wifi_ssid", "wifi_passwd", "wifi_auth_mode",
               "wifi_mode", "dns_servers", "ip", "netmask", "gateway", "syslog_active", "syslog_server", "ntp_active",
               "ntp_servers", "mqtt_server", "mqtt_port", "mqtt_tls", "mqtt_user", "mqtt_pass", "mqtt_status_topic",
               "mqtt_cmd_topic", "mqtt_resp_topic", "mqtt_ha_discovery_prefix", "snmp_active", "snmp_community",
               "snmp_community_write", "snmp_community_trap", "snmp_trap_dst", "http_active", "http_port",
               "https_port", "timezone"}
INDEXED = {"fans", "mbfans", "sensors", "vsensors"}


def interp(points, x):
    if not points:
        return x
    if x <= points[0][0]:
        return points[0][1]
    for (x0, y0), (x1, y1) in zip(points, points[1:]):
        if x0 <= x <= x1:
            return y1 if x1 == x0 else y0 + (x - x0) * (y1 - y0) / (x1 - x0)
    return points[-1][1]


def normalize(cfg):
    """Fill in fields the firmware's config_to_json() always emits."""
    for f in cfg.get("fans", []):
        f.setdefault("filter", {"name": "none"})
        f.setdefault("rpm_mode", "tacho")
        f.setdefault("lra_low", 0); f.setdefault("lra_high", 0)
        f.setdefault("tach_hyst", 0.0); f.setdefault("pwm_hyst", 0.0)
    for m in cfg.get("mbfans", []):
        m.setdefault("filter", {"name": "none"})
        m.setdefault("rpm_mode", "tacho")
        m.setdefault("lra_treshold", 0)
    for s in cfg.get("sensors", []):
        s.setdefault("filter", {"name": "none"})
        s.setdefault("temp_offset", 0.0); s.setdefault("temp_coefficient", 1.0)
    for v in cfg.get("vsensors", []):
        v.setdefault("filter", {"name": "none"})
    defaults = {"name": "fanpico1", "display_type": "default", "display_theme": "default", "display_logo": "default",
                "display_layout_r": "", "timezone": "", "hostname": "", "wifi_ssid": "homelab", "wifi_passwd":
                base64.b64encode(b"hunter22").decode(), "wifi_country": "US", "wifi_auth_mode": "default",
                "wifi_mode": 0, "ntp_active": 1, "syslog_active": 0, "mqtt_server": "", "mqtt_port": 0,
                "mqtt_user": "", "mqtt_pass": "", "snmp_active": 0, "http_port": 80, "https_port": 443,
                "i2c_speed": 1000000, "adc_vref": 3.0, "log_level": 4, "syslog_level": 4, "onewire_active": 0}
    for k, v in defaults.items():
        cfg.setdefault(k, v)
    return cfg


class Device:
    def __init__(self, board, password):
        cfg = json.loads((ROOT / "src" / "boards" / f"{board}.json").read_text())
        self.board = board
        self.config = normalize(cfg)
        self.saved = copy.deepcopy(self.config)
        self.default = copy.deepcopy(self.config)
        self.pw = password
        self.tokens = set()
        self.boot = time.time()
        self.vtemp = {}
        self.rebooting_until = 0
        self.tls = {}
        self.keys = {}  # key -> {id,name,scope}

    # ---- simulation ----
    def status(self):
        t = time.time() - self.boot
        c = self.config
        temps = [32 + 6 * math.sin(t / 40 + i) + random.uniform(-.2, .2) for i in range(len(c["sensors"]))]
        sensors = [{"id": s["id"], "name": s["name"], "temperature": round(temps[i], 1),
                    "duty": round(interp(s.get("temp_map"), temps[i]), 1)} for i, s in enumerate(c["sensors"])]
        vs = []
        for v in c["vsensors"]:
            i = v["id"]
            mode = v.get("mode", "manual")
            age = None
            if mode == "manual":
                if i in self.vtemp:
                    val, ts = self.vtemp[i]
                    age = int(time.time() - ts)
                    if v.get("timeout", 30) and age > v.get("timeout", 30):
                        val = v.get("default_temp", 0)
                else:
                    val = v.get("default_temp", 0)
            elif mode in ("max", "min", "avg", "delta"):
                src = [temps[n - 1] if n <= 100 else 0 for n in v.get("sensors", [])] or [0]
                val = {"max": max, "min": min, "avg": lambda a: sum(a) / len(a),
                       "delta": lambda a: a[0] - (a[1] if len(a) > 1 else 0)}[mode](src)
            else:
                val = 24.0 + math.sin(t / 60)
            e = {"id": i, "name": v["name"], "mode": mode, "temperature": round(val, 1),
                 "duty": round(interp(v.get("temp_map"), val), 1)}
            if mode == "i2c":
                e["humidity"] = round(45 + 5 * math.sin(t / 90), 1)
            if age is not None:
                e["age"] = age
            vs.append(e)
        mb = []
        for m in c["mbfans"]:
            duty = 35 + 25 * math.sin(t / 30 + m["id"])
            mb.append({"id": m["id"], "name": m["name"], "duty": round(duty, 1), "frequency": 0, "rpm": 0,
                       "source_type": m["source_type"], "source_id": m["source_id"]})
        fans = []
        for f in c["fans"]:
            sid, st = f["source_id"], f["source_type"]
            inp = {"fixed": lambda: sid, "mbfan": lambda: mb[sid]["duty"] if sid < len(mb) else 0,
                   "sensor": lambda: sensors[sid]["duty"] if sid < len(sensors) else 0,
                   "vsensor": lambda: vs[sid]["duty"] if sid < len(vs) else 0,
                   "fan": lambda: 50}[st]()
            out = interp(f.get("pwm_map"), inp) * f.get("pwm_coefficient", 1)
            out = max(f.get("min_pwm", 0), min(f.get("max_pwm", 100), out))
            rpm = 0 if f["id"] == 7 else round(300 + out * 14 + random.uniform(-8, 8))
            fans.append({"id": f["id"], "name": f["name"], "rpm": rpm, "frequency": round(rpm * f.get("rpm_factor", 2) / 60, 2),
                         "duty": round(out, 1), "source_type": st, "source_id": sid})
        for m, e in zip(c["mbfans"], mb):
            src = m["source_type"]
            if src == "fixed":
                r = m["source_id"]
            elif src == "fan":
                r = fans[m["source_id"]]["rpm"]
            else:
                vals = [fans[n - 1]["rpm"] for n in m.get("sources", []) if n - 1 < len(fans)] or [0]
                r = {"min": min(vals), "max": max(vals), "avg": sum(vals) / len(vals)}[src]
            e["rpm"] = round(interp(m.get("rpm_map"), r))
            e["frequency"] = round(e["rpm"] * m.get("rpm_factor", 2) / 60, 2)
        out = {"uptime": int(t), "fans": fans, "mbfans": mb, "sensors": sensors, "vsensors": vs}
        if c.get("onewire_active"):
            out["onewire"] = [{"addr": "28ff641e8a16045c", "temperature": round(22 + math.sin(t / 50), 1)}]
        return out

    def info(self):
        c = self.config
        return {"firmware": "fanpico-webui", "version": "1.7.10", "build": "mock", "model": self.board,
                "mcu": "RP2350A", "wifi": True, "name": c.get("name", ""), "uptime": int(time.time() - self.boot),
                "watchdog_reboot": False, "time": int(time.time()), "time_str": time.strftime("%Y-%m-%d %H:%M:%S"),
                "counts": {"fans": len(c["fans"]), "mbfans": len(c["mbfans"]), "sensors": len(c["sensors"]),
                           "vsensors": len(c["vsensors"]), "map_points": 32, "vsensor_sources": 8},
                "memory": {"heap_used": 61234, "heap_free": 182000, "fs_size": 262144, "fs_free": 241664},
                "features": {"telnet": False, "ssh": False, "tls": True, "auth_configured": bool(self.pw)},
                "network": {"hostname": c.get("hostname") or "fanpico", "ip": "192.168.1.77", "netmask": "255.255.255.0",
                            "gateway": "192.168.1.1", "mac": "28:cd:c1:0a:bc:de", "status": "Link Up",
                            "ssid": c.get("wifi_ssid", ""), "up": True}}

    def masked(self):
        c = copy.deepcopy(self.config)
        for k in SECRET_KEYS:
            if k in c:
                c[k] = SECRET_MASK if c[k] else ""
        return c

    # ---- config semantics (mirror api_config.c) ----
    def merge(self, target, patch, top, flags):
        for k, v in patch.items():
            if top and k == "id":
                continue
            if isinstance(v, str) and v == SECRET_MASK:
                continue
            t = target.get(k)
            if top and k in REBOOT_KEYS and t != v:
                flags["reboot"] = True
            if v is None:
                target.pop(k, None)
                continue
            if top and k in INDEXED:
                if not isinstance(v, list) or not isinstance(t, list):
                    raise ValueError(f"'{k}' must be an array")
                for e in v:
                    if not isinstance(e, dict) or not isinstance(e.get("id"), (int, float)):
                        raise ValueError(f"'{k}' entries need numeric 'id'")
                    te = next((x for x in t if x.get("id") == e["id"]), None)
                    if te is None:
                        raise ValueError(f"{k} id {e['id']} does not exist")
                    self.merge(te, e, False, flags)
                continue
            if isinstance(v, dict) and isinstance(t, dict):
                self.merge(t, v, False, flags)
                continue
            if top and k in B64_KEYS and isinstance(v, str):
                v = base64.b64encode(v.encode()).decode()
            target[k] = copy.deepcopy(v)


class Handler(BaseHTTPRequestHandler):
    dev: Device = None
    web: pathlib.Path = None

    def log_message(self, fmt, *args):
        print("[mock]", self.command, self.path, "->", args[1] if len(args) > 1 else "")

    def send_json(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def err(self, status, code, msg):
        self.send_json(status, {"error": code, "message": msg})

    def down(self):
        if time.time() < self.dev.rebooting_until:
            self.close_connection = True
            return True
        return False

    def do_GET(self):
        if self.down():
            return
        d = self.dev
        path = self.path.split("?")[0]
        if path == "/api/info":
            return self.send_json(200, d.info())
        if path == "/api/status":
            return self.send_json(200, d.status())
        if path == "/api/config":
            return self.send_json(200, d.masked())
        if path == "/api/config/default":
            return self.send_json(200, d.default)
        if path == "/api/tls":
            return self.send_json(200, {"cert": "cert" in d.tls, "key": "key" in d.tls, "tls": True})
        if path.startswith("/api/"):
            return self.err(404, "not_found", "Unknown API endpoint")
        if path == "/status.json":
            return self.send_json(200, d.status())
        # static files
        rel = "index.html" if path in ("", "/") else path.lstrip("/")
        f = (self.web / rel).resolve()
        if self.web.resolve() not in f.parents or not f.is_file():
            self.send_response(404); self.end_headers(); return
        data = f.read_bytes()
        ctype = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(f.suffix, "application/octet-stream")
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.down():
            return
        d = self.dev
        path = self.path.split("?")[0]
        n = int(self.headers.get("Content-Length") or 0)
        if n > 12 * 1024:
            return self.err(413, "too_large", "Request body too large")
        raw = self.rfile.read(n) if n else b""
        auth = self.headers.get("Authorization", "")
        token = auth[7:] if auth.startswith("Bearer ") else ""
        k = d.keys.get(token)
        authorized = token in d.tokens or (k is not None and k["scope"] == "full")
        vs_ok = authorized or (k is not None and k["scope"] == "vsensor")

        def body():
            try:
                return json.loads(raw or b"null")
            except ValueError:
                return None

        if path.startswith("/api/auth/"):
            sub = path[len("/api/auth/"):]
            if sub == "check":
                return self.send_json(200, {"ok": True}) if authorized else self.err(401, "unauthorized", "Not logged in")
            if sub == "logout":
                d.tokens.discard(token)
                return self.send_json(200, {"ok": True})
            b = body()
            if not isinstance(b, dict):
                return self.err(400, "bad_json", "Malformed JSON")
            if sub == "login":
                if not d.pw:
                    return self.err(409, "setup_required", "No password configured yet")
                if b.get("password") != d.pw:
                    time.sleep(.5)
                    return self.err(401, "bad_password", "Wrong password")
                t = secrets.token_hex(16); d.tokens.add(t)
                return self.send_json(200, {"ok": True, "token": t})
            if sub in ("setup", "password"):
                if sub == "setup" and d.pw:
                    return self.err(409, "already_configured", "Password already set; use /api/auth/password")
                if sub == "password" and not authorized:
                    return self.err(401, "unauthorized", "Login required")
                if d.pw and b.get("old") != d.pw:
                    return self.err(401, "bad_password", "Current password is wrong")
                p = b.get("password") or ""
                if not 6 <= len(p) <= 64:
                    return self.err(422, "weak_password", "Password must be 6-64 characters")
                d.pw = p; d.tokens.clear()
                t = secrets.token_hex(16); d.tokens.add(t)
                return self.send_json(200, {"ok": True, "token": t})
            return self.err(404, "not_found", "Unknown auth endpoint")

        if path.startswith("/api/vsensor/") and vs_ok:
            authorized = True
        if not authorized:
            if not d.pw:
                return self.err(401, "setup_required", "Set a password first")
            return self.err(401, "unauthorized", "Login required")

        if path == "/api/config":
            b = body()
            if not isinstance(b, dict):
                return self.err(422, "invalid_config", "body must be a JSON object")
            new = copy.deepcopy(d.config)
            flags = {"reboot": False}
            try:
                d.merge(new, b, True, flags)
            except ValueError as e:
                return self.err(422, "invalid_config", str(e))
            d.config = new
            return self.send_json(200, {"ok": True, "reboot_required": flags["reboot"], "config": d.masked()})
        if path == "/api/config/replace":
            b = body()
            if not isinstance(b, dict) or not str(b.get("id", "")).startswith("fanpico-config-v"):
                return self.err(422, "invalid_config", "not a FanPico configuration (missing id)")
            for k in SECRET_KEYS:
                if b.get(k) == SECRET_MASK:
                    b[k] = d.config.get(k, "")
            d.config = normalize(b)
            return self.send_json(200, {"ok": True, "reboot_required": True})
        if path == "/api/config/save":
            d.saved = copy.deepcopy(d.config)
            return self.send_json(200, {"ok": True})
        if path == "/api/config/revert":
            d.config = copy.deepcopy(d.saved)
            return self.send_json(200, {"ok": True, "reboot_required": True})
        if path == "/api/config/defaults":
            d.config = copy.deepcopy(d.default)
            return self.send_json(200, {"ok": True, "reboot_required": True})
        if path.startswith("/api/vsensor/"):
            try:
                i = int(path.rsplit("/", 1)[1]) - 1
            except ValueError:
                i = -1
            if not 0 <= i < len(d.config["vsensors"]):
                return self.err(404, "not_found", "No such vsensor")
            b = body()
            if not isinstance(b, dict) or not isinstance(b.get("temperature"), (int, float)):
                return self.err(400, "bad_request", "'temperature' (number) required")
            if d.config["vsensors"][i].get("mode") != "manual":
                return self.err(409, "rejected", "vsensor is not in manual mode")
            d.vtemp[i] = (b["temperature"], time.time())
            return self.send_json(200, {"ok": True})
        if path == "/api/reboot":
            d.rebooting_until = time.time() + 4
            d.config = copy.deepcopy(d.saved)
            d.boot = time.time() + 4
            d.tokens.clear()
            return self.send_json(200, {"ok": True})
        if path.startswith("/api/keys/"):
            sub = path.rsplit("/", 1)[1]
            if sub == "list":
                return self.send_json(200, {"keys": [{"id": v["id"], "name": v["name"], "prefix": kk[:10], "scope": v["scope"]} for kk, v in d.keys.items()]})
            b = body() or {}
            if sub == "create":
                if len(d.keys) >= 8:
                    return self.err(409, "full", "All 8 key slots are in use")
                used = {v["id"] for v in d.keys.values()}
                kid = next(i for i in range(8) if i not in used)
                kk = "fpk_" + secrets.token_hex(16)
                d.keys[kk] = {"id": kid, "name": b.get("name") or "key", "scope": "vsensor" if b.get("scope") == "vsensor" else "full"}
                return self.send_json(200, {"ok": True, "id": kid, "key": kk})
            if sub == "delete":
                hit = [kk for kk, v in d.keys.items() if v["id"] == b.get("id")]
                if not hit:
                    return self.err(404, "not_found", "No such key")
                d.keys.pop(hit[0])
                return self.send_json(200, {"ok": True})
            return self.err(404, "not_found", "Unknown keys endpoint")
        if path == "/api/tls":
            b = body() or {}
            t = b.get("type")
            if t not in ("cert", "key"):
                return self.err(400, "bad_request", "'type' must be \"cert\" or \"key\"")
            if b.get("delete"):
                d.tls.pop(t, None)
            else:
                pem = b.get("pem") or ""
                if "-----BEGIN " not in pem or ("PRIVATE KEY" if t == "key" else "CERTIFICATE") not in pem:
                    return self.err(422, "bad_pem", "Not a PEM certificate / private key")
                d.tls[t] = pem
            return self.send_json(200, {"ok": True, "cert": "cert" in d.tls, "key": "key" in d.tls, "tls": True})
        if path == "/api/command":
            b = body() or {}
            cmd = str(b.get("command", ""))
            if not cmd:
                return self.err(400, "bad_request", "'command' (string) required")
            if cmd.upper().startswith("*IDN"):
                out = f"TJKO Industries,FANPICO-{d.board},mock,1.7.10\n"
            elif cmd.upper().startswith("CONF?"):
                out = json.dumps(d.masked(), indent=2) + "\n"
            else:
                out = f"(mock) would run: {cmd}\n"
            return self.send_json(200, {"status": 0, "output": out})
        return self.err(404, "not_found", "Unknown API endpoint")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8088)
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--board", default="0804D")
    ap.add_argument("--password", default="", help="preset web password (default: first-run setup)")
    args = ap.parse_args()
    Handler.dev = Device(args.board, args.password)
    Handler.web = ROOT / "web" / "dist"
    print(f"mock FanPico-{args.board} on http://{args.bind}:{args.port}/")
    ThreadingHTTPServer((args.bind, args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
