'use strict';
/**
 * The HUD's GLSL ES 1.00 fragment shaders for cluster-render "effect" layers, drawn on the
 * car's GPU. Kept as JS strings because the kit's build ships an app's top-level .js files
 * as they are (a data folder becomes a JSON-only pack). hud.js sends the uniforms.
 */
const SHIFTBAR = `// Segmented shift bar for a cluster-render "effect" layer (GLSL ES 1.00).
// v_uv is 0..1 across the layer, (0,0) at the top-left as on the car. Uniforms come from hud.js:
//   u_value   0..1, how much of the bar is lit (rpm / bar max)
//   u_size    layer size in px (w, h), for round corners and gaps in pixels
//   u_segs    segment count
//   u_low, u_mid, u_high   zone colours (rgb 0..1)
//   u_midAt, u_highAt      where the mid and high zones start (0..1 of the bar)
//   u_track   unlit segment colour (rgba, straight alpha)
//   u_flash   1 = at the redline: every lit segment shows the high colour
// Output is straight alpha. Whether cluster-render blends effect layers as
// straight or premultiplied alpha is not confirmed yet: check the edges on the car.
precision mediump float;
varying vec2 v_uv;
uniform float u_value;
uniform vec2 u_size;
uniform float u_segs;
uniform vec3 u_low;
uniform vec3 u_mid;
uniform vec3 u_high;
uniform float u_midAt;
uniform float u_highAt;
uniform vec4 u_track;
uniform float u_flash;

void main() {
    float gapPx = 3.0;
    float slot = u_size.x / u_segs;                 // px per segment incl. gap
    float px = v_uv.x * u_size.x;
    float idx = floor(px / slot);
    float inSeg = px - idx * slot;                  // px into this slot
    float segW = slot - gapPx;
    float py = v_uv.y * u_size.y;           // px from the top

    // rounded-rect coverage for this segment, radius 2px, 1px soft edge
    vec2 hs = vec2(segW, u_size.y) * 0.5;
    vec2 p = vec2(inSeg, py) - hs;
    vec2 q = abs(p) - (hs - vec2(2.0));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 2.0;
    float cover = clamp(0.5 - d, 0.0, 1.0);
    if (inSeg > segW) cover = 0.0;
    if (cover <= 0.0) { gl_FragColor = vec4(0.0); return; }

    float pos = (idx + 0.5) / u_segs;               // segment centre, 0..1
    bool lit = pos <= u_value;
    vec3 c = pos >= u_highAt ? u_high : (pos >= u_midAt ? u_mid : u_low);
    if (u_flash > 0.5) c = u_high;
    gl_FragColor = lit ? vec4(c, cover) : vec4(u_track.rgb, u_track.a * cover);
}
`;

const ARC = `// Thin open arc gauge for a cluster-render "effect" layer (GLSL ES 1.00).
// u_start / u_sweep (radians, clockwise from 12 o'clock; a negative sweep runs anticlockwise), round
// ends, filled from the start. hud.js default: 270 degrees from the lower left, the gap at the bottom.
// Uniforms from hud.js:
//   u_value  0..1 of the sweep
//   u_size   layer size in px (w, h)
//   u_color  lit arc (rgb 0..1)
//   u_track  unlit arc (rgba, straight alpha)
//   u_width  stroke width in px
// Output is straight alpha (same open question as the shift bar shader above).
precision mediump float;
varying vec2 v_uv;
uniform float u_value;
uniform vec2 u_size;
uniform vec3 u_color;
uniform vec4 u_track;
uniform float u_width;
uniform float u_start;
uniform float u_sweep;
uniform float u_peak;    // peak hold 0..1 of the sweep, a bright dot on the stroke (below 0: none)
uniform vec3 u_peakC;

const float PI = 3.14159265359;

// distance from point p (centred, px) to the arc from angle a0 sweeping s, radius r
float arcDist(vec2 p, float r, float a0, float s) {
    float a = atan(p.x, p.y);           // clockwise from 12 o'clock, -PI..PI
    float rel = mod(a - a0 + 4.0 * PI, 2.0 * PI);
    if (rel <= s) return abs(length(p) - r);
    vec2 e0 = r * vec2(sin(a0), cos(a0));
    vec2 e1 = r * vec2(sin(a0 + s), cos(a0 + s));
    return min(length(p - e0), length(p - e1));   // round end caps
}

void main() {
    vec2 p = vec2(v_uv.x - 0.5, 0.5 - v_uv.y) * u_size;   // px from centre, +y up (v_uv is top-left)
    float start = u_start, sweep = u_sweep;
    if (sweep < 0.0) { p.x = -p.x; start = -start; sweep = -sweep; }   // anticlockwise = mirrored clockwise
    float r = min(u_size.x, u_size.y) * 0.5 - u_width * 0.5 - 1.0;
    float hw = u_width * 0.5;
    float dTrack = arcDist(p, r, start, sweep) - hw;
    float lit = clamp(u_value, 0.0, 1.0) * sweep;
    float dLit = lit > 0.001 ? arcDist(p, r, start, lit) - hw : 1e5;
    float cLit = clamp(0.5 - dLit, 0.0, 1.0);
    float cTrack = clamp(0.5 - dTrack, 0.0, 1.0);
    if (u_peak >= 0.0) {
        float pa = start + clamp(u_peak, 0.0, 1.0) * sweep;
        float dp = length(p - r * vec2(sin(pa), cos(pa))) - hw * 1.35;
        float cp = clamp(0.5 - dp, 0.0, 1.0);
        if (cp > 0.0) { gl_FragColor = vec4(u_peakC, cp); return; }
    }
    if (cLit > 0.0) gl_FragColor = vec4(u_color, cLit);
    else gl_FragColor = vec4(u_track.rgb, u_track.a * cTrack);
}
`;

const REVBAR = `// G20 Live Cockpit style rev bar for a cluster-render "effect" layer (GLSL ES 1.00), after
// cauliflowermossgrape's Redline app (MIT). From the top of the layer: u_top px for the shift-point and
// redline marks, then the bar (u_barH px, slanted: its top edge is u_slant px right of its bottom
// edge), then the scale ticks. The bar fills left to right in 500 rpm segments; each lit segment
// takes the ramp colour of its position up to the shift point (u_from -> u_to), all u_hot from the
// shift point on. Unlit: u_track, and u_hot faint past the redline. A white needle leads the fill;
// a thin slanted line holds the peak. Uniforms (rpm values are rpm, not 0..1):
//   u_size, u_top, u_barH, u_slant   px
//   u_max, u_value, u_shift, u_red, u_peak   rpm
//   u_from, u_to, u_hot   rgb 0..1;  u_track, u_tick, u_fg   rgba (straight alpha)
//   u_shiftNow   1 = at or past the shift point
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_top;
uniform float u_barH;
uniform float u_slant;
uniform float u_max;
uniform float u_value;
uniform float u_shift;
uniform float u_red;
uniform float u_peak;
uniform vec3 u_from;
uniform vec3 u_to;
uniform vec3 u_hot;
uniform vec4 u_track;
uniform vec4 u_tick;
uniform vec4 u_fg;
uniform float u_shiftNow;

vec4 over(vec4 top, vec4 under) {           // straight-alpha "top over under"
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}

void main() {
    float px = v_uv.x * u_size.x;
    float py = v_uv.y * u_size.y;   // px from the top
    float bw = u_size.x - u_slant;            // bar length along the bottom edge
    float perRpm = bw / u_max;
    vec4 c = vec4(0.0);

    // marks above the bar: shift point (amber) and redline (red), at the bar's top edge
    if (py < u_top - 2.0) {
        float ds = abs(px - (u_shift * perRpm + u_slant));
        float dr = abs(px - (u_red * perRpm + u_slant));
        if (ds < 2.0) c = vec4(1.0, 0.76, 0.1, clamp(2.0 - ds, 0.0, 1.0));
        if (dr < 2.0) c = vec4(u_hot, clamp(2.0 - dr, 0.0, 1.0));
        gl_FragColor = c; return;
    }

    float by = py - u_top;                    // px down from the bar's top edge
    if (by <= u_barH) {
        float off = u_slant * (u_barH - by) / u_barH;
        float s = px - off;                   // px along the bar at this height
        float rpm = s / perRpm;
        float inside = clamp(s + 0.5, 0.0, 1.0) * clamp(bw - s + 0.5, 0.0, 1.0)
            * clamp(by + 0.5, 0.0, 1.0) * clamp(u_barH - by + 0.5, 0.0, 1.0);
        // slanted 3 px gap every 500 rpm
        float seg = floor(rpm / 500.0);
        float dGap = abs(s - floor(rpm / 500.0 + 0.5) * 500.0 * perRpm);
        float gap = rpm > 250.0 && rpm < u_max - 250.0 ? clamp(dGap - 1.0, 0.0, 1.0) : 1.0;
        vec4 bar;
        if (rpm <= u_value) {
            float f = clamp((seg * 500.0 + 250.0) / u_shift, 0.0, 1.0);
            vec3 col = u_shiftNow > 0.5 ? u_hot : mix(u_from, u_to, f);
            bar = vec4(col, 1.0);
        } else if (rpm >= u_red) bar = vec4(u_hot, 0.3);
        else bar = u_track;
        c = vec4(bar.rgb, bar.a * inside * gap);
        // peak: a thin slanted line where the rpm last peaked (only above the current rpm)
        if (u_peak > u_value + 60.0) {
            float dp = abs(s - u_peak * perRpm);
            vec3 pc = u_peak >= u_shift ? u_hot : mix(u_from, u_to, clamp(u_peak / u_shift, 0.0, 1.0));
            c = over(vec4(pc, clamp(1.5 - dp, 0.0, 1.0) * inside), c);
        }
        // needle: the bright leading edge of the fill
        if (u_value > 50.0) {
            float dn = abs(s - min(u_value, u_max) * perRpm);
            c = over(vec4(1.0, 1.0, 1.0, clamp(2.5 - dn, 0.0, 1.0) * clamp(by + 2.5, 0.0, 1.0) * clamp(u_barH - by + 2.5, 0.0, 1.0)), c);
        }
        gl_FragColor = c; return;
    }

    // scale ticks under the bar: every 500 rpm, longer every 1000, red from the redline
    float ty = by - u_barH - 4.0;
    if (ty >= 0.0) {
        float rpm = px / perRpm;
        float k = floor(rpm / 500.0 + 0.5);
        float d = abs(px - k * 500.0 * perRpm);
        bool major = mod(k, 2.0) < 0.5;
        float len = major ? 10.0 : 5.0;
        float hw = major ? 1.25 : 0.75;
        float a = clamp(hw + 0.5 - d, 0.0, 1.0) * (ty <= len ? 1.0 : 0.0);
        vec4 tc = k * 500.0 >= u_red ? vec4(u_hot, 1.0) : (major ? u_fg : u_tick);
        c = vec4(tc.rgb, tc.a * a);
    }
    gl_FragColor = c;
}
`;

const LIGHTS = `// Shift lights for a cluster-render "effect" layer (GLSL ES 1.00), after cauliflowermossgrape's Redline
// app (MIT): u_n rounded lights in a row, green -> yellow -> red from left to right. u_lit of them are
// on (they fill from a start rpm up to the shift point); u_strobe 1 = at the shift point: all red.
// The last u_tail lights are blue instead (the GT3 dash look; 0 = none). u_round 1 = round lights.
//   u_size px, u_n count, u_lit count (0..u_n), u_tail count, u_strobe 0/1, u_green/u_yellow/u_red/u_blue rgb,
//   u_off (alpha when off)
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_n;
uniform float u_lit;
uniform float u_tail;
uniform float u_round;
uniform float u_strobe;
uniform vec3 u_green;
uniform vec3 u_yellow;
uniform vec3 u_red;
uniform vec3 u_blue;
uniform float u_off;

void main() {
    float gapPx = 6.0;
    float slot = (u_size.x + gapPx) / u_n;
    float px = v_uv.x * u_size.x;
    float py = v_uv.y * u_size.y;
    float idx = floor(px / slot);
    float inSeg = px - idx * slot;
    float segW = slot - gapPx;
    if (inSeg > segW || idx >= u_n) { gl_FragColor = vec4(0.0); return; }
    vec2 hs = vec2(segW, u_size.y) * 0.5;
    vec2 p = vec2(inSeg, py) - hs;
    float r = u_round > 0.5 ? min(hs.x, hs.y) : min(4.0, hs.y);
    if (u_round > 0.5) hs = vec2(r);
    p = vec2(inSeg, py) - vec2(segW, u_size.y) * 0.5;
    vec2 q = abs(p) - (hs - vec2(r));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
    float cover = clamp(0.5 - d, 0.0, 1.0);
    float nMain = max(1.0, u_n - u_tail);
    float f = idx / max(1.0, nMain - 1.0);
    vec3 col = idx >= nMain ? u_blue : (f < 0.42 ? u_green : (f < 0.75 ? u_yellow : u_red));
    bool on = idx < u_lit;
    if (u_strobe > 0.5) { col = u_red; on = true; }
    gl_FragColor = vec4(col, cover * (on ? 1.0 : u_off));
}
`;

const FILL = `// Solid fill for a cluster-render "effect" layer (GLSL ES 1.00): u_color everywhere, except a
// see-through rounded hole u_hole (x, y, w, h px from the layer's top left; w = 0: no hole), radius u_holeR.
// On the cluster, an opaque fill hides BMW's own gauges under it; the hole lets the map window show.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_color;
uniform vec4 u_hole;
uniform float u_holeR;

void main() {
    vec2 p = vec2(v_uv.x * u_size.x, v_uv.y * u_size.y);
    float a = u_color.a;
    if (u_hole.z > 0.0) {
        vec2 hs = u_hole.zw * 0.5;
        vec2 q = abs(p - (u_hole.xy + hs)) - (hs - vec2(u_holeR));
        float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_holeR;
        a *= clamp(d + 0.5, 0.0, 1.0);
    }
    gl_FragColor = vec4(u_color.rgb, a);
}
`;

const BOX = `// Framed box for a cluster-render "effect" layer (GLSL ES 1.00), the race-dash readout box: a rounded
// frame u_border px wide in u_line, filled u_fill, with a header strip u_headH px tall in u_head across the
// top (0 = none). Colours rgba, straight alpha. u_size, u_border, u_headH, u_radius in px.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_fill;
uniform vec4 u_line;
uniform vec4 u_head;
uniform float u_headH;
uniform float u_border;
uniform float u_radius;

void main() {
    vec2 p = vec2(v_uv.x * u_size.x, v_uv.y * u_size.y);
    vec2 hs = u_size * 0.5;
    vec2 q = abs(p - hs) - (hs - vec2(u_radius));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;   // < 0 inside
    float outer = clamp(0.5 - d, 0.0, 1.0);
    if (outer <= 0.0) { gl_FragColor = vec4(0.0); return; }
    vec4 c = p.y < u_headH ? u_head : u_fill;
    float edge = clamp(d + u_border + 0.5, 0.0, 1.0);                       // 1 within the frame
    vec4 col = mix(c, u_line, edge);
    gl_FragColor = vec4(col.rgb, col.a * outer);
}
`;

