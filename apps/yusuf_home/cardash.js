'use strict';
/**
 * cardash.js - Kachel-Oberfläche (Canvas) für die Fahrzeugsteuerung.
 * Getrennte Schaltflächen: Sitzheizung Aus/1/2/3, Fenster/Dach je Auf und Zu.
 * Touch über ctx.onTap; gezeichnet über ctx.canvas/loop. Logik: carctl.js.
 */
const C = {
    bg: [18, 20, 26, 255], tile: [34, 38, 47, 255], on: [40, 60, 96, 255], onSeat: [70, 48, 24, 255],
    danger: [70, 32, 32, 255], txt: [236, 239, 246, 255], sub: [150, 157, 170, 255], line: [52, 57, 68, 255],
    blue: [86, 158, 246, 255], orange: [246, 158, 62, 255], green: [96, 196, 128, 255], red: [238, 96, 84, 255],
    pill: [40, 44, 54, 255], pillOn: [86, 158, 246, 255],
};
const TABS = [['klima', 'Klima & Sitze'], ['fenster', 'Fenster'], ['dach', 'Dach']];
const W = 1600, H = 520;

class CarDash {
    constructor(ctx, ctl) {
        this.ctx = ctx; this.ui = ctx.ui; this.ctl = ctl; this.log = ctx.log;
        this.tab = 'klima'; this.hits = []; this.loop = null;
        this.msg = ''; this.msgAt = 0;
    }
    init() {
        this.ctl.onChange(() => this.kick());
        this.ctx.onTap((x, y) => this.tap(x, y));
        this.loop = this.ctx.loop('CARDASH', 5, () => this.draw());
    }
    kick() { if (this.loop) this.loop.kick(); }
    say(m) { this.msg = m; this.msgAt = Date.now(); this.kick(); }
    tap(x, y) {
        const h = this.hits.find((t) => x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h);
        if (h) Promise.resolve().then(() => h.fn()).catch((e) => this.say('Fehler: ' + e.message));
    }
    gate() { if (this.ctl.parked) return true; this.say('Erst „Aktualisieren" (oder Auto steht nicht).'); return false; }

    // ---- Aktionen ----
    async doRefresh() { this.say('Aktualisiere …'); const r = await this.ctl.readStatus(); this.say(r.err ? 'Fehler: ' + r.err : 'Aktualisiert.'); }
    async doSeat(s, lvl) { this.say('Sitzheizung …'); const r = await this.ctl.seatSet(s, lvl); this.say(r.err ? 'Sitzheizung: ' + r.err : 'Sitzheizung ' + (s === 'F' ? 'Fahrer' : 'Beifahrer') + ' ' + this.ctl.seatText(s)); }
    doDur(i) { this.say('Abschaltung: ' + this.ctl.setDur(i)); }
    async doCover(key, dir) {
        if (!this.gate()) return;
        this.say('Sende …');
        const r = await this.ctl.coverSet(key, dir);
        this.say(r.busy ? 'Bitte warten …' : (r.ok ? key + ': ' + dir : r.verdict));
    }
    async doAction(key) { if (!this.gate()) return; this.say('Sende …'); const r = await this.ctl.action(key); this.say(r.busy ? 'Bitte warten …' : r.verdict); }
    async doStop(key) { await this.ctl.stop(key); this.say('STOPP'); }

    // ---- Bausteine ----
    btn(cv, x, y, w, h, label, o) {
        o = o || {};
        const bg = o.danger ? C.danger : (o.on ? (o.seat ? C.onSeat : C.on) : C.tile);
        cv.card(x, y, w, h, 14, [[0, bg], [1, bg]]);
        const accent = o.accent || C.blue;
        if (o.on) cv.strokeRoundRect(x, y, w, h, 14, 3, accent);
        const col = o.danger ? C.red : (o.on ? accent : C.txt);
        cv.text(label, x + w / 2, y + h / 2 - (o.size || 30) / 2 - 2, o.size || 30, col, { align: 'center' });
    }
    lbl(cv, t, x, y) { cv.text(t, x, y, 25, C.sub); }
    pill(cv, x, y, w, h, label, on) {
        cv.roundRect(x, y, w, h, h / 2, on ? C.pillOn : C.pill);
        cv.text(label, x + w / 2, y + h / 2 - 15, 27, on ? [255, 255, 255, 255] : C.sub, { align: 'center' });
    }
    push(x, y, w, h, fn) { this.hits.push({ x, y, w, h, fn }); }

