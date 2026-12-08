'use strict';
/**
 * habridge.js - Brücke Home Assistant -> Auto.
 * Die App fragt (solange das iDrive wach ist) regelmäßig HA ab:
 *  - input_select/​input_button, die der Nutzer in HA drückt -> Befehl im Auto
 *  - meldet den echten Zustand als sensor.bmw_* an HA zurück
 * Reines REST (ha.js), kein zusätzlicher Dienst nötig. Befehle, die etwas bewegen,
 * nur im Stand. Entitäten legt das HA-Paket bmw-package.yaml an.
 */
const { HomeAssistant } = require('./ha');

const SEAT_OPTS = ['Aus', 'Stufe 1', 'Stufe 2', 'Stufe 3'];
const DUR_OPTS = ['dauerhaft', '10 Min', '30 Min', '1 Std'];

const SEAT_SEL = { F: 'input_select.bmw_sitz_fahrer', B: 'input_select.bmw_sitz_beifahrer' };
const DUR_SEL = 'input_select.bmw_abschaltung';

// input_button -> was tun. cover: [key,dir]; action/stop: key; read;
const BUTTONS = {
    'input_button.bmw_fenster_fahrer_auf': ['cover', 'WFL', 'auf'],
    'input_button.bmw_fenster_fahrer_zu': ['cover', 'WFL', 'zu'],
    'input_button.bmw_fenster_beifahrer_auf': ['cover', 'WFR', 'auf'],
    'input_button.bmw_fenster_beifahrer_zu': ['cover', 'WFR', 'zu'],
    'input_button.bmw_fenster_hinten_links_auf': ['cover', 'WRL', 'auf'],
    'input_button.bmw_fenster_hinten_links_zu': ['cover', 'WRL', 'zu'],
    'input_button.bmw_fenster_hinten_rechts_auf': ['cover', 'WRR', 'auf'],
    'input_button.bmw_fenster_hinten_rechts_zu': ['cover', 'WRR', 'zu'],
    'input_button.bmw_fenster_luften': ['action', 'WVENT'],
    'input_button.bmw_fenster_alle_zu': ['action', 'WCLOSE'],
    'input_button.bmw_fenster_stopp': ['stop', 'WSTOP'],
    'input_button.bmw_dach_auf': ['cover', 'ROOF', 'auf'],
    'input_button.bmw_dach_zu': ['cover', 'ROOF', 'zu'],
    'input_button.bmw_dach_kippen': ['action', 'ROOF_TILT'],
    'input_button.bmw_dach_stopp': ['stop', 'ROOF_STOP'],
    'input_button.bmw_rollo_auf': ['cover', 'BLIND', 'auf'],
    'input_button.bmw_rollo_zu': ['cover', 'BLIND', 'zu'],
    'input_button.bmw_aktualisieren': ['read'],
};

// sensor.bmw_* -> Funktion, die den Wert liefert (aus CarCtl)
const COVER_SENSORS = {
    'sensor.bmw_fenster_fahrer': 'WFL', 'sensor.bmw_fenster_beifahrer': 'WFR',
    'sensor.bmw_fenster_hinten_links': 'WRL', 'sensor.bmw_fenster_hinten_rechts': 'WRR',
    'sensor.bmw_dach': 'ROOF', 'sensor.bmw_rollo': 'BLIND',
};

class HaBridge {
    constructor(ctx, ctl, cfg) {
        this.ctx = ctx; this.ctl = ctl; this.log = ctx.log;
        this.ha = new HomeAssistant(cfg);
        this.seen = {};          // input_button -> letzter last_changed
        this.selApplied = {};    // input_select -> zuletzt umgesetzter Wert
        this.firstPass = true;
        this.busy = false;
        this.timer = null;
    }
    start(intervalMs) {
        this.ctl.onChange((ev) => { if (ev && ev.auto) this.pushState().catch(() => {}); });
        const tick = () => this.poll().catch((e) => this.log.warn('HA-Brücke: ' + e.message)).then(() => {
            this.timer = setTimeout(tick, intervalMs || 4000);
        });
        tick();
    }