const BOXES = `// The GT3 race dash's frame in one cluster-render "effect" layer (GLSL ES 1.00): the background u_bg over the
// whole layer, a see-through rounded hole for BMW's map (u_hole x, y, w, h in layer px, already inset; w 0 = none;
// corner radius u_holeR) and up to 12 framed readout boxes from the layout: each a rounded frame in u_line, filled
// u_fill, with a header strip across its top in u_head (or u_accent). Array uniforms (sent with type vec4):
//   u_box[i]       x, y, w, h in layer px
//   u_boxStyle[i]  header height px, border px, corner radius px, header kind (0 u_head, 1 u_accent)
//   u_n            boxes in use (the rest are skipped). Boxes must not overlap each other or the hole.
// Colours rgba, straight alpha. The loop bound is constant and the arrays are indexed by the loop counter only,
// as GLSL ES 1.00 requires.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_bg;
uniform vec4 u_hole;
uniform float u_holeR;
uniform float u_n;
uniform vec4 u_box[12];
uniform vec4 u_boxStyle[12];
uniform vec4 u_fill;
uniform vec4 u_line;
uniform vec4 u_head;
uniform vec4 u_accent;

// signed distance to the rounded rect r (x, y, w, h), radius rad; < 0 inside
float sdBox(vec2 p, vec4 r, float rad) {
    vec2 hs = r.zw * 0.5;
    vec2 q = abs(p - (r.xy + hs)) - (hs - vec2(rad));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
}
vec4 over(vec4 top, vec4 under) {           // straight-alpha "top over under"
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}

void main() {
    vec2 p = v_uv * u_size;
    vec4 c = u_bg;
    if (u_hole.z > 0.0) c.a *= clamp(sdBox(p, u_hole, u_holeR) + 0.5, 0.0, 1.0);
    for (int i = 0; i < 12; i++) {
        if (float(i) >= u_n) break;
        vec4 b = u_box[i];
        vec4 s = u_boxStyle[i];
        if (p.x < b.x - 1.0 || p.x > b.x + b.z + 1.0 || p.y < b.y - 1.0 || p.y > b.y + b.w + 1.0) continue;
        float d = sdBox(p, b, s.z);
        float outer = clamp(0.5 - d, 0.0, 1.0);
        if (outer <= 0.0) continue;
        vec4 inner = p.y < b.y + s.x ? (s.w > 0.5 ? u_accent : u_head) : u_fill;
        float edge = clamp(d + s.y + 0.5, 0.0, 1.0);               // 1 within the frame
        vec4 col = mix(inner, u_line, edge);
        c = over(vec4(col.rgb, col.a * outer), c);
    }
    gl_FragColor = c;
}
`;

const GRID = `// Calibration grid for a cluster-render "effect" layer (GLSL ES 1.00): a line every u_step px, a brighter
// one every u_major steps, a frame round the edge. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_step;
uniform float u_major;
uniform vec4 u_minor;
uniform vec4 u_majorC;

void main() {
    vec2 p = v_uv * u_size;
    vec2 m = mod(p, u_step);
    vec2 big = mod(p, u_step * u_major);
    bool edge = p.x < 2.0 || p.y < 2.0 || p.x > u_size.x - 2.0 || p.y > u_size.y - 2.0;
    if (edge || big.x < 2.0 || big.y < 2.0) gl_FragColor = u_majorC;
    else if (m.x < 1.0 || m.y < 1.0) gl_FragColor = u_minor;
    else gl_FragColor = vec4(0.0);
}
`;

const SEGBAR = `// Segmented level bar for a cluster-render "effect" layer (GLSL ES 1.00): u_segs segments, the first
// u_lit of them lit (brightening left to right), each slanted u_slant px. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_segs;
uniform float u_lit;
uniform vec4 u_on;
uniform vec4 u_offC;
uniform float u_slant;

void main() {
    vec2 p = v_uv * u_size;
    float x = p.x - u_slant * (1.0 - v_uv.y);
    float gap = 8.0;
    float slot = (u_size.x - u_slant + gap) / u_segs;
    float i = floor(x / slot);
    float fx = x - i * slot;
    float a = clamp(fx + 0.5, 0.0, 1.0) * clamp(slot - gap - fx + 0.5, 0.0, 1.0);
    if (i < 0.0 || i >= u_segs || a <= 0.0) { gl_FragColor = vec4(0.0); return; }
    vec4 col = i < u_lit ? vec4(u_on.rgb * mix(0.72, 1.0, fx / (slot - gap)), u_on.a) : u_offC;
    gl_FragColor = vec4(col.rgb, col.a * a);
}
`;

