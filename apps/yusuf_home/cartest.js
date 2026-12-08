'use strict';
/**
 * cartest.js - Fahrzeugsteuerung (G21), Home-Assistant-ähnliche Oberfläche.
 * Quelle der IDs: docs/g21-fernsteuerung-recherche.md (BDC_G05 / FZD_G11 / IHKA_G05),
 * am G21 getestet (Sitzheizung, Fenster, Panoramadach, Rollo).
 *
 * Sicherheit:
 *  - nur im Stand (Geschwindigkeit bekannt und <= 0,5 km/h, nicht älter als 5 s,
 *    oder gelesener Fahrzeugzustand Parken/Wohnen/Prüfen, max. 2 min alt)
 *  - bewegliche Teile (Fenster, Dach, Rollo) brauchen einen zweiten Klick innerhalb von 6 s
 *  - STOPP wirkt sofort
 *  - kein Ver-/Entriegeln der Türen, keine Heckklappe (nur mit Schlüssel am Fahrzeug),
 *    keine Werkstatt-Testmodi
 */
const { Diag, hex, NRC, replyTo } = require('./kit/diag');

const BDC = 0x40, FZD = 0x56, IHKA = 0x78;

const PWF = { 0x1: 'Parken', 0x2: 'Parken', 0x3: 'Standfunktionen', 0x5: 'Wohnen',
    0x7: 'Prüfen/Diagnose', 0x8: 'Fahrbereitschaft', 0xA: 'Fahren', 0xC: 'Fahrt-Ende',
    0xE: 'n. verfügbar', 0xF: 'ungültig' };
const KLEMME = { 0x00: 'Init', 0x02: 'aus', 0x04: 'KL30F', 0x06: 'Standby', 0x09: 'Wechsel', 0x0A: 'Zündung', 0x0D: 'Start' };

// Sitzheizung über simulierte Klima-Taste (IHKA): [Taste, Statusbyte in D8DB, Name]
const SEATS = { F: [0x1B, 19, 'Fahrer'], B: [0x1C, 20, 'Beifahrer'] };
const DURATIONS = [[0, 'dauerhaft'], [10, '10 Min'], [30, '30 Min'], [60, '1 Std']];

// Fenster/Dach/Rollo als „Rollladen": auf/zu mit Bestätigung. [Ziel, SID, Daten-auf, Daten-zu]
const COVERS = {
    CT_WFL: ['Fenster Fahrer', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x11, 100], [0x01, 0xA1, 0x7F, 0x11, 0]],
    CT_WFR: ['Fenster Beifahrer', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x12, 100], [0x01, 0xA1, 0x7F, 0x12, 0]],
    CT_WRL: ['Fenster hinten links', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x13, 100], [0x01, 0xA1, 0x7F, 0x13, 0]],
    CT_WRR: ['Fenster hinten rechts', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x14, 100], [0x01, 0xA1, 0x7F, 0x14, 0]],
    CT_ROOF: ['Panoramadach', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x02], [0x01, 0xA1, 0x86, 0xA1, 100, 0x01]],
    CT_BLIND: ['Rollo', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA2, 0, 0x02], [0x01, 0xA1, 0x86, 0xA2, 100, 0x02]],
};
// Einfache Aktionen mit Bestätigung (bewegen Glas): [Beschreibung, Ziel, SID, Daten]
const ACTIONS = {
    CT_WVENT: ['Alle Fenster lüften (15 %)', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 15]],
    CT_WCLOSE: ['Alle Fenster schließen', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 0]],
    CT_ROOF_TILT: ['Panoramadach kippen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x01]],
};
// STOPP: sofort, ohne zweiten Klick
const URGENT = {
    CT_WSTOP: ['Fenster STOPP', BDC, 0x31, [0x02, 0xA1, 0x7F]],
    CT_ROOF_STOP: ['Dach/Rollo STOPP', FZD, 0x31, [0x02, 0xA1, 0x86]],
};

const bytes = (a) => (a || []).map((x) => hex(x)).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function verdict(uds) {
    if (!uds) return 'keine Antwort';
    if (uds[0] === 0x7F) return 'abgelehnt ' + hex(uds[2]) + ' ' + (NRC[uds[2]] || '');
    return 'OK ' + bytes(uds.slice(0, 6));
}
// Bei diesen Ablehnungen einmal mit Werkstatt-Sitzung (10 03) wiederholen
const SESSION_NRC = { 0x22: 1, 0x31: 1, 0x7E: 1, 0x7F: 1 };