    async poll() {
        if (this.busy) return;
        this.busy = true;
        try {
            const arr = await this.ha.states();
            if (!Array.isArray(arr)) return;
            const map = {};
            arr.forEach((s) => { map[s.entity_id] = s; });

            // 1) Taster (input_button): auf neuen Druck reagieren
            for (const id of Object.keys(BUTTONS)) {
                const st = map[id];
                if (!st) continue;
                const ts = st.last_changed || st.state;
                if (this.firstPass) { this.seen[id] = ts; continue; }
                if (this.seen[id] === ts) continue;
                this.seen[id] = ts;
                await this.runButton(BUTTONS[id]);
            }
            // 2) Auswahl (input_select): auf Änderung reagieren
            for (const seat of Object.keys(SEAT_SEL)) {
                const st = map[SEAT_SEL[seat]]; if (!st) continue;
                if (this.firstPass) { this.selApplied[SEAT_SEL[seat]] = st.state; continue; }
                if (this.selApplied[SEAT_SEL[seat]] === st.state) continue;
                this.selApplied[SEAT_SEL[seat]] = st.state;
                const lvl = SEAT_OPTS.indexOf(st.state);
                if (lvl >= 0) await this.ctl.seatSet(seat, lvl);
            }
            const d = map[DUR_SEL];
            if (d) {
                if (this.firstPass) this.selApplied[DUR_SEL] = d.state;
                else if (this.selApplied[DUR_SEL] !== d.state) {
                    this.selApplied[DUR_SEL] = d.state;
                    const i = DUR_OPTS.indexOf(d.state); if (i >= 0) this.ctl.setDur(i);
                }
            }
            this.firstPass = false;
            await this.pushState();
        } finally { this.busy = false; }
    }

    async runButton(spec) {
        const [kind, a, b] = spec;
        try {
            if (kind === 'read') return void (await this.ctl.readStatus());
            if (kind === 'stop') return void (await this.ctl.stop(a));
            if (!this.ctl.parked) { this.log.warn('HA-Befehl ignoriert (Auto nicht im Stand): ' + a); return; }
            if (kind === 'cover') await this.ctl.coverSet(a, b);
            else if (kind === 'action') await this.ctl.action(a);
        } catch (e) { this.log.warn('HA-Befehl ' + a + ': ' + e.message); }
    }

    async pushState() {
        const c = this.ctl;
        const set = (id, val) => this.ha.setState(id, val, { friendly_name: id.replace('sensor.bmw_', 'BMW ').replace(/_/g, ' ') }).catch(() => {});
        await set('sensor.bmw_zustand', c.zustandText());
        await set('sensor.bmw_klemme', c.klemmeText());
        await set('sensor.bmw_sitz_fahrer', c.seatText('F'));
        await set('sensor.bmw_sitz_beifahrer', c.seatText('B'));
        for (const id of Object.keys(COVER_SENSORS)) await set(id, c.coverText(COVER_SENSORS[id]));
        await set('sensor.bmw_verbindung', new Date().toISOString());
        // Sitzheizung-Auswahl in HA mit der Realität abgleichen (z. B. nach Auto-Abschaltung)
        for (const seat of Object.keys(SEAT_SEL)) {
            const lvl = c.seatLvl[seat];
            if (lvl === null || lvl === undefined) continue;
            const opt = SEAT_OPTS[lvl];
            if (this.selApplied[SEAT_SEL[seat]] !== opt) {
                this.selApplied[SEAT_SEL[seat]] = opt;
                this.ha.call('input_select', 'select_option', { entity_id: SEAT_SEL[seat], option: opt }).catch(() => {});
            }
        }
    }
}

module.exports = { HaBridge };