const MDASH = `// The M theme's whole backdrop in one cluster-render "effect" layer (GLSL ES 1.00), traced off a photo of a current
// M8's cluster (design/photos/ref-m8-cluster.png, warped to 1920x720): black, with a near-black card either side whose
// inner edge follows the rev blade, whose top edge is the photo's curve and whose bottom outer corner is a big round;
// the centre line with its bright end caps, the tyre block's car glyph and dividers (the eight values are text widgets),
// the two side dials over the cards (the photo's thin glass bracket, hatched bezel, red streaks), the tricolour mark
// and the four setup level bars (slanted segments, the one at the level red, the rest grey, as the M8 draws them).
// Positions in target px from the layout (hud.js). v_uv (0,0) is the top-left.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_card;      // left card: outer edge x, bottom y, bottom-outer corner radius, top-outer corner rounding (the right card is its mirror)
uniform vec3 u_cardCutR;  // the right card's lower outer corner, cut back on a circle (mirrored frame: cx, cy, r; r 0 = none): the M8's
                          // right card is cut further than its left one, so the oil dial's numbers sit on black
uniform vec3 u_cardTop;   // the left card's top edge, y = a x^2 + b x + c (traced off the M8 photo)
uniform float u_cardFill; // the card's grey level 0..1 (0 = black, outline only)
uniform vec4 u_blade;     // the left rev blade's outer edge: x at the bend, y of the bend, x per y px above / below it
uniform vec2 u_bladeB;    // the bend's roundness px, the card's gap from the blade px
uniform vec4 u_line;      // centre line x0, y, x1, cap length
uniform vec3 u_tyre;      // the tyre block's car glyph: centre x, y, scale (0 = none)
uniform vec4 u_gaugeL;    // left gauge centre x, y, radius, value 0..1
uniform vec4 u_gaugeR;    // right gauge
uniform vec3 u_mark;      // tricolour mark x, y, scale (0 = none)
uniform vec3 u_red;
uniform vec4 u_seg0;      // setup level bars x, y, w, h (a height of 0: none)
uniform vec4 u_seg1;
uniform vec4 u_seg2;
uniform vec4 u_seg3;
uniform vec4 u_segLit;    // the level per bar (1-based; 0 = none lit)
uniform vec4 u_segMax;    // segments per bar
uniform float u_segSlant; // px each segment leans
uniform vec4 u_hole;      // the map window x, y, w, h px, already inset (w 0 = none): cut see-through over the map
uniform float u_holeR;    // its corner radius px

const float PI = 3.14159265;

float cov(float d) { return clamp(0.5 - d, 0.0, 1.0); }
vec4 over(vec4 top, vec4 under) {
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}
float segD(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }

float sdRoundBox(vec2 p, vec4 r, float rad) {
    vec2 c = r.xy + r.zw * 0.5;
    vec2 q = abs(p - c) - r.zw * 0.5 + rad;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
}
float angOf(vec2 d) { float a = atan(d.x, -d.y); return a < 0.0 ? a + 2.0 * PI : a; }
// the left blade's outer edge x at y (mtach's curve)
float bladeX(float y) {
    float dy = y - u_blade.y;
    float k = dy < 0.0 ? u_blade.z : u_blade.w;
    return u_blade.x + k * (sqrt(dy * dy + u_bladeB.x * u_bladeB.x) - u_bladeB.x);
}
// smooth intersection of two signed distances (rounds the corner where they meet)
float smax(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0); return mix(b, a, h) + k * h * (1.0 - h); }
// the left card as the M8 draws it: a wedge whose top edge is the traced curve, outer edge at u_card.x, bottom at
// u_card.y, inner side along the blade; the bottom-outer corner is a big round (the fuel dial sits over it); < 0 inside
float cardD(vec2 p, float right) {
    float fx = u_cardTop.x * p.x * p.x + u_cardTop.y * p.x + u_cardTop.z;
    float slope = 2.0 * u_cardTop.x * p.x + u_cardTop.y;
    float dTop = (fx - p.y) / sqrt(1.0 + slope * slope);
    float dLeft = u_card.x - p.x;
    float dBot = p.y - u_card.y;
    float d = smax(dTop, dLeft, u_card.w);
    d = max(d, dBot);
    vec2 cc = vec2(u_card.x + u_card.z, u_card.y - u_card.z);
    if (p.x < cc.x && p.y > cc.y) d = max(d, length(p - cc) - u_card.z);
    d = max(d, p.x - (bladeX(p.y) - u_bladeB.y));
    if (right > 0.5 && u_cardCutR.z > 0.0) d = max(d, length(p - u_cardCutR.xy) - u_cardCutR.z);
    return d;
}
// the card: near-black (the panel brightens every dark tint, so the fill stays tiny), a shade lighter and bluer at
// the top, with a faint lighter rim
vec4 card(vec2 p, vec2 dial, float right, vec4 c) {
    float d = cardD(p, right);
    if (d > 2.0) return c;
    float top = u_cardTop.z - u_cardTop.y * u_cardTop.y / (4.0 * u_cardTop.x);   // the curve's lowest y (its vertex)
    float fy = clamp((p.y - top) / max(u_card.y - top, 1.0), 0.0, 1.0);
    float grey = u_cardFill * mix(1.3, 0.75, fy);
    c = over(vec4(vec3(grey, grey, grey * 1.18), cov(d)), c);
    // the rim stops inside the dial's area (as on the M8, where the dial covers the card's edge), so no label sits on it;
    // 118..130 px at the photo's dial size (r 120), scaled with the layout's
    float kd = u_gaugeL.z / 120.0;
    float hide = 1.0 - smoothstep(118.0 * kd, 130.0 * kd, length(p - dial));
    c = over(vec4(0.5, 0.53, 0.58, 0.3 * cov(abs(d + 1.2) - 0.9) * (1.0 - hide)), c);
    return c;
}
// the tyre block: the car seen from above (outline body, four wheels) between the four readouts,
// a divider under each front pair, a tick above and below the car
vec4 tyreBlock(vec2 p, vec4 c) {
    if (u_tyre.z <= 0.0) return c;
    vec2 q = (p - u_tyre.xy) / u_tyre.z;
    if (abs(q.x) > 80.0 || abs(q.y) > 70.0) return c;
    float body = abs(sdRoundBox(q, vec4(-11.0, -20.0, 22.0, 40.0), 7.0)) - 1.1;
    vec2 a = vec2(abs(q.x) - 13.5, abs(q.y) - 11.0);
    float wheel = max(abs(a.x) - 2.2, abs(a.y) - 4.5);
    float hl = min(segD(q, vec2(-68.0, 0.0), vec2(-28.0, 0.0)), segD(q, vec2(28.0, 0.0), vec2(68.0, 0.0))) - 0.9;
    float vt = min(segD(q, vec2(0.0, -62.0), vec2(0.0, -42.0)), segD(q, vec2(0.0, 42.0), vec2(0.0, 62.0))) - 0.9;
    c = over(vec4(0.72, 0.76, 0.82, cov(min(body, min(hl, vt)) * u_tyre.z)), c);
    c = over(vec4(0.36, 0.78, 0.42, cov(wheel * u_tyre.z)), c);
    return c;
}
// a setup level bar: s.y segments slanted, number lit (1-based) red, the rest grey
vec4 segbar(vec2 p, vec4 b, vec2 s, vec4 c) {
    if (b.w <= 0.0 || p.y < b.y - 1.0 || p.y > b.y + b.w + 1.0 || p.x < b.x - 1.0 || p.x > b.x + b.z + 1.0) return c;
    float fy = (p.y - b.y) / b.w;
    float x = p.x - b.x - u_segSlant * (1.0 - fy);
    float gap = 10.0;
    float slot = (b.z - u_segSlant + gap) / s.y;
    float i = floor(x / slot);
    float fx = x - i * slot;
    float a = clamp(fx + 0.5, 0.0, 1.0) * clamp(slot - gap - fx + 0.5, 0.0, 1.0) * clamp(p.y - b.y + 0.5, 0.0, 1.0) * clamp(b.y + b.w - p.y + 0.5, 0.0, 1.0);
    if (i < 0.0 || i >= s.y || a <= 0.0) return c;
    bool on = abs(i + 1.0 - s.x) < 0.5;
    vec3 col = on ? u_red * mix(0.85, 1.0, fx / (slot - gap)) : vec3(0.5, 0.53, 0.58);
    return over(vec4(col, (on ? 1.0 : 0.8) * a), c);
}

// a side dial as the M8 draws it, traced off the photo: not a round gauge but a tall thin bracket cut from big
// circles. The glass lies inside a circle of radius 120 round the anchor g.xy and outside one of radius 180 round
// (57, -68), so it is ~20 px wide at the top and widens to ~50 at the bottom; a hatched chrome bezel (an arc between
// radii 113 and 124 round (-13, 11)) runs down its outer side. The level reads by height: the glass is lit from the
// bottom up to the level, dark above it (a thin bright line along its outer edge), and a horizontal red streak runs in
// from the outer edge at the level. Fixed streaks mark the end zones (zones 0, fuel: the reserve at the bottom; 1, oil:
// blue at the cold bottom end, red at the hot top end). Units are the photo's px with g.z = 120 there.
// Drawn in the left frame; the right dial comes through the mirror.
vec4 streak(vec2 q, float py, float len, vec3 col, float k, vec4 c) {
    float xo = -sqrt(max(14400.0 - py * py, 0.0)) - 3.0;                         // the glass's outer edge at that height
    float dx = q.x - (xo + len * 0.5), dy = abs(q.y - py);
    float taper = 1.0 - clamp(abs(dx) / (len * 0.5), 0.0, 1.0);
    float sd = (max(abs(dx) - len * 0.5, dy - (1.2 + 2.3 * taper))) * k;
    c = over(vec4(col, 0.3 * exp(-max(sd, 0.0) / (5.0 * k))), c);
    return over(vec4(mix(col, vec3(1.0, 0.55, 0.5), 0.25 * taper), cov(sd)), c);
}
vec4 gauge(vec2 p, vec4 g, float zones, vec4 c) {
    float k = g.z / 120.0;
    vec2 q = (p - g.xy) / k;
    if (q.x < -140.0 || q.x > 70.0 || q.y < -22.0 || q.y > 140.0) return c;
    float v = clamp(g.w, 0.0, 1.0);
    // the bezel: double-edged and hatched, from its top end down round to its bottom end
    vec2 qb = q - vec2(-13.0, 11.0);
    float rb = length(qb);
    if (q.y > -16.0 && q.x < -30.0 && rb > 111.0 && rb < 126.0) {
        float ab = atan(qb.y, qb.x);
        float hatch = step(0.5, fract(ab * 30.0));
        float edge = max(cov((abs(rb - 112.5)) * k - 0.8), cov((abs(rb - 124.0)) * k - 0.8));
        float body = (rb > 112.5 && rb < 124.0) ? 0.4 + 0.35 * hatch : 0.0;
        c = over(vec4(0.8, 0.82, 0.88, min(1.0, body + 0.7 * edge)), c);
    }
    // the glass
    float dOut = 120.0 - length(q);
    float dIn = length(q - vec2(57.0, -68.0)) - 180.0;
    float inside = min(min(dOut, dIn), min(q.y + 10.0, 14.0 - q.x));
    if (zones > 0.5) inside = min(min(inside, 104.0 - q.y), -30.0 - q.x);       // the oil glass ends higher and shorter (photo: y 564, x 1686)
    if (inside > -1.5) {
        float f = clamp(dOut / max(dOut + max(dIn, 0.0), 1.0), 0.0, 1.0);        // 0 at the outer edge, 1 at the inner
        float yv = zones > 0.5 ? mix(97.0, 7.0, v) : mix(100.0, 2.0, v);
        float lit = smoothstep(yv - 2.0, yv + 4.0, q.y);
        vec4 dark = vec4(0.85, 0.87, 0.92, 0.75 * (1.0 - smoothstep(0.0, 6.0, dOut)));
        vec4 bright = vec4(mix(vec3(0.96, 0.97, 0.99), vec3(0.55, 0.57, 0.63), f), mix(1.0, 0.55, f));
        vec4 glass = mix(dark, bright, lit);
        c = over(vec4(glass.rgb, glass.a * cov(-inside * k)), c);
        c = over(vec4(1.0, 1.0, 1.0, 0.7 * cov(abs(inside * k) - 0.6) * (1.0 - lit) * step(dOut, 3.0)), c);
    }
    float yv = zones > 0.5 ? mix(97.0, 7.0, v) : mix(100.0, 2.0, v);
    if (zones > 0.5) {
        c = streak(q, -8.0, 44.0, u_red, k, c);                                    // hot end, above the top label as the photo
        c = streak(q, 101.0, 34.0, vec3(0.3, 0.55, 1.0), k, c);                    // cold end, along the glass's bottom
    } else {
        c = streak(q, 112.0, 50.0, u_red, k, c);                                   // reserve
    }
    c = streak(q, yv, 38.0, u_red, k, c);                                          // the level, across the glass only
    return c;
}

void main() {
    vec2 p = v_uv * u_size;
    vec2 pm = vec2(u_size.x - p.x, p.y);        // the right half, mirrored into the left frame
    vec4 c = vec4(0.0, 0.0, 0.0, 1.0);           // black, as the M8

    // the two cards: the left one as laid out, the right one its mirror
    c = card(p, u_gaugeL.xy, 0.0, c);
    c = card(pm, vec2(u_size.x - u_gaugeR.x, u_gaugeR.y), 1.0, c);

    // centre line, bright caps at both ends
    if (abs(p.y - u_line.y) < 6.0) {
        c = over(vec4(0.62, 0.66, 0.73, 0.8 * cov(segD(p, u_line.xy, u_line.zy) - 1.6)), c);
        float l = segD(p, u_line.xy + vec2(6.0, 0.0), u_line.xy + vec2(u_line.w, 0.0)) - 2.0 - 1.2 * clamp((p.x - u_line.x) / u_line.w, 0.0, 1.0);
        float r = segD(p, u_line.zy - vec2(u_line.w, 0.0), u_line.zy - vec2(6.0, 0.0)) - 2.0 - 1.2 * clamp((u_line.z - p.x) / u_line.w, 0.0, 1.0);
        c = over(vec4(0.95, 0.96, 0.98, cov(min(l, r))), c);
    }

    c = tyreBlock(p, c);

    // the side dials, traced off the M8 photo: the glass crescent, the fuel one as laid out, the oil one its mirror
    c = gauge(p, u_gaugeL, 0.0, c);
    c = gauge(pm, vec4(u_size.x - u_gaugeR.x, u_gaugeR.yzw), 1.0, c);

    c = segbar(p, u_seg0, vec2(u_segLit.x, u_segMax.x), c);
    c = segbar(p, u_seg1, vec2(u_segLit.y, u_segMax.y), c);
    c = segbar(p, u_seg2, vec2(u_segLit.z, u_segMax.z), c);
    c = segbar(p, u_seg3, vec2(u_segLit.w, u_segMax.w), c);

    // the map window between the rev blades ("Show Waze map inside the theme"): a rounded see-through hole
    if (u_hole.z > 0.0) {
        vec2 hs = u_hole.zw * 0.5;
        vec2 q = abs(p - (u_hole.xy + hs)) - (hs - vec2(u_holeR));
        float hd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_holeR;
        c.a *= clamp(hd + 0.5, 0.0, 1.0);
    }

    // tricolour mark: three slanted bars
    if (u_mark.z > 0.0) {
        vec2 m = (p - u_mark.xy) / u_mark.z;
        if (m.y > -1.0 && m.y < 21.0 && m.x > -2.0 && m.x < 60.0) {
            float lx = m.x - 7.0 * (1.0 - m.y / 20.0);
            float i = floor(lx / 16.0);
            float fx = lx - i * 16.0;
            float inside = cov((max(abs(fx - 6.5) - 6.5, abs(m.y - 10.0) - 10.0)) * u_mark.z);
            vec3 mc = i < 0.5 ? vec3(0.31, 0.71, 1.0) : (i < 1.5 ? vec3(0.17, 0.29, 0.78) : vec3(0.9, 0.13, 0.17));
            if (i >= 0.0 && i <= 2.0) c = over(vec4(mc, inside), c);
        }
    }
    gl_FragColor = c;
}
`;
const MTACH = `// The M theme's rev bar (GLSL ES 1.00), after the M8's: a bowed glass blade (the curve bends at u_geoA.z with a
// large roundness, so it reads as one arc), wide at 0 rpm and narrow at the top, with a bright silver outer
// edge and bright ticks running in from it every 1000 rpm. The part below the rpm is lit dim grey, a glowing red
// block rides the blade at the rpm (the M8's marker), an outlined grey foot block fills the bottom 20 px, orange dashes sit before
// the redline and a solid red line past it. Drawn as the left bar; u_side 1 mirrors it. v_uv (0,0) is the top-left.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_side;
uniform vec4 u_geoA;      // y at 0 rpm, y at max, y of the bend, outer-edge x at the bend (layer px, left frame)
uniform vec3 u_geoB;      // slope above the bend, slope below it, bend roundness px
uniform vec3 u_wid;       // blade width at 0 rpm, at max, extra at the bend
uniform float u_ticks;    // max / 1000
uniform float u_value;    // 0..1
uniform float u_orange;   // 0..1, orange dashes from here
uniform float u_redFrom;  // 0..1, red dashes from here (the redline)
uniform float u_shiftNow;
uniform vec3 u_red;

float cov(float d) { return clamp(0.5 - d, 0.0, 1.0); }
vec4 over(vec4 top, vec4 under) {
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}
float segD(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }

void main() {
    vec2 p = v_uv * u_size;
    if (u_side > 0.0) p.x = u_size.x - p.x;
    float y0 = u_geoA.x, y8 = u_geoA.y, ym = u_geoA.z, xm = u_geoA.w;
    float dy = p.y - ym;
    float k = dy < 0.0 ? u_geoB.x : u_geoB.y;
    float sq = sqrt(dy * dy + u_geoB.z * u_geoB.z);
    float xo = xm + k * (sq - u_geoB.z);
    float slope = k * dy / sq;
    float d = (p.x - xo) / sqrt(1.0 + slope * slope);      // + = into the blade, towards the middle
    float t = (y0 - p.y) / (y0 - y8);
    float w = mix(u_wid.x, u_wid.y, clamp(t, 0.0, 1.0)) + u_wid.z * exp(-dy * dy / 22000.0);
    vec4 c = vec4(0.0);
    if (t >= 0.0 && t <= 1.0) {
        float inBand = clamp(d + 0.5, 0.0, 1.0) * clamp(w - d + 0.5, 0.0, 1.0);
        float across = clamp(d / w, 0.0, 1.0);
        float yn = y0 - u_value * (y0 - y8);
        vec4 g = vec4(0.62, 0.67, 0.74, mix(0.42, 0.06, across));          // empty glass (bright at the outer edge, as the M8's)
        if (p.y > yn) g = u_shiftNow > 0.5 ? vec4(u_red * 0.8, 0.6) : vec4(mix(vec3(0.86, 0.88, 0.92), vec3(0.6, 0.63, 0.68), across), mix(0.34, 0.22, across));
        // the foot: the bottom 20 px as an outlined grey block, as the M8 draws it
        if (p.y > y0 - 20.0) g = over(vec4(0.7, 0.72, 0.78, 0.22), g);
        g = over(vec4(0.9, 0.92, 0.95, 0.7 * cov(min(abs(p.y - (y0 - 19.0)), abs(p.y - (y0 - 1.5))) - 0.8)), g);
        // the marker: a red block at the rpm with a glow either side of it
        float dm = abs(p.y - yn);
        g = over(vec4(u_red, 0.5 * exp(-dm / 26.0)), g);
        g = over(vec4(mix(u_red, vec3(1.0, 0.45, 0.4), 0.35 * cov(dm - 5.0)), cov(dm - 14.0)), g);
        c = vec4(g.rgb, g.a * inBand);
        c = over(vec4(0.93, 0.95, 0.98, cov(abs(d) - 1.6)), c);               // outer edge
        c = over(vec4(1.0, 1.0, 1.0, 0.3 * cov(abs(d - 4.0) - 0.6)), c);       // its bevel
        c = over(vec4(0.66, 0.7, 0.76, 0.75 * cov(abs(d - w) - 0.8)), c);      // inner edge
        // BMW's marks: a solid red line from the redline, a few orange dashes in the run-up to it
        bool redM = t >= u_redFrom && d > 6.0 && d < 11.0;
        bool orM = t >= u_orange && t < u_redFrom - 0.01 && d > 6.0 && d < 11.0 && mod(p.y, 20.0) < 7.0;
        if (redM || orM) {
            c = over(vec4(redM ? u_red : vec3(1.0, 0.6, 0.1), 0.95), c);
        }
    }
    // ticks every 1000 rpm: bright, from the outer edge 24 px into the glass, as the M8 draws them
    float kk = floor(t * u_ticks + 0.5);
    float yk = y0 - kk / u_ticks * (y0 - y8);
    if (kk >= 0.0 && kk <= u_ticks && d > -2.0 && d < 24.0) {
        float ty = abs(p.y - yk) - 1.5;
        c = over(vec4(0.93, 0.95, 0.98, cov(ty)), c);
    }
    gl_FragColor = c;
}
`;
const SDASH = `// The Sport theme in one cluster-render "effect" layer (GLSL ES 1.00), after BMW's Live Cockpit Sport view:
// a blue speed bracket left and a red rev bracket right (the left one mirrored). Each is a thin bright outer
// line, a band that fills from the bottom (white marker at the value), a dark gap and a thin inner line round a
// black middle: plain black, or the map through a see-through rounded hole (u_hole; only the bottom strip draws
// over it, the fuel and oil bars are off while it is open). Two-tone fuel and oil bars inside the brackets, a blue / red strip at the bottom. v_uv (0,0) is
// the top-left. The backdrop is pure black: the car brightens dark tints (seen Nov 5 2026), so no dark panels.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_geo;       // outer line: y at the top, y at the bend, y at the bottom, x at the bend (left side)
uniform vec3 u_k;         // x per y px above the bend, below it, bend roundness px
uniform float u_w;        // band width
uniform float u_inner;    // the inner line's distance from the outer line
uniform vec2 u_scale;     // y of the scale's 0 and of its top mark
uniform vec2 u_ticks;     // marks left (speed), right (rpm)
uniform float u_speed;    // 0..1 along the scale
uniform float u_rpm;      // 0..1
uniform float u_redFrom;  // 0..1 (the redline)
uniform float u_orange;   // 0..1, yellow marks from here to the redline
uniform float u_fuel;     // 0..1
uniform float u_oil;      // 0..1
uniform vec4 u_fuelSeg;   // full end x, y, empty end x, y
uniform vec4 u_oilSeg;
uniform vec4 u_hole;      // map window x, y, w, h, already inset (w 0 = none)
uniform float u_holeR;    // the hole's corner radius px
uniform vec4 u_strip;     // bottom strip: left end x, top y, height, slant px
uniform float u_topEnd;   // the top lines run from the bracket to this x (left; mirrored on the right)

const vec3 BLUE_LINE = vec3(0.36, 0.62, 1.0);
const vec3 BLUE_BAND = vec3(0.13, 0.3, 0.78);
const vec3 BLUE_LIT = vec3(0.62, 0.86, 1.0);
const vec3 BLUE_IN = vec3(0.2, 0.45, 0.98);
const vec3 RED_LINE = vec3(0.95, 0.12, 0.16);
const vec3 RED_BAND = vec3(0.33, 0.06, 0.1);
const vec3 RED_LIT = vec3(0.93, 0.1, 0.15);
const vec3 RED_IN = vec3(0.86, 0.08, 0.13);

float cov(float d) { return clamp(0.5 - d, 0.0, 1.0); }
vec4 over(vec4 top, vec4 under) {
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}
float segD(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
float segH(vec2 p, vec2 a, vec2 b) { vec2 ba = b - a; return clamp(dot(p - a, ba) / dot(ba, ba), 0.0, 1.0); }

float outerX(float y) {
    float dy = y - u_geo.y;
    float k = dy < 0.0 ? u_k.x : u_k.y;
    return u_geo.w + k * (sqrt(dy * dy + u_k.z * u_k.z) - u_k.z);
}
float outerSlope(float y) {
    float dy = y - u_geo.y;
    float k = dy < 0.0 ? u_k.x : u_k.y;
    return k * dy / sqrt(dy * dy + u_k.z * u_k.z);
}
// px from the outer line, inwards (perpendicular)
float dIn(vec2 q) { return (q.x - outerX(q.y)) / sqrt(1.0 + outerSlope(q.y) * outerSlope(q.y)); }

// one bracket in the left frame (q mirrored for the right one)
vec4 bracket(vec2 q, float val, float redFrom, float orange, float ticks, vec3 line, vec3 band, vec3 lit, vec3 inner, vec4 c) {
    float d = dIn(q);
    float yTopI = u_geo.x + 8.0;                              // the inner line's top run
    float t = (u_scale.x - q.y) / (u_scale.x - u_scale.y);    // 0 at the scale's 0
    bool inY = q.y > u_geo.x + 5.0 && q.y < u_geo.z - 4.0;
    // the band: lit up to the value, white marker on top
    float inB = (inY ? 1.0 : 0.0) * cov(-(d - 5.0)) * cov(d - 5.0 - u_w);
    if (inB > 0.0) {
        vec3 col = band;
        float a = 0.96;
        if (t <= val) col = mix(lit, mix(lit, vec3(1.0), 0.25), clamp((d - 5.0) / u_w, 0.0, 1.0)) * mix(0.8, 1.0, clamp(t / max(val, 0.01), 0.0, 1.0));
        c = over(vec4(col, a * inB), c);
        float yv = u_scale.x - val * (u_scale.x - u_scale.y);
        if (val > 0.002) c = over(vec4(1.0, 1.0, 1.0, inB * cov(abs(q.y - yv) - 2.0)), c);
        // marks at every label, on the band's outer half
        float kk = floor(t * ticks + 0.5);
        float yk = u_scale.x - kk / ticks * (u_scale.x - u_scale.y);
        if (kk >= 0.0 && kk <= ticks && d > 7.0 && d < 19.0) c = over(vec4(line, 0.9 * cov(abs(q.y - yk) - 1.2)), c);
        // redline: yellow dashes, then a solid red line, on the outer edge of the band
        if (redFrom < 1.5 && d > 8.0 && d < 13.0) {
            if (t >= redFrom && t <= 1.02) c = over(vec4(1.0, 0.2, 0.2, 1.0), c);
            else if (t >= orange && t < redFrom && mod(q.y, 16.0) < 7.0) c = over(vec4(1.0, 0.85, 0.1, 1.0), c);
        }
    }
    // the outer line, its top run and its bottom run
    float o = inY || abs(q.y - u_geo.x) < 6.0 || abs(q.y - u_geo.z) < 6.0 ? cov(abs(d - 1.0) - 1.8) : 0.0;
    vec2 tl = vec2(outerX(u_geo.x), u_geo.x), bl = vec2(outerX(u_geo.z), u_geo.z);
    o = max(o, cov(segD(q, tl, vec2(u_topEnd, u_geo.x)) - 2.2));
    o = max(o, cov(segD(q, bl, bl + vec2(u_inner + 40.0, 0.0)) - 2.2));
    c = over(vec4(line, 0.35 * exp(-abs(d) / 5.0) * (inY ? 1.0 : 0.0) * step(d, 0.0)), c);
    c = over(vec4(line, o), c);
    // the inner line: down the bracket from its top run to the bottom
    float il = (q.y > yTopI && q.y < u_geo.z - 6.0) ? cov(abs(d - u_inner) - 1.6) : 0.0;
    float xi = outerX(yTopI) + u_inner * sqrt(1.0 + outerSlope(yTopI) * outerSlope(yTopI));
    il = max(il, cov(segD(q, vec2(xi, yTopI), vec2(u_topEnd - 14.0, yTopI)) - 1.6));
    c = over(vec4(inner, 0.95 * il), c);
    return c;
}

// a two-tone slanted bar from the empty end b to the full end a, with a thin rail beside it
vec4 bar(vec2 p, vec4 s, float val, float zones, vec4 c) {
    vec2 a = s.xy, b = s.zw;
    float h = 1.0 - segH(p, a, b);
    vec2 dir = normalize(a - b), nrm = vec2(-dir.y, dir.x);
    float side = dot(p - b, nrm);
    float along = segD(p, a, b);
    if (along > 26.0) return c;
    float body = cov(abs(side) - 7.0) * cov(segD(p, a, b) - 7.5);
    vec3 col = vec3(0.92, 0.94, 0.97);
    if (zones > 0.5 && h > 0.88) col = vec3(1.0, 0.2, 0.22);
    if (zones > 0.5 && h < 0.1) col = vec3(0.25, 0.5, 1.0);
    c = over(vec4(0.36, 0.38, 0.44, 0.9 * body), c);
    c = over(vec4(col, body * step(h, val) * step(0.001, val)), c);
    c = over(vec4(0.5, 0.52, 0.58, 0.8 * cov(abs(side + 12.0) - 1.0) * cov(segD(p, a, b) - 13.0)), c);
    return c;
}

void main() {
    vec2 p = v_uv * u_size;
    vec2 pm = vec2(u_size.x - p.x, p.y);
    vec4 c = vec4(0.0, 0.0, 0.0, 1.0);

    c = bracket(p, u_speed, 2.0, 2.0, u_ticks.x, BLUE_LINE, BLUE_BAND, BLUE_LIT, BLUE_IN, c);
    c = bracket(pm, u_rpm, u_redFrom, u_orange, u_ticks.y, RED_LINE, RED_BAND, RED_LIT, RED_IN, c);
    // the map window: a rounded hole cut out of the backdrop and brackets, so the map shows clean; the fuel and
    // oil bars come off while it is open (they ran across the map, car photos Nov 7 2026), the bottom strip stays
    if (u_hole.z > 0.0) {
        vec2 hs = u_hole.zw * 0.5;
        vec2 q = abs(p - (u_hole.xy + hs)) - (hs - vec2(u_holeR));
        float hd = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_holeR;
        c.a *= clamp(hd + 0.5, 0.0, 1.0);
    } else {
        c = bar(p, u_fuelSeg, u_fuel, 0.0, c);
        c = bar(p, u_oilSeg, u_oil, 1.0, c);
    }
    // the bottom line between the brackets
    if (abs(p.y - u_geo.z) < 3.0 && abs(p.x - u_size.x * 0.5) < u_size.x * 0.5 - outerX(u_geo.z))
        c = over(vec4(mix(BLUE_LINE, RED_LINE, step(u_size.x * 0.5, p.x)) * 0.8, cov(abs(p.y - u_geo.z) - 1.2)), c);

    // bottom strip: slanted ends, blue left of the middle, red right, thin dividers
    float sy = p.y - u_strip.y;
    if (sy > -2.0 && sy < u_strip.z + 2.0) {
        float xl = u_strip.x + (u_strip.z - sy) / u_strip.z * u_strip.w;     // left end leans in at the top
        float dx = abs(p.x - u_size.x * 0.5), xe = u_size.x * 0.5 - xl;
        float inside = cov(dx - xe) * cov(-sy) * cov(sy - u_strip.z);
        float f = dx / xe;
        vec3 sc = p.x < u_size.x * 0.5 ? mix(vec3(0.06, 0.2, 0.62), vec3(0.15, 0.36, 0.92), f) : mix(vec3(0.4, 0.05, 0.1), vec3(0.85, 0.1, 0.16), f);
        c = over(vec4(sc, 0.95 * inside), c);
        float div = cov(abs(mod(p.x - (u_strip.z - sy) * 0.45, 150.0) - 75.0) - 73.8);
        c = over(vec4(0.02, 0.03, 0.08, 0.5 * inside * div), c);
        c = over(vec4(1.0, 1.0, 1.0, 0.25 * inside * cov(abs(sy) - 1.0)), c);
    }
    gl_FragColor = c;
}
`;