    draw() {
        const cv = this.ctx.canvas(W, H);
        cv.clear(C.bg);
        this.hits = [];
        const ctl = this.ctl;

        // Kopf: Reiter + Aktualisieren (links von der Statusleiste halten)
        let tx = 24;
        TABS.forEach(([id, label]) => {
            const w = 232;
            this.pill(cv, tx, 18, w, 52, label, this.tab === id);
            this.push(tx, 18, w, 52, () => { this.tab = id; this.kick(); });
            tx += w + 12;
        });
        this.pill(cv, tx + 10, 18, 232, 52, 'Aktualisieren', false);
        this.push(tx + 10, 18, 232, 52, () => this.doRefresh());

        // Statuszeile
        const fresh = this.msg && Date.now() - this.msgAt < 5000;
        const status = fresh ? this.msg
            : 'Zustand: ' + ctl.zustandText() + '   ·   Klemme: ' + ctl.klemmeText()
              + '   ·   ' + (ctl.speed === null ? 'Stand unbekannt' : 'Tempo ' + ctl.speed.toFixed(0) + ' km/h');
        cv.text(status, 24, 86, 25, fresh ? C.orange : C.sub);
        cv.line(24, 118, W - 24, 118, 2, C.line);

        if (this.tab === 'klima') this.drawKlima(cv);
        else if (this.tab === 'fenster') this.drawFenster(cv);
        else this.drawDach(cv);

        return this.ui.image('CARDASH_GFX', cv);
    }

    // 4 Knöpfe nebeneinander (volle Breite)
    row4(cv, y, h, items) {
        const bw = (W - 48 - 3 * 12) / 4;   // 24 Rand je Seite, 12 Lücke
        items.forEach((it, i) => {
            const x = 24 + i * (bw + 12);
            this.btn(cv, x, y, bw, h, it.label, it.o);
            this.push(x, y, bw, h, it.fn);
        });
    }

    drawKlima(cv) {
        const ctl = this.ctl;
        const seats = [['F', 'Sitzheizung Fahrer', 138], ['B', 'Sitzheizung Beifahrer', 252]];
        seats.forEach(([s, name, y]) => {
            this.lbl(cv, name, 28, y);
            const lvl = ctl.seatLvl[s];
            this.row4(cv, y + 30, 66, [
                { label: 'Aus', o: { on: lvl === 0, seat: true, accent: C.orange }, fn: () => this.doSeat(s, 0) },
                { label: 'Stufe 1', o: { on: lvl === 1, seat: true, accent: C.orange }, fn: () => this.doSeat(s, 1) },
                { label: 'Stufe 2', o: { on: lvl === 2, seat: true, accent: C.orange }, fn: () => this.doSeat(s, 2) },
                { label: 'Stufe 3', o: { on: lvl === 3, seat: true, accent: C.orange }, fn: () => this.doSeat(s, 3) },
            ]);
        });
        this.lbl(cv, 'Abschaltung nach', 28, 366);
        this.row4(cv, 396, 66, [
            { label: 'dauerhaft', o: { on: ctl.dur === 0 }, fn: () => this.doDur(0) },
            { label: '10 Min', o: { on: ctl.dur === 1 }, fn: () => this.doDur(1) },
            { label: '30 Min', o: { on: ctl.dur === 2 }, fn: () => this.doDur(2) },
            { label: '1 Std', o: { on: ctl.dur === 3 }, fn: () => this.doDur(3) },
        ]);
    }

