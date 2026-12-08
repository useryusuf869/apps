'use strict';
/**
 * cardash.js - Kachel-Oberfläche (Canvas) für die Fahrzeugsteuerung, im Stil der M-Vitals-Seiten.
 * Nutzt CarCtl (carctl.js) für die Logik. Touch über ctx.onTap; gezeichnet über ctx.canvas/loop.
 */
const C = {
    bg: [18, 20, 26, 255], tile: [30, 33, 41, 255], tileOn: [38, 44, 56, 255],
    txt: [236, 239, 246, 255], sub: [150, 157, 170, 255], line: [52, 57, 68, 255],
    blue: [74, 150, 240, 255], orange: [242, 146, 46, 255], green: [86, 190, 120, 255],
    red: [230, 86, 74, 255], pill: [40, 44, 54, 255], pillOn: [74, 150, 240, 255],
};
const TABS = [['klima', 'Klima & Sitze'], ['fenster', 'Fenster'], ['dach', 'Dach']];

class CarDash {
    constructor(ctx, ctl) {
        this.ctx = ctx; this.ui = ctx.ui; this.ctl = ctl; this.log = ctx.log;
        this.tab = 'klima';
        this.hits = [];
        this.arm = null; this.armAt = 0;
        this.msg = ''; this.msgAt = 0;
        this.loop = null;
    }
    init() {
        this.ctl.onChange(() => this.kick());
        this.ctx.onTap((x, y) => this.tap(x, y));
        this.loop = this.ctx.loop('CARDASH', 5, () => this.draw());
    }
    kick() { if (this.loop) this.loop.kick(); }
    say(m) { this.msg = m; this.msgAt = Date.now(); this.kick(); }

    confirm(key) {   // true = ausführen, false = erst bestätigen
        if (this.arm === key && Date.now() - this.armAt < 6000) { this.arm = null; return true; }
        this.arm = key; this.armAt = Date.now(); this.kick();
        return false;
    }

    tap(x, y) {
        const h = this.hits.find((t) => x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h);
        if (!h) return;
        Promise.resolve().then(() => h.fn()).catch((e) => this.say('Fehler: ' + e.message));
    }

    // ---- Aktionen ----
    async doRefresh() { this.say('Aktualisiere …'); const r = await this.ctl.readStatus(); this.say(r.err ? 'Fehler: ' + r.err : 'Aktualisiert.'); }
    async doSeat(seat) {
        this.say('Sitzheizung …');
        const r = await this.ctl.seatCycle(seat);
        this.say(r.err ? 'Sitzheizung: ' + r.err : 'Sitzheizung ' + this.ctl.seatText(seat));
    }
    doDur() { this.say('Abschaltung: ' + this.ctl.cycleDur()); }
    async doCover(key) {
        if (!this.ctl.parked) return this.say('Erst „Aktualisieren" (oder Auto steht nicht).');
        const dir = this.ctl.coverNext(key);
        if (!this.confirm('C' + key)) return this.say('Nochmal: ' + key + ' ' + dir);
        this.say('Sende …');
        const r = await this.ctl.coverSet(key, dir);
        this.say(r.busy ? 'Bitte warten …' : (r.ok ? key + ': ' + dir : r.verdict));
    }
    async doAction(key) {
        if (!this.ctl.parked) return this.say('Erst „Aktualisieren" (oder Auto steht nicht).');
        if (!this.confirm('A' + key)) return this.say('Nochmal drücken zum Ausführen');
        this.say('Sende …');
        const r = await this.ctl.action(key);
        this.say(r.busy ? 'Bitte warten …' : r.verdict);
    }
    async doStop(key) { await this.ctl.stop(key); this.say('STOPP'); }

    // ---- Zeichnen ----
    tile(cv, x, y, w, h, o) {
        const armed = o.armKey && this.arm === o.armKey && Date.now() - this.armAt < 6000;
        const on = !!o.on;
        cv.card(x, y, w, h, 18, [[0, on ? C.tileOn : C.tile], [1, on ? C.tileOn : C.tile]]);
        if (on && o.accent) cv.roundRect(x, y, 10, h, 5, o.accent);
        if (armed) cv.strokeRoundRect(x, y, w, h, 18, 3, C.orange);
        cv.text(o.label, x + 28, y + 22, 26, C.sub);
        const val = armed ? '→ ' + (o.next || '?') : (o.value || '');
        cv.text(val, x + 28, y + h - 60, 46, armed ? C.orange : (on && o.accent ? o.accent : C.txt));
        if (o.hint) cv.text(o.hint, x + w - 24, y + 28, 24, C.sub, { align: 'right' });
    }
    pill(cv, x, y, w, h, label, on) {
        cv.roundRect(x, y, w, h, h / 2, on ? C.pillOn : C.pill);
        cv.text(label, x + w / 2, y + h / 2 - 15, 28, on ? [255, 255, 255, 255] : C.sub, { align: 'center' });
    }
    push(x, y, w, h, fn, armKey) { this.hits.push({ x, y, w, h, fn, armKey }); }

