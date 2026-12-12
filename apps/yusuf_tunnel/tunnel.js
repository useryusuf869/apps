'use strict';
/**
 * tunnel.js - wireproxy (WireGuard-Client mit SOCKS5-Proxy) im iDrive betreiben.
 *
 * Dateien im Datenordner der App:
 *   wireproxy        ARM64-Programm (wird beim ersten Start von GitHub geladen, SHA-256 geprüft)
 *   tunnel.conf      WireGuard-Konfiguration der FRITZ!Box (enthält Schlüssel, nie loggen!)
 *   tunnel.run.conf  Arbeitskopie mit [Socks5]-Abschnitt (wird von der App erzeugt)
 *   tunnel.json      optional: { "test": "192.168.178.41:8123", "socks": "127.0.0.1:1065" }
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const https = require('https');
const zlib = require('zlib');
const dns = require('dns');
const crypto = require('crypto');
const { URL } = require('url');
let spawn = null;
try { spawn = require('child_process').spawn; } catch (e) { /* kein child_process */ }

const WP_VERSION = 'v1.1.3';
const WP_URL = 'https://github.com/windtf/wireproxy/releases/download/' + WP_VERSION + '/wireproxy_linux_arm64.tar.gz';
const WP_SHA256 = '5852e32671afb8918c39c59330b85f833c187ed41b6b1f683c90b6bfd320f3fa';   // der entpackte "wireproxy"
const DEFAULT_SOCKS = '127.0.0.1:1065';
const DEFAULT_TEST = '192.168.178.41:8123';

function splitHostPort(s, defPort) {
    const i = String(s).lastIndexOf(':');
    if (i < 0) return { host: String(s), port: defPort };
    return { host: s.slice(0, i), port: Number(s.slice(i + 1)) || defPort };
}

/** true, wenn auf host:port jemand lauscht */
function portOpen(host, port, timeoutMs) {
    return new Promise((resolve) => {
        const s = net.connect(port, host);
        let done = false;
        const end = (v) => { if (!done) { done = true; try { s.destroy(); } catch (e) { /* egal */ } resolve(v); } };
        s.setTimeout(timeoutMs || 1500, () => end(false));
        s.on('connect', () => end(true));
        s.on('error', () => end(false));
    });
}

/** TCP-Verbindung zu host:port über einen SOCKS5-Proxy (ohne Anmeldung) */
function socksConnect(proxy, host, port, timeoutMs) {
    return new Promise((resolve, reject) => {
        const s = net.connect(proxy.port, proxy.host);
        let stage = 0, buf = Buffer.alloc(0);
        const fail = (e) => { try { s.destroy(); } catch (x) { /* egal */ } reject(e instanceof Error ? e : new Error(e)); };
        s.setTimeout(timeoutMs, () => fail('Zeitüberschreitung'));
        s.on('error', fail);
        s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
        s.on('data', function onData(d) {
            buf = Buffer.concat([buf, d]);
            if (stage === 0) {
                if (buf.length < 2) return;
                if (buf[0] !== 5 || buf[1] !== 0) return fail('SOCKS-Anmeldung abgelehnt');
                buf = buf.slice(2); stage = 1;
                const h = Buffer.from(host, 'utf8');
                s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]));
            }
            if (stage === 1) {
                if (buf.length < 5) return;
                if (buf[1] !== 0) return fail('Ziel nicht erreichbar (SOCKS ' + buf[1] + ')');
                const alen = buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : 1 + buf[4];
                if (buf.length < 4 + alen + 2) return;
                s.removeListener('data', onData);
                s.setTimeout(0);
                resolve(s);
            }
        });
    });
}