const ATEXT = `// Atlas text for a cluster-render "effect" layer (GLSL ES 1.00): u_cells equal cells across the layer, each
// showing one glyph of the R8 glyph atlas bound to u_font (u_grid.x columns by u_grid.y rows of cells), picked
// by the codes in u_text (32 codes, 4 to a vec4; below 0 = empty). A new value is one uniform message, no
// pixels. After robertnisipeanu/idrive-apps js/showcase.js (TEXT_FS). v_uv (0,0) is the top-left.
precision highp float;
varying vec2 v_uv;
uniform sampler2D u_font;
uniform vec4 u_text[8];
uniform float u_cells;
uniform vec2 u_grid;
uniform vec4 u_color;

float code(float cell) {
    float slot = floor(cell / 4.0), lane = cell - slot * 4.0;
    vec4 v = u_text[0];
    for (int i = 1; i < 8; i++) if (float(i) == slot) v = u_text[i];
    return lane < 0.5 ? v.x : lane < 1.5 ? v.y : lane < 2.5 ? v.z : v.w;
}

void main() {
    float x = v_uv.x * u_cells;
    float c = code(floor(x));
    float col = mod(c, u_grid.x), row = floor(c / u_grid.x);
    vec2 uv = vec2((col + fract(x)) / u_grid.x, (row + v_uv.y) / u_grid.y);
    float ink = c < 0.0 ? 0.0 : texture2D(u_font, uv).r;
    gl_FragColor = vec4(u_color.rgb, u_color.a * ink);
}
`;

const DIAL = `// A classic round gauge for a cluster-render "effect" layer (GLSL ES 1.00), the Roadster theme's: a black face, a
// chrome ring (u_ring at the top fading to u_ring2 at the bottom), major and minor ticks round u_sweep from u_start
// (radians, clockwise from 12 o'clock), a red band from u_redFrom (0..1 of the sweep; above 1: none), and a needle
// with a short tail and a centre cap. The numbers are text widgets round it. u_value 0..1 of the sweep.
// u_hot 1: the ring turns the shift red (at the shift point). v_uv (0,0) is the top-left; the dial fills the
// smaller side of the layer.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_value;
uniform float u_start;
uniform float u_sweep;
uniform float u_ticks;    // major steps over the sweep (8: 9 marks)
uniform float u_minor;    // minor steps per major step
uniform float u_redFrom;
uniform float u_ringW;    // chrome ring width px
uniform vec3 u_ring;
uniform vec3 u_ring2;
uniform vec3 u_tick;
uniform vec3 u_needle;
uniform vec3 u_red;
uniform vec3 u_face;
uniform float u_hot;

const float PI = 3.14159265359;

// distance from p to the segment a..b
float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}

void main() {
    vec2 p = vec2(v_uv.x - 0.5, 0.5 - v_uv.y) * u_size;   // px from the centre, +y up
    float R = min(u_size.x, u_size.y) * 0.5 - 1.0;
    float d = length(p);
    if (d > R + 0.5) { gl_FragColor = vec4(0.0); return; }
    float edge = clamp(R + 0.5 - d, 0.0, 1.0);
    vec3 col = u_face;
    // the chrome ring, a bright lip on its inner edge
    float rin = R - u_ringW;
    if (d > rin) {
        float t = clamp(0.5 - p.y / (2.0 * R), 0.0, 1.0);
        vec3 ring = mix(u_ring, u_ring2, t);
        if (u_hot > 0.5) ring = mix(ring, u_red, 0.75);
        float lip = clamp(1.0 - (d - rin) / 3.0, 0.0, 1.0);
        col = mix(ring, vec3(1.0), lip * 0.35);
        gl_FragColor = vec4(col, edge);
        return;
    }
    float a = atan(p.x, p.y);
    float rel = mod(a - u_start + 4.0 * PI, 2.0 * PI);
    float inSweep = rel <= u_sweep + 0.02 ? 1.0 : 0.0;
    float tr = rin - 8.0;                          // the ticks' outer end
    // the red band just inside the ticks
    float frac = rel / u_sweep;
    if (inSweep > 0.5 && u_redFrom <= 1.0 && frac >= u_redFrom && d < tr - 2.0 && d > tr - 12.0) col = u_red;
    // ticks: the nearest minor step
    float steps = u_ticks * u_minor;
    float k = floor(frac * steps + 0.5);
    if (k >= 0.0 && k <= steps && inSweep > 0.5) {
        float ta = u_start + k / steps * u_sweep;
        vec2 dir = vec2(sin(ta), cos(ta));
        bool major = mod(k, u_minor) < 0.5;
        float len = major ? 26.0 : 13.0, wid = major ? 2.4 : 1.2;
        float dd = seg(p, dir * (tr - len), dir * tr) - wid;
        float c = clamp(0.5 - dd, 0.0, 1.0);
        vec3 tc = u_redFrom <= 1.0 && k / steps >= u_redFrom - 0.001 ? u_red : u_tick;
        col = mix(col, tc, c);
    }
    // the needle: tapering from the cap to near the ticks, a short tail
    float na = u_start + clamp(u_value, 0.0, 1.0) * u_sweep;
    vec2 nd = vec2(sin(na), cos(na));
    vec2 q = vec2(dot(p, vec2(nd.y, -nd.x)), dot(p, nd));    // across, along the needle
    float L = tr - 4.0;
    if (q.y > -0.18 * L && q.y < L) {
        float hwid = mix(4.5, 1.5, clamp(q.y / L, 0.0, 1.0));
        float c = clamp(hwid + 0.5 - abs(q.x), 0.0, 1.0);
        col = mix(col, u_needle, c);
    }
    // the cap
    if (d < 20.0) col = mix(vec3(0.16), vec3(0.42), clamp((20.0 - d) / 6.0, 0.0, 1.0) * clamp(0.5 + p.y / 40.0, 0.0, 1.0));
    if (d < 20.0 && d > 17.5) col = u_ring2;
    gl_FragColor = vec4(col, edge);
}
`;

const CHROMEDIAL = `// A round chrome-bezel gauge (the "chrome" theme): a brushed chrome ring with a bright lip, a dark face with a soft
// radial sheen, white bar ticks (major longer), slim polished needles and a neutral chrome hub. Two scales per dial:
// u_s = (startA, sweepA, startB, sweepB) in radians clockwise from 12 o'clock (sweepB 0: none), u_n = major steps
// of A / B, u_minor minor steps per major, u_v = needle values 0..1 of A / B (< 0: no needle), u_red 0..1 of scale A
// from where the ticks turn red (above 1: none). The numbers are text widgets. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_s;
uniform vec2 u_n;
uniform vec2 u_v;
uniform float u_minor;
uniform float u_ringW;
uniform float u_red;
uniform float u_hub;
uniform float u_cut;      // the dial stops this fraction of R below its centre (the open bottom)
uniform float u_disc;     // radius (fraction of R) of the textured disc behind the hub
uniform vec3 u_sign;      // a speed-limit sign: x, y (fractions of R from the centre), radius; r 0: none
uniform vec3 u_chrome;
uniform vec3 u_chrome2;
uniform vec3 u_face;
uniform vec3 u_tick;
uniform vec3 u_needle;
uniform vec3 u_hot;

const float PI = 3.14159265359;

float seg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}

// tick marks of one scale
vec3 ticks(vec3 col, vec2 p, float d, float a, float start, float sweep, float n, float tr, float red) {
    if (sweep <= 0.0) return col;
    float rel = mod(a - start + 4.0 * PI, 2.0 * PI);
    float steps = n * u_minor;
    float k = floor(rel / sweep * steps + 0.5);
    if (k < 0.0 || k > steps) return col;
    float ta = start + k / steps * sweep;
    vec2 dir = vec2(sin(ta), cos(ta));
    bool major = mod(k, u_minor) < 0.5;
    float len = major ? tr * 0.075 : tr * 0.05, wid = major ? tr * 0.0125 : tr * 0.0085;
    float dd = seg(p, dir * (tr - len), dir * tr) - wid;
    float c = clamp(0.5 - dd, 0.0, 1.0);
    vec3 tc = (red <= 1.0 && k / steps >= red - 0.001) ? u_hot : u_tick;
    return mix(col, tc, c);
}

// one slim needle
vec3 needle(vec3 col, vec2 p, float start, float sweep, float v, float L) {
    if (v < 0.0 || sweep <= 0.0) return col;
    float na = start + clamp(v, 0.0, 1.0) * sweep;
    vec2 nd = vec2(sin(na), cos(na));
    vec2 q = vec2(dot(p, vec2(nd.y, -nd.x)), dot(p, nd));
    if (q.y > 0.0 && q.y < L) {
        float w = mix(L * 0.016, L * 0.005, clamp(q.y / L, 0.0, 1.0));
        float c = clamp(w + 0.5 - abs(q.x), 0.0, 1.0);
        float shine = 0.75 + 0.25 * clamp(q.x / w + 0.5, 0.0, 1.0);
        col = mix(col, u_needle * shine, c);
    }
    return col;
}

void main() {
    vec2 p = vec2(v_uv.x - 0.5, 0.5 - v_uv.y) * u_size;
    float R = min(u_size.x, u_size.y) * 0.5 - 1.0;
    float d = length(p);
    if (d > R + 0.5 || p.y < -u_cut * R) { gl_FragColor = vec4(0.0); return; }
    float edge = clamp(R + 0.5 - d, 0.0, 1.0);
    float rin = R - u_ringW;
    float a = atan(p.x, p.y);
    vec3 col = u_face;
    if (d > rin) {
        // polished chrome tube: dark outer edge, bright body, a hard white line, grey inner side; sharp reflections
        float t = (d - rin) / u_ringW;                                   // 0 inside .. 1 outside
        float prof = 0.55 + 0.45 * exp(-pow((t - 0.42) * 3.0, 2.0));
        float refl = 0.78 + 0.22 * cos(a + 0.75)
                   + 0.55 * pow(max(cos(a + 0.75), 0.0), 14.0)
                   + 0.45 * pow(max(cos(a - 2.35), 0.0), 10.0)
                   - 0.45 * pow(max(cos(a - 0.6), 0.0), 6.0) - 0.4 * pow(max(cos(a + 2.2), 0.0), 8.0);
        vec3 ring = mix(u_chrome2, vec3(1.0), clamp(prof * refl, 0.0, 1.0));
        ring = mix(ring, vec3(1.0), smoothstep(0.80, 0.9, t) * (1.0 - smoothstep(0.9, 1.0, t)) * 0.7);   // outer white line
        ring *= 0.35 + 0.65 * smoothstep(0.0, 0.1, t) * (0.55 + 0.45 * smoothstep(1.0, 0.92, t));
        float lip = clamp(1.0 - t * u_ringW / 2.0, 0.0, 1.0);
        ring = mix(ring, vec3(1.0), lip * 0.55);
        gl_FragColor = vec4(ring, edge);
        return;
    }
    // dark glassy face, brighter towards the middle; the textured disc behind the hub
    col *= 0.55 + 0.7 * smoothstep(rin, 0.0, d);
    col *= 0.6 + 0.4 * smoothstep(rin, rin * 0.82, d);
    float dr = u_disc * R;
    if (d < dr) {
        float n = 0.5 + 0.5 * sin(p.x * 1.7) * sin(p.y * 1.7);
        vec3 dc = vec3(0.075, 0.08, 0.09) + vec3(0.03) * n;
        dc *= 0.7 + 0.5 * smoothstep(dr, 0.0, d);
        col = mix(dc, col, smoothstep(dr - 2.0, dr, d) * 0.9);
    }
    float tr = rin * 0.965;
    col = ticks(col, p, d, a, u_s.x, u_s.y, u_n.x, tr, u_red);
    col = ticks(col, p, d, a, u_s.z, u_s.w, u_n.y, tr, 2.0);
    // the speed-limit sign
    if (u_sign.z > 0.0) {
        vec2 sp = p - vec2(u_sign.x, -u_sign.y) * R;
        float sd = length(sp), sr = u_sign.z * R;
        if (sd < sr) {
            col = vec3(0.86, 0.1, 0.1);
            if (sd < sr * 0.74) { col = vec3(0.95); if (abs(sp.y) < sr * 0.07 && abs(sp.x) < sr * 0.5) col = vec3(0.5); }
        }
    }
    float L = tr - rin * 0.075;
    col = needle(col, p, u_s.x, u_s.y, u_v.x, L);
    col = needle(col, p, u_s.z, u_s.w, u_v.y, L);
    // the hub: a plain polished chrome cap on a dark collar (no marque)
    float hr = u_hub;
    if (d < hr * 1.18) col = mix(col, vec3(0.02), 0.9);
    if (d < hr) {
        vec2 n2 = p / hr;
        float h = clamp(0.5 - 0.5 * dot(n2, normalize(vec2(-0.6, 0.8))), 0.0, 1.0);
        float rings = 0.5 + 0.5 * sin(d * 2.2);
        vec3 c = mix(u_chrome2, vec3(1.0), clamp(0.25 + 0.65 * (1.0 - h) + 0.08 * rings, 0.0, 1.0));
        if (d < hr * 0.78) c = mix(vec3(0.04, 0.04, 0.05), vec3(0.16), clamp(0.5 - n2.y * 0.5, 0.0, 1.0));
        c = mix(c, vec3(1.0), clamp(1.0 - (hr - d) / 1.5, 0.0, 1.0) * 0.5);
        col = c;
    }
    gl_FragColor = vec4(col, edge);
}
`;