class CarTest {
    constructor(ctx) {
        this.ctx = ctx; this.ui = ctx.ui; this.log = ctx.log;
        this.diag = new Diag(ctx.signals, ctx.log);
        this.speed = null; this.speedAt = 0;
        this.armed = null; this.armedAt = 0; this.busy = false;
        this.pwf = null; this.pwfAt = 0;
        this.dur = 0;                        // Index in DURATIONS
        this.seat = { F: null, B: null };    // Abschalt-Timer je Sitz
        this.cover = {};                     // CT_Wxx -> 'auf' | 'zu'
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
        this.ui.onClick('CT_DIAG_READ', () => this.read());
        this.ui.onClick('CT_ST_ZUSTAND', () => this.read());
        this.ui.onClick('CT_ST_KLEMME', () => this.read());
        Object.keys(SEATS).forEach((s) => this.ui.onClick('CT_SEAT_' + s, () => this.seatCycle(s).catch((e) => this.msg('Sitzheizung: ' + e.message))));
        this.ui.onClick('CT_SEAT_DUR', () => this.cycleDur());
        Object.keys(COVERS).forEach((k) => this.ui.onClick(k, () => this.cover_(k)));
        Object.keys(ACTIONS).forEach((k) => this.ui.onClick(k, () => this.press(k)));
        Object.keys(URGENT).forEach((k) => this.ui.onClick(k, () => this.stop(k)));
        this.ui.onClick('CT_DIAG', () => this.ui.open('DIAG'));

        await this.val('CT_SEAT_DUR', DURATIONS[this.dur][1]);
        await this.msg('Bereit. „Aktualisieren" drücken.');
    }

    get parked() {
        if (this.speed !== null && Date.now() - this.speedAt < 5000) return this.speed <= 0.5;
        return [0x1, 0x2, 0x3, 0x5, 0x7].indexOf(this.pwf) >= 0 && Date.now() - this.pwfAt < 120000;
    }

    async msg(t) { await this.show('CT_MSG', t); }
    async val(name, v) { try { await this.ui.cells(name, 0, { Text2ndCol: v }); } catch (e) { this.log.warn(name + ': ' + e); } }
    async show(name, text) { try { await this.ui.text(name, text); } catch (e) { this.log.warn(name + ': ' + e); } }
    async lines(arr) { for (let i = 1; i <= 8; i++) await this.show('CT_L' + i, arr[i - 1] || ''); }

    async req(target, sid, data, timeoutMs) {
        this.log.info('CAR -> ' + hex(target) + ' ' + hex(sid) + ' ' + bytes(data));
        const uds = await this.diag.physical(target, sid, data, timeoutMs || 4000, replyTo(sid, data));
        this.log.info('CAR <- ' + hex(target) + ' ' + (uds ? bytes(uds) : 'timeout'));
        return uds;
    }
    async waitIdle() { for (let i = 0; i < 40 && this.busy; i++) await sleep(250); }

    // Befehl senden; bei Sitzungs-Ablehnung einmal mit 10 03 wiederholen
    async send(target, sid, data, out) {
        let u = await this.req(target, sid, data, 6000);
        if (u && u[0] === 0x7F && SESSION_NRC[u[2]]) {
            if (out) out.push('1. Versuch: ' + verdict(u));
            const ses = await this.req(target, 0x10, [0x03], 4000);
            if (out) out.push('Sitzung 10 03: ' + verdict(ses));
            u = await this.req(target, sid, data, 6000);
        }
        if (out) out.push('Antwort: ' + verdict(u));
        return u;
    }

    // -------- Sitzheizung (simulierter Tastendruck am Klimabedienteil) --------
    async seatLevel(seat) {
        const u = await this.req(IHKA, 0x22, [0xD8, 0xDB], 4000);
        if (!(u && u[0] === 0x62)) return { err: verdict(u) };
        const v = u[3 + SEATS[seat][1]];
        return v <= 3 ? { level: v } : { err: 'ungültig' };
    }
    async seatPress(seat) {
        const t = SEATS[seat][0];
        const down = await this.req(IHKA, 0x31, [0x01, 0xA1, 0x26, t, 0x01], 4000);
        await sleep(200);
        await this.req(IHKA, 0x31, [0x01, 0xA1, 0x26, t, 0x00], 4000);
        return down && down[0] !== 0x7F ? null : ('Taste: ' + verdict(down));
    }
    async seatGoto(seat, target) {
        await this.waitIdle();
        this.busy = true;
        try {
            let st = await this.seatLevel(seat);
            if (st.err) return { err: st.err };
            for (let i = 0; i < 5 && st.level !== target; i++) {
                const e = await this.seatPress(seat);
                if (e) return { err: e };
                await sleep(700);
                st = await this.seatLevel(seat);
                if (st.err) return { err: st.err };
            }
            return { level: st.level };
        } finally { this.busy = false; }
    }
    seatText(r) { return r.err ? r.err : (r.level ? 'Stufe ' + r.level : 'Aus'); }