function httpsGet(url, redirects, timeoutMs, maxBytes, lookup) {
    return new Promise((resolve, reject) => {
        if (redirects < 0) return reject(new Error('zu viele Weiterleitungen'));
        const u = new URL(url);
        if (u.protocol !== 'https:') return reject(new Error('nur https erlaubt'));
        const opts = { host: u.hostname, path: u.pathname + u.search, headers: { 'User-Agent': 'yusuf_tunnel' } };
        if (lookup) opts.lookup = lookup;
        const req = https.get(opts, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                return httpsGet(new URL(res.headers.location, url).toString(), redirects - 1, timeoutMs, maxBytes, lookup).then(resolve, reject);
            }
            if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
            const parts = []; let n = 0;
            res.on('data', (c) => { n += c.length; if (n > maxBytes) { req.abort(); reject(new Error('Datei zu groß')); } else parts.push(c); });
            res.on('end', () => resolve(Buffer.concat(parts)));
            res.on('error', reject);
        });
        req.setTimeout(timeoutMs, () => { req.abort(); reject(new Error('Zeitüberschreitung')); });
        req.on('error', reject);
    });
}

/** Datei "name" aus einem tar-Archiv (unkomprimiert) holen */
function tarFile(buf, name) {
    let off = 0;
    while (off + 512 <= buf.length) {
        const hdr = buf.slice(off, off + 512);
        if (hdr.every((b) => b === 0)) break;
        let end = hdr.indexOf(0); if (end < 0 || end > 100) end = 100;
        const fname = hdr.slice(0, end).toString('utf8');
        const size = parseInt(hdr.slice(124, 136).toString('utf8').replace(/[^0-7]/g, ''), 8) || 0;
        const type = String.fromCharCode(hdr[156] || 48);
        if (type === '0' && fname.split('/').pop() === name) return buf.slice(off + 512, off + 512 + size);
        off += 512 + Math.ceil(size / 512) * 512;
    }
    return null;
}


/** Lease der Uplink-Verbindung (mgu-uplink schreibt sie nur, solange das Auto online ist) */
function readLease(dir) {
    try {
        const l = JSON.parse(fs.readFileSync(path.join(dir, 'uplink.json'), 'utf8'));
        return l && Array.isArray(l.dns) && l.dns.length ? l : (l || null);
    } catch (e) { return null; }
}

/** Name über die DNS-Server der Uplink-Verbindung auflösen (der Resolver der Headunit kommt nicht ins Internet) */
function resolveVia(servers, host) {
    return new Promise((resolve, reject) => {
        const r = new dns.Resolver();
        try { r.setServers(servers); } catch (e) { return reject(e); }
        const timer = setTimeout(() => reject(new Error('DNS Zeitüberschreitung')), 8000);
        r.resolve4(host, (e4, a4) => {
            if (!e4 && a4 && a4.length) { clearTimeout(timer); return resolve(a4[0]); }
            r.resolve6(host, (e6, a6) => {
                clearTimeout(timer);
                if (!e6 && a6 && a6.length) return resolve(a6[0]);
                reject(new Error('Name nicht gefunden'));
            });
        });
    });
}

/** lookup-Funktion für http(s): Namen über die DNS-Server der Uplink-Verbindung auflösen (ohne Lease: Standard) */
function uplinkLookup(dir) {
    return (hostname, options, cb) => {
        if (typeof options === 'function') { cb = options; options = {}; }
        const lease = readLease(dir);
        if (net.isIP(hostname) || !lease || !lease.dns || !lease.dns.length) return dns.lookup(hostname, options, cb);
        resolveVia(lease.dns, hostname).then((ip) => {
            const fam = net.isIPv6(ip) ? 6 : 4;
            if (options && options.all) cb(null, [{ address: ip, family: fam }]); else cb(null, ip, fam);
        }, (e) => cb(e));
    };
}

/** "host:port" oder "[v6]:port" in Teile zerlegen */
function parseEndpoint(v) {
    const m = /^\[(.+)\]:(\d+)$/.exec(v) || /^(.+):(\d+)$/.exec(v);
    return m ? { host: m[1], port: m[2] } : null;
}