const CHROMEDASH = `// The Chrome theme in ONE cluster-render "effect" layer (the car draws only a few effect layers): an opaque near-black
// backdrop (it hides BMW's own cluster) and up to three round chrome-bezel gauges, each with brushed chrome ring, white
// bar ticks (major longer), slim needles, a dark textured disc and a plain chrome hub, cut flat at the bottom. Per gauge
// (arrays indexed by the loop counter only, as GLSL ES 1.00 requires):
//   u_dial  cx, cy, R, ringW (layer px)       u_cfg  hub, disc (fraction of R), cut (fraction of R below the centre), minor
//   u_sA    startA, sweepA, startB, sweepB (radians clockwise from 12 o'clock; sweepB 0: none)
//   u_nn    majors of A, of B, red from (fraction of A; above 1: none), speed-limit sign radius (fraction of R; 0: none)
//   u_sg    sign x, y (fractions of R from the centre)      u_val  needle values 0..1 of A, B (< 0: no needle)
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_dial[3];
uniform vec4 u_cfg[3];
uniform vec4 u_sA[3];
uniform vec4 u_nn[3];
uniform vec4 u_sg[3];
uniform vec4 u_val[3];
uniform vec3 u_bg;
uniform vec3 u_chrome;
uniform vec3 u_chrome2;
uniform vec3 u_face;
uniform vec3 u_tick;
uniform vec3 u_needle;
uniform vec3 u_hot;

const float PI = 3.14159265359;

vec3 ticks(vec3 col, vec2 p, float a, float start, float sweep, float n, float minor, float tr, float red) {
    if (sweep <= 0.0 || n <= 0.0) return col;
    float rel = mod(a - start + 4.0 * PI, 2.0 * PI);
    float steps = n * minor;
    float k = floor(rel / sweep * steps + 0.5);
    if (k < 0.0 || k > steps) return col;
    float ta = start + k / steps * sweep;
    vec2 dir = vec2(sin(ta), cos(ta));
    bool major = mod(k, minor) < 0.5;
    float len = major ? tr * 0.075 : tr * 0.05;
    float wid = major ? tr * 0.0125 : tr * 0.0085;
    vec2 pa = p - dir * (tr - len);
    vec2 ba = dir * len;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    float dd = length(pa - ba * h) - wid;
    float c = clamp(0.5 - dd, 0.0, 1.0);
    vec3 tc = (red <= 1.0 && k / steps >= red - 0.001) ? u_hot : u_tick;
    return mix(col, tc, c);
}

vec3 needle(vec3 col, vec2 p, float start, float sweep, float v, float L) {
    if (v < 0.0 || sweep <= 0.0) return col;
    float na = start + clamp(v, 0.0, 1.0) * sweep;
    vec2 nd = vec2(sin(na), cos(na));
    vec2 q = vec2(dot(p, vec2(nd.y, -nd.x)), dot(p, nd));
    if (q.y > 0.0 && q.y < L) {
        float w = mix(L * 0.016, L * 0.005, clamp(q.y / L, 0.0, 1.0));
        float c = clamp(w + 0.5 - abs(q.x), 0.0, 1.0);
        float shine = 0.75 + 0.25 * clamp(q.x / w + 0.5, 0.0, 1.0);
        col = mix(col, u_needle * shine, c);
    }
    return col;
}

void main() {
    vec2 px = v_uv * u_size;
    vec3 outc = u_bg;
    for (int i = 0; i < 3; i++) {
        vec4 D = u_dial[i];
        vec4 C = u_cfg[i];
        vec2 p = vec2(px.x - D.x, D.y - px.y);
        float R = D.z;
        float d = length(p);
        if (D.z > 0.0 && d <= R + 0.5 && p.y >= -C.z * R) {
            float edge = clamp(R + 0.5 - d, 0.0, 1.0);
            float rin = R - D.w;
            float a = atan(p.x, p.y);
            vec3 col = u_face;
            if (d > rin) {
                float t = (d - rin) / D.w;
                float prof = 0.55 + 0.45 * exp(-(t - 0.42) * (t - 0.42) * 9.0);
                float refl = 0.78 + 0.22 * cos(a + 0.75)
                           + 0.55 * pow(max(cos(a + 0.75), 0.0), 14.0)
                           + 0.45 * pow(max(cos(a - 2.35), 0.0), 10.0)
                           - 0.45 * pow(max(cos(a - 0.6), 0.0), 6.0) - 0.4 * pow(max(cos(a + 2.2), 0.0), 8.0);
                vec3 ring = mix(u_chrome2, vec3(1.0), clamp(prof * refl, 0.0, 1.0));
                ring = mix(ring, vec3(1.0), smoothstep(0.80, 0.9, t) * (1.0 - smoothstep(0.9, 1.0, t)) * 0.7);
                ring *= 0.35 + 0.65 * smoothstep(0.0, 0.1, t) * (0.55 + 0.45 * (1.0 - smoothstep(0.92, 1.0, t)));
                float lip = clamp(1.0 - t * D.w / 2.0, 0.0, 1.0);
                ring = mix(ring, vec3(1.0), lip * 0.55);
                col = ring;
            } else {
                col *= 0.55 + 0.7 * (1.0 - smoothstep(0.0, rin, d));
                col *= 0.6 + 0.4 * (1.0 - smoothstep(rin * 0.82, rin, d));
                float dr = C.y * R;
                if (d < dr) {
                    float n = 0.5 + 0.5 * sin(p.x * 1.7) * sin(p.y * 1.7);
                    vec3 dc = vec3(0.075, 0.08, 0.09) + vec3(0.03) * n;
                    dc *= 0.7 + 0.5 * (1.0 - smoothstep(0.0, dr, d));
                    col = mix(dc, col, smoothstep(dr - 2.0, dr, d) * 0.9);
                }
                float tr = rin * 0.965;
                vec4 S = u_sA[i];
                vec4 N = u_nn[i];
                col = ticks(col, p, a, S.x, S.y, N.x, C.w, tr, N.z);
                col = ticks(col, p, a, S.z, S.w, N.y, C.w, tr, 2.0);
                if (N.w > 0.0) {
                    vec4 G = u_sg[i];
                    vec2 sp = p - vec2(G.x, -G.y) * R;
                    float sd = length(sp);
                    float sr = N.w * R;
                    if (sd < sr) {
                        col = vec3(0.86, 0.1, 0.1);
                        if (sd < sr * 0.74) { col = vec3(0.95); if (abs(sp.y) < sr * 0.07 && abs(sp.x) < sr * 0.5) col = vec3(0.5); }
                    }
                }
                float L = tr - rin * 0.075;
                vec4 V = u_val[i];
                col = needle(col, p, S.x, S.y, V.x, L);
                col = needle(col, p, S.z, S.w, V.y, L);
                float hr = C.x;
                if (d < hr * 1.18) col = mix(col, vec3(0.02), 0.9);
                if (d < hr) {
                    vec2 n2 = p / hr;
                    float h = clamp(0.5 - 0.5 * dot(n2, normalize(vec2(-0.6, 0.8))), 0.0, 1.0);
                    float rings = 0.5 + 0.5 * sin(d * 2.2);
                    vec3 c = mix(u_chrome2, vec3(1.0), clamp(0.25 + 0.65 * (1.0 - h) + 0.08 * rings, 0.0, 1.0));
                    if (d < hr * 0.78) c = mix(vec3(0.04, 0.04, 0.05), vec3(0.16), clamp(0.5 - n2.y * 0.5, 0.0, 1.0));
                    c = mix(c, vec3(1.0), clamp(1.0 - (hr - d) / 1.5, 0.0, 1.0) * 0.5);
                    col = c;
                }
            }
            outc = mix(outc, col, edge);
        }
    }
    gl_FragColor = vec4(outc, 1.0);
}
`;

const METER = `// A segmented bar meter for a cluster-render "effect" layer (GLSL ES 1.00): u_segs segments along the layer's
// width (or its height when u_vertical is 1, filling upward), the first u_value of the way lit. A lit segment takes
// u_c1 below u_at.x of the bar, u_c2 up to u_at.y, u_c3 from there (the retro green / amber / red, or warm-up blue /
// white / red); unlit ones u_track. u_peak 0..1 lights the segment it falls in u_peakC (below 0: none). u_gap px
// between segments. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_value;
uniform float u_segs;
uniform float u_gap;
uniform float u_vertical;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec2 u_at;
uniform vec4 u_track;
uniform float u_peak;
uniform vec3 u_peakC;

void main() {
    vec2 p = v_uv * u_size;
    float len = u_vertical > 0.5 ? u_size.y : u_size.x;
    float x = u_vertical > 0.5 ? u_size.y - p.y : p.x;
    float slot = (len + u_gap) / u_segs;
    float i = floor(x / slot);
    float fx = x - i * slot;
    float a = clamp(fx + 0.5, 0.0, 1.0) * clamp(slot - u_gap - fx + 0.5, 0.0, 1.0);
    if (i < 0.0 || i >= u_segs || a <= 0.0) { gl_FragColor = vec4(0.0); return; }
    float f = (i + 0.5) / u_segs;
    vec3 c = f < u_at.x ? u_c1 : (f < u_at.y ? u_c2 : u_c3);
    float lit = (i + 0.5) / u_segs <= u_value + 0.5 / u_segs ? 1.0 : 0.0;
    if (u_value <= 0.0) lit = 0.0;
    if (u_peak >= 0.0 && i == floor(min(u_peak, 0.9999) * u_segs) && lit < 0.5) { gl_FragColor = vec4(u_peakC, a); return; }
    if (lit > 0.5) gl_FragColor = vec4(c, a);
    else gl_FragColor = vec4(u_track.rgb, u_track.a * a);
}
`;

const GMETER = `// A G-meter for a cluster-render "effect" layer (GLSL ES 1.00): a bezel with ticks every 30 degrees, rings every
// u_step g out to u_max (each 0.5 g a little brighter), a crosshair, the grip envelope (the furthest g reached in
// each of 48 directions, as an outline round a faint fill), a fading trail of the last moments, and the dot,
// white, then amber from u_at.x g, then red from u_at.y g (pinned to the bezel past u_max). Positions in g as
// drawn: + x right, + y down (hud.js maps the car's signs). Array uniforms (sent with type vec4):
//   u_trail[i]  two trail points (x, y, x, y), newest first; u_trailN points in use (0..16)
//   u_env[i]    four envelope radii in g, sector k centred on k * 7.5 degrees counter-clockwise from + x
// The loops have constant bounds and the arrays are indexed by the loop counter only, as GLSL ES 1.00 requires.
// The dial fills the smaller side of the layer. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec2 u_g;
uniform float u_max;
uniform float u_step;
uniform vec4 u_line;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec2 u_at;
uniform vec3 u_envC;
uniform float u_envOn;
uniform vec4 u_trail[8];
uniform float u_trailN;
uniform vec4 u_env[12];

const float TAU = 6.2831853;

float envAt(float k) {
    float slot = floor(k / 4.0), lane = k - slot * 4.0;
    vec4 v = u_env[0];
    for (int i = 1; i < 12; i++) if (float(i) == slot) v = u_env[i];
    return lane < 0.5 ? v.x : lane < 1.5 ? v.y : lane < 2.5 ? v.z : v.w;
}
vec2 trailAt(float j) {
    float slot = floor(j / 2.0);
    vec4 v = u_trail[0];
    for (int i = 1; i < 8; i++) if (float(i) == slot) v = u_trail[i];
    return j - slot * 2.0 < 0.5 ? v.xy : v.zw;
}
vec3 heat(float g) {
    vec3 c = mix(u_c1, u_c2, smoothstep(u_at.x - 0.1, u_at.x, g));
    return mix(c, u_c3, smoothstep(u_at.y - 0.08, u_at.y, g));
}
vec4 over(vec4 top, vec4 under) {
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}

void main() {
    vec2 p = vec2(v_uv.x - 0.5, 0.5 - v_uv.y) * u_size;   // px from the centre, +y up
    float R = min(u_size.x, u_size.y) * 0.5 - 2.0;
    float d = length(p);
    if (d > R + 1.5) { gl_FragColor = vec4(0.0); return; }
    float k = (R - 5.0) / u_max;                           // px per g (the scale ends inside the bezel)
    vec4 col = vec4(0.0);
    // the bezel and its ticks (longer at 12, 3, 6 and 9 o'clock)
    float bez = clamp(1.8 - abs(d - (R - 1.0)), 0.0, 1.0);
    float ang = atan(p.y, p.x);
    float t30 = abs(fract(ang / (TAU / 12.0) + 0.5) - 0.5) * (TAU / 12.0) * d;   // px from the nearest tick line
    float t90 = abs(fract(ang / (TAU / 4.0) + 0.5) - 0.5) * (TAU / 4.0) * d;
    float tick = d > R - 9.0 ? clamp(1.3 - t30, 0.0, 1.0) * 0.8 : 0.0;
    if (d > R - 15.0) tick = max(tick, clamp(1.6 - t90, 0.0, 1.0));
    col = vec4(u_line.rgb, u_line.a * max(bez, tick));
    // rings every u_step g; the 0.5 g ones brighter
    for (int i = 1; i <= 10; i++) {
        float g = float(i) * u_step;
        if (g > u_max - 0.01) break;
        float half_ = abs(fract(g / 0.5 + 0.5) - 0.5) < 0.01 ? 1.0 : 0.0;
        float c = clamp(1.0 - abs(d - g * k), 0.0, 1.0) * (half_ > 0.5 ? 0.7 : 0.38);
        col = max(col, vec4(u_line.rgb, u_line.a * c));
    }
    // the crosshair, with a gap round the centre
    float cx = clamp(1.2 - abs(p.x), 0.0, 1.0), cy = clamp(1.2 - abs(p.y), 0.0, 1.0);
    if (d > 6.0) col = max(col, vec4(u_line.rgb, u_line.a * 0.4 * max(cx, cy)));
    // the grip envelope: radius between the two nearest sectors
    if (u_envOn > 0.5) {
        float f = fract(ang / TAU + 1.0) * 48.0;
        float k0 = floor(f), k1 = k0 + 1.0;
        if (k1 > 47.5) k1 = 0.0;
        float r0 = min(envAt(k0), u_max), r1 = min(envAt(k1), u_max);
        if (r0 > 0.04 || r1 > 0.04) {
            // a direction not reached yet is 0 g, so the outline runs in towards the centre there (a radar
            // chart); the distance is divided by the slope so the steep parts keep their width
            float re = mix(r0, r1, f - k0) * k;
            float slope = (r1 - r0) * k * 48.0 / TAU / max(d, 1.0);
            float dist = abs(d - re) / sqrt(1.0 + slope * slope);
            float edge = clamp(1.4 - dist, 0.0, 1.0) * 0.9;
            float fill = clamp(re - d + 0.5, 0.0, 1.0) * 0.10;
            col = over(vec4(u_envC, max(edge, fill)), col);
        }
    }
    // the trail: fading, thinning segments from the dot back
    float tA = 0.0;
    for (int j = 0; j < 15; j++) {
        float fj = float(j);
        if (fj + 1.0 >= u_trailN) break;
        vec2 a = clamp(trailAt(fj), vec2(-u_max), vec2(u_max)) * vec2(k, -k);
        vec2 b = clamp(trailAt(fj + 1.0), vec2(-u_max), vec2(u_max)) * vec2(k, -k);
        vec2 ab = b - a;
        float h = clamp(dot(p - a, ab) / max(dot(ab, ab), 0.001), 0.0, 1.0);
        float dd = length(p - a - ab * h);
        float age = (fj + h) / 15.0;
        float wdt = mix(3.2, 0.8, age);
        tA = max(tA, clamp(wdt - dd, 0.0, 1.0) * mix(0.85, 0.08, age));
    }
    vec2 g = u_g;
    float gm = length(g);
    if (tA > 0.0) col = over(vec4(heat(gm), tA), col);
    // the dot with a soft glow, pinned to the bezel past u_max
    if (gm > u_max) g = g * (u_max / gm);
    vec2 dp = g * vec2(k, -k);
    float dd = length(p - dp);
    vec3 dc = heat(gm);
    float glow = clamp(1.0 - (dd - 7.0) / 13.0, 0.0, 1.0) * 0.4;
    float dt = clamp(8.0 - dd, 0.0, 1.0);
    col = over(vec4(dc, glow), col);
    col = over(vec4(mix(dc, vec3(1.0), clamp(3.5 - dd, 0.0, 1.0) * 0.6), dt), col);
    gl_FragColor = col;
}
`;