    // Zeile mit Namen links + Auf/Zu rechts
    coverRow(cv, y, h, key, name) {
        const st = this.ctl.cover[key];
        cv.text(name, 28, y + h / 2 - 15, 28, C.txt);
        cv.text(st === 'auf' ? 'offen' : (st === 'zu' ? 'geschlossen' : ''), 28, y + h / 2 + 12, 21, C.sub);
        const bw = 540, x1 = W - 24 - 2 * bw - 14, x2 = W - 24 - bw;
        this.btn(cv, x1, y, bw, h, 'Auf', { on: st === 'auf', accent: C.blue });
        this.push(x1, y, bw, h, () => this.doCover(key, 'auf'));
        this.btn(cv, x2, y, bw, h, 'Zu', { on: st === 'zu', accent: C.blue });
        this.push(x2, y, bw, h, () => this.doCover(key, 'zu'));
    }

    drawFenster(cv) {
        const wins = [['WFL', 'Fenster Fahrer'], ['WFR', 'Fenster Beifahrer'], ['WRL', 'Fenster hinten links'], ['WRR', 'Fenster hinten rechts']];
        let y = 134;
        wins.forEach(([k, name]) => { this.coverRow(cv, y, 62, k, name); y += 70; });
        const ay = y + 6, bw = (W - 48 - 2 * 12) / 3;
        [['Lüften 15 %', C.green, () => this.doAction('WVENT')], ['Alle zu', C.blue, () => this.doAction('WCLOSE')]]
            .forEach((it, i) => { const x = 24 + i * (bw + 12); this.btn(cv, x, ay, bw, 70, it[0], { on: true, accent: it[1] }); this.push(x, ay, bw, 70, it[2]); });
        const xs = 24 + 2 * (bw + 12);
        this.btn(cv, xs, ay, bw, 70, 'STOPP', { danger: true }); this.push(xs, ay, bw, 70, () => this.doStop('WSTOP'));
    }

    drawDach(cv) {
        const ctl = this.ctl;
        // Panoramadach: Auf / Zu / Kippen
        this.lbl(cv, 'Panoramadach · ' + (ctl.cover.ROOF === 'auf' ? 'offen' : ctl.cover.ROOF === 'zu' ? 'geschlossen' : '—'), 28, 140);
        let y = 168;
        const bw = (W - 48 - 2 * 12) / 3;
        this.btn(cv, 24, y, bw, 78, 'Auf', { on: ctl.cover.ROOF === 'auf', accent: C.blue }); this.push(24, y, bw, 78, () => this.doCover('ROOF', 'auf'));
        this.btn(cv, 24 + bw + 12, y, bw, 78, 'Zu', { on: ctl.cover.ROOF === 'zu', accent: C.blue }); this.push(24 + bw + 12, y, bw, 78, () => this.doCover('ROOF', 'zu'));
        this.btn(cv, 24 + 2 * (bw + 12), y, bw, 78, 'Kippen', {}); this.push(24 + 2 * (bw + 12), y, bw, 78, () => this.doAction('ROOF_TILT'));
        // Rollo: Auf / Zu
        this.lbl(cv, 'Rollo · ' + (ctl.cover.BLIND === 'auf' ? 'offen' : ctl.cover.BLIND === 'zu' ? 'geschlossen' : '—'), 28, 280);
        y = 308;
        const bw2 = (W - 48 - 12) / 2;
        this.btn(cv, 24, y, bw2, 78, 'Auf', { on: ctl.cover.BLIND === 'auf', accent: C.blue }); this.push(24, y, bw2, 78, () => this.doCover('BLIND', 'auf'));
        this.btn(cv, 24 + bw2 + 12, y, bw2, 78, 'Zu', { on: ctl.cover.BLIND === 'zu', accent: C.blue }); this.push(24 + bw2 + 12, y, bw2, 78, () => this.doCover('BLIND', 'zu'));
        // STOPP
        this.btn(cv, 24, 416, W - 48, 80, 'Dach / Rollo  STOPP', { danger: true, size: 34 }); this.push(24, 416, W - 48, 80, () => this.doStop('ROOF_STOP'));
    }
}

module.exports = { CarDash };