class Tunnel {
    constructor(ctx) {
        this.ctx = ctx; this.log = ctx.log;
        this.dir = ctx.dataDir;
        this.bin = path.join(this.dir, 'wireproxy');
        this.conf = path.join(this.dir, 'tunnel.conf');
        this.runConf = path.join(this.dir, 'tunnel.run.conf');
        this.opts = { test: DEFAULT_TEST, socks: DEFAULT_SOCKS };
        try { Object.assign(this.opts, JSON.parse(fs.readFileSync(path.join(this.dir, 'tunnel.json'), 'utf8'))); } catch (e) { /* optional */ }
        this.socks = splitHostPort(this.opts.socks, 1065);
        this.proc = null; this.stop = false;
        this.state = 'INIT';        // INIT NOBIN DOWNLOAD NOCONF BADCONF OFFLINE STARTING RUNNING FOREIGN ERROR
        this.detail = '';
        this.last = '';             // letzte wireproxy-Meldung
        this.reach = null;          // { ok, ms, text, at }
        this.timer = null; this.onChange = () => {};
    }

    set(state, detail) {
        if (this.state !== state || this.detail !== (detail || '')) {
            this.state = state; this.detail = detail || '';
            this.log.info('Zustand: ' + state + (detail ? ' (' + detail + ')' : ''));
            try { this.onChange(); } catch (e) { /* egal */ }
        }
    }

    hasBin() { try { return fs.statSync(this.bin).size > 1000000; } catch (e) { return false; } }
    hasConf() { try { return fs.statSync(this.conf).size > 20; } catch (e) { return false; } }

    /** Konfiguration prüfen, Endpoint-Name auflösen und Arbeitskopie mit [Socks5] schreiben; liefert null oder eine Fehlermeldung */
    async prepareConf() {
        let txt;
        try { txt = fs.readFileSync(this.conf, 'utf8'); } catch (e) { return 'nicht lesbar'; }
        if (/<[^>\n]*>/.test(txt)) return 'enthält noch Platzhalter <…>';
        if (!/^\s*PrivateKey\s*=\s*\S+/m.test(txt)) return 'PrivateKey fehlt';
        if (!/^\s*PublicKey\s*=\s*\S+/m.test(txt)) return 'PublicKey fehlt';
        if (!/^\s*Address\s*=\s*\S+/m.test(txt)) return 'Address fehlt';
        const em = /^(\s*Endpoint\s*=\s*)(\S+)\s*$/m.exec(txt);
        if (!em) return 'Endpoint fehlt';
        const ep = parseEndpoint(em[2]);
        if (!ep) return 'Endpoint ungültig';
        this.endpointName = ep.host;
        if (!net.isIP(ep.host)) {
            // Name über die DNS-Server des Uplinks auflösen und die IP eintragen
            const lease = readLease(this.dir);
            if (!lease || !lease.dns || !lease.dns.length) return 'kein Internet (Uplink)';
            let ip;
            try { ip = await resolveVia(lease.dns, ep.host); } catch (e) { return 'Adresse nicht auflösbar: ' + e.message; }
            this.endpointIp = ip;
            const hostPart = net.isIPv6(ip) ? '[' + ip + ']' : ip;
            txt = txt.replace(em[0], em[1] + hostPart + ':' + ep.port);
            this.log.info('Endpoint aufgelöst');
        } else { this.endpointIp = ep.host; }
        if (!/^\s*\[Socks5\]/mi.test(txt)) txt = txt.replace(/\s*$/, '\n') + '\n[Socks5]\nBindAddress = ' + this.opts.socks + '\n';
        try { fs.writeFileSync(this.runConf, txt, { mode: 0o600 }); } catch (e) { return 'Arbeitskopie nicht schreibbar: ' + e.message; }
        return null;
    }

    /** wireproxy von GitHub laden, entpacken, Prüfsumme kontrollieren */
    async download() {
        this.set('DOWNLOAD', 'lade ' + WP_VERSION);
        try {
            const gz = await httpsGet(WP_URL, 6, 90000, 30 * 1024 * 1024, uplinkLookup(this.dir));
            const bin = tarFile(zlib.gunzipSync(gz), 'wireproxy');
            if (!bin) throw new Error('Archiv ohne wireproxy');
            const sum = crypto.createHash('sha256').update(bin).digest('hex');
            if (sum !== WP_SHA256) throw new Error('Prüfsumme stimmt nicht (' + sum.slice(0, 12) + ')');
            const tmp = this.bin + '.tmp';
            fs.writeFileSync(tmp, bin, { mode: 0o755 });
            fs.renameSync(tmp, this.bin);
            this.log.info('wireproxy ' + WP_VERSION + ' geladen (' + bin.length + ' Byte)');
            return true;
        } catch (e) {
            this.log.warn('Download: ' + e.message);
            this.set('NOBIN', 'Download fehlgeschlagen: ' + e.message);
            return false;
        }
    }