const REVARC = `// A segmented rev arc for a cluster-render "effect" layer (GLSL ES 1.00), the Rally theme's: a band from u_r - u_w
// to u_r round u_center (layer px, y down), from u_start sweeping u_sweep (radians, clockwise from 12 o'clock), in
// u_segs segments, the first u_value of it lit: u_low below u_midAt, u_mid up to u_highAt, u_high past it;
// unlit u_track. u_flash 1: everything lit flashes white (at the redline). v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec2 u_center;
uniform float u_r;
uniform float u_w;
uniform float u_start;
uniform float u_sweep;
uniform float u_segs;
uniform float u_value;
uniform vec3 u_low;
uniform vec3 u_mid;
uniform vec3 u_high;
uniform float u_midAt;
uniform float u_highAt;
uniform vec4 u_track;
uniform float u_flash;

const float PI = 3.14159265359;

void main() {
    vec2 d = v_uv * u_size - u_center;
    float rr = length(d);
    float inner = u_r - u_w;
    float edge = clamp(rr - inner + 0.5, 0.0, 1.0) * clamp(u_r - rr + 0.5, 0.0, 1.0);
    if (edge <= 0.0) { gl_FragColor = vec4(0.0); return; }
    float a = atan(d.x, -d.y);                      // clockwise from 12 o'clock
    float rel = mod(a - u_start + 4.0 * PI, 2.0 * PI);
    if (rel > u_sweep) { gl_FragColor = vec4(0.0); return; }
    float f = rel / u_sweep;
    float slot = u_sweep / u_segs;
    float i = floor(rel / slot);
    float gap = 5.0 / rr;                           // a 5 px gap between segments at this radius
    float fx = rel - i * slot;
    float a1 = clamp((fx) * rr + 0.5, 0.0, 1.0) * clamp((slot - gap - fx) * rr + 0.5, 0.0, 1.0);
    float fc = (i + 0.5) / u_segs;
    vec3 c = fc < u_midAt ? u_low : (fc < u_highAt ? u_mid : u_high);
    bool lit = u_value > 0.0 && fc <= u_value + 0.5 / u_segs;
    if (lit && u_flash > 0.5) c = vec3(1.0);
    if (lit) gl_FragColor = vec4(c, edge * a1);
    else gl_FragColor = vec4(u_track.rgb, u_track.a * edge * a1);
}
`;

const TILES = `// The Dyno theme's tiles in one cluster-render "effect" layer (GLSL ES 1.00): the background u_bg and up to 14
// rounded readout tiles, each filled u_fill (u_warn while its readout is over its warning limit), framed u_line,
// with a thin u_accent strip along the top and an optional bar along the bottom: track u_track, lit from the left
// to the tile's value, coloured by where along the bar it is (u_c1 below u_at.x, u_c2 to u_at.y, u_c3 past it) or
// all u_c1 for a plain bar. Array uniforms (sent with type vec4):
//   u_tile[i]   x, y, w, h in layer px
//   u_tileV[i]  bar value 0..1 (< 0: no bar), warning (0 / 1), zoned bar (0 / 1), unused
//   u_n         tiles in use. u_geo: corner radius, border px, accent strip px, bar height px.
// Colours rgba (fills) or rgb, straight alpha. The loop bound is constant and the arrays are indexed by the loop
// counter only, as GLSL ES 1.00 requires. v_uv (0,0) is the top-left.
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_bg;
uniform float u_n;
uniform vec4 u_tile[14];
uniform vec4 u_tileV[14];
uniform vec4 u_geo;
uniform vec4 u_fill;
uniform vec4 u_warn;
uniform vec4 u_line;
uniform vec4 u_track;
uniform vec3 u_accent;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec2 u_at;

float sdBox(vec2 p, vec4 r, float rad) {
    vec2 hs = r.zw * 0.5;
    vec2 q = abs(p - (r.xy + hs)) - (hs - vec2(rad));
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
}
vec4 over(vec4 top, vec4 under) {
    float a = top.a + under.a * (1.0 - top.a);
    if (a <= 0.0) return vec4(0.0);
    return vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
}

void main() {
    vec2 p = v_uv * u_size;
    vec4 c = u_bg;
    for (int i = 0; i < 14; i++) {
        if (float(i) >= u_n) break;
        vec4 b = u_tile[i];
        if (p.x < b.x - 1.0 || p.x > b.x + b.z + 1.0 || p.y < b.y - 1.0 || p.y > b.y + b.w + 1.0) continue;
        vec4 v = u_tileV[i];
        float d = sdBox(p, b, u_geo.x);
        float outer = clamp(0.5 - d, 0.0, 1.0);
        if (outer <= 0.0) continue;
        vec4 col = v.y > 0.5 ? u_warn : u_fill;
        // the accent strip along the top, inside the frame
        if (p.y < b.y + u_geo.z + u_geo.y) col = vec4(v.y > 0.5 ? vec3(1.0) : u_accent, 1.0);
        // the bar: inset 16 px a side, its bottom 12 px over the tile's
        if (v.x >= 0.0) {
            float bx0 = b.x + 16.0, bw = b.z - 32.0, by1 = b.y + b.w - 12.0, by0 = by1 - u_geo.w;
            if (p.x >= bx0 && p.x <= bx0 + bw && p.y >= by0 && p.y <= by1) {
                float f = (p.x - bx0) / bw;
                vec3 lit = v.z > 0.5 ? (f < u_at.x ? u_c1 : (f < u_at.y ? u_c2 : u_c3)) : u_c1;
                if (v.y > 0.5) lit = vec3(1.0);
                col = f <= v.x ? vec4(lit, 1.0) : over(u_track, col);
            }
        }
        float edge = clamp(d + u_geo.y + 0.5, 0.0, 1.0);
        col = mix(col, v.y > 0.5 ? vec4(1.0, 1.0, 1.0, 0.85) : u_line, edge);
        c = over(vec4(col.rgb, col.a * outer), c);
    }
    gl_FragColor = c;
}
`;

// The Lambo backdrop. The car's GPU refuses shaders with many uniform vectors (the first versions had 135 of them and
// the cluster reset its Ethernet link, E10603; GT3's 33 and Chrom's 26 run), so the static geometry (panel polygons, rails,
// bars, rules, band, dome) is written into the source as literals when the layer is made, and only the live values stay
// uniforms: u_size, u_logo, u_bv (the six bar values), and the theme's colours.
function lamboBuild(w, cols) {
    const F = (v) => (Math.round(v * 100) / 100).toFixed(2);
    const V2 = (a, b) => 'vec2(' + F(a) + ',' + F(b) + ')';
    const ox = w.x || 0, oy = w.y || 0;
    const P = Array.isArray(w.panels) ? w.panels : [];
    const grow = 40;
    let fn = '', calls = '';
    [16, 16, 8, 8].forEach((cap, k) => {
        const pts = ((P[k] && P[k].points) || []).filter((q) => Array.isArray(q)).slice(0, cap).map((q) => [q[0] - ox, q[1] - oy]);
        if (pts.length < 3) return;
        const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
        fn += 'float poly' + k + '(vec2 p) {\n    if (p.x < ' + F(Math.min(...xs) - grow) + ' || p.y < ' + F(Math.min(...ys) - grow) + ' || p.x > ' + F(Math.max(...xs) + grow) + ' || p.y > ' + F(Math.max(...ys) + grow) + ') return 1.0e3;\n    float d = 1.0e4; float s = 1.0; vec2 a; vec2 b;\n';
        pts.forEach((a, i) => {
            const b = pts[(i + 1) % pts.length];
            fn += '    a = ' + V2(a[0], a[1]) + '; b = ' + V2(b[0], b[1]) + '; d = min(d, segd(p, a, b));' +
                (a[1] > b[1] !== b[1] > a[1] && a[1] !== b[1] ? ' if ((a.y > p.y) != (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) s = -s;' : '') + '\n';
        });
        fn += '    return d * s;\n}\n';
        calls += '    { float d = poly' + k + '(p);\n' +
            '      float shade = 0.9 + 0.1 * sin(p.y * 0.04);\n' +
            '      col += u_glow * 0.45 * exp(-max(d, 0.0) * 0.20) * step(0.0, d) * step(d, 30.0);\n' +
            '      col = mix(col, u_panel * shade, 0.95 * (1.0 - smoothstep(-0.6, 0.8, d)));\n' +
            '      float edge = 1.0 - smoothstep(1.4, 3.2, abs(d + 1.8));\n' +
            '      col = mix(col, u_line, edge * step(d, 4.0)); }\n';
    });
    // rails: two polylines, each in its own bounding box
    let rails = '    float rd = 1.0e4;\n';
    (Array.isArray(w.rails) ? w.rails : []).slice(0, 2).forEach((pl) => {
        if (!Array.isArray(pl) || pl.length < 2) return;
        const xs = pl.map((q) => q[0] - ox), ys = pl.map((q) => q[1] - oy);
        rails += '    if (p.x >= ' + F(Math.min(...xs) - grow) + ' && p.y >= ' + F(Math.min(...ys) - grow) + ' && p.x <= ' + F(Math.max(...xs) + grow) + ' && p.y <= ' + F(Math.max(...ys) + grow) + ') {\n';
        for (let i = 0; i + 1 < pl.length; i++) rails += '        rd = min(rd, segd(p, ' + V2(pl[i][0] - ox, pl[i][1] - oy) + ', ' + V2(pl[i + 1][0] - ox, pl[i + 1][1] - oy) + '));\n';
        rails += '    }\n';
    });
    let rules = '';
    (Array.isArray(w.rules) ? w.rules : []).slice(0, 8).forEach((q, i) => {
        const c = (cols && cols.rules && cols.rules[i]) || [1, 1, 1];
        rules += '    if (p.x >= ' + F(q.x - ox) + ' && p.x < ' + F(q.x - ox + q.w) + ' && p.y >= ' + F(q.y - oy) + ' && p.y < ' + F(q.y - oy + q.h) + ') col = vec3(' + F(c[0]) + ',' + F(c[1]) + ',' + F(c[2]) + ');\n';
    });
    let bars = '';
    (Array.isArray(w.bars) ? w.bars : []).slice(0, 6).forEach((b, i) => {
        const segs = b.segments || 40, gap = isFinite(b.gap) ? b.gap : 1.5, bx = b.x - ox, by = b.y - oy;
        bars += '    if (p.x >= ' + F(bx) + ' && p.x < ' + F(bx + b.w) + ' && p.y >= ' + F(by) + ' && p.y < ' + F(by + b.h) + ') {\n' +
            '        float slot = ' + F((b.w + gap) / segs) + ';\n' +
            '        float x = p.x - ' + F(bx) + ';\n' +
            '        float k = floor(x / slot);\n' +
            '        float fx = x - k * slot;\n' +
            '        float ba = clamp(fx + 0.5, 0.0, 1.0) * clamp(slot - ' + F(gap) + ' - fx + 0.5, 0.0, 1.0);\n' +
            '        if (k < ' + F(segs) + ' && ba > 0.0) {\n' +
            '            float v = u_bv[' + (i >> 2) + ']' + '.' + 'xyzw'[i & 3] + ';\n' +
            '            float lit = (v > 0.0 && (k + 0.5) / ' + F(segs) + ' <= v + 0.5 / ' + F(segs) + ') ? 1.0 : 0.0;\n' +
            '            col = mix(col, mix(u_trk, u_blue, lit), ba);\n' +
            '        }\n    }\n';
    });
    const bd = Array.isArray(w.band) ? w.band : [0, 0, 1, 1], dm = Array.isArray(w.dome) ? w.dome : [0, 0, 0, 0];
    return `// The Lambo theme's backdrop in one cluster-render "effect" layer (GLSL ES 1.00): a dark carbon honeycomb, two glowing
// rails along the hood line, glass panels (polygons, so one edge can follow the rev arc), a grey band behind the
// gear row, a small blue dome, flat rules and the readout bars. Static geometry is literal (see lamboBuild).
// Output is opaque (alpha 1): the layer replaces BMW's gauges under it, like the fill widget.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_bv[2];     // the six bar values 0..1
uniform vec4 u_logo;      // x, y, w, h of the three slanted M stripes (w 0: none)
uniform vec3 u_bg;
uniform vec3 u_hex;
uniform vec3 u_panel;
uniform vec3 u_line;
uniform vec3 u_glow;
uniform vec3 u_blue;
uniform vec3 u_trk;

float segd(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
// distance to the nearest edge of the flat-top honeycomb cell holding p (cell about 1.0 high)
float hexEdge(vec2 p) {
    p = p.yx;
    vec2 r = vec2(1.0, 1.7320508), h = r * 0.5;
    vec2 a = mod(p, r) - h, b = mod(p - h, r) - h;
    vec2 g = abs(dot(a, a) < dot(b, b) ? a : b);
    return 0.5 - max(dot(g, vec2(0.5, 0.8660254)), g.x);
}
${fn}
void main() {
    vec2 p = v_uv * u_size;
    vec2 c = p / u_size - 0.5;
    vec3 col = u_bg * (1.25 - 1.1 * dot(c, c));
    float e = hexEdge(p / 46.0);
    float line = 1.0 - smoothstep(0.0, 0.035, e);
    col += u_hex * line * (0.38 - 0.4 * dot(c, c));

    // the grey band behind the gear row, fading out at both ends
    vec2 q = (p - ${V2(bd[0] - ox, bd[1] - oy)}) / ${V2(bd[2], bd[3])};
    float bx = smoothstep(0.0, 0.12, q.x) * (1.0 - smoothstep(0.88, 1.0, q.x));
    float by = step(0.0, q.y) * step(q.y, 1.0);
    col = mix(col, vec3(0.30, 0.31, 0.33), 0.55 * bx * by * (0.7 + 0.3 * sin(q.x * 3.14159)));

${rails}    col += u_glow * 0.5 * exp(-rd * 0.30) * step(rd, 30.0);
    col = mix(col, u_line, (1.0 - smoothstep(1.8, 3.4, rd)) * step(rd, 6.0));

${calls}
${rules}${bars}
    // the dome
    ${dm[2] > 0 ? `vec2 dq = (p - ${V2(dm[0] - ox, dm[1] - oy)}) / ${V2(dm[2], dm[3])};
    float inDome = (1.0 - smoothstep(0.96, 1.0, length(dq))) * step(dq.y, 0.0) * step(-1.0, dq.y);
    col = mix(col, u_blue * (0.85 + 0.15 * step(0.0, dq.x)), inDome);` : ''}
    // the M stripes: light blue, dark blue, red, slanted to the right at the top
    vec2 lq = (p - u_logo.xy) / max(u_logo.zw, vec2(1.0));
    if (u_logo.z > 0.0 && lq.y >= 0.0 && lq.y <= 1.0) {
        float sx = lq.x - (1.0 - lq.y) * 0.5;
        float a = smoothstep(-0.01, 0.01, sx) * (1.0 - smoothstep(0.21, 0.23, sx));
        float b = smoothstep(0.27, 0.29, sx) * (1.0 - smoothstep(0.49, 0.51, sx));
        float r = smoothstep(0.55, 0.57, sx) * (1.0 - smoothstep(0.77, 0.79, sx));
        col = mix(col, vec3(0.38, 0.74, 0.93), a);
        col = mix(col, vec3(0.12, 0.25, 0.62), b);
        col = mix(col, vec3(0.92, 0.14, 0.18), r);
    }
    gl_FragColor = vec4(col, 1.0);
}
`;
}
const LAMBO = lamboBuild({}, null);

