'use strict';
/**
 * carctl.js - Fahrzeug-Steuerlogik (G21), ohne Oberfläche.
 * Wird von zwei Ansichten genutzt: cardash.js (Kachel-Oberfläche) und cartest.js (Liste/Diagnose).
 *
 * Quelle der IDs: docs/g21-fernsteuerung-recherche.md (BDC_G05 / FZD_G11 / IHKA_G05), am G21 getestet.
 * Sicherheit: nur im Stand; kein Ver-/Entriegeln, keine Heckklappe (nur mit Schlüssel am Fahrzeug).
 */
const { Diag, hex, NRC, replyTo } = require('./kit/diag');

const BDC = 0x40, FZD = 0x56, IHKA = 0x78;

const PWF = { 0x1: 'Parken', 0x2: 'Parken', 0x3: 'Standfunktionen', 0x5: 'Wohnen',
    0x7: 'Prüfen/Diagnose', 0x8: 'Fahrbereitschaft', 0xA: 'Fahren', 0xC: 'Fahrt-Ende',
    0xE: 'n. verfügbar', 0xF: 'ungültig' };
const KLEMME = { 0x00: 'Init', 0x02: 'aus', 0x04: 'KL30F', 0x06: 'Standby', 0x09: 'Wechsel', 0x0A: 'Zündung', 0x0D: 'Start' };

const SEATS = { F: [0x1B, 19, 'Fahrer'], B: [0x1C, 20, 'Beifahrer'] };     // [Klima-Taste, Byte in D8DB, Name]
const DURATIONS = [[0, 'dauerhaft'], [10, '10 Min'], [30, '30 Min'], [60, '1 Std']];

// Fenster/Dach/Rollo: [Name, Ziel, SID, Daten-auf, Daten-zu]
const COVERS = {
    WFL: ['Fenster Fahrer', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x11, 100], [0x01, 0xA1, 0x7F, 0x11, 0]],
    WFR: ['Fenster Beifahrer', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x12, 100], [0x01, 0xA1, 0x7F, 0x12, 0]],
    WRL: ['Fenster hinten links', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x13, 100], [0x01, 0xA1, 0x7F, 0x13, 0]],
    WRR: ['Fenster hinten rechts', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x14, 100], [0x01, 0xA1, 0x7F, 0x14, 0]],
    ROOF: ['Panoramadach', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x02], [0x01, 0xA1, 0x86, 0xA1, 100, 0x01]],
    BLIND: ['Rollo', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA2, 0, 0x02], [0x01, 0xA1, 0x86, 0xA2, 100, 0x02]],
};
// Einfache Aktionen (bewegen Glas): [Name, Ziel, SID, Daten]
const ACTIONS = {
    WVENT: ['Alle Fenster lüften (15 %)', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 15]],
    WCLOSE: ['Alle Fenster schließen', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x40, 0]],
    ROOF_TILT: ['Panoramadach kippen', FZD, 0x31, [0x01, 0xA1, 0x86, 0xA1, 0, 0x01]],
};
// STOPP: sofort
const URGENT = {
    WSTOP: ['Fenster STOPP', BDC, 0x31, [0x02, 0xA1, 0x7F]],
    ROOF_STOP: ['Dach/Rollo STOPP', FZD, 0x31, [0x02, 0xA1, 0x86]],
};
const SESSION_NRC = { 0x22: 1, 0x31: 1, 0x7E: 1, 0x7F: 1 };

const bytes = (a) => (a || []).map((x) => hex(x)).join(' ');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function verdict(uds) {
    if (!uds) return 'keine Antwort';
    if (uds[0] === 0x7F) return 'abgelehnt ' + hex(uds[2]) + ' ' + (NRC[uds[2]] || '');
    return 'OK ' + bytes(uds.slice(0, 6));
}

class CarCtl {
    constructor(ctx) {
        this.ctx = ctx; this.log = ctx.log;
        this.diag = new Diag(ctx.signals, ctx.log);
        this.speed = null; this.speedAt = 0;
        this.busy = false;
        this.pwf = null; this.pwfAt = 0; this.klemme = null;
        this.dur = 0;
        this.seatLvl = { F: null, B: null };     // zuletzt bekannte Stufe
        this.seatTimer = { F: null, B: null };    // Abschalt-Timer
        this.cover = {};                          // WFL.. -> 'auf' | 'zu'
        this._listeners = [];
    }
    onChange(fn) { this._listeners.push(fn); }
    _emit(ev) { this._listeners.forEach((f) => { try { f(ev || {}); } catch (e) { this.log.warn(e); } }); }

