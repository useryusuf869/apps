'use strict';
/**
 * cartest.js - Fahrzeugtest (G21): liest Fahrzeugzustand und testet einzelne Werkstatt-Befehle.
 * Quelle der IDs: docs/g21-fernsteuerung-recherche.md (BDC_G05 / HKFM_G11, ungetestet am G21).
 *
 * Sicherheit:
 *  - nur im Stand (Geschwindigkeit bekannt und <= 0,5 km/h, nicht älter als 5 s)
 *  - jeder schreibende Befehl braucht einen zweiten Klick innerhalb von 6 s
 *  - kein Ver-/Entriegeln, keine Werkstatt-Testmodi
 */
const { Diag, hex, NRC, replyTo } = require('./kit/diag');

const BDC = 0x40, HKFM = 0x0D, FAS = 0x6D;

const PWF = { 0x1: 'Parken (Bordnetz n.i.O.)', 0x2: 'Parken', 0x3: 'Standfunktionen, Kunde nicht im Fzg', 0x5: 'Wohnen',
    0x7: 'Prüfen/Analyse/Diagnose', 0x8: 'Fahrbereitschaft herstellen', 0xA: 'Fahren', 0xC: 'Fahrbereitschaft beenden',
    0xE: 'nicht verfügbar', 0xF: 'ungültig' };
const KLEMME = { 0x00: 'Init', 0x02: 'KL30 (alles aus)', 0x04: 'KL30F', 0x06: 'KL30B', 0x09: 'KL15-Wechsel', 0x0A: 'KL15 (Zündung)', 0x0D: 'KL50 (Start)' };

// Schreibende Tests: [Button, Beschreibung, Ziel, SID, Daten]
const ACTIONS = {
    CT_SEAT_ON: ['Sitzheizung Fahrer Stufe 1 für 30 s', BDC, 0x2E, [0xE4, 0x32, 0x01, 30]],
    CT_SEAT_OFF: ['Sitzheizung Fahrer aus', BDC, 0x2E, [0xE4, 0x32, 0x00, 0x00]],
    CT_WIN_OPEN: ['Fahrerfenster auf 20 %', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x11, 20]],
    CT_WIN_CLOSE: ['Fahrerfenster schließen (0 %)', BDC, 0x31, [0x01, 0xA1, 0x7F, 0x11, 0]],
    CT_TAIL_OPEN: ['Heckklappe Antrieb auf (nur wenn entriegelt)', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x01]],
    CT_TAIL_SMO: ['Heckklappe öffnen (wie Taster, BDC AA80)', BDC, 0x31, [0x01, 0xAA, 0x80]],
    CT_TAIL_CLOSE: ['Heckklappe schließen (Antrieb)', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x02]],
    CT_TAIL_STOP: ['Heckklappe STOPP', HKFM, 0x2E, [0xD2, 0x48, 0x00, 0x00]],
    CT_STATE_WOHNEN: ['Fahrzeugzustand -> Wohnen', BDC, 0x31, [0x01, 0x10, 0x31, 0x05]],
    CT_STATE_PAD: ['Fahrzeugzustand -> Prüfen/Analyse', BDC, 0x31, [0x01, 0x10, 0x31, 0x07]],
    CT_STATE_PARKEN: ['Fahrzeugzustand -> Parken', BDC, 0x31, [0x01, 0x10, 0x31, 0x02]],
};
// STOPP darf immer sofort (ohne zweiten Klick) - es hält nur an
const NO_CONFIRM = { CT_TAIL_STOP: 1, CT_SEAT_OFF: 1 };

const bytes = (a) => (a || []).map((x) => hex(x)).join(' ');

function verdict(uds) {
    if (!uds) return 'keine Antwort (Timeout)';
    if (uds[0] === 0x7F) return 'ABGELEHNT ' + hex(uds[2]) + ' ' + (NRC[uds[2]] || '');
    return 'OK ' + bytes(uds.slice(0, 6));
}
// Zustandswechsel: wie ein Werkstatttester erst die erweiterte Sitzung (10 03) öffnen
const NEEDS_SESSION = { CT_STATE_WOHNEN: 1, CT_STATE_PAD: 1, CT_STATE_PARKEN: 1 };

class CarTest {
    constructor(ctx) {
        this.ctx = ctx; this.ui = ctx.ui; this.log = ctx.log;
        this.diag = new Diag(ctx.signals, ctx.log);
        this.speed = null; this.speedAt = 0;
        this.armed = null; this.armedAt = 0; this.busy = false;
        this.pwf = null; this.pwfAt = 0;   // zuletzt gelesener Fahrzeugzustand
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
            const s = await this.req(BDC, 0x22, [0xE4, 0x32]);
            out.push('Sitzhzg F: ' + (s && s[0] === 0x62 ? ('ein=' + s[3] + ' Stufe=' + s[4]) : verdict(s)));
            out.push('Heckklappe-SG ' + await idx(HKFM));
            out.push('Sitzmodul F ' + await idx(FAS));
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
        if (this.busy) return;
        this.busy = true;
        try {
            await this.show('CT_STATUS', 'Sende: ' + label);
            const out = [label];
            if (NEEDS_SESSION[key]) {
                const ses = await this.req(target, 0x10, [0x03], 4000);
                out.push('Sitzung 10 03: ' + verdict(ses));
            }
            let u = await this.req(target, sid, data, 6000);
            out.push('Antwort: ' + verdict(u));
            // Längen-Suche nur für WOHNEN und nur, wenn das Auto schon in Wohnen ist (ändert dann nichts)
            if (key === 'CT_STATE_WOHNEN' && u && u[0] === 0x7F && u[2] === 0x13 && this.pwf === 0x5) {
                const variants = [[0x05, 0x00], [0x00, 0x05], [0x05, 0x00, 0x00, 0x00], [0x00, 0x00, 0x00, 0x05]];
                for (const v of variants) {
                    u = await this.req(target, sid, [0x01, 0x10, 0x31].concat(v), 6000);
                    out.push(bytes(v) + ': ' + verdict(u));
                    if (!(u && u[0] === 0x7F && u[2] === 0x13)) break;
                }
            }
            if (NEEDS_SESSION[key]) {
                await new Promise((r) => setTimeout(r, 1500));
                const z = await this.req(BDC, 0x22, [0x25, 0x31]);
                if (z && z[0] === 0x62) { this.pwf = z[3] & 0x0F; this.pwfAt = Date.now(); }
                out.push('Zustand jetzt: ' + (z && z[0] === 0x62 ? (PWF[z[3] & 0x0F] || hex(z[3])) : verdict(z)));
            }
            await this.lines(out);
            await this.show('CT_STATUS', 'Fertig.');
        } catch (e) {
            await this.lines([label, 'Fehler: ' + e.message]);
        } finally { this.busy = false; }
    }
}

module.exports = { CarTest };