    async reload() {
        try { fs.unlinkSync(this.bin); } catch (e) { /* war nicht da */ }
        return this.begin();
    }

    /** Ablauf: Programm da? Konfiguration da? Port frei? starten */
    async begin() {
        if (this.stop) return;
        if (this.retry) { clearTimeout(this.retry); this.retry = null; }
        await this.killProc();
        if (!spawn) { this.set('ERROR', 'child_process fehlt'); return; }
        if (!this.hasBin() && !(await this.download())) return;
        try { fs.chmodSync(this.bin, 0o755); } catch (e) { this.log.warn('chmod: ' + e.message); }
        if (!this.hasConf()) { this.set('NOCONF', ''); return; }
        const bad = await this.prepareConf();
        if (bad) {
            if (/^kein Internet|nicht auflösbar/.test(bad)) {   // Uplink noch nicht da: später erneut versuchen
                this.set('OFFLINE', bad);
                this.retry = setTimeout(() => { this.retry = null; if (!this.stop && !this.proc) this.begin(); }, 15000);
            } else this.set('BADCONF', bad);
            return;
        }
        this.lease = (readLease(this.dir) || {}).ip || '';
        if (await portOpen(this.socks.host, this.socks.port, 1200)) { this.set('FOREIGN', 'Port ' + this.socks.port + ' belegt'); return; }
        this.run([this.bin, path.join(os.tmpdir(), 'yusuf_wireproxy')], 0);
    }