    draw() {
        const cv = this.ctx.canvas(1600, 520);
        cv.clear(C.bg);
        this.hits = [];
        const ctl = this.ctl;

        // Kopf: Tabs + Aktualisieren
        let tx = 24;
        TABS.forEach(([id, label]) => {
            const w = 250;
            this.pill(cv, tx, 8, w, 54, label, this.tab === id);
            this.push(tx, 8, w, 54, () => { this.tab = id; this.arm = null; this.kick(); });
            tx += w + 14;
        });
        this.pill(cv, 1600 - 24 - 260, 8, 260, 54, 'Aktualisieren', false);
        this.push(1600 - 24 - 260, 8, 260, 54, () => this.doRefresh());

        // Statuszeile
        const fresh = this.msg && Date.now() - this.msgAt < 5000;
        const status = fresh ? this.msg
            : 'Zustand: ' + ctl.zustandText() + '   ·   Klemme: ' + ctl.klemmeText()
              + '   ·   ' + (ctl.speed === null ? 'Stand unbekannt' : 'Tempo ' + ctl.speed.toFixed(0) + ' km/h');
        cv.text(status, 24, 76, 26, fresh ? C.orange : C.sub);
        cv.line(24, 112, 1576, 112, 2, C.line);

        const y0 = 128;
        if (this.tab === 'klima') this.drawKlima(cv, y0);
        else if (this.tab === 'fenster') this.drawFenster(cv, y0);
        else this.drawDach(cv, y0);

        return this.ui.image('CARDASH_GFX', cv);
    }

    drawKlima(cv, y0) {
        const ctl = this.ctl;
        const w = 764, h = 170;
        [['F', 24], ['B', 812]].forEach(([s, x]) => {
            const lvl = ctl.seatLvl[s] || 0;
            this.tile(cv, x, y0, w, h, { label: 'Sitzheizung ' + (s === 'F' ? 'Fahrer' : 'Beifahrer'),
                value: ctl.seatText(s), on: lvl > 0, accent: C.orange, hint: 'tippen = Stufe +' });
            this.push(x, y0, w, h, () => this.doSeat(s));
        });
        const dy = y0 + h + 22;
        this.tile(cv, 24, dy, 1552, 120, { label: 'Abschaltung nach', value: ctl.durText(), hint: 'tippen = ändern' });
        this.push(24, dy, 1552, 120, () => this.doDur());
    }

    drawFenster(cv, y0) {
        const w = 764, h = 120;
        const wins = [['WFL', 'Fahrer', 24, y0], ['WFR', 'Beifahrer', 812, y0],
            ['WRL', 'hinten links', 24, y0 + h + 16], ['WRR', 'hinten rechts', 812, y0 + h + 16]];
        wins.forEach(([k, name, x, y]) => {
            const open = this.ctl.cover[k] === 'auf';
            this.tile(cv, x, y, w, h, { label: 'Fenster ' + name, value: this.ctl.coverText(k),
                on: open, accent: C.blue, next: this.ctl.coverNext(k), armKey: 'C' + k });
            this.push(x, y, w, h, () => this.doCover(k), 'C' + k);
        });
        const ay = y0 + 2 * h + 32, aw = 501;
        const acts = [['WVENT', 'Lüften 15 %', C.green, 24], ['WCLOSE', 'Alle zu', C.blue, 549], ['WSTOP', 'STOPP', C.red, 1074]];
        acts.forEach(([k, label, col, x]) => {
            const urgent = k === 'WSTOP';
            this.tile(cv, x, ay, aw, 108, { label: urgent ? 'Sofort' : 'Aktion', value: label, on: true, accent: col, armKey: urgent ? null : 'A' + k });
            this.push(x, ay, aw, 108, () => urgent ? this.doStop(k) : this.doAction(k), urgent ? null : 'A' + k);
        });
    }

    drawDach(cv, y0) {
        const w = 764, h = 160;
        const roofOpen = this.ctl.cover.ROOF === 'auf';
        this.tile(cv, 24, y0, w, h, { label: 'Panoramadach', value: this.ctl.coverText('ROOF'), on: roofOpen, accent: C.blue, next: this.ctl.coverNext('ROOF'), armKey: 'CROOF' });
        this.push(24, y0, w, h, () => this.doCover('ROOF'), 'CROOF');
        this.tile(cv, 812, y0, w, h, { label: 'Panoramadach', value: 'kippen', on: true, accent: C.blue, armKey: 'AROOF_TILT' });
        this.push(812, y0, w, h, () => this.doAction('ROOF_TILT'), 'AROOF_TILT');
        const y1 = y0 + h + 20;
        const blindOpen = this.ctl.cover.BLIND === 'auf';
        this.tile(cv, 24, y1, w, h, { label: 'Rollo', value: this.ctl.coverText('BLIND'), on: blindOpen, accent: C.blue, next: this.ctl.coverNext('BLIND'), armKey: 'CBLIND' });
        this.push(24, y1, w, h, () => this.doCover('BLIND'), 'CBLIND');
        this.tile(cv, 812, y1, w, h, { label: 'Sofort', value: 'Dach/Rollo STOPP', on: true, accent: C.red });
        this.push(812, y1, w, h, () => this.doStop('ROOF_STOP'));
    }
}

module.exports = { CarDash };
