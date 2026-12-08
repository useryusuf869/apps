'use strict';
/**
 * cartest.js - Fahrzeugtest (G21): liest Fahrzeugzustand und testet einzelne Werkstatt-Befehle.
 * Quelle der IDs: docs/g21-fernsteuerung-recherche.md (BDC_G05 / HKFM_G11, ungetestet am G21).
 *
 * Sicherheit:
 *  - nur im Stand (Geschwindigkeit bekannt und <= 0,5 km/h, nicht älter als 5 s)
 *  - jeder schreibende Befehl braucht einen zweiten Klick innerhalb von 6 s
 *  - kein Ver-/Entriegeln der Türen, keine Werkstatt-Testmodi
 *  - Sitzheizung über simulierte Klima-Taste (normale Logik, echte Tasten bleiben bedienbar)
 */
const { Diag, hex, NRC, replyTo } = require('./kit/diag');

const BDC = 0x40, HKFM = 0x0D;

const PWF = { 0x1: 'Parken (Bordnetz n.i.O.)', 0x2: 'Parken', 0x3: 'Standfunktionen, Kunde nicht im Fzg', 0x5: 'Wohnen',
    0x7: 'Prüfen/Analyse/Diagnose', 0x8: 'Fahrbereitschaft herstellen', 0xA: 'Fahren', 0xC: 'Fahrbereitschaft beenden',
    0xE: 'nicht verfügbar', 0xF: 'ungültig' };
const KLEMME = { 0x00: 'Init', 0x02: 'KL30 (alles aus)', 0x04: 'KL30F', 0x06: 'KL30B', 0x09: 'KL15-Wechsel', 0x0A: 'KL15 (Zündung)', 0x0D: 'KL50 (Start)' };

