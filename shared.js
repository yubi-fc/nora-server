// Ball physics shared by the server and the phones, so both work out the same flight.
(root => {
  // the pitches a room can have, 1 unit = 3.3 cm: size, goal width, half width and depth of the areas, penalty spot, circle radius
  const PITCHES = {
    full: { name: '実物大', FW: 2060, FH: 3180, GW: 222, BOX: [610, 500], SIX: [277, 167], SPOT: 333, CIRCLE: 277 },
    mid: { name: '中くらい', FW: 1360, FH: 2060, GW: 192, BOX: [430, 330], SIX: [200, 115], SPOT: 225, CIRCLE: 185 },
    small: { name: '小さめ', FW: 880, FH: 1360, GW: 162, BOX: [290, 215], SIX: [140, 75], SPOT: 150, CIRCLE: 120 },
    half: { name: '半面', FW: 1360, FH: 1030, GW: 192, BOX: [430, 330], SIX: [200, 115], SPOT: 225, CIRCLE: 185, one: true }   // the training ground: one half of the middle one, with its goal at y = 0 and a fence along the halfway line
  };
  const pitchFor = size => size <= 4 ? 'small' : size <= 7 ? 'mid' : 'full';
  // the places of a team, by its size: across -1..1, depth from the own goal 0..1, line (0 keeper, 1 defence, 2 midfield, 3 attack)
  // order: which places people get first; the first of them also takes the kick-off
  const D3 = [[-.52, .2, 1], [0, .15, 1], [.52, .2, 1]], M3 = [[-.48, .42, 2], [0, .36, 2], [.48, .42, 2]], D2 = [[-.4, .19, 1], [.4, .19, 1]], F2 = [[-.36, .68, 3], [.36, .68, 3]], F1 = [0, .7, 3], GK = [0, 0, 0];
  const SHAPES = {
    3: { spots: [GK, [0, .22, 1], F1], order: [2, 1] },
    4: { spots: [GK, ...D2, F1], order: [3, 1, 2] },
    5: { spots: [GK, [0, .18, 1], [-.5, .42, 2], [.5, .42, 2], F1], order: [4, 2, 3, 1] },
    6: { spots: [GK, ...D2, [0, .42, 2], ...F2], order: [4, 5, 3, 1, 2] },
    7: { spots: [GK, ...D2, ...M3, F1], order: [6, 4, 3, 5, 1, 2] },
    8: { spots: [GK, ...D3, ...M3, F1], order: [7, 5, 4, 6, 2, 1, 3] },
    9: { spots: [GK, ...D3, ...M3, ...F2], order: [7, 8, 5, 4, 6, 2, 1, 3] },
    10: { spots: [GK, ...D3, ...M3, [-.55, .66, 3], F1, [.55, .66, 3]], order: [8, 5, 7, 9, 4, 6, 2, 1, 3] },
    11: { spots: [GK, [-.55, .27, 1], [-.27, .15, 1], [.27, .15, 1], [.55, .27, 1], ...M3, [-.55, .66, 3], F1, [.55, .66, 3]], order: [9, 6, 8, 10, 5, 7, 2, 3, 1, 4] }
  };
  // the formations a club can choose: how many in defence, midfield and attack, by the size of the teams (where it says nothing: the usual one). Four numbers: the midfield stands in two rows
  const FORMS = [
    { id: '433', name: 'バランス', kind: 'つりあい', about: 'いつもの形。攻めも守りも、かたよりなくこなす。', n: {} },
    { id: '442', name: 'サイド攻撃', kind: 'つりあい', about: '両サイドに2人ずつ並べ、前の2人へクロスを送る。', n: { 4: [1, 1, 1], 5: [2, 0, 2], 6: [2, 2, 1], 7: [2, 2, 2], 8: [3, 2, 2], 9: [4, 2, 2], 10: [4, 3, 2], 11: [4, 4, 2] } },
    { id: '352', name: '中盤重視', kind: 'つりあい', about: '真ん中に人を集めて、パスをつなぐ。', n: { 4: [1, 1, 1], 5: [1, 2, 1], 6: [1, 3, 1], 7: [1, 3, 2], 8: [2, 4, 1], 9: [2, 4, 2], 10: [3, 4, 2], 11: [3, 5, 2] } },
    { id: '532', name: '守備重視', kind: '守る', about: '後ろを厚くして守り、奪ったら前の人へ。', n: { 5: [2, 1, 1], 6: [3, 1, 1], 7: [3, 2, 1], 8: [4, 2, 1], 9: [4, 3, 1], 10: [5, 2, 2], 11: [5, 3, 2] } },
    { id: '343', name: '攻撃重視', kind: '攻める', about: '前に人数をかけて攻める。後ろは手薄になる。', n: { 4: [1, 0, 2], 5: [1, 1, 2], 6: [1, 2, 2], 7: [2, 1, 3], 8: [2, 3, 2], 9: [3, 2, 3], 10: [2, 4, 3], 11: [3, 4, 3] } },
    { id: '4231', name: 'トップ下', kind: 'つりあい', about: '守備的な2人が支え、前の3人が1トップの後ろから攻める。', n: { 4: [1, 1, 1], 5: [1, 1, 1, 1], 6: [2, 1, 1, 1], 7: [2, 2, 1, 1], 8: [3, 2, 1, 1], 9: [3, 2, 2, 1], 10: [3, 2, 3, 1], 11: [4, 2, 3, 1] } },
    { id: '4312', name: 'ダイヤモンド', kind: 'つりあい', about: '中盤をひし形に組み、真ん中からパスで崩す。サイドは手薄になる。', n: { 5: [1, 1, 2], 6: [1, 1, 1, 2], 7: [2, 1, 1, 2], 8: [2, 2, 1, 2], 9: [3, 2, 1, 2], 10: [3, 3, 1, 2], 11: [4, 3, 1, 2] } },
    { id: '4321', name: 'クリスマスツリー', kind: 'つりあい', about: '前へ行くほど細くなる形。1トップのすぐ後ろに2人がつく。', n: { 6: [1, 1, 2, 1], 7: [1, 2, 2, 1], 8: [2, 2, 2, 1], 9: [2, 3, 2, 1], 10: [4, 2, 2, 1], 11: [4, 3, 2, 1] } },
    { id: '4222', name: 'ボックス', kind: '攻める', about: '中盤を四角に組む。前の4人で一気に攻める。', n: { 5: [1, 1, 2], 7: [1, 1, 2, 2], 8: [2, 1, 2, 2], 9: [2, 2, 2, 2], 10: [3, 2, 2, 2], 11: [4, 2, 2, 2] } },
    { id: '3421', name: '2シャドー', kind: '攻める', about: '1トップの後ろに2人がひそみ、すきまへ飛び出す。', n: { 6: [1, 1, 2, 1], 7: [2, 1, 2, 1], 8: [2, 2, 2, 1], 9: [2, 3, 2, 1], 10: [3, 3, 2, 1], 11: [3, 4, 2, 1] } },
    { id: '3223', name: 'クラシック', kind: '攻める', about: 'むかしながらの「WM」の形。前の5人で攻めかかる。', n: { 5: [1, 1, 2], 6: [1, 1, 3], 7: [1, 1, 1, 3], 8: [2, 1, 1, 3], 9: [2, 1, 2, 3], 10: [2, 2, 2, 3], 11: [3, 2, 2, 3] } },
    { id: '424', name: '超攻撃', kind: '攻める', about: '前に4人を並べる。中盤が少ないので、奪われると危ない。', n: { 4: [1, 0, 2], 5: [1, 0, 3], 6: [1, 1, 3], 7: [2, 1, 3], 8: [2, 1, 4], 9: [2, 2, 4], 10: [3, 2, 4], 11: [4, 2, 4] } },
    { id: '4141', name: 'アンカー', kind: '守る', about: '守りの前に1人を残し、相手の攻めの芽をつむ。', n: { 4: [1, 1, 1], 5: [2, 1, 1], 6: [2, 1, 1, 1], 7: [2, 1, 2, 1], 8: [3, 1, 2, 1], 9: [3, 1, 3, 1], 10: [4, 1, 3, 1], 11: [4, 1, 4, 1] } },
    { id: '451', name: '中盤の壁', kind: '守る', about: '中盤に5人を並べて通り道をふさぎ、前の1人へつなぐ。', n: { 4: [1, 1, 1], 6: [1, 3, 1], 7: [1, 4, 1], 8: [2, 4, 1], 9: [3, 4, 1], 10: [3, 5, 1], 11: [4, 5, 1] } },
    { id: '541', name: '鉄壁', kind: '守る', about: '5人と4人の二重の壁で守りきる。攻めは1人にたくす。', n: { 5: [3, 0, 1], 6: [3, 1, 1], 7: [4, 1, 1], 8: [5, 1, 1], 9: [5, 2, 1], 10: [5, 3, 1], 11: [5, 4, 1] } }
  ];
  const both = (x, d, line) => [[-x, d, line], [x, d, line]], ROWS = [null,
    { 1: [[0, .18, 1]], 2: D2, 3: D3, 4: [[-.55, .27, 1], [-.27, .15, 1], [.27, .15, 1], [.55, .27, 1]], 5: [[-.6, .37, 1], [-.3, .25, 1], [0, .13, 1], [.3, .25, 1], [.6, .37, 1]] },
    { 0: [], 1: [[0, .42, 2]], 2: both(.42, .42, 2), 3: M3, 4: [[-.6, .52, 2], [-.27, .4, 2], [.27, .4, 2], [.6, .52, 2]], 5: [[-.6, .54, 2], [-.3, .42, 2], [0, .3, 2], [.3, .42, 2], [.6, .54, 2]] },
    { 1: [F1], 2: F2, 3: [[-.55, .66, 3], F1, [.55, .66, 3]], 4: [[-.6, .64, 3], [-.24, .7, 3], [.24, .7, 3], [.6, .64, 3]] }], AHEAD = { 2: both(.42, .5, 2), 3: [[-.48, .5, 2], [0, .385, 2], [.48, .5, 2]], 4: [[-.42, .46, 2], [-.22, .36, 2], [.22, .36, 2], [.42, .46, 2]] };   // AHEAD: the midfield in front of five
  // a midfield in two rows: those who stay back, and those behind the attack (two of them stand close together in front of three or more)
  const LOW = [[], [[0, .33, 2]], both(.28, .35, 2), [[-.48, .38, 2], [0, .33, 2], [.48, .38, 2]], [[-.6, .42, 2], [-.22, .34, 2], [.22, .34, 2], [.6, .42, 2]]];
  const HIGH = [[], [[0, .54, 2]], both(.42, .54, 2), [[-.5, .49, 2], [0, .5, 2], [.5, .49, 2]], [[-.6, .54, 2], [-.22, .51, 2], [.22, .51, 2], [.6, .54, 2]]], CLOSE = both(.25, .55, 2);
  const cast = {}, formIn = (size, form) => { const f = form && FORMS.find(o => o.id === form); return f && f.n[size]; }, isForm = f => FORMS.some(o => o.id === f);
  function shapeOf(size, form) {   // like SHAPES, for a formation
    const n = formIn(size, form); if (!n) return SHAPES[size];
    return cast[size + form] ||= (() => {
      const spots = [GK, ...ROWS[1][n[0]], ...(n.length > 3 ? [...LOW[n[1]], ...(n[1] > 2 && n[2] === 2 ? CLOSE : HIGH[n[2]])] : n[0] === 5 && AHEAD[n[1]] || ROWS[2][n[1]]), ...ROWS[3][n[n.length - 1]]], in4 = l => spots.map((s, i) => [s, i]).filter(([s]) => s[2] === l).sort(([a], [b]) => Math.abs(a[0]) - Math.abs(b[0])).map(([, i]) => i);
      const [d, m, a] = [1, 2, 3].map(in4); return { spots, order: [a[0], ...m.slice(0, 1), ...a.slice(1), ...m.slice(1), ...d] };
    })();
  }
  const formText = (size, form) => (formIn(size, form) || [1, 2, 3].map(l => shapeOf(size, form).spots.filter(s => s[2] === l).length)).join('-');
  // what the members of a club say they play best, and whether a place is one of that kind
  const POSTS = { CF: 'センターフォワード', WG: 'ウイング', MF: 'ミッドフィルダー', SB: 'サイドバック', CB: 'センターバック' };
  function postIs(size, role, post, form) {
    const all = shapeOf(size, form).spots, s = all[role]; if (!s || !role) return false; const out = s => Math.abs(s[0]) > .45, wide = out(s);
    return post === 'CF' ? s[2] === 3 && !wide : post === 'WG' ? wide && s[2] === (all.some(o => o[2] === 3 && out(o)) ? 3 : 2) :   // without wingers those who play wide in midfield
       post === 'MF' ? s[2] === 2 : seatIs(size, role, post, form);
  }
  function seatName(size, role, form) {
    const all = shapeOf(size, form).spots, [x, , line] = all[role], text = ['GK', 'DF', 'MF', 'FW'][line], n = all.filter(s => s[2] === line).length, side = x < -.2 ? '左' : x > .2 ? '右' : '中';
    if (line === 2 && (formIn(size, form) || []).length > 3) {   // two rows: DH behind, OH in front, SH out wide
      const low = all[role][1] < .45, row = all.filter(s => s[2] === 2 && s[1] < .45 === low).length; return (row > 1 ? side : '') + (Math.abs(x) > .4 ? 'SH' : low ? 'DH' : 'OH');
    }
    if (line === 3 && n > 3) return side + (Math.abs(x) > .4 ? 'WG' : 'CF');
    if (n > 3) return side + (Math.abs(x) > .4 ? 'S' : 'C') + (line === 1 ? 'B' : 'H');
    return all.filter(s => s[2] === line).length === 1 ? text : (x < -.2 ? '左' : x > .2 ? '右' : '中') + text;
  }
  // is this place one of these: a side back, a centre back, a midfielder. With one or two defenders each of them is both
  function seatIs(size, role, kind, form) {
    const spots = SHAPES[size] && shapeOf(size, form).spots, s = spots && spots[role]; if (!s) return false;
    const line = { DF: 1, MF: 2, FW: 3 }[kind]; if (line) return s[2] === line;
    return s[2] === 1 && (spots.filter(o => o[2] === 1).length < 3 || (Math.abs(s[0]) > 0.35) === (kind === 'SB'));
  }
  let { FW, FH, GW } = PITCHES.full, one = false;   // one: a single goal
  function setPitch(k) { ({ FW, FH, GW } = PITCHES[k]); one = !!PITCHES[k].one; root.Sim.pitch = k; }
  const GD = 60, BAR = 74, PR = 13, BR = 6, POST = 2.5, G = 980, REACH = 54;
  // the rules a room can switch on, added up. Without throw-ins or corners a high fence keeps the ball in on those sides
  const RULES = [[1, 'オフサイド'], [2, 'スローイン'], [4, 'ゴールキック・コーナーキック'], [8, 'ファール']], ALLRULES = 15, FENCE = 240;
  let rules = 0;
  const sight = () => Math.max(300, FH * 0.18);   // how far the umpire sees a foul, straight ahead
  // and at an angle to where he looks: all of it up to 60 degrees, half to the side, behind him only what is next to him
  function glance(a) {
    a = Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) * 180 / Math.PI; const far = sight(), back = Math.min(1, 121 / far), side = Math.max(0.5, back);
    return far * (a < 60 ? 1 : a < 90 ? 1 + (side - 1) * (a - 60) / 30 : a < 150 ? side + (back - side) * (a - 90) / 60 : back);
  }
  function setRules(m) { rules = Number.isInteger(m) ? m & ALLRULES : 0; }
  const rulesText = m => m ? RULES.filter(r => m & r[0]).map(r => r[1]).join('・') : 'ルールなし（フェンスあり）';
  // nobody runs through a fence; without one there is room beyond the line for a run-up
  const KOFF = { near: 34, wait: 5 };   // the kick-off: how far from the ball the one who takes it stands (px, in reach), and how long the others wait for it (s)
  const THROWX = 18;   // a throw-in: so far behind the line stands who takes it, feet and all
  function hem(p) {
    const side = rules & 2 ? -50 : 8, end = rules & 4 ? -50 : Math.abs(p.x - FW / 2) < GW / 2 - 10 ? -14 : 8;
    p.x = clamp(p.x, side, FW - side); p.y = clamp(p.y, end, FH - end);
  }
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const rand = (a, b) => a + Math.random() * (b - a);
  const newBall = () => ({ x: FW / 2, y: FH / 2, z: 0, vx: 0, vy: 0, vz: 0, roll: 0, dir: 0, dx: 0, dy: 0, rev: 0, spin: 0, back: 0, knuckle: 0, sway: 0, swayT: 0, swayTo: 0 });

  // players() runs between the flight and the lines, so nobody can push the ball through the end line
  function stepBall(ball, dt, players) {
    const pz = ball.z, ballG = () => G * (1 - (ball.back < 0 ? 0.25 : 0.14) * ball.back);   // backspin holds the ball up, topspin pulls it down
    // ball flight
    if (ball.z > 0 || ball.vz > 0) {
      ball.vz -= ballG() * dt; ball.z += ball.vz * dt;
      if (ball.z <= 0) { ball.z = 0; ball.vz = ball.vz < -90 ? -ball.vz * (ball.back < 0 ? 0.35 : 0.45) : 0;
        const grip = clamp(1 - 0.35 * ball.back, 0.25, 1); ball.vx *= grip; ball.vy *= grip;   // backspin bites on landing
        // strong backspin stops it: a fast ball skids and dies, a soft one creeps back at ball.rev
        const ahead = ball.vx * ball.dx + ball.vy * ball.dy;
        const pull = Math.min(Math.max(0, ahead * (ball.back > 2.5 ? 0.4 : 1) + ball.rev), (60 + 0.2 * Math.abs(ahead) / grip) * Math.max(0, ball.back - 0.6));
        ball.vx -= ball.dx * pull; ball.vy -= ball.dy * pull;
        ball.back = ball.back > 0.6 ? ball.back * 0.75 : 0; ball.knuckle = 0; }
    }
    if (ball.knuckle) {   // without spin the air pushes it about, harder the faster it flies
      if ((ball.swayT -= dt) <= 0) { ball.swayT = rand(0.12, 0.22); ball.swayTo = (ball.swayTo > 0 ? -1 : 1) * rand(0.8, 2.1); ball.vz += rand(-35, 20); }
      ball.sway += ((ball.swayTo || 0) - ball.sway) * Math.min(1, dt * 14);
      const w = ball.knuckle * ball.sway * clamp((Math.hypot(ball.vx, ball.vy) - 250) / 350, 0, 1) * dt, c = Math.cos(w), n = Math.sin(w), vx = ball.vx;
      ball.vx = vx * c - ball.vy * n; ball.vy = vx * n + ball.vy * c;
    }
    if (ball.spin) {   // sidespin turns the direction of travel
      const c = Math.cos(ball.spin * dt), n = Math.sin(ball.spin * dt), vx = ball.vx;
      ball.vx = vx * c - ball.vy * n; ball.vy = vx * n + ball.vy * c;
      ball.spin *= Math.exp((ball.z > 0 ? -0.7 : -1.6) * dt);
      if (Math.abs(ball.spin) < 0.02) ball.spin = 0;
    }
    const px = ball.x, py = ball.y;
    ball.x += ball.vx * dt; ball.y += ball.vy * dt;
    // a fast ball skims over the grass, a slow one is held by it
    const fr = Math.exp((ball.z > 0 ? -0.15 : -1.4 + 0.8 * clamp((Math.hypot(ball.vx, ball.vy) - 260) / 300, 0, 1)) * dt);
    ball.vx *= fr; ball.vy *= fr;
    const bs = Math.hypot(ball.vx, ball.vy);
    if (bs > 2) { ball.roll += bs * dt / BR; ball.dir = Math.atan2(ball.vy, ball.vx); }

    if (players) players();

    // sidelines
    if (rules & 2) {   // open: rolls on as far as the boards
      if (ball.x < -89) { ball.x = -89; ball.vx = Math.abs(ball.vx) * 0.35; }
      if (ball.x > FW + 89) { ball.x = FW + 89; ball.vx = -Math.abs(ball.vx) * 0.35; }
    } else {
    if (ball.x < BR || ball.x > FW - BR) ball.spin = 0;
    if (ball.x < BR) { ball.x = BR; ball.vx = Math.abs(ball.vx) * 0.7; }
    if (ball.x > FW - BR) { ball.x = FW - BR; ball.vx = -Math.abs(ball.vx) * 0.7; }
    }

    // goal posts
    for (const gy of one ? [0] : [0, FH]) for (const px of [FW / 2 - GW / 2, FW / 2 + GW / 2]) {
      if (ball.z > BAR) continue;
      const dx = ball.x - px, dy = ball.y - gy, d = Math.hypot(dx, dy);
      if (d > 0 && d < BR + POST) {
        const nx = dx / d, ny = dy / d;
        ball.x = px + nx * (BR + POST); ball.y = gy + ny * (BR + POST);
        const rel = ball.vx * nx + ball.vy * ny;
        if (rel < 0) { ball.spin *= 0.2; ball.back = ball.knuckle = 0; ball.vx -= 1.6 * rel * nx; ball.vy -= 1.6 * rel * ny; }
      }
    }

    // end lines and nets
    if (rules & 4) {   // open: only what goes in between the posts is in the net; the rest passes by, or meets the net from outside
      const deep = y => y < BR ? BR - y : y > FH - BR ? y - FH + BR : 0, was = deep(py), now = deep(ball.y);
      if (now > 0) {
        const within = (x, z) => Math.abs(x - FW / 2) < GW / 2 - BR + 0.01 && z < BAR, top = ball.y < FH / 2;
        const inside = was > 0.01 ? was < GD + 0.01 && within(px, pz) : within(ball.x, ball.z);
        if (inside) {
          ball.x = clamp(ball.x, FW / 2 - GW / 2 + BR, FW / 2 + GW / 2 - BR);
          if (now > GD) { ball.y = top ? BR - GD : FH - BR + GD; ball.vy = (top ? 1 : -1) * Math.abs(ball.vy) * 0.04; ball.vx *= 0.3; }
          if (ball.z > BAR - BR) { ball.z = BAR - BR; ball.vz = -Math.abs(ball.vz); }
        } else {
          if (Math.abs(ball.x - FW / 2) < GW / 2 + BR && now > BR && now < GD + BR * 2 && ball.z < BAR) {
            if (pz >= BAR) { ball.z = BAR; ball.vz = Math.abs(ball.vz) * 0.2; ball.vx *= 0.98; ball.vy *= 0.98; }
            else { ball.x = px; ball.y = py; ball.vx *= -0.3; ball.vy *= -0.3; }
          }
          if (ball.y < -94) { ball.y = -94; ball.vy = Math.abs(ball.vy) * 0.35; }
          if (ball.y > FH + 94) { ball.y = FH + 94; ball.vy = -Math.abs(ball.vy) * 0.35; }
        }
      }
      return;
    }
    const inMouthX = Math.abs(ball.x - FW / 2) < GW / 2 - BR;
    const gL = FW / 2 - GW / 2 + BR, gR = FW / 2 + GW / 2 - BR;
    // top goal (you attack this one)
    if (ball.y < BR && py >= BR - 0.01) {
      if (!(inMouthX && ball.z < BAR)) { ball.y = BR; ball.vy = Math.abs(ball.vy) * 0.7; }
    }
    if (ball.y < BR && py < BR) {           // inside the top net
      ball.x = clamp(ball.x, gL, gR);
      if (ball.y < -GD + BR) { ball.y = -GD + BR; ball.vy = Math.abs(ball.vy) * 0.04; ball.vx *= 0.3; }
      if (ball.z > BAR - BR) { ball.z = BAR - BR; ball.vz = -Math.abs(ball.vz); }
    }
    if (one) { if (ball.y > FH - BR) { ball.y = FH - BR; ball.vy = -Math.abs(ball.vy) * 0.7; } return; }
    // bottom goal (CPU attacks this one)
    if (ball.y > FH - BR && py <= FH - BR + 0.01) {
      if (!(inMouthX && ball.z < BAR)) { ball.y = FH - BR; ball.vy = -Math.abs(ball.vy) * 0.7; }
    }
    if (ball.y > FH - BR && py > FH - BR) {
      ball.x = clamp(ball.x, gL, gR);
      if (ball.y > FH + GD - BR) { ball.y = FH + GD - BR; ball.vy = -Math.abs(ball.vy) * 0.04; ball.vx *= 0.3; }
      if (ball.z > BAR - BR) { ball.z = BAR - BR; ball.vz = -Math.abs(ball.vz); }
    }
  }
  // the ball bounces off a body; true when it did
  function bodyHit(ball, e) {
    if (e.noTouch > 0 || e.down > 0 || ball.z > e.z + 30 || ball.z + BR * 2 < e.z) return;
    const dx = ball.x - e.x, dy = ball.y - e.y, d = Math.hypot(dx, dy);
    if (!(d > 0 && d < PR + BR)) return;
    const nx = dx / d, ny = dy / d;
    ball.x = e.x + nx * (PR + BR); ball.y = e.y + ny * (PR + BR);
    const rel = (ball.vx - e.vx) * nx + (ball.vy - e.vy) * ny;
    if (rel < 0) { ball.spin *= 0.2; ball.back = ball.knuckle = 0; ball.vx -= 1.45 * rel * nx; ball.vy -= 1.45 * rel * ny; }
    return true;
  }
  // a ball that is a friend: while it rolls slowly near the feet of a runner it comes along when the runner turns. close = 0 to 2; a ball that was kicked is too fast for it
  function tend(ball, e, dt) {
    const sp = Math.hypot(e.vx, e.vy), dx = ball.x - e.x, dy = ball.y - e.y; if (!(e.close > 0) || e.noTouch > 0 || e.down > 0 || e.slideT > 0 || e.z > 0 || ball.z > 8 || sp < 60 || Math.hypot(dx, dy) > 48 || Math.hypot(ball.vx - e.vx, ball.vy - e.vy) > sp * 1.5) return;
    const k = Math.min(1, dt * 1.2 * (e.close > 1 ? 1 + 0.3 * (Math.min(2, e.close) - 1) : e.close)), far = PR + BR + 10; ball.vx += (e.vx + (e.vx / sp * far - dx) * 5 - ball.vx) * k; ball.vy += (e.vy + (e.vy / sp * far - dy) * 5 - ball.vy) * k;
  }
  // The build of a body, -4..4 each way from 175 cm and medium. It sits in two digits on top of the look, 0 = medium.
  // Nothing is best at everything: a tall one heads better and has the longer stride, but gets going slowly and tires; a broad one stands firm and kicks harder, but is slower
  const LOOKTOP = 9e15, signed = d => d > 8 ? 0 : d > 4 ? 4 - d : d, unsigned = k => k < 0 ? 4 - k : k;
  const bodyOf = look => ({ tall: signed(Math.floor((look || 0) / 1e14) % 10), wide: signed(Math.floor((look || 0) / 1e15) % 10) });
  const bodyCode = b => unsigned(b.tall) * 1e14 + unsigned(b.wide) * 1e15;
  const traits = ({ tall, wide }) => ({ run: (1 + 0.006 * tall) * (1 - 0.011 * wide), quick: Math.exp(-0.09 * tall - 0.045 * wide), use: 1 + 0.045 * tall, firm: wide + 0.25 * tall, reach: 2 * tall, head: 1 + 0.02 * tall, kick: 1 + 0.012 * wide + 0.003 * tall });
  const giveWay = (mine, theirs) => clamp(0.5 + 0.06 * (theirs - mine), 0.15, 0.85);   // who bumps into whom: my share of the way back
  // which of two versions is newer: 1, 0 or -1
  const verCmp = (a, b) => { const p = v => String(v || '0').split('.').map(Number), x = p(a), y = p(b); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); } return 0; };
  const isVer = v => typeof v === 'string' && /^\d{1,3}(\.\d{1,4}){2}$/.test(v);
  // What can be won, and at what odds. The page shows it and the lobby draws from it (bank.js); skills, kinds and names count on the order: add at the end only
  // what is counted of every match, over a lifetime and for the missions of the day. 'most' = the most that one match can bring, by its seconds
  const DEEDS = {
    play: { name: '試合', unit: '試合', most: () => 1 }, win: { name: '勝利', unit: '勝', most: () => 1 }, g: { name: '得点', unit: '点', most: s => Math.min(99, 2 + s / 10) }, a: { name: 'アシスト', unit: '回', most: s => Math.min(40, 2 + s / 15) },
    p: { name: 'パス成功', unit: '本', most: s => s / 2 }, t: { name: 'ボール奪取', unit: '回', most: s => s / 4 }, m: { name: '走った距離', unit: 'm', most: s => s * 9 } };
  // the missions: three a day, the same for everybody, one of each list: [what, how many, coins, text]
  const TASKS = [
    [['play', 1, 50, '試合を1回、最後までやる'], ['p', 5, 50, 'パスを5本通す'], ['t', 3, 50, 'ボールを3回奪う'], ['m', 800, 50, '合計800m走る']],
    [['g', 1, 80, '1点決める'], ['p', 12, 80, 'パスを12本通す'], ['t', 8, 80, 'ボールを8回奪う'], ['m', 2500, 80, '合計2500m走る'], ['play', 3, 80, '試合を3回、最後までやる']],
    [['win', 1, 120, '1試合勝つ'], ['g', 3, 120, '合計3点決める'], ['a', 1, 120, 'アシストを1回決める'], ['p', 25, 120, 'パスを25本通す']]];
  function tasksOf(day) {   // day: KIT.day
    let h = 2166136261; for (const c of String(day)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; const out = [];
    for (const l of TASKS) { h = Math.imul(h ^ h >>> 15, 2246822507) >>> 0; const free = l.filter(t => !out.some(o => o[0] === t[0])); out.push(free[((h ^ h >>> 13) >>> 0) % free.length]); }
    return out;
  }
  // titles: [id, what, how many, name]. The best one is not chosen by itself: the player puts one on
  const TITLES = [['p1', 'play', 1, 'デビュー'], ['p10', 'play', 10, 'レギュラー'], ['p50', 'play', 50, 'ベテラン'], ['p200', 'play', 200, '鉄人'], ['w5', 'win', 5, '5勝'], ['w25', 'win', 25, '勝負師'], ['w100', 'win', 100, '百戦錬磨'],
    ['g1', 'g', 1, '初ゴール'], ['g10', 'g', 10, '10得点'], ['g50', 'g', 50, '点取り屋'], ['g200', 'g', 200, '得点王'], ['a5', 'a', 5, 'お膳立て'], ['a30', 'a', 30, '名アシスト'], ['a100', 'a', 100, '司令塔'],
    ['t30', 't', 30, 'ボールハンター'], ['t150', 't', 150, '守備の要'], ['t600', 't', 600, '鉄壁'], ['s50', 'p', 50, 'パサー'], ['s300', 'p', 300, 'パスの名手'], ['s1500', 'p', 1500, 'パスの達人'], ['m10', 'm', 10000, '10km走破'], ['m42', 'm', 42195, 'フルマラソン'], ['m200', 'm', 200000, '走りの鬼']];
  // practice has titles too: what was done in it, over a lifetime. add: counted up. best: the longest row without a miss, or the shortest time (in tenths of a second).
  // Only the page knows of it, so it stays out of the figures of a lifetime, and brings nothing but a title
  const PRAC = { fk: { name: 'FK練習', unit: '本', add: 200 }, fkr: { name: 'FK練習', row: true, unit: '本' }, dt: { name: 'ドリブル', time: true, least: 40 }, dm: { name: '3人抜き', unit: '回', add: 200 },
    pa: { name: 'パス練習', unit: '本', add: 200 }, par: { name: 'パス練習', row: true, unit: '本' }, lo: { name: 'ロング練習', unit: '本', add: 200 }, lor: { name: 'ロング練習', row: true, unit: '本' }, gu: { name: '守備練習', unit: '回', add: 200 }, gur: { name: '守備練習', row: true, unit: '回' } };
  function addPrac(old, more) {   // both may be anything: one comes from a browser
    const out = {}; for (const k in PRAC) {
      const p = PRAC[k], [a, b] = [old, more].map(o => o && Number.isInteger(o[k]) && o[k] > 0 ? o[k] : 0);
      const v = p.add ? Math.min(1e6, a + Math.min(b, p.add)) : p.time ? (b >= p.least && b < 9999 && (!a || b < a) ? b : a) : Math.max(a, Math.min(b, 999)); if (v) out[k] = v;
    }
    return out;
  }
  TITLES.push(['fk20', 'fk', 20, 'FKの名手'], ['fkr10', 'fkr', 10, 'FK百発百中'], ['dt1', 'dt', 200, '快足ドリブラー'], ['dt2', 'dt', 150, '韋駄天'], ['dm20', 'dm', 20, '3人抜きの名手'],
    ['pa50', 'pa', 50, '足元の職人'], ['par15', 'par', 15, '精密パサー'], ['lo30', 'lo', 30, 'ロングの名手'], ['lor8', 'lor', 8, 'ピンポイント砲'], ['gu30', 'gu', 30, '守備職人'], ['gur10', 'gur', 10, '一対一の鬼']);
  const hasTitle = (id, sum, prac) => TITLES.some(([t, k, n]) => { if (t !== id) return false; const p = PRAC[k], v = ((p ? prac : sum) || {})[k] || 0; return p && p.time ? v > 0 && v <= n : v >= n; });
  const titleName = id => (TITLES.find(t => t[0] === id) || [])[3] || '';
  const KIT = {
    DEEDS, TITLES, PRAC, addPrac, hasTitle, tasksOf, titleName,
    SKILLS: 'roulette quick dive curve knuckle middle first lob air trap speed dash spirit iron slide elastico vturn drive oni slip grip arms hunter cut mark read sly goal post wing maker dynamo over last line giant spurt act thru free toss wall counter press zone mood coach awake brink fanta poach left hound kaiser water sub pal ego never bike meg heel fake glass horse duo grudge hat lungs outside shield'.split(' '),
    RANKS: [   // odds in %, skills from..to, floor: 0 = figures from the very worst, 1 = always the best
      { id: 'N', name: 'ノーマル', odds: 50, skills: [0, 1], floor: 0 }, { id: 'R', name: 'レア', odds: 30, skills: [1, 2], floor: 0.15 },
      { id: 'SR', name: 'スーパーレア', odds: 15, skills: [2, 3], floor: 0.3 }, { id: 'UR', name: 'ウルトラレア', odds: 5, skills: [3, 4], floor: 0.45 }],
    // skills by the moment they work in, and how rare each is: 1..3 stars. ODDS: how often a star comes compared with the others
    GROUPS: {
      kick: { name: 'キック', skills: 'curve knuckle drive middle first goal lob thru free toss air dive poach left ego heel bike glass hat outside'.split(' ') },
      drib: { name: 'ドリブル', skills: 'roulette elastico vturn quick trap post wing fanta pal meg fake shield'.split(' ') },
      guard: { name: '守備', skills: 'slide hunter cut mark read last press grip arms hound kaiser grudge'.split(' ') },
      body: { name: 'フィジカル', skills: 'speed dash spirit iron dynamo over spurt wall counter zone oni slip brink never horse lungs'.split(' ') },
      team: { name: '特殊', skills: 'maker coach line mood giant sly act awake water sub duo'.split(' ') }
    },
    MID: 'roulette elastico knuckle drive free speed dynamo spurt counter hunter last grip maker line coach left hound kaiser water pal ego never meg fake horse duo grudge hat lungs outside shield'.split(' '),   // two stars
    RARE: ['awake', 'goal', 'oni', 'zone', 'giant', 'brink', 'fanta', 'bike', 'glass'],   // three stars: only with SR and UR, and never for other crystals
    STARODDS: [0, 3, 2, 1],
    FOND: { boots: 'kick', head: 'team', arm: 'guard', face: 'drib', heart: 'body' }, FONDODDS: 50,   // the group each gadget likes; in so many % of the skills it is that group
    HAND: ['roulette', 'elastico', 'vturn', 'quick', 'dive', 'mood', 'bike', 'meg', 'fake'],   // the player has to do something for them
    SAME: ['first', 'dive', 'heel', 'glass', 'roulette', 'elastico', 'vturn', 'quick', 'trap', 'meg', 'fake', 'spurt'],   // there or not: no stronger from several things (the page asks skilled(), never might())
    GSKILLS: [[0, 1], [1, 1], [1, 2], [2, 2]],   // the same for gear and balls
    SPAN: { run: [0.94, 1.1], shot: [0.92, 1.14], curve: [0.75, 1.7], wild: [1.4, 0.4], use: [1.25, 0.65] },   // worst .. best
    PAINTS: 12, TINTS: 10, FRONT: ['疾風', '稲妻', '豪砲', '烈火', '三日月', '虹色', '精密', '明鏡', '不滅', '大地'], BACK: ['の牙', 'の翼', 'の冠', 'の剣', 'の星', 'の嵐'],
    GEAR: { head: 10, arm: 7, face: 9 }, PLAIN: { head: 8, arm: 5, face: 7 },   // kinds, 0 = nothing; from PLAIN on only with SR and UR
    OWN: { head: { 8: 'middle', 9: 'roulette' }, arm: { 5: 'curve', 6: 'slide' }, face: { 7: 'knuckle', 8: 'elastico' } },
    HEARTS: [null, null, null, null, null, null, null, null, null, null, 'roulette', 'drive', 'speed', 'spirit', 'curve', 'trap'],   // the skill of its own; those only with SR and UR
    PARTY: [0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 3, 3, 3], SETMAX: 6,   // the ranks of the celebrations
    BASE: { quick: ['quick'], roul: ['roulette'], feint: ['elastico', 'vturn'] },   // skills of the boots everybody has
    PRICE: 100, BACKPAY: [10, 20, 40, 100], START: 300, LEARN: 700 /* with START ten draws, so one SR for sure */, COINMAX: 999999, MOST: 40, SURE: 10, DRILLPAY: 2, DRILLMAX: 40, PLAYMAX: 900, SOLOMAX: 300,   // coins in one day: PLAYMAX from matches in rooms anybody may open, SOLOMAX from those only the page tells of (against the CPU); no end in the official rooms
    GEMS: 3, GEMMAX: 99, SWAP: 5,   // crystals for one skill; most of one kind; any so many buy one of choice
    day: now => new Date(now + 9 * 36e5).toISOString().slice(0, 10),   // in Japan
    pay: (secs, goals, won) => ({ time: Math.min(90, Math.round(secs / 3.6)), win: won && secs >= 60 ? Math.min(50, Math.round(secs / 2.4)) : 0, goals: 5 * Math.min(5, goals) })
  };
  // where things are worn: five places. An item keeps the list it comes from ('slot') and its number there; the place follows from both
  KIT.PLACES = ['head', 'eye', 'mouth', 'arm', 'hand'];
  KIT.placeOf = (slot, kind) => slot === 'face' ? [1, 2, 7].includes(kind) ? 'eye' : 'mouth' : slot === 'arm' ? [1, 3, 5].includes(kind) ? 'hand' : 'arm' : 'head';
  KIT.SETS = 3;   // outfits one can keep: what is worn and hidden, and the build
  const wornId = v => typeof v === 'string' && /^[a-z0-9]{1,24}$/.test(v) ? v : null, inch = v => Number.isInteger(v) && Math.abs(v) <= 4 ? v : 0;
  KIT.tidySets = a => Array.from({ length: KIT.SETS }, (_, i) => { const o = Array.isArray(a) ? a[i] : null; if (!o || typeof o !== 'object' || !o.on || typeof o.on !== 'object') return null;
    return { on: Object.fromEntries(['boots', ...KIT.PLACES, 'heart'].map(k => [k, wornId(o.on[k])])), hide: Object.fromEntries(KIT.PLACES.map(k => [k, !!o.hide && o.hide[k] === true])), tall: inch(o.tall), wide: inch(o.wide) }; });
  KIT.groupOf = k => Object.keys(KIT.GROUPS).find(g => KIT.GROUPS[g].skills.includes(k)); KIT.starsOf = k => KIT.RARE.includes(k) ? 3 : KIT.MID.includes(k) ? 2 : 1;
  // ---- Uniforms: each has a home and an away version. The page paints them, the lobby draws them, the room decides who wears which. Add at the end only ----
  // PAT: how much of the shirt the second colour takes, by pattern (the patterns themselves are painted in index.html)
  const PAT = { plain: 0.1, stripe: 0.4, hoop: 0.4, half: 0.4, sash: 0.2, check: 0.4, band: 0.25, pin: 0.15, fade: 0.4, chevron: 0.25, argyle: 0.35, bolt: 0.3, dot: 0.2, wave: 0.35, flame: 0.4, star: 0.15, rainbow: 0, scale: 0.25 }, PATS = Object.keys(PAT);
  const kit = (name, rank, pat, home, away) => ({ name, rank, pat, dye: [home, away].map(s => { const [shirt, second, shorts, sock] = s.split(' ').map(c => '#' + c); return { shirt, second, shorts, sock, pat }; }) });   // shirt, second colour, shorts, socks
  KIT.KITS = [null,   // 0 = no uniform: one's own team is yellow, the other red
    kit('青空', 0, 'plain', '5fb4e8 ffffff ffffff 5fb4e8', 'f7f8fa 5fb4e8 2a5f9e f7f8fa'),
    kit('深緑', 0, 'plain', '14694a e8d9a0 f1ead2 14694a', 'f1ead2 14694a 14694a f1ead2'),
    kit('紺のストライプ', 0, 'stripe', '1f3b78 e9edf4 1f3b78 1f3b78', 'f4f6fa b4c4e2 1f3b78 f4f6fa'),
    kit('紅白ボーダー', 0, 'hoop', 'c8242b f4f1ea f4f1ea c8242b', '2b3040 c8242b 2b3040 2b3040'),
    kit('みかん', 0, 'half', 'ee7a1c 1d2433 1d2433 ee7a1c', 'f2efe8 ee7a1c ee7a1c f2efe8'),
    kit('紫のたすき', 0, 'sash', '5a2d91 f0c43a 5a2d91 5a2d91', 'efeaf6 5a2d91 efeaf6 5a2d91'),
    kit('ピンクの帯', 0, 'band', 'ee7fae 2a2340 2a2340 ee7fae', '2a2340 a8376f ee7fae 2a2340'),
    kit('市松', 1, 'check', '2e9e5b e9f4ea e9f4ea 2e9e5b', 'f6f7f2 bfe0c6 2e9e5b f6f7f2'),
    kit('ピンストライプ', 1, 'pin', 'f3f1ea 22304f 22304f f3f1ea', '22304f f3f1ea f3f1ea 22304f'),
    kit('海峡', 1, 'chevron', '0f7f93 bff0ee 0a4a58 0f7f93', 'f7f7f2 63b6c4 0f7f93 f7f7f2'),
    kit('葡萄酒', 1, 'sash', '6b1233 e3c58c 3d0a1d 6b1233', 'efe0c4 6b1233 6b1233 efe0c4'),
    kit('夕焼け', 1, 'fade', 'f07a3a 6a2a7a 3c1a52 6a2a7a', '2c2560 a13f7c 2c2560 f07a3a'),
    kit('ひし形', 1, 'argyle', '3566c9 9fd0ff ffffff 3566c9', 'f2f5fa 3566c9 3566c9 f2f5fa'),
    kit('稲妻', 2, 'bolt', '20232e ffd21f 20232e ffd21f', 'f5f3ea e0a800 f5f3ea 20232e'),
    kit('桜', 2, 'dot', 'f7c6d6 d94f86 ffffff f7c6d6', '8c2f5f f7c6d6 8c2f5f f7c6d6'),
    kit('大波', 2, 'wave', '0e3f8c ffffff 0e3f8c ffffff', 'ffffff 9cc3ee 0e3f8c ffffff'),
    kit('竹林', 2, 'stripe', '2f6b2a 9ccc4a 1d3f1a 9ccc4a', 'f1f7e0 bfdc92 2f6b2a f1f7e0'),
    kit('溶岩', 2, 'flame', '1d1a1c ff5a1a 1d1a1c ff5a1a', 'f3eee8 ff5a1a f3eee8 1d1a1c'),
    kit('銀河', 3, 'star', '1a1446 d9b8ff 1a1446 7a4be0', 'e7e2fb 7a4be0 e7e2fb 7a4be0'),
    kit('黄金', 3, 'fade', 'e0ac1a fff0a8 8a6208 e0ac1a', '17181c e8b923 17181c e8b923'),
    kit('虹', 3, 'rainbow', 'ffffff ff6fae ffffff ffffff', '1c1f2b ff6fae 1c1f2b 1c1f2b'),
    kit('龍のうろこ', 3, 'scale', '0b5d4e e6c34a 083f36 e6c34a', 'f4efe0 cdb26a 0b5d4e f4efe0'),
    kit('紅蓮', 3, 'flame', 'd4141e ffc23a 8a0d14 d4141e', '17151a d4141e 17151a d4141e')];
  // ---- Club skills: a uniform may bring one, seldom, for the whole team that wears it. Named after what real clubs were known for ----
  // on: named after a colour or a pattern, so drawn only with these uniforms (numbers in KITS), and there it is every second one. What was drawn before stays
  KIT.STYLES = {
    tiki: { name: 'ティキタカ', from: '短いパスをつなぎ続けるサッカー', text: '転がすパスがずれにくく、少し速く通る。' },
    galaxy: { name: '銀河系軍団', on: [19], from: 'スター選手を集めたチームの呼び名', text: 'ゴールへのシュートがずれにくく、少し速い。' },
    gegen: { name: 'ゲーゲンプレス', from: '失ったボールをすぐ奪い返す守備', text: 'ボールを失ってから5秒間、速く追いかけられる。' },
    cate: { name: 'カテナチオ', from: '「かんぬき」という意味の、堅い守り', text: '自陣の深い所で、ボールを奪う足とパスを止める足が遠くまで届く。' },
    total: { name: 'トータルフットボール', from: '全員で攻めて、全員で守るサッカー', text: '「MFで全開」などの条件つきスキルが、ポジションや場所が合わなくても強く効く。' },
    devil: { name: '赤い悪魔', on: [23], from: '終了間際の逆転で恐れられたチームの愛称', text: '残り1分で同点か負けていると、足が速くなり、バテても足が落ちにくい。' },
    invin: { name: 'インビンシブルズ', from: 'リーグ戦を無敗で優勝したチームの呼び名', text: '同点か勝っている間、スタミナが減りにくい。' },
    cholo: { name: 'チョリスモ', from: '全員で走り抜く、粘り強い守備', text: '相手がボールを持っている間、スタミナが減りにくい。' },
    gang: { name: 'クレイジー・ギャング', from: '長いボールと体の強さで戦ったチームの呼び名', text: '浮き球のパスがずれにくく、ヘディングが強い。' },
    masia: { name: '名門アカデミー', from: '技術の高い選手を育てる育成組織', text: '速い球もトラップが乱れにくく、浮き球のトラップも失敗しにくい。' },
    yellow: { name: 'イエローサブマリン', on: [14, 20], from: '黄色いユニフォームのチームの愛称', text: '負けている間、スタミナの回復が早い。' }
  };
  KIT.stylesOn = v => { const all = Object.keys(KIT.STYLES); return { own: all.filter(k => KIT.STYLES[k].on && KIT.STYLES[k].on.includes(v)), free: all.filter(k => !KIT.STYLES[k].on) }; };
  KIT.STYLEODDS = [3, 5, 10, 20];   // in so many % of the draws the uniform brings a club skill, by rank
  // ---- Emblems: only for the looks. The page paints them, the lobby draws them, everybody of the club wears them on the chest. Add at the end only ----
  KIT.CRESTS = [null,   // 0 = the usual one, in the colours of the uniform; not on the shirts
    ...[['サッカーボール', 0], ['一番星', 0], ['稲光', 0], ['山', 0], ['大波', 0], ['もみの木', 0], ['鍵', 0], ['城', 0], ['黒ネコ', 1], ['クジラ', 1], ['ミツバチ', 1], ['いかり', 1], ['おにぎり', 1], ['サボテン', 1], ['ワシ', 1],
      ['オオカミ', 2], ['闘牛', 2], ['サメ', 2], ['二本の剣', 2], ['夜の星', 2], ['竜', 3], ['不死鳥', 3], ['王者の親指', 3], ['惑星', 3]].map(([name, rank]) => ({ name, rank }))];
  const isCrest = k => Number.isInteger(k) && k > 0 && k < KIT.CRESTS.length;
  // ---- Play styles: how a CPU moves. For CPUs only: no draw, no crystal and no code knows of them. at: which places (postIs; WF: a forward out wide; F9: a central one who is not alone in front, or nobody would run where he makes room), from: the smallest teams. DUEL: for one against the CPU ----
  const CPUSTYLES = {
    brk: { name: 'ラインブレイカー', at: 'FW', from: 3, text: '最終ラインぎりぎりから、何度も裏へ走る。守りに戻るのは遅い。' },
    diag: { name: 'ダイアゴナルラン', at: 'WF', from: 10, text: '外から中へ斜めに走りこむ。走ったあとは外が空く。' },
    target: { name: 'ターゲットマン', at: 'CF', from: 3, text: '相手を背負って球を収め、味方に落とす。裏へは走らない。' },
    ace: { name: 'エースキラー', at: 'DM', from: 5, text: 'いちばん点に絡んでいる相手につく。持ち場が空きやすい。' },
    inv: { name: '偽サイドバック', at: 'SB', from: 8, text: '攻めのとき、中盤の真ん中へ入る。奪われると外が空く。' },
    shadow: { name: 'シャドーストライカー', at: 'MF', from: 7, text: '攻めの終わりに、2列目からゴール前へ飛び出す。' },
    regi: { name: 'レジスタ', at: 'MF', from: 7, text: '低い位置で受け、長いパスを散らす。寄せられると弱い。' },
    sweep: { name: 'スイーパーキーパー', at: 'GK', from: 3, text: '高い位置から、裏の球を先に取りに出る。頭を越すシュートに弱い。' },
    false9: { name: '偽9番', at: 'F9', from: 7, text: '中盤まで下がって受け、空いた前へ味方を走らせる。' },
    winger: { name: 'ワイドウインガー', at: 'WF', from: 10, text: 'ライン際に張りつき、クロスを上げる。' },
    wingback: { name: '攻撃的サイドバック', at: 'SB', from: 8, text: '攻めのとき、外を前へ出ていく。裏が空く。' },
    libero: { name: 'リベロ', at: 'CB', from: 8, text: '前が空くと、自分で中盤まで運ぶ。奪われると守りが薄い。' },
    sweeper: { name: 'スイーパー', at: 'CB', from: 8, text: '1人だけ後ろに残り、抜けた球を拾う。' },
    box: { name: 'ボックス・トゥ・ボックス', at: 'MF', from: 7, text: '守りでも攻めでも、ゴール前まで走る。真ん中が空くときがある。' },
    snipe: { name: '一発狙い', at: 'DUEL', text: '引いて待ち、奪ったら遠くから打つ。' },
    burst: { name: 'スタートダッシュ', at: 'DUEL', text: '初めに激しく追い、あとで足が落ちる。' },
    trick: { name: '仕掛け屋', at: 'DUEL', text: '左右に切り返して抜きにくる。' }
  };
  function styleFits(k, size, role, form) {   // may a CPU in this place have it
    const o = CPUSTYLES[k]; if (!o || o.at === 'DUEL' || size < o.from || !SHAPES[size]) return false; if (!role) return o.at === 'GK';
    const all = shapeOf(size, form).spots, s = all[role]; if (!s) return false; const line = s[2], wide = Math.abs(s[0]) > .45;
    switch (o.at) { case 'FW': return line === 3; case 'WF': return line === 3 && wide; case 'CF': return line === 3 && !wide; case 'F9': return line === 3 && !wide && all.filter(o => o[2] === 3).length > 1; case 'MF': return line === 2; case 'DM': return line < 3;
      case 'SB': case 'CB': return all.filter(o => o[2] === 1).length > 2 && seatIs(size, role, o.at, form); } return false;
  }
  // which club skills somebody has for which uniform: { kit: [skills] }
  const tidyStyles = o => { const v = {}; if (o && typeof o === 'object') for (const k in o) if (isKit(+k) && Array.isArray(o[k])) { const a = [...new Set(o[k].filter(s => typeof s === 'string' && Object.hasOwn(KIT.STYLES, s)))]; if (a.length) v[+k] = a; } return v; };
  KIT.stylePow = mates => mates > 0 ? Math.min(1, 0.25 + 0.25 * mates) : 0;   // clubmates in the team: one half, two three quarters, three all of it
  // friends: how many; requests waiting for an answer, and sent in one day; days a request lasts; coins for every new player one brought along; days one counts as new
  KIT.PAL = { MOST: 30, WAIT: 20, DAY: 20, KEEP: 30, PAY: 300, NEW: 7 };
  KIT.CLUB = { COST: 1000, MOST: 30, NAME: 12, BONUS: 20, MORE: 10, TOP: 50, DAY: 300, SECS: 45, ABOUT: 100, POSTS: 2,
    CSTART: 500, CMAX: 999999, CDAY: 3000, PRICE: { kits: 300, gk: 500, crest: 10 }, BACK: [30, 60, 120, 300], RESULT: [100, 50, 30], MEN: 100 };   // the club's own coins: as many as its members earn in rooms, at most so many a day, and more for a match between clubs (won, drawn, lost). What its draws cost, and what is given back
  // ---- The club's own keepers. Each figure runs from 0 (the keeper every team has) to 1 (the best there is) ----
  KIT.KEEPER = {
    FIG: { react: '反応', jump: 'とびつき', hands: 'キャッチ', rush: '飛び出し' }, FRONT: { react: '電光の', jump: '天空の', hands: '鉄腕の', rush: '疾風の' },
    NAMES: ['ゴンゾウ', 'テツ', 'ジロウ', 'マモル', 'カベオ', 'ダイゴ', 'ガンジ', 'クマ', 'リキ', 'ハヤテ', 'トラ', 'イワオ', 'シズカ', 'ナギサ', 'アカネ', 'ツバメ'],
    TRAITS: { pk: ['PKストッパー', 'PKで、けった瞬間に反応する。'], wall: ['一対一の壁', '相手がドリブルで来ると、前に出てコースをせまくする。'], long: ['長い腕', '遠いボールにも手がとどく。'], grab: ['がっちりキャッチ', '強いシュートも、はじかずにつかむ。'], quick: ['すばやい球出し', 'つかんだあと、すぐ味方へわたす。'] },
    ODDS: [[1, 0], [0.5, 0.5], [0, 1], [0, 0, 1]]   // by rank: how likely it is to have none, one, two of these
  };
  // ---- CPUs of the club's own for every other place. They come out of the same draw as the keepers and are kept in the same list (gks); 'post' tells them apart. Figures: 0 = what every CPU can do, 1 = the best there is ----
  KIT.HELPER = {
    POSTS: { GK: 'GK', DF: 'DF', MF: 'MF', FW: 'FW' }, SHARE: { GK: 15, DF: 30, MF: 30, FW: 25 },   // how often each comes, in %
    FIG: { run: '足の速さ', shot: 'シュート', pass: 'パス', guard: '守備' }, FRONT: { run: '韋駄天', shot: '豪砲', pass: '魔術師', guard: '鉄壁' },
    NAMES: ['ケン', 'リク', 'ソラ', 'タイガ', 'ユウ', 'レン', 'ジン', 'カイ', 'ゲン', 'シュン', 'ヒビキ', 'アラシ', 'ツバサ', 'ミナト', 'ハルカ', 'カエデ', 'ヒカル', 'マコト', 'アオイ', 'チヒロ', 'ツムギ', 'コトネ', 'サクラ', 'ミライ', 'ホクト', 'スバル', 'ナオ', 'イブキ', 'トモエ', 'キリコ', 'ムサシ', 'コジロウ', 'サスケ', 'ハンゾウ', 'ゴエモン', 'ベンケイ', 'オトワ', 'シグレ', 'フブキ', 'イナズマ'],
    // skills that do something in the hands of a CPU, and in the right place; PLACE: only for these defenders
    GIFTS: { '': 'speed horse oni slip glass cut hunter slide read air giant act sly counter wall duo', FW: 'goal middle knuckle press brink', MF: 'maker water thru middle lob', DF: 'line coach last kaiser toss lob' }, PLACE: { line: 'CB', kaiser: 'CB', toss: 'SB', lob: 'SB' },
    ACTS: { DF: ['inv', 'wingback', 'libero', 'sweeper', 'ace'], MF: ['shadow', 'regi', 'box', 'ace'], FW: ['brk', 'diag', 'target', 'false9', 'winger'] },
    SPAN: [[0, 0.4], [0.2, 0.6], [0.4, 0.8], [0.6, 1]],   // by rank: the figures run from … to …
    ODDS: { gift: [0.25, 0.6, 1, 1], act: [0.15, 0.35, 0.6, 1] },   // by rank: how likely a skill and a play style are
    LINE: { CB: ['DF', 6], SB: ['DF', 4], MF: ['MF', 8], WG: ['FW', 4], CF: ['FW', 6] }   // the places the captain puts them in: who may stand there, and how many can wait in turn
  };
  KIT.giftsOf = post => [...new Set((KIT.HELPER.GIFTS[''] + ' ' + KIT.HELPER.GIFTS[post]).split(' '))];
  const isKeeper = o => !!o && typeof o === 'object' && typeof o.id === 'string' && /^k[a-z0-9]{4,20}$/.test(o.id) && !!KIT.RANKS[o.rank];
  // a keeper as somebody else told of it: only what is known, within its limits; null when it is none
  const tidyKeeper = o => !isKeeper(o) ? null : { id: o.id, name: cleanText(o.name, 10), rank: o.rank, look: Number.isInteger(o.look) && o.look > 0 && o.look < LOOKTOP ? o.look : 1, fig: Object.keys(KIT.KEEPER.FIG).map((_, i) => clamp(+(o.fig || [])[i] || 0, 0, 1)), traits: [...new Set(Array.isArray(o.traits) ? o.traits : [])].filter(k => typeof k === 'string' && Object.hasOwn(KIT.KEEPER.TRAITS, k)).slice(0, 2) };   // coins to found one; members; letters; coins for a match with one clubmate, for each further one, at most, in one day; seconds both must have played
  const isMan = o => isKeeper(o) && typeof o.post === 'string' && Object.hasOwn(KIT.HELPER.ACTS, o.post);
  const tidyMan = o => !isMan(o) ? o && o.post ? null : tidyKeeper(o) : { id: o.id, post: o.post, name: cleanText(o.name, 10), rank: o.rank, look: Number.isInteger(o.look) && o.look > 0 && o.look < LOOKTOP ? o.look : 1, fig: Object.keys(KIT.HELPER.FIG).map((_, i) => clamp(+(o.fig || [])[i] || 0, 0, 1)),
    gift: typeof o.gift === 'string' && KIT.giftsOf(o.post).includes(o.gift) ? o.gift : '', act: typeof o.act === 'string' && KIT.HELPER.ACTS[o.post].includes(o.act) ? o.act : '', traits: [] };
  // who waits for which place, in turn: { CB: [ids], … }. Only those the club has, where they may stand
  function tidyLine(o, men) {
    const by = new Map(men.filter(isMan).map(m => [m.id, m])), v = {};
    for (const k in KIT.HELPER.LINE) { const [post, most] = KIT.HELPER.LINE[k], a = o && typeof o === 'object' && Object.hasOwn(o, k) && Array.isArray(o[k]) ? o[k] : []; v[k] = [...new Set(a)].filter(id => typeof id === 'string' && by.has(id) && by.get(id).post === post).slice(0, most); }
    return v;
  }
  const placesOf = (size, role, form) => Object.keys(KIT.HELPER.LINE).filter(k => postIs(size, role, k, form));
  // who stands where: { role: man }. The places get their men in the usual order, those of people (taken) last. Nobody stands in two places
  function castMen(size, form, line, men, taken = () => false) {
    const by = new Map(men.map(m => [m.id, m])), used = new Set(), at = {}, { order } = shapeOf(size, form);
    for (const late of [false, true]) for (const r of order) if (!!taken(r) === late) { const id = placesOf(size, r, form).flatMap(k => line[k] || []).find(id => by.has(id) && !used.has(id)); if (id) { used.add(id); at[r] = by.get(id); } }
    return at;
  }
  const rgbOf = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255), labs = {};
  function lab([r, g, b]) {   // colours as the eye tells them apart
    const l = v => v > 0.04045 ? ((v + 0.055) / 1.055) ** 2.4 : v / 12.92, f = v => v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116; [r, g, b] = [l(r), l(g), l(b)];
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.9505), y = f(0.2126 * r + 0.7152 * g + 0.0722 * b), z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.089); return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  const seen = d => labs[d.shirt + d.second + d.pat] ||= (() => { const a = rgbOf(d.shirt), b = rgbOf(d.second || d.shirt), k = PAT[d.pat] || 0; return [lab(a), lab(a.map((v, i) => v + (b[i] - v) * k))]; })();   // the main colour, and the shirt from afar
  const USUAL = [{ shirt: '#efb91f' }, { shirt: '#c42a2a' }], APART = 30;
  const kitGap = (a, b) => Math.min(...seen(a).map((p, i) => Math.hypot(...p.map((v, j) => v - seen(b)[i][j]))));   // how well two shirts can be told apart
  const dyeOf = (k, v) => KIT.KITS[k] ? KIT.KITS[k].dye[v ? 1 : 0] : null, isKit = k => Number.isInteger(k) && k > 0 && k < KIT.KITS.length;
  // home (0) or away (1) for two teams with uniforms a and b. The same uniform twice: always one of each. Without a uniform a team is yellow or red, depending on who looks: the other keeps clear of both
  function kitPair(a, b) {
    if (!isKit(a) && !isKit(b)) return [0, 0];
    const alone = k => { const gap = v => Math.min(...USUAL.map(u => kitGap(dyeOf(k, v), u))); return gap(0) >= APART || gap(0) >= gap(1) ? 0 : 1; };
    if (!isKit(a)) return [0, alone(b)]; if (!isKit(b)) return [alone(a), 0]; if (a === b) return [0, 1];
    const all = [[0, 0], [0, 1], [1, 0], [1, 1]], gap = ([x, y]) => kitGap(dyeOf(a, x), dyeOf(b, y)); return all.find(p => gap(p) >= APART) || all.reduce((p, q) => gap(q) > gap(p) ? q : p);
  }
  const cleanText = (s, n) => [...(typeof s === 'string' ? s : '').slice(0, Math.max(60, n * 2)).normalize('NFKC').replace(/\p{Extended_Pictographic}|\uFE0F|[^\p{L}\p{M}\p{N}\p{P}\p{S} ]/gu, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/ +/g, ' ').trim()].slice(0, n).join('').trim();
  // Marks out of 10 after a match, 6 for an ordinary one. all: the figures of everybody as the server counts them (FIGURES there), lines: 0 keeper … 3 attack, side(i): 0 or 1.
  // What is done often is held against the average of this match, so that a small pitch and a long match give no better marks
  function marks(all, lines, side) {
    const field = all.filter((_, i) => lines[i] !== 0), mean = k => field.reduce((n, v) => n + v[k], 0) / (field.length || 1), won = mean(4), tried = mean(8), sure = tried ? mean(3) / tried : 0, many = n => (1 - .85 ** n) / .15;
    const goals = [0, 1].map(s => all.reduce((n, v, i) => n + (side(i) === s ? v[0] : v[6]), 0));
    return all.map((v, i) => {
      const s = side(i), us = goals[s], them = goals[1 - s], line = lines[i], lost = Math.max(0, them - v[6]);
      const why = [['得点', 1.15 * many(v[0])], ['アシスト', .75 * many(v[1])], ['セーブ', .4 * many(v[5])], ['シュート', Math.min(.3, Math.max(0, v[2] - v[0]) * .06)],
        ['奪取', line === 0 ? 0 : clamp((v[4] - won) / (won + 3), -.8, 1.6) * .8], ['パス', clamp((v[3] - sure * v[8]) / (tried * .3 + 3), -1, 1) * .7],
        ['無失点', them ? 0 : line === 0 ? .5 : line === 1 ? .35 : 0], ['失点', line === 0 ? -.4 * many(lost) : line === 1 ? -.15 * many(lost) : 0],
        ['オウンゴール', -1 * v[6]], ['ファール', -.12 * (v[11] || 0)], ['カード', -.4 * (v[12] || 0) - 1.5 * (v[13] || 0)], [us > them ? '勝利' : '敗戦', us > them ? .35 : us < them ? -.35 : 0]];
      const x = why.reduce((n, w) => n + w[1], 0), mark = Math.round((6 + (x > 0 ? 4 * (1 - Math.exp(-x / 4)) : -3 * (1 - Math.exp(x / 3)))) * 10) / 10;
      return { mark, why: why.filter(w => Math.abs(w[1]) >= .1).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])) };
    });
  }
  // the place an address belongs to: a home has a whole range of the long kind (IPv6), so only its first half counts
  function lineOf(ip) {
    if (!ip.includes(':') || ip.includes('.')) return ip.replace(/^.*:/, '');
    const [a, b] = ip.split('::'), l = a ? a.split(':') : [], r = b ? b.split(':') : []; return [...l, ...Array(b === undefined ? 0 : Math.max(0, 8 - l.length - r.length)).fill('0'), ...r].slice(0, 4).map(v => v.replace(/^0+(?=.)/, '')).join(':');
  }
  root.Sim = { lineOf, marks, tidyKeeper, isMan, tidyMan, tidyLine, placesOf, castMen, tidyStyles, PATS, USUAL, APART, kitGap, kitPair, dyeOf, isKit, isCrest, cleanText, KIT, VERSION: '0.10.52', verCmp, isVer,   // shown to people; 公開版/publish.js counts the last number up with every release, the middle one with --big
    PROTO: 8,   // goes up when a page and a server of different ages can no longer play together
    WORDS: 4, WORD: 20,   // messages of one's own: how many one keeps, and their letters
    MOVES: 15,   // how many goal celebrations there are (PARTY in index.html)
    RULES, ALLRULES, FENCE, sight, glance, setRules, rulesText, hem, THROWX, KOFF, get rules() { return rules; },
    get FW() { return FW; }, get FH() { return FH; }, get GW() { return GW; }, get one() { return one; }, get LEN() { return one ? FH * 2 : FH; }, pitch: 'full', setPitch, PITCHES, pitchFor, SHAPES, FORMS, isForm, shapeOf, formText, POSTS, postIs, seatName, seatIs, CPUSTYLES, styleFits, PR, BR, BAR, G, REACH, LOOKTOP, bodyOf, bodyCode, traits, giveWay, clamp, newBall, stepBall, bodyHit, tend };
  if (typeof module !== 'undefined') module.exports = root.Sim;
})(globalThis);
