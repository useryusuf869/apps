# Tunnel (yusuf_tunnel)

WireGuard-Tunnel zum Heimnetz für den iDrive 7. Die App startet beim Hochfahren **wireproxy**
(WireGuard-Client mit SOCKS5-Proxy) und hält den Tunnel offen. Die App „Zuhause" und die
Home-Assistant-Brücke nutzen danach den Proxy `127.0.0.1:1065`, um die FRITZ!Box und Home Assistant
(`192.168.178.41:8123`) von unterwegs zu erreichen.

## Was die App macht

- Lädt `wireproxy` (v1.1.3, ARM64) beim ersten Start selbst von GitHub und prüft die SHA-256-Summe.
  Liegt schon eine Datei `wireproxy` im Datenordner, wird diese benutzt.
- Liest `tunnel.conf` aus dem Datenordner. Fehlt darin der Abschnitt `[Socks5]`, ergänzt die App ihn
  in einer Arbeitskopie (`tunnel.run.conf`), die Originaldatei bleibt unverändert.
- Löst Namen (GitHub, die myfritz.net-Adresse der FRITZ!Box) über die DNS-Server des Uplinks auf: der
  Resolver der Headunit selbst kommt nicht ins Internet (mgu-uplink liefert die Server in `data/uplink.json`).
  Die aufgelöste IP steht nur in der Arbeitskopie `tunnel.run.conf`. Wechselt der Uplink oder die Adresse
  der FRITZ!Box, verbindet die App neu. Solange das Auto offline ist, steht „Warte auf Internet (Uplink)".
- Startet wireproxy neu, wenn es beendet wird. Läuft schon ein anderer Tunnel auf Port 1065
  (z. B. aus der App „Zuhause"), startet sie keinen zweiten.
- Zeigt auf dem Mittelbildschirm: Programm, Konfiguration, Proxy und ob Home Assistant erreichbar ist.

## Einrichtung

1. App im Store installieren (Quelle `useryusuf869/apps`, Branch `main`), mit Internet (LTE/Hotspot).
2. Beim ersten Start lädt sie wireproxy. Der Bildschirm zeigt `tunnel.conf: fehlt` und den Ablageort.
3. WireGuard-Konfiguration der FRITZ!Box (Datei `.conf`) per SSH in den Datenordner legen:

   ```sh
   D=$(ssh root@<auto-ip> "dirname \$(grep -l '\"name\": \"yusuf_tunnel\"' /var/opt/public/oap/oap_*/source/package.json | head -1)")/data
   scp tunnel.conf root@<auto-ip>:"$D/tunnel.conf"
   ```

4. In der App *Tunnel neu starten* drücken, dann *Verbindung testen*.

`tunnel.example.conf` zeigt das Format. **Die echte `tunnel.conf` (enthält Schlüssel) gehört nie ins Repo.**

## Optionale Datei `data/tunnel.json`

```json
{ "test": "192.168.178.41:8123", "socks": "127.0.0.1:1065" }
```

`test` ist das Ziel für den Verbindungstest, `socks` die Adresse des Proxys.
