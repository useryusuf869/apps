# Zuhause (yusuf_home)

Home Assistant im iDrive 7: zeigt bis zu 12 Entitäten im Mittelbildschirm und schaltet sie per Klick.

- **Licht, Schalter**: Klick schaltet um.
- **Heizung (climate)**: Klick springt auf die nächste Stufe 17 → 20 → 22 °C.
- **Kontakte, Sensoren, Schlösser**: nur Anzeige (die Haustür wird bewusst nicht geöffnet).
- Fragt nur ab, solange der Bildschirm offen ist (alle 10 s), und nur die eingetragenen Entitäten.

## Verbindung

Die App braucht Internet über **mgu-uplink** (iPhone-Hotspot oder LTE-Stick); `"internet": true` in `app.json`.
Nach Hause geht es über **jap-wireproxy** (WireGuard zur FRITZ!Box), das einen SOCKS5-Proxy auf `127.0.0.1:1065` anbietet.
Mit `"socks": null` verbindet sie direkt (z. B. im Heim-WLAN).

## Einrichtung

1. In Home Assistant: Profil → Sicherheit → *Langlebiges Zugangstoken* erstellen.
2. `home.example.json` kopieren, Token eintragen und per SSH auf die Headunit legen:
   `/var/opt/public/oap/oap_<uid>/data/home.json`
3. In der App *Aktualisieren* drücken (liest `home.json` neu).
