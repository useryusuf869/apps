'use strict';
/**
 * Zuhause (yusuf_home) - Home Assistant im iDrive.
 * Zeigt bis zu 12 HA-Entitäten im Mittelbildschirm und schaltet sie per Klick.
 *
 * Konfiguration: data/home.json im App-Verzeichnis (per SSH anlegen):
 *   {
 *     "url": "http://192.168.178.41:8123",
 *     "token": "<HA long-lived access token>",
 *     "socks": "127.0.0.1:1065",        // jap-wireproxy (WireGuard zur FRITZ!Box); null = direkt
 *     "entities": [{ "id": "binary_sensor.eingangstur_offnung", "name": "Haustür" }, "light.wohnzimmer", "climate.wohnzimmer"]
 *   }
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { HomeAssistant } = require('./ha');
const { CarCtl } = require('./carctl');
const { CarTest } = require('./cartest');
const { CarDash } = require('./cardash');
const { HaBridge } = require('./habridge');
const { Tunnel } = require('./tunnel');

const ROWS = 12;
const POLL_S = 10;
const TOGGLE = { light: 1, switch: 1, fan: 1, input_boolean: 1 };
const HEAT_STEPS = [17, 20, 22];   // Klick auf Heizung: nächste Stufe

const STATE_DE = { on: 'An', off: 'Aus', unavailable: 'Offline', unknown: '?', locked: 'Zu', unlocked: 'Offen',
    heat: 'Heizen', auto: 'Auto', home: 'Zuhause', not_home: 'Weg' };

function label(st) {
    const a = st.attributes || {};
    const dom = st.entity_id.split('.')[0];
    const name = a.friendly_name || st.entity_id;
    let val = STATE_DE[st.state] || st.state;
    if (dom === 'binary_sensor' && /door|window|opening|garage/.test(a.device_class || '')) val = st.state === 'on' ? 'Offen' : 'Zu';
    else if (dom === 'climate') {
        const cur = a.current_temperature != null ? a.current_temperature + '°' : '–';
        val = cur + ' → ' + (a.temperature != null ? a.temperature + '°' : (STATE_DE[st.state] || st.state));
    } else if (dom === 'light' && st.state === 'on' && a.brightness) val = 'An ' + Math.round(a.brightness / 2.55) + '%';
    else if (dom === 'sensor' && a.unit_of_measurement) val = st.state + ' ' + a.unit_of_measurement;
    return { name, val };
}

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        let cfg = null, ha = null, ids = [], names = {}, busy = false, timer = null;

        // WireGuard-Tunnel (Fernzugang) starten, falls wireproxy + tunnel.conf im Daten-Verzeichnis liegen
        try { new Tunnel(ctx).start(); } catch (e) { log.warn('Tunnel: ' + e.message); }

        function loadConfig() {
            try {
                cfg = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'home.json'), 'utf8'));
                ha = new HomeAssistant(cfg);
                // Einträge: "light.flur" oder { "id": "binary_sensor.eingangstur_offnung", "name": "Haustür" }
                const ents = (cfg.entities || []).slice(0, ROWS).map((e) => typeof e === 'string' ? { id: e } : e);
                ids = ents.map((e) => e.id);
                names = {};
                ents.forEach((e) => { if (e.name) names[e.id] = e.name; });
                return true;
            } catch (e) {
                log.warn('home.json: ' + e.message);
                return false;
            }
        }

        async function refresh() {
            if (busy) return;
            busy = true;
            try {
                if (!ha && !loadConfig()) { await ui.text('STATUS', 'Keine Konfiguration (data/home.json)'); return; }
                // nur die eigenen Entitäten (spart Daten über LTE); eine fehlende ergibt null
                const list = await Promise.all(ids.map((id) => ha.state(id).catch((e) => { if (/HTTP 404/.test(e.message)) return null; throw e; })));
                const byId = {};
                list.forEach((s) => { if (s) byId[s.entity_id] = s; });
                for (let i = 0; i < ROWS; i++) {
                    const name = 'ENT_' + (i + 1);
                    const st = byId[ids[i]];
                    if (!ids[i]) { await ui.visible(name, false); continue; }
                    const l = st ? label(st) : { name: ids[i], val: 'fehlt' };
                    if (names[ids[i]]) l.name = names[ids[i]];
                    await ui.visible(name, true);
                    await ui.cells(name, 0, { Text1stCol: l.name, Text2ndCol: l.val });
                }
                const t = new Date();
                await ui.text('STATUS', 'Verbunden · ' + ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2));
            } catch (e) {
                log.warn('refresh: ' + e.message);
                await ui.text('STATUS', 'Nicht erreichbar (' + e.message + ')');
            } finally { busy = false; }
        }

        async function click(i) {
            const id = ids[i];
            if (!id || !ha) return;
            const dom = id.split('.')[0];
            try {
                if (TOGGLE[dom]) await ha.call(dom, 'toggle', { entity_id: id });
                else if (dom === 'climate') {
                    const st = await ha.state(id);
                    const cur = Number(st.attributes.temperature) || HEAT_STEPS[0];
                    const next = HEAT_STEPS.find((v) => v > cur) || HEAT_STEPS[0];
                    await ha.call('climate', 'set_temperature', { entity_id: id, temperature: next });
                } else return;   // Kontakte, Sensoren, Schlösser: nur anzeigen
                setTimeout(refresh, 700);
            } catch (e) {
                log.warn('click ' + id + ': ' + e.message);
                await ui.text('STATUS', 'Schalten fehlgeschlagen (' + e.message + ')');
            }
        }

        for (let i = 0; i < ROWS; i++) ui.onClick('ENT_' + (i + 1), () => click(i));
        ui.onClick('BTN_REFRESH', () => { ha = null; refresh(); });   // liest home.json neu
        ui.onClick('BTN_CARTEST', () => ui.open('CARDASH'));
        ui.onClick('BTN_CARLIST', () => ui.open('CARTEST'));
        const carctl = new CarCtl(ctx);
        carctl.init()
            .then(() => { new CarDash(ctx, carctl).init(); return new CarTest(ctx, carctl).init(); })
            .then(() => {
                try {
                    const bcfg = JSON.parse(fs.readFileSync(path.join(ctx.dataDir, 'home.json'), 'utf8'));
                    if (bcfg && bcfg.url && bcfg.token) { new HaBridge(ctx, carctl, bcfg).start(4000); log.info('HA-Brücke gestartet'); }
                } catch (e) { log.warn('HA-Brücke nicht gestartet: ' + e.message); }
            })
            .catch((e) => log.warn('Fahrzeug: ' + e));

        // nur abfragen, solange der Bildschirm offen ist
        ui.onVisible((state, on) => {
            if (state !== 'MAIN') return;
            if (on && !timer) { refresh(); timer = setInterval(refresh, POLL_S * 1000); }
            if (!on && timer) { clearInterval(timer); timer = null; }
        });
        if (ui.isVisible('MAIN')) { refresh(); timer = setInterval(refresh, POLL_S * 1000); }
    },
});
