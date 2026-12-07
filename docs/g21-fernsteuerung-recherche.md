# G21: Fernsteuerung über die Headunit – Recherche (08.12.2026)

Quelle: EDIABAS-SGBD-Dokumentation (github.com/emdzej/ediabasx-docs-sgbd), Dateien `BDC_G05.md`,
`HKFM_G11.md`, `FZD_G11.md`, sowie `docs/sgbd-seat-heating.md` aus NamelsMissing/mgu-apps.
Alles **ungetestet am G21**. Erst lesen (Service `22`), dann einzeln und im Stand testen.

## Fahrzeugzustand (BDC)

| Job | Wie | Inhalt |
|---|---|---|
| `STATUS_ZUSTAND_FAHRZEUG` | `22 2531` | 0x1 Parken_BN_niO, 0x2 Parken_BN_iO, 0x3 Standfunktionen Kunde nicht im Fzg, 0x5 **Wohnen**, 0x7 **Prüfen_Analyse_Diagnose**, 0x8 Fahrbereitschaft herstellen, 0xA Fahren, 0xC Fahrbereitschaft beenden |
| `STEUERN_ZUSTAND_FAHRZEUG` | `31 01 1031` + Arg | Arg-Werte: 0x01 PARKEN_BN_NIO, 0x02 PARKEN_BN_IO, 0x03 STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG, 0x05 **WOHNEN**, 0x07 **PRUEFEN_ANALYSE_DIAGNOSE**, 0x0C FAHRBEREITSCHAFT_BEENDEN, 0x10 PARKEN_BN_IO_VERK. Wird bei „Motorlauf als Standfunktion“ und im RSU-Modus abgelehnt (NRC „conditions not correct“). |
| `STATUS_KLEMMEN_VERHINDERER` | `22 DABA` | Warum ein Klemmenwechsel verhindert wird |
| `STEUERN_FAHRZEUGNEUSTART_PWF` | `31 01 AC60` | Neustart Parken/Wohnen/Fahren – **nicht benutzen** |

## Fenster (BDC)

`STEUERN_FENSTERHEBER` (Routine, `31 01/02/03`): `ELEMENT` aus `TAB_FH_AUSWAHL`
(0x11 Fahrer, 0x12 Beifahrer, 0x13 Fahrer hinten, 0x14 Beifahrer hinten, 0x21 vorne beide,
0x22 hinten beide, 0x40 alle), `RICHTUNG` 0 öffnen / 1 schließen, `ZEIT` in ms (100-ms-Schritte).
Routinen-ID noch aus der Job-Tabelle bzw. `_REQUEST` ermitteln. Status: `TAB_FH_BEWEGUNG`.

## Sitzheizung

- BDC `2E E432` (Fahrer) / `E430`: `STUFE` 0–3, `ZEIT` 0–255 s → nur **zeitbegrenzte** Ansteuerung
  (Stellgliedtest), kein Dauerbetrieb.
- Sitzmodule `0x6D/0x6E` `2E D714` (FAS_G11/BFS_G11) oder IHKA `31 01 A126` (virtueller Tastendruck),
  siehe `sgbd-seat-heating.md`. Heating Comfort (G21) nutzt das bereits – mit Zündung.

## Heckklappe (HKFM, nur bei elektrischer Heckklappe)

`STEUERN_HECKKLAPPENANTRIEB` `2E D248`: `RICHTUNG` 0 Stopp, 1 öffnen, 2 schließen.

## Zentralverriegelung (BDC)

`STEUERN_ZV_MASTER` `31 01 AC57` mit `ZV_AKTION` (`TAB_ZV_AKTION_ARG`). **Bewusst nicht einbauen.**

## Panoramadach

Kein G-Serien-SHD-SGBD in der Quelle. FZD_G11 liefert nur die Position (`STAT_POS_SHD…`).
Steuerjob noch offen.

## Testplan (im Auto, Zündung aus, Fahrer sitzt drin, unverriegelt)

1. Nur lesen: SGBD-Index BDC (`22 F150`), `22 2531` (Zustand), HKFM vorhanden?
2. Sitzheizung Fahrer Stufe 1 für 30 s über `E432`, Rücklesen.
3. Fenster Fahrer 1 s öffnen, dann schließen.
4. Heckklappe öffnen/stoppen (wenn HKFM).
5. Erst danach: Auto aussteigen/abschließen, per Lichthupe wecken, `2531` lesen, Wechsel nach WOHNEN
   testen und prüfen, ob 2.–4. dann gehen. 12-V-Spannung mitloggen.
