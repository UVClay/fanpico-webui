#!/usr/bin/env python3
"""Set FanPico Wi-Fi credentials over USB serial (no terminal program needed).

    tools/set-wifi.py --ssid MyNet [--country US] [--port /dev/ttyACM0]

Prompts for the password, saves the config to flash and reboots the FanPico.
Uses only the standard library (talks to the CDC-ACM tty directly).
"""
import argparse, getpass, glob, os, sys, termios, time

def open_tty(path):
    fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    a = termios.tcgetattr(fd)
    a[0] = 0; a[1] = 0; a[3] = 0                      # raw: no iflag/oflag/lflag processing
    a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    a[4] = a[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, a)
    return fd

def read_all(fd, wait=0.6):
    out, end = b"", time.time() + wait
    while time.time() < end:
        try:
            chunk = os.read(fd, 4096)
            if chunk:
                out += chunk; end = time.time() + 0.3
        except BlockingIOError:
            time.sleep(0.05)
    return out.decode(errors="replace")

def send(fd, cmd, show=None):
    os.write(fd, (cmd + "\r\n").encode())
    resp = read_all(fd)
    print(f"> {show or cmd}")
    for line in resp.splitlines():
        line = line.strip()
        if line and line != cmd and not line.startswith(cmd.split()[0]):
            print("  " + line)
    return resp

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ssid", required=True)
    ap.add_argument("--country", help="two-letter country code, e.g. US")
    ap.add_argument("--port", help="serial device (default: first /dev/ttyACM*)")
    ap.add_argument("--no-reboot", action="store_true")
    a = ap.parse_args()
    port = a.port or next(iter(sorted(glob.glob("/dev/ttyACM*"))), None)
    if not port:
        sys.exit("No /dev/ttyACM* found. Is the FanPico plugged in over USB (and not in BOOTSEL mode)?")
    pw = getpass.getpass(f"Wi-Fi password for '{a.ssid}': ")
    fd = open_tty(port)
    read_all(fd, 0.3)
    idn = send(fd, "*IDN?")
    if "FANPICO" not in idn.upper():
        print(f"warning: {port} didn't answer like a FanPico:\n{idn}")
    if a.country:
        send(fd, f"SYS:WIFI:COUNTRY {a.country}")
    send(fd, f"SYS:WIFI:SSID {a.ssid}")
    send(fd, f"SYS:WIFI:PASS {pw}", show="SYS:WIFI:PASS ********")
    send(fd, "CONF:SAVE")
    if not a.no_reboot:
        send(fd, "*RST")
        print("Rebooting. The IP shows on the FanPico display, in your DHCP leases, or in the USB console log.")
    os.close(fd)

if __name__ == "__main__":
    main()
