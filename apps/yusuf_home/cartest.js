'use strict';
/**
 * cartest.js - einfache Listen-/Diagnose-Ansicht der Fahrzeugsteuerung (Fallback zur Kachel-Oberfläche).
 * Nutzt CarCtl (carctl.js). Zweiter Klick bestätigt bewegliche Teile; STOPP sofort.
 */
const { SEATS } = require('./carctl');

const COVER_BTN = { CT_WFL: 'WFL', CT_WFR: 'WFR', CT_WRL: 'WRL', CT_WRR: 'WRR', CT_ROOF: 'ROOF', CT_BLIND: 'BLIND' };
const ACT_BTN = { CT_WVENT: 'WVENT', CT_WCLOSE: 'WCLOSE', CT_ROOF_TILT: 'ROOF_TILT' };
const STOP_BTN = { CT_WSTOP: 'WSTOP', CT_ROOF_STOP: 'ROOF_STOP' };

class CarTest {
    constructor(ctx, ctl) {
        this.ctx = ctx; this.ui = ctx.ui; this.ctl = ctl; this.log = ctx.log;
        this.arm = null; this.armAt = 0;
    }
    async init() {
        this.ctl.onChange(() => this.refresh());
        this.ui.onClick('CT_READ', () => this.read());
        this.ui.onClick('CT_DIAG_READ', () => this.read());
        this.ui.onClick('CT_ST_ZUSTAND', () => this.read());
        this.ui.onClick('CT_ST_KLEMME', () => this.read());
        this.ui.onClick('CT_DIAG', () => this.ui.open('DIAG'));
        Object.keys(SEATS).forEach((s) => this.ui.onClick('CT_SEAT_' + s, () => this.seat(s)));
        this.ui.onClick('CT_SEAT_DUR', () => { this.ctl.cycleDur(); });
        Object.keys(COVER_BTN).forEach((b) => this.ui.onClick(b, () => this.cover(b)));
        Object.keys(ACT_BTN).forEach((b) => this.ui.onClick(b, () => this.action(b)));
        Object.keys(STOP_BTN).forEach((b) => this.ui.onClick(b, () => this.stop(b)));
        await this.refresh();
        await this.msg('Bereit. „Aktualisieren" drücken.');
    }
    async msg(t) { await this.show('CT_MSG', t); }
    async val(name, v) { try { await this.ui.cells(name, 0, { Text2ndCol: v }); } catch (e) { this.log.warn(name + ': ' + e); } }
    async show(name, t) { try { await this.ui.text(name, t); } catch (e) { this.log.warn(name + ': ' + e); } }

    async refresh() {
        await this.val('CT_ST_ZUSTAND', this.ctl.zustandText());
        await this.val('CT_ST_KLEMME', this.ctl.klemmeText());
        await this.val('CT_SEAT_F', this.ctl.seatText('F'));
        await this.val('CT_SEAT_B', this.ctl.seatText('B'));
        await this.val('CT_SEAT_DUR', this.ctl.durText());
        for (const b of Object.keys(COVER_BTN)) await this.val(b, this.ctl.coverText(COVER_BTN[b]));
    }
    confirm(key) {
        if (this.arm === key && Date.now() - this.armAt < 6000) { this.arm = null; return true; }
        this.arm = key; this.armAt = Date.now(); return false;
    }
    async read() { await this.msg('Lese …'); const r = await this.ctl.readStatus(); if (r.raw) for (let i = 0; i < 8; i++) await this.show('CT_L' + (i + 1), r.raw[i] || ''); await this.msg(r.err ? 'Fehler: ' + r.err : 'Aktualisiert.'); }
    async seat(s) { await this.msg('Sitzheizung …'); const r = await this.ctl.seatCycle(s); await this.msg(r.err ? 'Sitzheizung: ' + r.err : 'Sitzheizung ' + this.ctl.seatText(s)); }
    async cover(b) {
        const key = COVER_BTN[b];
        if (!this.ctl.parked) return this.msg('Erst „Aktualisieren" (oder Auto steht nicht).');
        const dir = this.ctl.coverNext(key);
        if (!this.confirm(b)) { await this.val(b, '→ ' + dir + '?'); return this.msg('Nochmal drücken: ' + key + ' ' + dir); }
        await this.msg('Sende …');
        const r = await this.ctl.coverSet(key, dir);
        await this.msg(r.busy ? 'Bitte warten …' : (r.ok ? key + ': ' + dir : r.verdict));
    }
    async action(b) {
        const key = ACT_BTN[b];
        if (!this.ctl.parked) return this.msg('Erst „Aktualisieren" (oder Auto steht nicht).');
        if (!this.confirm(b)) return this.msg('Nochmal drücken zum Ausführen');
        await this.msg('Sende …');
        const r = await this.ctl.action(key);
        await this.msg(r.busy ? 'Bitte warten …' : r.verdict);
    }
    async stop(b) { await this.ctl.stop(STOP_BTN[b]); await this.msg('STOPP'); }
}

module.exports = { CarTest };