    run(candidates, idx) {
        if (this.stop) return;
        const bin = candidates[idx];
        if (idx > 0) {   // Ausweich-Ort: Kopie in /tmp, falls der Datenordner nicht ausführbar ist
            try { fs.writeFileSync(bin, fs.readFileSync(this.bin), { mode: 0o755 }); } catch (e) { this.set('ERROR', 'kein Startort: ' + e.message); return; }
        }
        let p;
        try { p = spawn(bin, ['-c', this.runConf], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
            this.log.warn('spawn: ' + e.message);
            if (idx + 1 < candidates.length) return this.run(candidates, idx + 1);
            this.set('ERROR', 'Start nicht möglich: ' + e.message); return;
        }
        this.proc = p; this.started = Date.now();
        this.set('STARTING', 'wireproxy startet');
        const onData = (d) => {
            const t = ('' + d).trim();
            if (t) { this.last = t.split('\n').pop().slice(0, 160); this.log.info('wireproxy: ' + this.last); try { this.onChange(); } catch (e) { /* egal */ } }
        };
        if (p.stdout) p.stdout.on('data', onData);
        if (p.stderr) p.stderr.on('data', onData);
        let failed = false;
        p.on('error', (e) => {
            failed = true; this.proc = null;
            this.log.warn('wireproxy error: ' + e.message);
            if (idx + 1 < candidates.length && /EACCES|ENOEXEC|EPERM/.test(e.code || e.message)) return this.run(candidates, idx + 1);
            this.set('ERROR', 'Start nicht möglich: ' + (e.code || e.message));
        });
        p.on('exit', (code, sig) => {
            if (failed || p._killed) return;
            if (this.proc === p) this.proc = null;
            this.log.warn('wireproxy beendet (code ' + code + ' ' + (sig || '') + ')');
            if (this.stop) return;
            this.set('ERROR', 'beendet (code ' + code + '), Neustart in 10 s');
            setTimeout(() => { if (!this.stop && !this.proc) this.begin(); }, 10000);
        });
        // nach kurzer Zeit prüfen, ob der Proxy lauscht
        setTimeout(() => this.check(), 3000);
    }

    /** Proxy-Port prüfen und Zustand nachführen */
    async check() {
        if (this.stop) return;
        // Uplink gewechselt (anderes Netz, neue Adresse): wireproxy neu starten, damit die Verbindung neu aufgebaut wird
        const ls = readLease(this.dir);
        const lip = (ls && ls.ip) || '';
        if (this.proc && this.lease !== undefined && lip && this.lease && lip !== this.lease) {
            this.log.info('Uplink-Adresse hat sich geändert – Neustart');
            this.lease = lip; this.begin().catch(() => {}); return;
        }
        const open = await portOpen(this.socks.host, this.socks.port, 1200);
        if (this.proc && open) this.set('RUNNING', 'Proxy ' + this.opts.socks);
        else if (this.proc && !open && this.state === 'RUNNING') this.set('STARTING', 'Proxy antwortet nicht');
        else if (!this.proc && this.state === 'FOREIGN' && !open) this.begin();
    }

    /** Heimnetz erreichbar? (TCP zu Home Assistant durch den Tunnel) */
    async test() {
        const t = splitHostPort(this.opts.test, 8123);
        const t0 = Date.now();
        if (!(await portOpen(this.socks.host, this.socks.port, 1200))) {
            this.reach = { ok: false, ms: 0, text: 'Proxy aus', at: Date.now() };
        } else {
            try {
                const s = await socksConnect(this.socks, t.host, t.port, 9000);
                try { s.destroy(); } catch (e) { /* egal */ }
                this.reach = { ok: true, ms: Date.now() - t0, text: 'erreichbar (' + (Date.now() - t0) + ' ms)', at: Date.now() };
            } catch (e) {
                this.reach = { ok: false, ms: 0, text: 'nein: ' + e.message, at: Date.now() };
            }
        }
        this.log.info('Test ' + this.opts.test + ': ' + this.reach.text);
        try { this.onChange(); } catch (e) { /* egal */ }
        return this.reach;
    }

    /** laufendes wireproxy beenden; wartet (max. 3 s), bis der Prozess weg und der Port frei ist */
    killProc() {
        const p = this.proc; this.proc = null;
        if (!p) return Promise.resolve();
        p._killed = true;
        return new Promise((resolve) => {
            const t = setTimeout(() => { try { p.kill('SIGKILL'); } catch (e) { /* egal */ } resolve(); }, 3000);
            p.once('exit', () => { clearTimeout(t); resolve(); });
            try { p.kill(); } catch (e) { clearTimeout(t); resolve(); }
        });
    }

    start() {
        this.begin().catch((e) => { this.log.error('begin: ' + (e && e.stack || e)); this.set('ERROR', String(e && e.message || e)); });
        // alle 30 s: lebt der Proxy noch?  alle 5 min: Heimnetz-Test (kleine Datenmenge)
        let n = 0;
        this.timer = setInterval(() => {
            n++;
            this.check().catch(() => {});
            if (n % 10 === 0 && (this.state === 'RUNNING' || this.state === 'FOREIGN')) this.test().catch(() => {});
            // alle 10 min: hat die FRITZ!Box eine neue öffentliche Adresse? Dann neu verbinden
            if (n % 20 === 0 && this.state === 'RUNNING' && this.endpointName && !net.isIP(this.endpointName)) this.recheckEndpoint().catch(() => {});
        }, 30000);
    }

    async recheckEndpoint() {
        const lease = readLease(this.dir);
        if (!lease || !lease.dns || !lease.dns.length) return;
        let ip;
        try { ip = await resolveVia(lease.dns, this.endpointName); } catch (e) { return; }
        if (this.endpointIp && ip !== this.endpointIp) { this.log.info('FRITZ!Box-Adresse hat gewechselt – Neustart'); await this.begin(); }
    }

    restart() { return this.begin(); }

    shutdown() { this.stop = true; if (this.timer) clearInterval(this.timer); if (this.retry) clearTimeout(this.retry); this.killProc().catch(() => {}); }
}

module.exports = { Tunnel, socksConnect, portOpen, tarFile, readLease, resolveVia, uplinkLookup, WP_SHA256, WP_URL };