// Schreibende Befehle: Key -> [Beschreibung, Ziel, SID, Daten]
const FZD = 0x56;
const ACTIONS = {};
const NO_CONFIRM = {};   // harmlose Befehle ohne zweiten Klick
const WIN = [['FL', 0x11, 'Fahrer'], ['FR', 0x12, 'Beifahrer'], ['RL', 0x13, 'hinten links'], ['RR', 0x14, 'hinten rechts']];
WIN.forEach(([k, el, name]) => {
    ACTIONS['CT_W' + k + '_OPEN'] = ['Fenster ' + name + ' auf', BDC, 0x31, [0x01, 0xA1, 0x7F, el, 100]];
    ACTIONS['CT_W' + k + '_CLOSE'] = ['Fenster ' + name + ' zu', BDC, 0x31, [0x01, 0xA1, 0x7F, el, 0]];
});
ACTIONS.CT_WALL_CLOSE = ['Alle Fenster zu', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 0]];
ACTIONS.CT_WALL_15 = ['Alle Fenster auf 15 %', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 15]];
ACTIONS.CT_WIN_STOP = ['Fenster STOPP', BDC, 0x31, [0x02, 0xA1, 0x7F]];
// Panoramadach (Dachmodul FZD): Position 0 % = offen, 100 % = zu; Bereich 1 = Ausstellen (kippen), 2 = Schieben
ACTIONS.CT_ROOF_TILT = ['Panoramadach kippen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x01]];
ACTIONS.CT_ROOF_OPEN = ['Panoramadach öffnen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x02]];
ACTIONS.CT_ROOF_CLOSE = ['Panoramadach schließen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 100, 0x02]];
ACTIONS.CT_ROOF_CLOSE2 = ['Panoramadach schließen (Weg 2)', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 100, 0x01]];
ACTIONS.CT_ROOF_STOP = ['Dach/Rollo STOPP', FZD, 0x31, [0x02, 0xA1, 0x86]];
ACTIONS.CT_BLIND_OPEN = ['Rollo öffnen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA2, 0, 0x02]];
ACTIONS.CT_BLIND_CLOSE = ['Rollo schließen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA2, 100, 0x02]];
ACTIONS.CT_TAIL_SMO = ['Heckklappe öffnen (wie Taster)', BDC, 0x31, [0x01, 0xAA, 0x80]];
ACTIONS.CT_TAIL_OPEN = ['Heckklappe Antrieb auf', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x01]];
ACTIONS.CT_TAIL_CLOSE = ['Heckklappe schließen', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x02]];
ACTIONS.CT_TAIL_STOP = ['Heckklappe STOPP', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x00]];
ACTIONS.CT_TAIL_SERIES = ['Heckklappe Testreihe', BDC, 0x31, [0x01, 0xAA, 0x80]];
ACTIONS.CT_TAIL_BTN = ['Heckklappe: Taster außen simulieren', BDC, 0x2F, [0x50, 0x33, 0x03, 0x01]];
NO_CONFIRM.CT_TAIL_STOP = 1; NO_CONFIRM.CT_WIN_STOP = 1; NO_CONFIRM.CT_ROOF_STOP = 1;
// STOPP-Befehle dürfen auch senden, während ein anderer Befehl noch läuft
const URGENT = { CT_TAIL_STOP: 1, CT_WIN_STOP: 1, CT_ROOF_STOP: 1 };

// Sitzheizung über die Klimabedienteil-Taste (IHKA 0x78, Routine A126 = Tastendruck simulieren).
// Läuft durch die normale Fahrzeuglogik: keine Sperre der echten Tasten (anders als BDC E432/E430).
const IHKA = 0x78;
const SEATS = { F: [0x1B, 19, 'Fahrer'], B: [0x1C, 20, 'Beifahrer'] };   // [Taste, Byte in D8DB, Name]
const DURATIONS = [[0, 'dauerhaft'], [10, '10 min'], [30, '30 min'], [60, '1 Std']];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (a) => (a || []).map((x) => hex(x)).join(' ');

function verdict(uds) {
    if (!uds) return 'keine Antwort (Timeout)';
    if (uds[0] === 0x7F) return 'ABGELEHNT ' + hex(uds[2]) + ' ' + (NRC[uds[2]] || '');
    return 'OK ' + bytes(uds.slice(0, 8));
}
// Bei diesen Ablehnungen einmal mit Werkstatt-Sitzung (10 03) wiederholen
const SESSION_NRC = { 0x22: 1, 0x31: 1, 0x7E: 1, 0x7F: 1 };

class CarTest {
    constructor(ctx) {
        this.ctx = ctx; this.ui = ctx.ui; this.log = ctx.log;
        this.diag = new Diag(ctx.signals, ctx.log);
        this.speed = null; this.speedAt = 0;
        this.armed = null; this.armedAt = 0; this.busy = false;
        this.pwf = null; this.pwfAt = 0;   // zuletzt gelesener Fahrzeugzustand
        this.dur = 0;                       // Index in DURATIONS
        this.seat = { F: null, B: null };   // { stufe, until (0 = dauerhaft), timer }
    }

    async init() {
        this.ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2: (v) => {
                const raw = v && v.speedVehicleCentreOfGravity;
                if (typeof raw === 'number' && isFinite(raw) && raw >= 0 && raw < 65535) { this.speed = raw * 0.015625; this.speedAt = Date.now(); }
            },
        }, this.log, { pollMs: 2000 }).catch((e) => this.log.warn('speed: ' + e));
        await this.diag.init();
        this.ui.onClick('CT_READ', () => this.read());
        Object.keys(ACTIONS).forEach((k) => this.ui.onClick(k, () => this.press(k)));
        Object.keys(SEATS).forEach((seat) => {
            for (let st = 0; st <= 3; st++) this.ui.onClick('CT_S' + seat + '_' + st, () => this.seatSet(seat, st)
                .catch((e) => this.show('CT_STATUS', 'Sitzheizung Fehler: ' + e.message)));
        });
        this.ui.onClick('CT_SEAT_DUR', () => this.cycleDur());
        this.ui.onClick('CT_ROOF_STOP2', () => this.press('CT_ROOF_STOP'));
        await this.show('CT_SEAT_DUR', 'Dauer Sitzheizung: ' + DURATIONS[this.dur][1]);
        await this.show('CT_STATUS', 'Bereit. Erst „Zustand lesen".');
    }

    get parked() {
        if (this.speed !== null && Date.now() - this.speedAt < 5000) return this.speed <= 0.5;
        // ohne Geschwindigkeitssignal (Zündung aus): gelesener Zustand Parken/Wohnen/Prüfen, max. 2 min alt
        return [0x1, 0x2, 0x3, 0x5, 0x7].indexOf(this.pwf) >= 0 && Date.now() - this.pwfAt < 120000;
    }

    async lines(arr) {
        for (let i = 1; i <= 8; i++) await this.show('CT_L' + i, arr[i - 1] || '');
    }

    async show(name, text) { try { await this.ui.text(name, text); } catch (e) { this.log.warn(name + ': ' + e); } }

    async req(target, sid, data, timeoutMs) {
        this.log.info('CARTEST -> ' + hex(target) + ' ' + hex(sid) + ' ' + bytes(data));
        const uds = await this.diag.physical(target, sid, data, timeoutMs || 4000, replyTo(sid, data));
        this.log.info('CARTEST <- ' + hex(target) + ' ' + (uds ? bytes(uds) : 'timeout'));
        return uds;
    }

    // Befehl senden; bei Sitzungs-Ablehnung einmal mit 10 03 wiederholen
    async send(target, sid, data, out) {
        let u = await this.req(target, sid, data, 6000);
        if (u && u[0] === 0x7F && SESSION_NRC[u[2]]) {
            out.push('1. Versuch: ' + verdict(u));
            const ses = await this.req(target, 0x10, [0x03], 4000);
            out.push('Sitzung 10 03: ' + verdict(ses));
            u = await this.req(target, sid, data, 6000);
        }
        out.push('Antwort: ' + verdict(u));
        return u;
    }

    async waitIdle() { for (let i = 0; i < 40 && this.busy; i++) await new Promise((r) => setTimeout(r, 250)); }

    async cycleDur() {
        this.dur = (this.dur + 1) % DURATIONS.length;
        await this.show('CT_SEAT_DUR', 'Dauer Sitzheizung: ' + DURATIONS[this.dur][1]);
    }

    async seatLevel(seat) {
        const u = await this.req(IHKA, 0x22, [0xD8, 0xDB], 4000);
        if (!(u && u[0] === 0x62)) return { err: verdict(u) };
        const v = u[3 + SEATS[seat][1]];
        return v <= 3 ? { level: v } : { err: 'Stufe ungültig (' + v + ')' };
    }

    async seatPress(seat) {
        const t = SEATS[seat][0];
        const down = await this.req(IHKA, 0x31, [0x01, 0xA1, 0x26, t, 0x01], 4000);
        await sleep(200);
        const up = await this.req(IHKA, 0x31, [0x01, 0xA1, 0x26, t, 0x00], 4000);
        return down && down[0] !== 0x7F ? null : ('Taste: ' + verdict(down) + ' / ' + verdict(up));
    }

    // drückt die Taste so oft, bis die gewünschte Stufe erreicht ist (max. 5 Mal)
    async seatGoto(seat, target, out) {
        await this.waitIdle();
        this.busy = true;
        try {
            let st = await this.seatLevel(seat);
            if (st.err) { out.push('Stufe lesen: ' + st.err); return false; }
            out.push('vorher: Stufe ' + st.level);
            for (let i = 0; i < 5 && st.level !== target; i++) {
                const e = await this.seatPress(seat);
                if (e) { out.push(e); return false; }
                await sleep(700);
                st = await this.seatLevel(seat);
                if (st.err) { out.push('Stufe lesen: ' + st.err); return false; }
                out.push('Tastendruck ' + (i + 1) + ': Stufe ' + st.level);
            }
            return st.level === target;
        } finally { this.busy = false; }
    }

    async seatSet(seat, stufe) {
        const name = SEATS[seat][2];
        const cur = this.seat[seat];
        if (cur && cur.timer) clearTimeout(cur.timer);
        this.seat[seat] = null;
        await this.show('CT_STATUS', 'Sitzheizung ' + name + ' …');
        const out = ['Sitzheizung ' + name + ' -> ' + (stufe ? 'Stufe ' + stufe : 'aus')];
        const ok = await this.seatGoto(seat, stufe, out);
        await this.lines(out);
        const mins = DURATIONS[this.dur][0];
        if (ok && stufe && mins) {
            const timer = setTimeout(async () => {
                this.seat[seat] = null;
                const o = ['Sitzheizung ' + name + ': Zeit abgelaufen'];
                try { await this.seatGoto(seat, 0, o); } catch (e) { o.push('Fehler: ' + e.message); }
                await this.lines(o);
            }, mins * 60000);
            this.seat[seat] = { stufe, timer };
        }
        await this.show('CT_STATUS', 'Sitzheizung ' + name + ': ' + (ok ? (stufe ? 'Stufe ' + stufe + ' – ' + DURATIONS[this.dur][1] : 'aus') : 'nicht geklappt, siehe Zeilen'));
    }

    async read() {
        if (this.busy) return;
        this.busy = true;
        const out = [];
        try {
            await this.show('CT_STATUS', 'Lese …');
            const idx = async (t) => { const u = await this.req(t, 0x22, [0xF1, 0x50]); return u && u[0] === 0x62 ? bytes(u.slice(3, 6)).replace(/ /g, '') : verdict(u); };
            out.push('BDC ' + await idx(BDC));
            const z = await this.req(BDC, 0x22, [0x25, 0x31]);
            if (z && z[0] === 0x62) { this.pwf = z[3] & 0x0F; this.pwfAt = Date.now(); }
            out.push('Zustand: ' + (z && z[0] === 0x62 ? (PWF[z[3] & 0x0F] || ('0x' + hex(z[3]))) : verdict(z)));
            const k = await this.req(BDC, 0x22, [0xDC, 0x56]);
            out.push('Klemme: ' + (k && k[0] === 0x62 ? (KLEMME[k[3]] || ('0x' + hex(k[3]))) : verdict(k)));
            for (const seat of Object.keys(SEATS)) {
                const st = await this.seatLevel(seat);
                out.push('Sitzhzg ' + SEATS[seat][2] + ': ' + (st.err || ('Stufe ' + st.level)));
            }
            out.push('Heckklappe-SG ' + await idx(HKFM));
            out.push('Dachmodul ' + await idx(FZD));
            out.push('Stand: ' + (this.speed === null ? 'unbekannt' : this.speed.toFixed(1) + ' km/h'));
            await this.lines(out);
            await this.show('CT_STATUS', 'Gelesen.');
        } catch (e) {
            await this.show('CT_STATUS', 'Fehler: ' + e.message);
        } finally { this.busy = false; }
    }

    async press(key) {
        const [label, target, sid, data] = ACTIONS[key];
        if (!this.parked) { await this.show('CT_STATUS', 'Nur im Stand: erst „Zustand lesen" (oder Auto fährt).'); return; }
        if (!NO_CONFIRM[key] && (this.armed !== key || Date.now() - this.armedAt > 6000)) {
            this.armed = key; this.armedAt = Date.now();
            await this.show('CT_STATUS', 'Nochmal drücken: ' + label);
            return;
        }
        this.armed = null;
        if (URGENT[key]) {
            const out = [label];
            try { await this.send(target, sid, data, out); } catch (e) { out.push('Fehler: ' + e.message); }
            await this.lines(out);
            return;
        }
        if (this.busy) { await this.show('CT_STATUS', 'Warte, vorheriger Befehl läuft noch …'); return; }
        this.busy = true;
        try {
            await this.show('CT_STATUS', 'Sende: ' + label);
            const out = [label];
            await this.send(target, sid, data, out);
            if (key === 'CT_TAIL_SERIES') {
                // 2) mit Werkstatt-Sitzung: SmartOpener-Simulation, danach Ergebnis abfragen
                out.push('Sitzung: ' + verdict(await this.req(BDC, 0x10, [0x03], 4000)));
                out.push('AA80 mit Sitzung: ' + verdict(await this.req(BDC, 0x31, [0x01, 0xAA, 0x80], 6000)));
                await sleep(1500);
                out.push('AA80 Ergebnis: ' + verdict(await this.req(BDC, 0x31, [0x03, 0xAA, 0x80], 4000)));
                // 3) Innen-Taster Heckklappe (Fahrertür) simulieren
                out.push('Innen-Taster: ' + verdict(await this.req(BDC, 0x2F, [0x50, 0x34, 0x03, 0x01], 4000)));
                await sleep(600);
                await this.req(BDC, 0x2F, [0x50, 0x34, 0x00], 4000);
                // 4) Antrieb mit Sitzung am Heckklappen-SG
                out.push('HKFM Sitzung: ' + verdict(await this.req(HKFM, 0x10, [0x03], 4000)));
                out.push('Antrieb auf: ' + verdict(await this.req(HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x01], 4000)));
            }
            if (key === 'CT_TAIL_BTN') {
                await new Promise((r) => setTimeout(r, 600));
                const rel = await this.req(BDC, 0x2F, [0x50, 0x33, 0x00], 4000);
                out.push('Taster loslassen: ' + verdict(rel));
            }
            await this.lines(out);
            await this.show('CT_STATUS', 'Fertig.');
        } catch (e) {
            await this.lines([label, 'Fehler: ' + e.message]);
        } finally { this.busy = false; }
    }
}

module.exports = { CarTest };