// The Klassik theme: a 1980s BMW cluster (two round dials, the little gauges between them and the lamp strips) in ONE
// opaque effect layer, drawn after a photo of the real thing. Static geometry is literal (see the Lamboshader's note:
// the car's GPU takes only a few uniform vectors), the live values are u_v = (speed, rpm, fuel, coolant), each 0..1.

/**
 * The "Karte" theme: two round BMW-style dials in the lower corners (dark translucent face, white rim and ticks, orange
 * progress arc, red zone, thin needle), everything between them transparent so the map layer below shows through, like
 * Audi's virtual cockpit. One effect layer (GLSL ES 1.00). Output is straight alpha (dark faces keep it forgiving).
 */
function karteBuild(w) {
    const g = w.geo || {};
    const F = (v) => (Math.round(v * 100) / 100).toFixed(2);
    const ox = w.x || 0, oy = w.y || 0;
    const S = g.s || [262, 495], T = g.t || [1658, 495], R = g.R || 215;
    const V2 = (x, y) => 'vec2(' + F(x - ox) + ',' + F(y - oy) + ')';
    return `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_v;          // speed 0..1 (0..300), rpm 0..1 (0..7000)
const float PI = 3.14159265359;
const float A0 = -2.356;   // -135 degrees
const float SW = 4.19;     // 240 degrees

void over(inout vec3 c, inout float a, vec3 s, float sa) {
    float a2 = sa + a * (1.0 - sa);
    c = (s * sa + c * a * (1.0 - sa)) / max(a2, 0.0001);
    a = a2;
}
float segd(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
// angle of p measured clockwise from 12 o'clock, minus A0, wrapped to 0..2PI
float relAng(vec2 p) {
    return mod(atan(p.x, p.y) - A0 + 4.0 * PI, 2.0 * PI);
}
void dial(inout vec3 c, inout float a, vec2 p, float R, float v, float steps, float every, float redFrom) {
    float d = length(p);
    if (d > R + 4.0) return;
    // translucent dark face with a darker rim band, so BMW's own dials underneath stay hidden
    float face = clamp(R - d + 0.5, 0.0, 1.0);
    float fa = 0.80 - 0.18 * clamp(1.0 - d / (R * 0.55), 0.0, 1.0);
    over(c, a, vec3(0.01, 0.01, 0.012), face * fa);
    // white rim
    float rim = clamp(2.3 - abs(d - (R - 2.5)), 0.0, 1.0);
    over(c, a, vec3(0.92), rim * 0.95);
    float rel = relAng(p);
    float sweepOk = step(rel, SW + 0.02);
    // orange track and progress arc
    float ring = clamp(5.5 - abs(d - R * 0.835), 0.0, 1.0);
    float prog = step(rel, SW * v);
    vec3 oc = vec3(0.93, 0.42, 0.10);
    over(c, a, oc, ring * sweepOk * (0.22 + 0.78 * prog));
    if (redFrom >= 0.0) {
        float rr = step(SW * redFrom, rel) * sweepOk;
        over(c, a, vec3(0.86, 0.10, 0.08), clamp(5.5 - abs(d - R * 0.835), 0.0, 1.0) * rr);
    }
    // ticks
    float k = floor(rel / SW * steps + 0.5);
    if (rel < SW + 0.06 && k <= steps) {
        float ta = A0 + k / steps * SW;
        vec2 dir = vec2(sin(ta), cos(ta));
        bool major = mod(k, every) < 0.5;
        float len = major ? R * 0.105 : R * 0.055;
        float wid = major ? R * 0.011 : R * 0.006;
        vec2 pa = p - dir * (R * 0.935 - len);
        vec2 ba = dir * len;
        float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
        float dd = length(pa - ba * h) - wid;
        vec3 tc = (redFrom >= 0.0 && k / steps >= redFrom) ? vec3(0.92, 0.12, 0.10) : vec3(0.95);
        over(c, a, tc, clamp(0.5 - dd, 0.0, 1.0));
    }
    // needle with a soft shadow
    float na = A0 + SW * v;
    vec2 nd = vec2(sin(na), cos(na));
    float ds = segd(p - vec2(4.0, -5.0), nd * (-R * 0.10), nd * (R * 0.80)) - 2.0;
    over(c, a, vec3(0.0), clamp(1.0 - ds * 0.5, 0.0, 1.0) * 0.35);
    float dn = segd(p, nd * (-R * 0.10), nd * (R * 0.80)) - 2.2;
    over(c, a, vec3(1.0, 0.66, 0.12), clamp(0.5 - dn, 0.0, 1.0));
    float hub = clamp(R * 0.06 + 0.5 - d, 0.0, 1.0);
    over(c, a, vec3(0.10, 0.10, 0.12), hub);
}

void main() {
    vec2 p = v_uv * u_size;
    vec3 c = vec3(0.0);
    float a = 0.0;
    vec2 s = ${V2(S[0], S[1])};
    vec2 t = ${V2(T[0], T[1])};
    float R = ${F(R)};
    dial(c, a, vec2(p.x - s.x, s.y - p.y), R, u_v.x, 30.0, 6.0, -1.0);
    dial(c, a, vec2(p.x - t.x, t.y - p.y), R, u_v.y, 14.0, 2.0, 0.929);
    gl_FragColor = vec4(c, a);
}
`;
}
function klassikBuild(w) {
    const g = w.geo || {}, ox = w.x || 0, oy = w.y || 0;
    const F = (v) => (Math.round(v * 100) / 100).toFixed(2);
    const S = g.s || [520, 395], T = g.t || [1240, 395], R = g.R || 265;
    const V2 = (x, y) => 'vec2(' + F(x - ox) + ',' + F(y - oy) + ')';
    const box = (b) => 'vec2(' + F(b[0] + b[2] / 2 - ox) + ',' + F(b[1] + b[3] / 2 - oy) + '), vec2(' + F(b[2] / 2) + ',' + F(b[3] / 2) + ')';
    const B = g.boxes || {};
    const lamps = (g.lamps || []).map((l) => '    col = lamp(col, p, ' + V2(l.x, l.y) + ', ' + F(l.r) + ', ' + l.k + '.0);\n').join('');
    const strips = (g.strips || []).map((b) => '    col = strip(col, p, ' + box(b) + ');\n').join('');
    return `// The Klassik theme (a 1980s BMW cluster) in one cluster-render "effect" layer (GLSL ES 1.00), opaque.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec4 u_v;          // speed, rpm, fuel, coolant (0..1)
const float PI = 3.14159265359;

float rbox(vec2 p, vec2 c, vec2 h, float r) {
    vec2 q = abs(p - c) - h + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float segd(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h);
}
vec3 face(vec3 col, vec2 p, float R) {
    float d = length(p);
    if (d > R + 1.0) return col;
    float edge = clamp(R + 0.5 - d, 0.0, 1.0);
    vec3 c;
    if (d > R * 0.925) {
        c = vec3(0.022) + vec3(0.13) * (1.0 - smoothstep(0.0, 3.5, abs(d - R + 2.5)));
    } else {
        float gr = 0.150 + 0.070 * smoothstep(0.1 * R, 0.92 * R, d) + 0.025 * (p.y / R);
        c = vec3(gr * 0.97, gr, gr * 1.03);
        c = mix(c, vec3(0.50), (1.0 - smoothstep(0.0, 1.8, abs(d - R * 0.925))) * 0.75);
    }
    return mix(col, c, edge);
}
vec3 ticks(vec3 col, vec2 p, float R, float start, float sweep, float steps, float every, float redFrom) {
    float a = atan(p.x, p.y);
    float rel = mod(a - start + 4.0 * PI, 2.0 * PI);
    float k = floor(rel / sweep * steps + 0.5);
    if (rel > sweep + 0.08 || k > steps) return col;
    float ta = start + k / steps * sweep;
    vec2 dir = vec2(sin(ta), cos(ta));
    bool major = mod(k, every) < 0.5;
    float len = major ? R * 0.115 : R * 0.065;
    float wid = major ? R * 0.0095 : R * 0.0055;
    vec2 pa = p - dir * (R * 0.90 - len);
    vec2 ba = dir * len;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    float dd = length(pa - ba * h) - wid;
    vec3 tc = (redFrom >= 0.0 && k >= redFrom) ? vec3(0.90, 0.12, 0.10) : vec3(0.93);
    return mix(col, tc, clamp(0.5 - dd, 0.0, 1.0));
}
float nshape(vec2 p, float ang, float L, float tail, float w0) {
    vec2 nd = vec2(sin(ang), cos(ang));
    vec2 q = vec2(dot(p, vec2(nd.y, -nd.x)), dot(p, nd));
    if (q.y < -tail || q.y > L) return 0.0;
    float w = q.y < 0.0 ? w0 * (1.0 + q.y / tail * 0.35) : mix(w0, w0 * 0.22, q.y / L);
    return clamp(w + 0.5 - abs(q.x), 0.0, 1.0);
}
vec3 needle(vec3 col, vec2 p, float ang, float R) {
    float L = R * 0.87, tail = R * 0.17, w0 = R * 0.017;
    col = mix(col, vec3(0.0), 0.5 * nshape(p - vec2(5.0, -6.0), ang, L, tail, w0));
    col = mix(col, vec3(0.95, 0.95, 0.92), nshape(p, ang, L, tail, w0));
    float d = length(p);
    float hr = R * 0.085;
    if (d < hr * 1.25) col = mix(col, vec3(0.02), 0.95 * clamp((hr * 1.25 - d), 0.0, 1.0));
    if (d < hr) col = mix(vec3(0.07), vec3(0.30), (1.0 - smoothstep(0.0, hr, d)) * 0.55 + 0.1 * clamp(p.y / hr, 0.0, 1.0));
    return col;
}
vec3 window(vec3 col, vec2 p, vec2 c, vec2 h) {
    float d = rbox(p, c, h, 3.0);
    col = mix(col, vec3(0.012), clamp(0.5 - d, 0.0, 1.0));
    return mix(col, vec3(0.42), (1.0 - smoothstep(0.0, 1.6, abs(d + 0.5))) * 0.8);
}
vec3 panel(vec3 col, vec2 p, vec2 c, vec2 h) {
    float d = rbox(p, c, h, 5.0);
    col = mix(col, vec3(0.020, 0.021, 0.024), clamp(0.5 - d, 0.0, 1.0));
    return mix(col, vec3(0.34), (1.0 - smoothstep(0.0, 1.8, abs(d + 0.5))) * 0.85);
}
vec3 strip(vec3 col, vec2 p, vec2 c, vec2 h) {
    float d = rbox(p, c, h, 4.0);
    col = mix(col, vec3(0.030), clamp(0.5 - d, 0.0, 1.0));
    return mix(col, vec3(0.22), (1.0 - smoothstep(0.0, 1.5, abs(d + 0.5))) * 0.8);
}
// the unlit warning symbols: 0 fog lamp, 1 high beam, 2 brake, 3 parking brake, 4 battery
vec3 lamp(vec3 col, vec2 p, vec2 c, float r, float k) {
    vec2 q = p - c;
    float a = 0.0;
    vec3 lc = vec3(0.36);
    if (k < 1.5) {
        float dd = length(q - vec2(-r * 0.2, 0.0)) - r * 0.72;
        a = clamp(0.5 - dd, 0.0, 1.0) * step(q.x, -r * 0.2 + r * 0.25);
        for (int i = 0; i < 3; i++) {
            float yy = (float(i) - 1.0) * r * 0.55;
            a = max(a, clamp(r * 0.07 + 0.5 - length(vec2(max(abs(q.x - r * 0.62) - r * 0.32, 0.0), q.y - yy)), 0.0, 1.0));
        }
        if (k > 0.5) lc = vec3(0.26, 0.34, 0.62);
    } else if (k < 2.5) {
        float dd = abs(length(q) - r * 0.85);
        a = clamp(r * 0.13 + 0.5 - dd, 0.0, 1.0);
        a = max(a, clamp(r * 0.12 + 0.5 - max(abs(q.x), abs(q.y + r * 0.1) - r * 0.35), 0.0, 1.0) * step(abs(q.x), r * 0.12));
        lc = vec3(0.50, 0.12, 0.10);
    } else if (k < 3.5) {
        float dd = abs(length(q) - r * 0.85);
        a = clamp(r * 0.13 + 0.5 - dd, 0.0, 1.0);
        float dp = abs(length(q) - r * 0.45);
        a = max(a, clamp(r * 0.10 + 0.5 - dp, 0.0, 1.0));
        lc = vec3(0.50, 0.12, 0.10);
    } else {
        float bx = clamp(r * 0.10 + 0.5 - abs(max(abs(q.x) - r * 0.85, abs(q.y) - r * 0.5)), 0.0, 1.0);
        float tx = clamp(0.5 - max(abs(abs(q.x) - r * 0.45) - r * 0.12, abs(q.y + r * 0.7) - r * 0.2), 0.0, 1.0);
        a = max(bx, tx);
        lc = vec3(0.50, 0.12, 0.10);
    }
    return mix(col, lc, a * 0.85);
}
vec3 arcScale(vec3 col, vec2 p, vec2 c, float r, float a0, float a1, float n, float cold) {
    vec2 q = p - c;
    float d = length(q);
    float a = atan(q.x, -q.y);
    if (d < r - 9.0 || d > r + 3.0 || a < a0 - 0.03 || a > a1 + 0.03) return col;
    float t = (a - a0) / (a1 - a0);
    vec3 lc = vec3(0.90);
    if (cold > 0.5) lc = mix(vec3(0.25, 0.55, 0.95), vec3(0.95, 0.15, 0.10), smoothstep(0.45, 0.85, t));
    float band = clamp(0.5 - abs(d - (r - 2.0)) + 1.2, 0.0, 1.0);
    col = mix(col, lc, band * 0.9);
    float tk = floor(t * n + 0.5);
    float ta = a0 + tk / n * (a1 - a0);
    vec2 dir = vec2(sin(ta), -cos(ta));
    float dd = length((q - dir * (r - 4.0)) - dir * clamp(dot(q - dir * (r - 4.0), dir), -6.0, 3.0)) - 0.9;
    return mix(col, vec3(0.93), clamp(0.5 - dd, 0.0, 1.0) * step(d, r + 2.0) * step(r - 10.0, d));
}
vec3 gneedle(vec3 col, vec2 p, vec2 c, float r, float ang) {
    vec2 q = p - c;
    vec2 dir = vec2(sin(ang), -cos(ang));
    float dd = segd(q, dir * (-r * 0.12), dir * (r * 0.95));
    col = mix(col, vec3(0.95), clamp(1.15 - dd, 0.0, 1.0));
    return mix(col, vec3(0.05), clamp(r * 0.11 - length(q), 0.0, 1.0));
}

void main() {
    vec2 p = v_uv * u_size;
    vec3 col = vec3(0.012);
    col += vec3(0.010) * (1.0 - length(v_uv - 0.5));
    // the two round dials
    vec2 s = ${V2(S[0], S[1])};
    vec2 t = ${V2(T[0], T[1])};
    float R = ${F(R)};
    vec2 ps = vec2(p.x - s.x, s.y - p.y);
    vec2 pt = vec2(p.x - t.x, t.y - p.y);
    col = face(col, ps, R);
    col = face(col, pt, R);
    col = ticks(col, ps, R, -2.618, 4.8, 22.0, 2.0, -1.0);
    {   // the red zone: a solid block from 6500 to 7000 rpm on the rim
        float ra = atan(pt.x, pt.y);
        float rrel = mod(ra + 2.13 + 4.0 * PI, 2.0 * PI);
        float rd = length(pt);
        float rk = rrel / 3.67 * 14.0;
        float rin = step(13.0, rk) * step(rk, 14.0) * clamp(rd - R * 0.795, 0.0, 1.0) * clamp(R * 0.905 - rd, 0.0, 1.0);
        col = mix(col, vec3(0.78, 0.06, 0.05), rin);
    }
    col = ticks(col, pt, R, -2.13, 3.67, 14.0, 2.0, -1.0);
    // the odometer windows in the speedometer
    col = window(col, p, ${V2(S[0] - R * 0.04, S[1] - R * 0.27)}, vec2(${F(R * 0.36)}, ${F(R * 0.075)}));
    col = window(col, p, ${V2(S[0] - R * 0.14, S[1] + R * 0.12)}, vec2(${F(R * 0.25)}, ${F(R * 0.07)}));
    col = window(col, p, ${V2(S[0] + R * 0.13, S[1] + R * 0.12)}, vec2(${F(R * 0.085)}, ${F(R * 0.07)}));
    // the consumption scale in the tachometer
    col = arcScale(col, p, ${V2(T[0], T[1])}, ${F(R * 0.62)}, 1.85, 3.1, 10.0, 0.0);
    // the little gauges between the dials
    ${B.coolant ? 'col = panel(col, p, ' + box(B.coolant) + ');' : ''}
    ${B.lamps ? 'col = panel(col, p, ' + box(B.lamps) + ');' : ''}
    ${B.fuel ? 'col = panel(col, p, ' + box(B.fuel) + ');' : ''}
    ${B.print ? 'col = panel(col, p, ' + box(B.print) + ');' : ''}
${strips}${lamps}
    ${B.coolant ? `vec2 cc = ${V2(B.coolant[0] + B.coolant[2] / 2, B.coolant[1] + B.coolant[3] * 0.92)};
    col = arcScale(col, p, cc, ${F(B.coolant[3] * 0.74)}, -0.95, 0.95, 4.0, 1.0);
    col = gneedle(col, p, cc, ${F(B.coolant[3] * 0.74)}, -0.95 + 1.9 * u_v.w);` : ''}
    ${B.fuel ? `vec2 fc = ${V2(B.fuel[0] + B.fuel[2] / 2, B.fuel[1] + B.fuel[3] * 0.93)};
    col = arcScale(col, p, fc, ${F(B.fuel[3] * 0.80)}, -0.95, 0.95, 6.0, 0.0);
    col = gneedle(col, p, fc, ${F(B.fuel[3] * 0.80)}, -0.95 + 1.9 * u_v.z);` : ''}
    ${B.lamps ? `// the indicator box: the coloured strip and two arrows (unlit)
    vec2 lc0 = ${V2(B.lamps[0] + B.lamps[2] / 2, B.lamps[1] + B.lamps[3] * 0.30)};
    for (int i = 0; i < 4; i++) {
        float xo = (float(i) - 1.5) * ${F(B.lamps[2] * 0.21)};
        float dq = rbox(p, lc0 + vec2(xo, 0.0), vec2(${F(B.lamps[2] * 0.085)}, ${F(B.lamps[3] * 0.11)}), 1.5);
        vec3 bc = i == 0 ? vec3(0.32, 0.30, 0.04) : i == 1 ? vec3(0.04, 0.26, 0.09) : i == 2 ? vec3(0.04, 0.10, 0.34) : vec3(0.36, 0.05, 0.05);
        col = mix(col, bc, clamp(0.5 - dq, 0.0, 1.0));
    }
    vec2 ac = ${V2(B.lamps[0] + B.lamps[2] / 2, B.lamps[1] + B.lamps[3] * 0.72)};
    for (int j = 0; j < 2; j++) {
        float sg = j == 0 ? -1.0 : 1.0;
        vec2 q = vec2((p.x - ac.x) * sg, p.y - ac.y);
        float hx = ${F(B.lamps[2] * 0.34)}, hy = ${F(B.lamps[3] * 0.22)};
        float inHead = step(q.x, hx) * step(hx - hy * 1.3, q.x) * step(abs(q.y), (q.x - (hx - hy * 1.3)) * (-hy / (hy * 1.3)) + hy);
        float inShaft = step(abs(q.y), hy * 0.38) * step(q.x, hx - hy * 1.2) * step(hx - hy * 3.2, q.x);
        col = mix(col, vec3(0.05, 0.30, 0.10), max(inHead, inShaft) * 0.9);
    }` : ''}
    // the needles (speed 0..1 over the 275 degree dial, rpm 0..1 over 7000 on 210 degrees)
    col = needle(col, ps, -2.618 + 4.8 * u_v.x, R);
    col = needle(col, pt, -2.13 + 3.67 * u_v.y, R);
    gl_FragColor = vec4(col, 1.0);
}
`;
}

