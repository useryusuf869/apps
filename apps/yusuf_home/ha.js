'use strict';
/**
 * ha.js - tiny Home Assistant REST client for Node 8 (no dependencies).
 * Plain HTTP to HA, optionally through a SOCKS5 proxy (jap-wireproxy on
 * 127.0.0.1:1065 = WireGuard tunnel to the FRITZ!Box).
 */
const net = require('net');
const http = require('http');
const { URL } = require('url');

function socksConnect(proxyHost, proxyPort, host, port, timeoutMs) {
    return new Promise((resolve, reject) => {
        const s = net.connect(proxyPort, proxyHost);
        let stage = 0, buf = Buffer.alloc(0);
        const fail = (e) => { s.destroy(); reject(e instanceof Error ? e : new Error(e)); };
        s.setTimeout(timeoutMs, () => fail('socks timeout'));
        s.on('error', fail);
        s.on('connect', () => s.write(Buffer.from([5, 1, 0])));   // v5, 1 method: no auth
        s.on('data', function onData(d) {
            buf = Buffer.concat([buf, d]);
            if (stage === 0) {
                if (buf.length < 2) return;
                if (buf[0] !== 5 || buf[1] !== 0) return fail('socks auth refused');
                buf = buf.slice(2); stage = 1;
                const h = Buffer.from(host, 'utf8');
                const req = Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([port >> 8, port & 255])]);
                s.write(req);
            }
            if (stage === 1) {
                if (buf.length < 5) return;
                if (buf[1] !== 0) return fail('socks connect error ' + buf[1]);
                const alen = buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : 1 + buf[4];
                if (buf.length < 4 + alen + 2) return;
                s.removeListener('data', onData);
                s.setTimeout(0);
                resolve(s);
            }
        });
    });
}

class HomeAssistant {
    constructor(cfg) {
        this.url = new URL(cfg.url);           // e.g. http://192.168.178.41:8123
        this.token = cfg.token;
        this.socks = cfg.socks || null;        // "127.0.0.1:1065" or null for direct
        this.timeout = cfg.timeoutMs || 8000;
    }
    request(method, path, body) {
        const host = this.url.hostname, port = Number(this.url.port) || 80;
        const data = body ? JSON.stringify(body) : null;
        const opts = {
            method, host, port, path,
            headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
        };
        if (data) opts.headers['Content-Length'] = Buffer.byteLength(data);
        const go = (sock) => new Promise((resolve, reject) => {
            if (sock) opts.createConnection = () => sock;
            const req = http.request(opts, (res) => {
                let out = '';
                res.setEncoding('utf8');
                res.on('data', (c) => { out += c; });
                res.on('end', () => {
                    if (res.statusCode >= 300) return reject(new Error('HTTP ' + res.statusCode));
                    try { resolve(out ? JSON.parse(out) : null); } catch (e) { reject(e); }
                });
            });
            req.setTimeout(this.timeout, () => req.abort());
            req.on('error', reject);
            if (data) req.write(data);
            req.end();
        });
        if (!this.socks) return go(null);
        const [ph, pp] = this.socks.split(':');
        return socksConnect(ph, Number(pp), host, port, this.timeout).then(go);
    }
    states() { return this.request('GET', '/api/states'); }
    state(id) { return this.request('GET', '/api/states/' + encodeURIComponent(id)); }
    call(domain, service, data) { return this.request('POST', '/api/services/' + domain + '/' + service, data); }
    setState(id, state, attributes) { return this.request('POST', '/api/states/' + encodeURIComponent(id), { state: String(state), attributes: attributes || {} }); }
}

module.exports = { HomeAssistant, socksConnect };