    async seatCycle(seat) {
        const name = SEATS[seat][2];
        if (this.seat[seat]) { clearTimeout(this.seat[seat]); this.seat[seat] = null; }
        await this.msg('Sitzheizung ' + name + ' …');
        const cur = await this.seatLevel(seat);
        if (cur.err) { await this.val('CT_SEAT_' + seat, cur.err); await this.msg('Sitzheizung ' + name + ': ' + cur.err); return; }
        const target = (cur.level + 1) % 4;
        const r = await this.seatGoto(seat, target);
        await this.val('CT_SEAT_' + seat, this.seatText(r));
        if (r.err) { await this.msg('Sitzheizung ' + name + ': ' + r.err); return; }
        const mins = DURATIONS[this.dur][0];
        if (r.level && mins) {
            this.seat[seat] = setTimeout(async () => {
                this.seat[seat] = null;
                try { const o = await this.seatGoto(seat, 0); await this.val('CT_SEAT_' + seat, this.seatText(o)); } catch (e) { this.log.warn(e); }
                await this.msg('Sitzheizung ' + name + ': Zeit abgelaufen');
            }, mins * 60000);
        }
        await this.msg('Sitzheizung ' + name + ': ' + this.seatText(r) + (r.level && mins ? ' (' + DURATIONS[this.dur][1] + ')' : ''));
    }
    async cycleDur() {
        this.dur = (this.dur + 1) % DURATIONS.length;
        await this.val('CT_SEAT_DUR', DURATIONS[this.dur][1]);
    }

    // -------- Fenster / Dach / Rollo (auf/zu mit Bestätigung) --------
    async cover_(key) {
        const [label, target, sid, dOpen, dClose] = COVERS[key];
        if (!this.parked) { await this.msg('Erst „Aktualisieren" (oder Auto steht nicht).'); return; }
        const next = this.cover[key] === 'auf' ? 'zu' : 'auf';
        if (this.armed !== key || Date.now() - this.armedAt > 6000) {
            this.armed = key; this.armedAt = Date.now();
            await this.val(key, '→ ' + next + '?');
            await this.msg('Nochmal drücken: ' + label + ' ' + next);
            return;
        }
        this.armed = null;
        if (this.busy) { await this.msg('Bitte warten …'); return; }
        this.busy = true;
        try {
            await this.msg('Sende: ' + label + ' ' + next);
            const out = [label + ' ' + next];
            const u = await this.send(target, sid, next === 'auf' ? dOpen : dClose, out);
            const ok = u && u[0] !== 0x7F;
            if (ok) this.cover[key] = next;
            await this.val(key, ok ? next : 'Fehler');
            await this.lines(out);
            await this.msg(label + ': ' + (ok ? next : verdict(u)));
        } finally { this.busy = false; }
    }

    async press(key) {
        const [label, target, sid, data] = ACTIONS[key];
        if (!this.parked) { await this.msg('Erst „Aktualisieren" (oder Auto steht nicht).'); return; }
        if (this.armed !== key || Date.now() - this.armedAt > 6000) {
            this.armed = key; this.armedAt = Date.now();
            await this.msg('Nochmal drücken: ' + label);
            return;
        }
        this.armed = null;
        if (this.busy) { await this.msg('Bitte warten …'); return; }
        this.busy = true;
        try {
            await this.msg('Sende: ' + label);
            const out = [label];
            const u = await this.send(target, sid, data, out);
            await this.lines(out);
            await this.msg(label + ': ' + verdict(u));
        } finally { this.busy = false; }
    }

    async stop(key) {
        const [label, target, sid, data] = URGENT[key];
        const out = [label];
        try { await this.send(target, sid, data, out); } catch (e) { out.push('Fehler: ' + e.message); }
        await this.lines(out);
        await this.msg(label);
    }

    // -------- Status lesen --------
    async read() {
        if (this.busy) return;
        this.busy = true;
        const diag = [];
        try {
            await this.msg('Lese Fahrzeug …');
            const z = await this.req(BDC, 0x22, [0x25, 0x31]);
            if (z && z[0] === 0x62) { this.pwf = z[3] & 0x0F; this.pwfAt = Date.now(); }
            const zt = z && z[0] === 0x62 ? (PWF[z[3] & 0x0F] || hex(z[3])) : 'n/a';
            await this.val('CT_ST_ZUSTAND', zt); diag.push('Zustand: ' + zt);
            const k = await this.req(BDC, 0x22, [0xDC, 0x56]);
            const kt = k && k[0] === 0x62 ? (KLEMME[k[3]] || hex(k[3])) : 'n/a';
            await this.val('CT_ST_KLEMME', kt); diag.push('Klemme: ' + kt);
            for (const s of Object.keys(SEATS)) {
                const r = await this.seatLevel(s);
                await this.val('CT_SEAT_' + s, this.seatText(r));
                diag.push('Sitzhzg ' + SEATS[s][2] + ': ' + this.seatText(r));
            }
            diag.push('Stand: ' + (this.speed === null ? 'unbekannt' : this.speed.toFixed(1) + ' km/h'));
            await this.lines(diag);
            await this.msg('Aktualisiert.');
        } catch (e) {
            await this.msg('Fehler: ' + e.message);
        } finally { this.busy = false; }
    }
}

module.exports = { CarTest };