    async init() {
        this.ctx.signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusCarSpeed2: (v) => {
                const raw = v && v.speedVehicleCentreOfGravity;
                if (typeof raw === 'number' && isFinite(raw) && raw >= 0 && raw < 65535) { this.speed = raw * 0.015625; this.speedAt = Date.now(); }
            },
        }, this.log, { pollMs: 2000 }).catch((e) => this.log.warn('speed: ' + e));
        await this.diag.init();
    }

    get parked() {
        if (this.speed !== null && Date.now() - this.speedAt < 5000) return this.speed <= 0.5;
        return [0x1, 0x2, 0x3, 0x5, 0x7].indexOf(this.pwf) >= 0 && Date.now() - this.pwfAt < 120000;
    }
    zustandText() { return this.pwf === null ? '—' : (PWF[this.pwf] || hex(this.pwf)); }
    klemmeText() { return this.klemme === null ? '—' : (KLEMME[this.klemme] || hex(this.klemme)); }
    durText() { return DURATIONS[this.dur][1]; }
    seatText(s) { const v = this.seatLvl[s]; return v === null ? '—' : (v ? 'Stufe ' + v : 'Aus'); }
    coverText(k) { return this.cover[k] || '—'; }

    async req(target, sid, data, timeoutMs) {
        this.log.info('CAR -> ' + hex(target) + ' ' + hex(sid) + ' ' + bytes(data));
        const uds = await this.diag.physical(target, sid, data, timeoutMs || 4000, replyTo(sid, data));
        this.log.info('CAR <- ' + hex(target) + ' ' + (uds ? bytes(uds) : 'timeout'));
        return uds;
    }
    async waitIdle() { for (let i = 0; i < 40 && this.busy; i++) await sleep(250); }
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

    cycleDur() { this.dur = (this.dur + 1) % DURATIONS.length; this._emit({ what: 'dur' }); return this.durText(); }
    setDur(i) { this.dur = ((i % DURATIONS.length) + DURATIONS.length) % DURATIONS.length; this._emit({ what: 'dur' }); return this.durText(); }

    // -------- Sitzheizung (simulierte Klima-Taste) --------
    async seatLevelRead(seat) {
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
            let st = await this.seatLevelRead(seat);
            if (st.err) return { err: st.err };
            for (let i = 0; i < 5 && st.level !== target; i++) {
                const e = await this.seatPress(seat);
                if (e) return { err: e };
                await sleep(700);
                st = await this.seatLevelRead(seat);
                if (st.err) return { err: st.err };
            }
            this.seatLvl[seat] = st.level;
            return { level: st.level };
        } finally { this.busy = false; }
    }
    // Direkt auf eine Stufe (0..3) stellen; plant Abschaltung je nach Dauer
    async seatSet(seat, level) {
        if (this.seatTimer[seat]) { clearTimeout(this.seatTimer[seat]); this.seatTimer[seat] = null; }
        const r = await this.seatGoto(seat, level);
        this._emit({ what: 'seat', seat });
        if (r.err) return r;
        const mins = DURATIONS[this.dur][0];
        if (r.level && mins) {
            this.seatTimer[seat] = setTimeout(async () => {
                this.seatTimer[seat] = null;
                try { await this.seatGoto(seat, 0); } catch (e) { this.log.warn(e); }
                this._emit({ what: 'seat', seat, auto: true });
            }, mins * 60000);
        }
        return r;
    }
    // Einmal weiterschalten (Aus->1->2->3->Aus); plant Abschaltung je nach Dauer
    async seatCycle(seat) {
        if (this.seatTimer[seat]) { clearTimeout(this.seatTimer[seat]); this.seatTimer[seat] = null; }
        const cur = await this.seatLevelRead(seat);
        if (cur.err) { this.seatLvl[seat] = null; this._emit({ what: 'seat', seat }); return { err: cur.err }; }
        const target = (cur.level + 1) % 4;
        const r = await this.seatGoto(seat, target);
        this._emit({ what: 'seat', seat });
        if (r.err) return r;
        const mins = DURATIONS[this.dur][0];
        if (r.level && mins) {
            this.seatTimer[seat] = setTimeout(async () => {
                this.seatTimer[seat] = null;
                try { await this.seatGoto(seat, 0); } catch (e) { this.log.warn(e); }
                this._emit({ what: 'seat', seat, auto: true });
            }, mins * 60000);
        }
        return r;
    }

    // -------- Fenster/Dach/Rollo --------
    async coverSet(key, dir) {   // dir: 'auf' | 'zu'
        const [label, target, sid, dOpen, dClose] = COVERS[key];
        if (this.busy) return { busy: true };
        this.busy = true;
        try {
            const out = [label + ' ' + dir];
            const u = await this.send(target, sid, dir === 'auf' ? dOpen : dClose, out);
            const ok = u && u[0] !== 0x7F;
            if (ok) this.cover[key] = dir;
            this._emit({ what: 'cover', key });
            return { ok: !!ok, verdict: verdict(u), out };
        } finally { this.busy = false; }
    }
    coverNext(key) { return this.cover[key] === 'auf' ? 'zu' : 'auf'; }

    async action(key) {
        const [label, target, sid, data] = ACTIONS[key];
        if (this.busy) return { busy: true };
        this.busy = true;
        try { const out = [label]; const u = await this.send(target, sid, data, out); return { verdict: verdict(u), out }; }
        finally { this.busy = false; }
    }
    async stop(key) {
        const [label, target, sid, data] = URGENT[key];
        const out = [label];
        try { await this.send(target, sid, data, out); } catch (e) { out.push('Fehler: ' + e.message); }
        return { out };
    }

    // -------- Status lesen --------
    async readStatus() {
        if (this.busy) return { busy: true };
        this.busy = true;
        const raw = [];
        try {
            const z = await this.req(BDC, 0x22, [0x25, 0x31]);
            if (z && z[0] === 0x62) { this.pwf = z[3] & 0x0F; this.pwfAt = Date.now(); }
            raw.push('Zustand: ' + this.zustandText());
            const k = await this.req(BDC, 0x22, [0xDC, 0x56]);
            if (k && k[0] === 0x62) this.klemme = k[3];
            raw.push('Klemme: ' + this.klemmeText());
            for (const s of Object.keys(SEATS)) {
                const r = await this.seatLevelRead(s);
                this.seatLvl[s] = r.err ? null : r.level;
                raw.push('Sitzhzg ' + SEATS[s][2] + ': ' + (r.err || this.seatText(s)));
            }
            raw.push('Stand: ' + (this.speed === null ? 'unbekannt' : this.speed.toFixed(1) + ' km/h'));
            this._emit({ what: 'status' });
            return { raw };
        } catch (e) { return { err: e.message, raw }; }
        finally { this.busy = false; }
    }
}

module.exports = { CarCtl, SEATS, DURATIONS, COVERS, ACTIONS, URGENT, PWF, KLEMME, verdict };
