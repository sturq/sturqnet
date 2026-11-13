<p align="center"><img src="desktop/icon.png" width="96" alt=""></p>
<h1 align="center">sturqnet</h1>
<p align="center">An offline network simulator in one HTML file. Opens and saves Packet Tracer <code>.pkt</code> and <code>.pka</code> files.</p>

![Topology with two OSPF routers, two switches, PCs and a server](docs/topology.png)

| IOS-style CLI | PC command prompt |
|---|---|
| ![show ip ospf neighbor and show ip route on R1](docs/cli.png) | ![ipconfig and ping on a PC](docs/pc.png) |

| Dark mode | Phone |
|---|---|
| ![Dark theme](docs/dark.png) | <img src="docs/phone.png" width="240" alt="Phone layout"> |

## Run it

No account and no install needed. Everything works offline. Downloads are on the [Releases](../../releases/latest) page.

| Platform | Download | Start |
|---|---|---|
| Any browser | `index.html` | Open the file in Chrome, Edge, Firefox or Safari (iOS included) |
| Windows | `sturqnet-win32-x64.zip`, `sturqnet-win32-arm64.zip` | Unzip, run `sturqnet.exe` |
| macOS | `sturqnet-darwin-arm64.zip` (Apple silicon), `sturqnet-darwin-x64.zip` (Intel) | Unzip. The app is not signed: if macOS says it is damaged, run `xattr -cr sturqnet.app`, then right-click → Open |
| Linux | `sturqnet-linux-x64.zip`, `sturqnet-linux-arm64.zip` | Unzip, run `./sturqnet`. If it stops with a sandbox error, run `./sturqnet --no-sandbox` |
| Android | `sturqnet.apk` | Install the APK |

The desktop and Android apps show the same `index.html` in a window.

## What it does

- **Devices:** routers 1841, 1941, 2811, 2901, 2911, ISR4331 and Router-PT; switches 2950, 2960, 3560 and Switch-PT; hub, PC, laptop and server. Routers take modules (for example HWIC-2T) while powered off.
- **Cables:** automatic, console, straight-through, cross-over, fiber, serial DCE/DTE.
- **CLI:** setup dialog, `?` help, Tab completion, history, abbreviations (`conf t`, `sh ip int br`), `write memory`, reload from startup-config.
- **Routing and switching:** static routes, OSPF (DR/BDR, authentication, point-to-point, OSPFv3), EIGRP, RIPv2, IPv6 static routes, SLAAC and DHCPv6, VLANs, trunks, router-on-a-stick, STP, EtherChannel (LACP/PAgP), VTP, HSRP.
- **Services and security:** ACLs, NAT/PAT, DHCP server and relay, DHCP snooping, port security, AAA with RADIUS/TACACS+ entries, Telnet and SSH between devices, PPP with PAP/CHAP, GRE tunnels, LLDP/CDP, NTP, syslog, TFTP.
- **PCs and servers:** IP settings (static or DHCP, IPv4 and IPv6), command prompt with `ping`, `ipconfig`, `tracert`, `telnet`, `ssh`, a web browser, DNS and HTTP services.
- **Packet Tracer files:** opens `.pkt` and `.pka` from Packet Tracer 5 onwards and saves in the Packet Tracer 9 format. Devices and config lines that sturqnet does not simulate are kept as they are, so nothing is lost when you open and save a file.

Not simulated yet: wireless (access points, WLC), IoT, ASA firewalls, VoIP, cellular, BGP, zone-based firewall, IPsec and QoS behaviour, Frame Relay, multiuser. Such devices and commands stay in the file but do nothing.

**Tested:** all 299 sample files that ship with Packet Tracer open, compute and save again without errors. Opening a file saved by sturqnet in the real Packet Tracer has not been tested yet.

## For AI agents

`tools/sq.js` runs the same engine without a browser and prints JSON:

```bash
node tools/sq.js info FILE.pka                       # devices, links, activity, log size
node tools/sq.js show FILE.pka R1 "show ip int br"   # commands on a throwaway console
node tools/sq.js run FILE.pka steps.sq -o NEW.pka    # type a script line by line in real time, then save
node tools/sq.js log FILE.pka                        # command log, read only
node tools/sq.js diff FILE.pka                       # startup vs running; for .pka learner vs answer network
```

## Build

```bash
node tools/build.js          # src/*.js + app.html + tools/tpl.b64 -> index.html
node tools/test.js           # engine scenarios
node tools/uitest.js         # drives the page in headless Chromium (puppeteer-core)
node tools/shots.js          # screenshots in docs/, app icons in desktop/
sh desktop/build.sh          # Electron zips for Windows, Linux and macOS in dist/ (node:22-alpine)
sh android/build.sh          # APK without Gradle (Android build-tools and a JDK)
```

sturqnet is an independent project and not affiliated with Cisco. Packet Tracer is a product of Cisco Systems.
