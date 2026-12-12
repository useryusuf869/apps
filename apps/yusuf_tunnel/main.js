'use strict';
/**
 * Tunnel (yusuf_tunnel) - hält den WireGuard-Tunnel (wireproxy) zum Heimnetz offen.
 * Startet beim Hochfahren von selbst (startType autostart) und zeigt den Zustand auf dem Mittelbildschirm.
 * Siehe README.md für Einrichtung (tunnel.conf per SSH in den Datenordner).
 */
const mgu = require('./kit/mgu');
const { Tunnel } = require('./tunnel');

function hhmm(ts) { const d = new Date(ts); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }

const STATUS = {
    INIT: 'Starte …',
    NOBIN: 'wireproxy fehlt',
    DOWNLOAD: 'Lade wireproxy …',
    NOCONF: 'tunnel.conf fehlt – bitte ablegen (siehe unten)',
    BADCONF: 'tunnel.conf unvollständig',
    OFFLINE: 'Warte auf Internet (Uplink)',
    STARTING: 'Tunnel startet …',
    RUNNING: 'Tunnel läuft',
    FOREIGN: 'Tunnel läuft (anderer Dienst)',
    ERROR: 'Fehler',
};

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        const tun = new Tunnel(ctx);
        let drawing = false, again = false;

        async function draw() {
            if (drawing) { again = true; return; }
            drawing = true;
            try {
                do {
                    again = false;
                    const st = tun.state;
                    let head = STATUS[st] || st;
                    if (tun.detail && (st === 'BADCONF' || st === 'ERROR' || st === 'NOBIN' || st === 'OFFLINE')) head += ': ' + tun.detail;
                    else if (st === 'RUNNING' && tun.reach) head += tun.reach.ok ? ' · Heimnetz erreichbar' : ' · Heimnetz nicht erreichbar';
                    await ui.text('STATUS', head);
                    await ui.cells('ROW_BIN', 0, { Text1stCol: 'wireproxy', Text2ndCol: tun.hasBin() ? 'bereit' : (st === 'DOWNLOAD' ? 'lädt …' : 'fehlt') });
                    await ui.cells('ROW_CONF', 0, { Text1stCol: 'tunnel.conf', Text2ndCol: !tun.hasConf() ? 'fehlt' : (st === 'BADCONF' ? 'fehlerhaft' : 'gefunden') });
                    const proxyOn = st === 'RUNNING' || st === 'FOREIGN';
                    await ui.cells('ROW_SOCKS', 0, { Text1stCol: 'SOCKS-Proxy', Text2ndCol: proxyOn ? tun.opts.socks : 'aus' });
                    await ui.cells('ROW_HOME', 0, { Text1stCol: 'Heimnetz', Text2ndCol: tun.reach ? tun.reach.text + ' · ' + hhmm(tun.reach.at) : 'noch nicht getestet' });
                    await ui.text('INFO_LAST', tun.last ? 'wireproxy: ' + tun.last : '');
                    await ui.text('INFO_PATH', 'Ablage: ' + ctx.dataDir);
                } while (again);
            } catch (e) { log.warn('draw: ' + e.message); } finally { drawing = false; }
        }

        tun.onChange = () => { if (ui.isVisible('MAIN')) draw(); };

        ui.onClick('BTN_TEST', async () => {
            await ui.cells('ROW_HOME', 0, { Text1stCol: 'Heimnetz', Text2ndCol: 'teste …' });
            await tun.test();
            await draw();
        });
        ui.onClick('BTN_RESTART', async () => { tun.reach = null; await tun.restart(); await draw(); });
        ui.onClick('BTN_LOAD', async () => { tun.reach = null; await tun.reload(); await draw(); });

        ui.onVisible((state, on) => { if (state === 'MAIN' && on) { draw(); if (tun.state === 'RUNNING' || tun.state === 'FOREIGN') tun.test().catch(() => {}); } });

        tun.start();
        if (ui.isVisible('MAIN')) draw();
    },
});