// The Lambo theme's rev arc: wedge segments split by thin dark gaps, shaded from the inner to the outer edge. Up to the
// rpm the blue to pale-blue run, then the grey segments, then the orange and red zones (always in colour, as on the
// reel); a thin line with ticks and a red marker at the rpm. v_uv is 0..1 over the layer, (0,0) top-left.
//   u_size  layer size    u_center  arc centre in layer px    u_r  outer radius    u_w  band px    u_start  u_sweep  radians
//   u_segs  segments      u_value  0..1 (rpm / scale)        u_orange, u_red  where the zones start (0..1)
//   u_ticks  tick intervals along the line (two per 1000 rpm)    u_flash  1: the lit part is white
const LAMBOARC = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform vec2 u_center;
uniform float u_r;
uniform float u_w;
uniform float u_start;
uniform float u_sweep;
uniform float u_segs;
uniform float u_value;
uniform float u_orange;
uniform float u_red;
uniform float u_ticks;
uniform float u_flash;
void main() {
    vec2 p = v_uv * u_size - u_center;
    float r = length(p);
    float ang = atan(p.x, -p.y);
    if (ang < 0.0) ang += 6.2831853;
    float st = mod(u_start, 6.2831853);
    float rel = ang - st; if (rel < 0.0) rel += 6.2831853;
    float f = rel / u_sweep;                       // 0..1 along the arc
    float rin = u_r - u_w;
    vec4 outc = vec4(0.0);
    // the band
    if (f >= 0.0 && f <= 1.0 && r <= u_r && r >= rin) {
        float seg = f * u_segs;
        float within = fract(seg);
        float gap = 2.2 / (r * u_sweep / u_segs);   // a gap of about 2.2 px
        float fm = (floor(seg) + 0.5) / u_segs;
        float lit = step(fm, u_value);
        float k = (r - rin) / u_w;                  // 0 inner .. 1 outer
        vec3 base;
        if (fm >= u_red) base = mix(vec3(0.95, 0.20, 0.18), vec3(0.55, 0.05, 0.06), k);
        else if (fm >= u_orange) base = mix(vec3(0.98, 0.62, 0.12), vec3(0.72, 0.38, 0.04), k);
        else if (lit > 0.5) {
            float t = clamp(fm / max(u_value, 0.05), 0.0, 1.0);
            vec3 c1 = mix(vec3(0.18, 0.60, 0.90), vec3(0.86, 0.91, 0.95), pow(t, 1.4));
            base = mix(c1 * 1.08, c1 * 0.72, k);
        } else {
            base = mix(vec3(0.90, 0.90, 0.90), vec3(0.42, 0.42, 0.42), k) * (0.66 + 0.34 * (1.0 - fm));
        }
        if (u_flash > 0.5 && lit > 0.5) base = vec3(1.0);
        // a fine carbon weave on the segments
        float weave = 0.93 + 0.07 * sin(p.x * 1.6) * sin(p.y * 1.6);
        float m = smoothstep(0.0, gap, within) * (1.0 - smoothstep(1.0 - gap, 1.0, within));
        outc = vec4(base * weave, m);
    }
    // the thin line on the inside edge, with ticks
    float lr = rin - 5.0;
    float dl = abs(r - lr);
    if (f >= -0.002 && f <= 1.002) {
        float tl = 1.0 - smoothstep(0.7, 1.7, dl);
        vec3 lc = f >= u_red ? vec3(1.0, 0.25, 0.22) : vec3(0.96, 0.97, 1.0);
        float tk = f * u_ticks;
        float tw = 1.6 / (r * u_sweep / u_ticks);
        float ntk = abs(fract(tk + 0.5) - 0.5);
        float len = 9.0;
        float tick = (1.0 - smoothstep(tw * 0.5, tw, ntk)) * step(lr - len, r) * step(r, lr);
        float a = max(tl, tick);
        outc = vec4(mix(outc.rgb, lc, a), max(outc.a, a));
    }
    // the red marker at the rpm
    float mf = u_value;
    float dm = abs(f - mf) * r * u_sweep;
    if (f >= 0.0 && f <= 1.0 && r <= u_r + 4.0 && r >= rin - 6.0 && u_value > 0.003) {
        float a = 1.0 - smoothstep(1.0, 2.2, abs(dm - 5.0)) ;
        a = max(a, 1.0 - smoothstep(1.0, 2.2, abs(dm + 5.0)));
        outc = vec4(mix(outc.rgb, vec3(1.0, 0.12, 0.12), a), max(outc.a, a));
    }
    gl_FragColor = outc;
}
`;

const SYNTH = `// The Synthwave theme's whole backdrop in one cluster-render "effect" layer (GLSL ES 1.00): a dusk sky, a striped
// sun sitting on the horizon, two neon-edged mountain ranges and a perspective grid running to the horizon.
// v_uv is 0..1 across the layer, (0,0) at the top-left as on the car. Positions in layer px. Uniforms from hud.js:
//   u_size   layer size (w, h)           u_hz     the horizon's y         u_sun   sun centre x, sun radius
//   u_phase  grid scroll, 0..1 = one cell of the horizontal lines (hud.js moves it with the speed)
//   u_skyTop, u_skyLow   the sky at the top and at the horizon             u_floor   the ground under the grid
//   u_sunA, u_sunB, u_sunC   the sun's colours, top, middle, bottom        u_grid    the grid lines
//   u_ridge  the mountains' neon edge          u_ridgeFill   their body
// Output is opaque (alpha 1): the layer replaces BMW's gauges under it, like the fill widget.
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v_uv;
uniform vec2 u_size;
uniform float u_hz;
uniform vec2 u_sun;
uniform float u_phase;
uniform vec3 u_skyTop;
uniform vec3 u_skyLow;
uniform vec3 u_floor;
uniform vec3 u_sunA;
uniform vec3 u_sunB;
uniform vec3 u_sunC;
uniform vec3 u_grid;
uniform vec3 u_ridge;
uniform vec3 u_ridgeFill;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float tri(float x) { return abs(fract(x) * 2.0 - 1.0); }

// height of the mountains above the horizon at x, in px: none under the sun, rising to both sides
float ridge(float x) {
    float side = step(u_sun.x, x);
    float dx = abs(x - u_sun.x) / (u_size.x * 0.5);
    float env = smoothstep(0.30, 1.10, dx);
    float xs = abs(x - u_sun.x) + side * 211.0;
    float n = 0.55 * tri(xs / 190.0) + 0.3 * tri(xs / 83.0 + 0.31) + 0.15 * tri(xs / 37.0 + 0.7);
    return env * (24.0 + 140.0 * n);
}

void main() {
    vec2 p = v_uv * u_size;
    float hz = u_hz;
    vec3 col;

    if (p.y < hz) {
        // sky: dark at the top, a magenta-hot glow towards the horizon, a few faint stars
        float t = clamp(p.y / hz, 0.0, 1.0);
        col = mix(u_skyTop, u_skyLow, pow(t, 1.7));
        vec2 cp = floor(p / 13.0);
        vec2 sc0 = (cp + 0.2 + 0.6 * vec2(hash(cp + 3.1), hash(cp + 7.7))) * 13.0;
        float star = step(0.93, hash(cp)) * smoothstep(1.5, 0.3, length(p - sc0));
        col += vec3(0.85, 0.88, 1.0) * star * (1.0 - t) * 0.65;

        // the sun's halo
        float d = length(p - vec2(u_sun.x, hz));
        col += u_sunB * 0.30 * exp(-max(d - u_sun.y, 0.0) / 75.0);

        // the sun: yellow at the top, orange, then pink at the horizon, cut by stripes that widen downwards
        float up = hz - p.y;                           // px above the horizon
        float k = clamp(1.0 - up / u_sun.y, 0.0, 1.0); // 0 at the sun's top, 1 at the horizon
        float body = smoothstep(u_sun.y, u_sun.y - 1.5, d);
        vec3 sc = k < 0.5 ? mix(u_sunA, u_sunB, k * 2.0) : mix(u_sunB, u_sunC, (k - 0.5) * 2.0);
        float period = 24.0;
        float gap = mix(1.0, 15.0, smoothstep(0.42, 1.0, k));
        float cut = (k > 0.42) ? step(mod(up, period), gap) : 0.0;
        col = mix(col, sc, body * (1.0 - cut));

        // mountains in front of the sun: a dark body with a neon edge
        float hh = ridge(p.x);
        float edge = hz - hh;
        if (p.y > edge) {
            float depth = clamp((p.y - edge) / max(hh, 1.0), 0.0, 1.0);
            col = mix(u_ridgeFill, u_ridgeFill * 0.45, depth);
            col += u_ridge * 0.18 * exp(-(p.y - edge) / 14.0);
        }
        float e = abs(p.y - edge);
        float ln = smoothstep(2.4, 0.4, e);
        float glow = exp(-e / 7.0) * 0.28;
        float has = smoothstep(0.5, 8.0, hh);
        col = mix(col, u_ridge, ln * has);
        col += u_ridge * glow * has;
    } else {
        // ground: the perspective grid. s is 0 at the horizon and 1 at the bottom edge; depth z = 1 / (s + 0.02)
        float H = u_size.y - hz;
        float dy = max(p.y - hz, 0.5);
        float s = dy / H;
        col = mix(u_skyLow * 0.55, u_floor, smoothstep(0.0, 0.55, s));

        float z = 1.0 / (s + 0.02);
        float m = z * 0.30 + u_phase;                  // 0.30: cells of horizontal lines per unit of depth
        float wm = 1.0 / ((s + 0.02) * (s + 0.02) * H) * 0.30;   // m per screen px
        float dist = abs(fract(m + 0.5) - 0.5);
        float lw = 1.5;
        float core = 1.0 - smoothstep(0.0, lw * wm, dist);
        float halo = 1.0 - smoothstep(0.0, lw * 4.0 * wm, dist);
        float fadeH = 1.0 - smoothstep(0.07, 0.13, lw * wm);

        float cell = 118.0;                            // px between vertical lines at the bottom edge
        float u = (p.x - u_sun.x) * H / (cell * dy);   // 0 under the vanishing point, 1 per line
        float wv = H / (cell * dy);                    // u per screen px
        float dv = abs(fract(u + 0.5) - 0.5);
        float coreV = 1.0 - smoothstep(0.0, lw * wv, dv);
        float haloV = 1.0 - smoothstep(0.0, lw * 4.0 * wv, dv);
        float fadeV = 1.0 - smoothstep(0.07, 0.13, lw * wv);

        float lines = max(core * fadeH, coreV * fadeV);
        float softH = halo * (1.0 - smoothstep(0.07, 0.13, lw * 4.0 * wm));
        float softV = haloV * (1.0 - smoothstep(0.07, 0.13, lw * 4.0 * wv));
        float soft = max(softH, softV);
        float fade0 = smoothstep(0.02, 0.20, s);          // lines melt into the horizon glow
        col += u_grid * (0.22 * soft + 0.95 * lines) * fade0;
        col += u_skyLow * 0.35 * exp(-s * 18.0);       // the horizon's glow on the ground
    }

    // the bright horizon line
    float hl = exp(-abs(p.y - hz) / 2.2);
    col += mix(u_skyLow, vec3(1.0), 0.45) * hl * 0.9;

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

module.exports = { chromedash: CHROMEDASH, chromedial: CHROMEDIAL, shiftbar: SHIFTBAR, arc: ARC, revbar: REVBAR, lights: LIGHTS, fill: FILL, box: BOX, grid: GRID, segbar: SEGBAR, mdash: MDASH, mtach: MTACH, sdash: SDASH, boxes: BOXES, atext: ATEXT, dial: DIAL, meter: METER, gmeter: GMETER, revarc: REVARC, tiles: TILES, synth: SYNTH, lambo: LAMBO, lamboBuild: lamboBuild, klassik: klassikBuild({}), klassikBuild: klassikBuild, karteBuild: karteBuild, lamboarc: LAMBOARC };
