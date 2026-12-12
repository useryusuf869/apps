'use strict';
/**
 * tunnel.js - startet wireproxy (WireGuard-Client mit SOCKS5) im iDrive, damit die App
 * von unterwegs über die FRITZ!Box das Heimnetz (Home Assistant) erreicht.
 *
 * Dateien im Daten-Verzeichnis der App (per SSH ablegen, wie home.json):
 *   - wireproxy      : die Binärdatei (ARM64, ausführbar)
 *   - tunnel.conf    : WireGuard-/wireproxy-Konfiguration (enthält [Socks5] BindAddress = 127.0.0.1:1065)
 * Fehlt eine davon, passiert nichts (die App läuft normal weiter, nur ohne Fernzugang).
 */
const fs = require('fs');
const path = require('path');
const net = require('net');
let spawn = null;
try { spawn = require('child_process').spawn; } catch (e) { /* kein child_process */ }

class Tunnel {
    constructor(ctx) { this.ctx = ctx; this.log = ctx.log; this.proc = null; this.last = ''; this.stop = false; }

    start() {
        if (!spawn) { this.log.warn('Tunnel: child_process nicht verfügbar'); return; }
        const dir = this.ctx.dataDir;
        this.bin = path.join(dir, 'wireproxy');
        this.cfg = path.join(dir, 'tunnel.conf');
        if (!fs.existsSync(this.bin) || !fs.existsSync(this.cfg)) {
            this.log.warn('Tunnel: wireproxy/tunnel.conf fehlen in ' + dir + ' – kein Fernzugang');
            return;
        }
        try { fs.chmodSync(this.bin, 0o755); } catch (e) { this.log.warn('Tunnel chmod: ' + e.message); }
        // läuft der Tunnel schon (z. B. in der App „Tunnel"), keinen zweiten starten
        const s = net.connect(1065, '127.0.0.1');
        let done = false;
        const go = (inUse) => {
            if (done) return; done = true; try { s.destroy(); } catch (e) { /* egal */ }
            if (inUse) this.log.info('Tunnel: Port 1065 schon belegt (App „Tunnel"?) – starte keinen zweiten');
            else this.run();
        };
        s.setTimeout(1200, () => go(false));
        s.on('connect', () => go(true));
        s.on('error', () => go(false));
    }

    run() {
        if (this.stop) return;
        try {
            this.proc = spawn(this.bin, ['-c', this.cfg], { stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (e) { this.log.error('Tunnel spawn: ' + e.message); return; }
        const onData = (d) => {
            const t = ('' + d).trim();
            if (t) { this.last = t.split('\n').pop(); this.log.info('wireproxy: ' + this.last); }
        };
        if (this.proc.stdout) this.proc.stdout.on('data', onData);
        if (this.proc.stderr) this.proc.stderr.on('data', onData);
        this.proc.on('error', (e) => this.log.error('wireproxy error: ' + e.message));
        this.proc.on('exit', (code) => {
            this.proc = null;
            this.log.warn('wireproxy beendet (code ' + code + '), Neustart in 10 s');
            if (!this.stop) setTimeout(() => this.run(), 10000);
        });
        this.log.info('Tunnel gestartet – SOCKS5 auf 127.0.0.1:1065');
    }

    shutdown() { this.stop = true; if (this.proc) { try { this.proc.kill(); } catch (e) { /* egal */ } } }
}

module.exports = { Tunnel };
