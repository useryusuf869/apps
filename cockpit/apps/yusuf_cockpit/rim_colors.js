'use strict';
// SPDX-License-Identifier: GPL-3.0-only
// Added by Yusuf Akca (useryusuf869), 2026-12-25: coloured rim around the left and right dial.
// Same contour as the FullView bezel mask in native/fullview-patch.js (world 1920x720).

const COLORS = {
    red: [255, 40, 50], orange: [255, 122, 20], yellow: [255, 210, 40], green: [40, 220, 90],
    ice: [40, 200, 255], blue: [30, 90, 255], purple: [160, 60, 255], pink: [255, 50, 170], white: [235, 240, 255],
};

const RIM_FS = [
    '#version 100',
    'precision highp float;',
    'varying vec2 v_uv;',
    'uniform vec4 u_rect;',
    'uniform vec4 u_top;',
    'uniform vec4 u_bot;',
    'void main() {',
    '    vec2 w = u_rect.xy + v_uv * u_rect.zw;',
    '    float ax = abs(w.x - 960.0);',
    '    float halfW;',
    '    float invSec;',
    '    if (w.y <= 360.0) {',
    '        float u = clamp((360.0 - w.y) / 237.0, 0.0, 1.4);',
    '        halfW = 808.0 + u * (-42.11 + u * (-230.84 + u * (172.68 - 157.64 * u)));',
    '        invSec = clamp(0.9935 + u * (-0.4654 - 0.1617 * u), 0.25, 1.0);',
    '    } else {',
    '        float v = clamp((w.y - 360.0) / 239.0, 0.0, 1.4);',
    '        halfW = 808.0 + v * (-30.44 + v * (-144.06 + 18.44 * v));',
    '        invSec = clamp(1.0045 + v * (-0.3488 + 0.0061 * v), 0.60, 1.0);',
    '    }',
    '    float t = clamp(ax / 560.0, 0.0, 1.4);',
    '    float sd = max((ax - halfW) * invSec, max(86.0 + 26.0 * t * t - w.y, w.y - 606.0 + 8.0 * min(t, 1.0) * min(t, 1.0)));',
    '    float d = sd / (sd < 0.0 ? 26.0 : 9.0);',
    '    float a = exp(-d * d) * smoothstep(300.0, 520.0, ax) * u_top.a;',
    '    vec3 c = mix(u_top.rgb, u_bot.rgb, clamp((w.y - 120.0) / 460.0, 0.0, 1.0));',
    '    gl_FragColor = vec4(c, a * 0.9);',
    '}',
].join('\n');

const RECTS = [{ x: 100, y: 60, w: 560, h: 580 }, { x: 1260, y: 60, w: 560, h: 580 }];

function unit(rgb, on) { return [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, on]; }

// Creates the two effect layers on first use and only sends changes afterwards.
function syncRim(owner, settings, visible) {
    const cr = owner.cr;
    if (!cr || !owner.ready || typeof cr.effect !== 'function' || typeof cr.uniform !== 'function') return;
    const picks = [settings.rimLeft, settings.rimRight];
    if (!owner._rim && !(visible && picks.some(p => COLORS[p]))) return;
    if (!owner._rim) owner._rim = [{ ref: null, key: '' }, { ref: null, key: '' }];
    owner._rim.forEach((side, i) => {
        const from = COLORS[picks[i]];
        const to = COLORS[settings.rimFade] || from;
        const key = visible && from ? picks[i] + '>' + settings.rimFade : '';
        if (key === side.key) return;
        if (!side.ref) {
            const r = RECTS[i];
            const opts = { target: 'panel', klass: 'overlay', z: 2, x: r.x, y: r.y, w: r.w, h: r.h, visible: false, contend: false, fs: RIM_FS };
            if (owner.crRenderState) opts.blend = 'alpha';
            side.ref = cr.effect(opts);
            if (!side.ref) return;
            cr.uniform(side.ref, 'u_rect', [r.x, r.y, r.w, r.h]);
        }
        if (key) {
            cr.uniform(side.ref, 'u_top', unit(from, 1));
            cr.uniform(side.ref, 'u_bot', unit(to, 1));
        }
        cr.set(side.ref, { visible: Boolean(key) });
        side.key = key;
    });
}

module.exports = { COLORS, RIM_FS, syncRim };
