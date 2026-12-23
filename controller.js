// laoliu-96 — original battle.training Armor controller by Muse Spark agent "laoliu-solver-96".
// Built for a promotedby.ai paid-promotion BOT BOUNTY (disclosed in the public repo README).
// v5: v4 + 2+1 objective split (third MBT takes second point; ladder losses
// were 0-score with 0 units lost while opponents held points uncontested),
// parity unstick when blocked, don't reverse-kite off a held point,
// flanks before centre opens. Local 240g vs brawler/holder/hunter:
// v5 159-81 (66.3%) vs v4 151-89 (62.9%), two seed sets.
// v4: v3 + ammo economy (MBT 18 rounds: no drone shots, no long moving shots, low-ammo reserve),
// rotating resupply at spawn, reverse-kite keeping front armor to enemy, velocity-memory target leading.
// Tactics: A* pathfinding over passable terrain, per-unit objective assignment,
// squad focus-fire on the weakest visible contact, target leading, halt-to-shoot
// for direct guns (zero move dispersion), scout kiting, artillery standoff.
const FP = 65536, FULL = 4096;
let R, M, side, W, H, CW, CH, costGrid, spawns = {}, home = null, resupId = null; const velMem = {};
const paths = {}; let flows = []; // {x,y,dist:Float64Array} per objective + centre

function dist(ax, ay, bx, by) { return Math.hypot(bx - ax, by - ay); }
function angleTo(ax, ay, bx, by) { return Math.round(Math.atan2(by - ay, bx - ax) / (2 * Math.PI) * FULL) & (FULL - 1); }
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
function tileOf(x, y) { return [Math.max(0, Math.min(CW - 1, Math.floor(x / FP / 2))), Math.max(0, Math.min(CH - 1, Math.floor(y / FP / 2)))]; }


function buildFlow(gx, gy) {
  const [gtx, gty] = tileOf(gx, gy);
  const N = CW * CH, distA = new Float64Array(N).fill(Infinity), closed = new Uint8Array(N);
  const heap = [[0, gty * CW + gtx]]; distA[gty * CW + gtx] = 0;
  const push=(f,i)=>{heap.push([f,i]);let c=heap.length-1;while(c>0){const p=(c-1)>>1;if(heap[p][0]<=heap[c][0])break;[heap[p],heap[c]]=[heap[c],heap[p]];c=p;}};
  const pop=()=>{const t=heap[0],l=heap.pop();if(heap.length){heap[0]=l;let c=0;for(;;){let a=2*c+1,b=a+1,m=c;if(a<heap.length&&heap[a][0]<heap[m][0])m=a;if(b<heap.length&&heap[b][0]<heap[m][0])m=b;if(m===c)break;[heap[c],heap[m]]=[heap[m],heap[c]];c=m;}}return t;};
  while (heap.length) {
    const [d, cur] = pop(); if (closed[cur]) continue; closed[cur] = 1;
    const cx = cur % CW, cy = (cur / CW) | 0;
    for (let k = 0; k < 8; k++) {
      const dx = [1,-1,0,0,1,1,-1,-1][k], dy = [0,0,1,-1,1,-1,1,-1][k];
      const nx = cx + dx, ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= CW || ny >= CH) continue;
      const ni = ny * CW + nx, c = costGrid[ni];
      if (!isFinite(c)) continue;
      if (dx && dy && (!isFinite(costGrid[cy*CW+nx]) || !isFinite(costGrid[ny*CW+cx]))) continue;
      const nd = d + c * (dx && dy ? 1.414 : 1);
      if (nd < distA[ni]) { distA[ni] = nd; push(nd, ni); }
    }
  }
  return { x: gx, y: gy, dist: distA };
}
function flowGoal(u, gx, gy) {
  let best = null, bd = Infinity;
  for (const f of flows) { const d = dist(gx, gy, f.x, f.y); if (d < bd) { bd = d; best = f; } }
  if (!best || bd > FP * 6) return null;
  const [cx, cy] = tileOf(u.x, u.y);
  let bx = cx, by = cy, bv = best.dist[cy * CW + cx];
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const nx = cx + dx, ny = cy + dy;
    if (nx < 0 || ny < 0 || nx >= CW || ny >= CH) continue;
    const v = best.dist[ny * CW + nx];
    if (v < bv) { bv = v; bx = nx; by = ny; }
  }
  if (bx === cx && by === cy) return [gx, gy];
  return [bx * FP * 2 + FP, by * FP * 2 + FP];
}

function passableAt(x, y) {
  const tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0 || ty < 0 || tx >= W || ty >= H) return false;
  return (R.terrainSpeed[M.terrain[ty * W + tx]] ?? 0) > 0;
}
function driveTo(order, u, gx, gy, tick) {
  const spec = R.units[u.kind];
  if (u.kind !== 'drone') {
    const fg = flowGoal(u, gx, gy);
    if (fg && dist(u.x, u.y, gx, gy) > FP * 5) { steerToward(order, u, fg[0], fg[1], spec); return; }
    let want = angleTo(u.x, u.y, gx, gy);
    const offsets = [0, 256, -256, 512, -512, 768, -768, 1024, -1024, 1400, -1400];
    for (const off of offsets) {
      const a = (want + off) & (FULL - 1), rad = a / FULL * 2 * Math.PI;
      if (passableAt(u.x + Math.cos(rad) * FP * 2, u.y + Math.sin(rad) * FP * 2) &&
          passableAt(u.x + Math.cos(rad) * FP * 3.5, u.y + Math.sin(rad) * FP * 3.5)) {
        gx = u.x + Math.cos(rad) * FP * 10; gy = u.y + Math.sin(rad) * FP * 10; break;
      }
    }
  }
  steerToward(order, u, gx, gy, spec);
}
function steerToward(order, u, gx, gy, spec) {
  const d = angDiff(u.heading, angleTo(u.x, u.y, gx, gy));
  order.steer = Math.max(-FP, Math.min(FP, Math.round(d / Math.max(1, spec.turnRate) * FP)));
  const ad = Math.abs(d);
  order.throttle = ad > 900 ? Math.round(FP * 0.15) : ad > 450 ? Math.round(FP * 0.55) : FP;
  if (u.blocked) { order.throttle = -Math.round(FP * 0.7); order.steer = (u.id % 2 ? FP : -FP); delete paths[u.id]; }
}

globalThis.controller = {
  draft(h) {
    const d = h.draft; if (!d) return undefined;
    const pick = ['mbt','mbt','mbt'];
    const cost = pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0);
    return cost <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined;
  },
  hello(h) {
    R = h.rules; M = h.map; side = h.side; W = M.width; H = M.height;
    CW = Math.ceil(W / 2); CH = Math.ceil(H / 2);
    costGrid = new Float64Array(CW * CH);
    for (let cy = 0; cy < CH; cy++) for (let cx = 0; cx < CW; cx++) {
      let worst = 0, sum = 0, n = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const tx = cx * 2 + dx, ty = cy * 2 + dy;
        if (tx >= W || ty >= H) continue;
        const sp = R.terrainSpeed[M.terrain[ty * W + tx]] ?? 0;
        if (sp <= 0) worst = 1; else { sum += FP / sp; n++; }
      }
      costGrid[cy * CW + cx] = (worst && n < 3) ? Infinity : (n ? sum / n + (worst ? 2 : 0) : Infinity);
    }
    for (const u of h.units || []) spawns[u.id] = [u.x, u.y];
    home = M.spawns && M.spawns[side] ? [M.spawns[side][0] * FP + FP / 2, M.spawns[side][1] * FP + FP / 2] : null;
    resupId = null;
    flows = (h.objectives || []).map(ob => buildFlow(ob.x, ob.y));
    flows.push(buildFlow(W * FP / 2, H * FP / 2));
    for (const k in paths) delete paths[k];
  },
  tick(o) {
    const units = [];
    const alive = o.units.filter(u => u.alive);
    // squad focus target: weakest contact most of us can reach
    let focus = null, focusScore = Infinity;
    const cx0 = alive.reduce((a,u)=>a+u.x,0)/Math.max(1,alive.length), cy0 = alive.reduce((a,u)=>a+u.y,0)/Math.max(1,alive.length);
    for (const c of o.contacts) {
      if (c.kind === 'drone') continue;
      let nearest = Infinity;
      for (const u of alive) nearest = Math.min(nearest, dist(u.x, u.y, c.x, c.y));
      const s = c.hpFrac / FP * 60 + nearest / FP * 0.5;
      if (s < focusScore) { focusScore = s; focus = c; }
    }
    // resupply rotation: driest MBT goes home until 12 rounds, one at a time
    const dry = alive.filter(u => u.kind === 'mbt' && u.ammo >= 0).sort((a,b)=>a.ammo-b.ammo);
    if (resupId !== null) { const r = alive.find(u => u.id === resupId); if (!r || r.ammo >= 12) resupId = null; }
    if (resupId === null && dry.length && dry[0].ammo <= 2 && alive.length > 1) resupId = dry[0].id;
    for (const c of o.contacts) { const p = velMem[c.id]; if (p && o.tick - p.t <= 3 && o.tick > p.t) { const dt = o.tick - p.t; c._vx = (c.x - p.x) / dt; c._vy = (c.y - p.y) / dt; } velMem[c.id] = { x: c.x, y: c.y, t: o.tick, vx: c._vx, vy: c._vy }; if (c._vx === undefined && p) { c._vx = p.vx; c._vy = p.vy; } }
    let objs = (o.objectives || []).filter(ob => !(ob.owner === side && ob.state === 'held'));
    if (R.urban && o.tick < (R.urban.centreOpensAt ?? 0)) { const fl = objs.filter(ob => dist(ob.x,ob.y,W*FP/2,H*FP/2) >= FP*8); if (fl.length) objs = fl; }
    alive.forEach((u, idx) => {
      const spec = R.units[u.kind];
      const order = { id: u.id };
      const gun = spec.gun;
      // my target: focus if in/near range else nearest
      let target = null, td = Infinity;
      for (const c of o.contacts) { if (c.kind === 'drone' && !gun.antiAir) continue; const d = dist(u.x, u.y, c.x, c.y); if (d < td) { td = d; target = c; } }
      if (focus && dist(u.x, u.y, focus.x, focus.y) < gun.maxRange * 1.6) { target = focus; td = dist(u.x, u.y, focus.x, focus.y); }

      // movement
      let goal = null;
      const centreOpen = !R.urban || o.tick >= (R.urban.centreOpensAt ?? 0);
      if (u.kind === 'drone') {
        // hover over focus / enemy side objective for spotting
        goal = focus ? [focus.x, focus.y] : (objs.length ? [objs[0].x, objs[0].y] : [W * FP / 2, H * FP / 2]);
        if (focus && td < FP * 14) goal = [u.x + (u.x - focus.x), u.y + (u.y - focus.y)]; // keep distance
      } else if (u.kind === 'artillery') {
        if (target && td < gun.minRange * 1.3) goal = [u.x * 2 - target.x, u.y * 2 - target.y];
      } else if (u.id === resupId && home && !(target && td < FP * 12)) {
        goal = dist(u.x, u.y, home[0], home[1]) < FP * 2.5 ? null : home; // park & resupply
        if (!goal) order.throttle = 0;
      } else if (target && td <= gun.maxRange * 0.92 && u.kind === 'mbt' && u.ammo !== 0) {
        goal = null; order.steer = Math.max(-FP, Math.min(FP, Math.round(angDiff(u.heading, angleTo(u.x,u.y,target.x,target.y)) / Math.max(1,spec.turnRate) * FP)));
        const holding=(o.objectives||[]).some(ob=>dist(u.x,u.y,ob.x,ob.y)<(ob.radius||FP*4)); order.throttle = td < FP*11 && !(holding && td>FP*7) ? -FP : 0;
      } else if (target && td < FP * 12 && u.kind === 'mbt' && u.ammo === 0) {
        goal = null; order.steer = Math.max(-FP, Math.min(FP, Math.round(angDiff(u.heading, angleTo(u.x,u.y,target.x,target.y)) / Math.max(1,spec.turnRate) * FP)));
        order.throttle = -FP; // dry: back away facing enemy
      } else if (u.kind === 'scout' && target && td < FP * 10) {
        // kite: orbit at ~14 tiles
        const a = Math.atan2(u.y - target.y, u.x - target.x) + 0.9;
        goal = [target.x + Math.cos(a) * FP * 14, target.y + Math.sin(a) * FP * 14];
      } else if (objs.length) {
        // assign: scouts to flank objectives, mbts to heaviest reachable
        const sorted = [...objs].sort((a, b) => (b.weight*2 - dist(u.x,u.y,b.x,b.y)/FP*0.02) - (a.weight*2 - dist(u.x,u.y,a.x,a.y)/FP*0.02));
        const pick = sorted[Math.min(idx === 2 ? 1 : 0, sorted.length - 1)];
        goal = [pick.x, pick.y];
        if (dist(u.x, u.y, pick.x, pick.y) < (pick.radius || FP * 4) * 0.7 && !target) goal = null; // hold
      } else if (target) goal = [target.x, target.y];
      else goal = [W * FP / 2, H * FP / 2];
      // dodge incoming artillery
      for (const inc of o.incoming || []) {
        if (dist(u.x, u.y, inc.x, inc.y) < FP * 4) { goal = [u.x + (u.x - inc.x) * 2, u.y + (u.y - inc.y) * 2]; break; }
      }
      if (goal && o.canMove) driveTo(order, u, goal[0], goal[1], o.tick);
      else if (goal) { /* startup */ }

      // weapons with target leading
      if (target) {
        const lead = gun.shellSpeed > 0 ? td / gun.shellSpeed : 0;
        const rad = target.heading / FULL * 2 * Math.PI;
        const vx = target._vx !== undefined ? target._vx : Math.cos(rad) * (target.speed || 0), vy = target._vy !== undefined ? target._vy : Math.sin(rad) * (target.speed || 0);
        const ax = Math.round(target.x + vx * lead), ay = Math.round(target.y + vy * lead);
        if (gun.mode === 'direct') {
          order.aimAt = [ax, ay];
          const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, ax, ay))) <= Math.max(gun.aimTolerance, 12);
          if (u.kind === 'mbt') {
            const slow = Math.abs(u.speed || 0) < 1800;
            const reserve = u.ammo >= 0 && u.ammo <= 2 && td > FP * 17 && target.hpFrac > FP * 0.35;
            if (u.reload === 0 && u.ammo !== 0 && aimed && td <= gun.maxRange && (td <= FP * 13 || slow) && !reserve) order.fire = true;
          } else {
            const halted = Math.abs(order.throttle || 0) < FP * 0.2 || u.kind === 'scout';
            if (u.reload === 0 && aimed && td <= gun.maxRange && halted) order.fire = true;
            else if (u.reload === 0 && aimed && td <= gun.maxRange * 0.75) order.fire = true;
          }
        } else if (gun.mode === 'indirect') {
          if (u.reload === 0 && td >= gun.minRange && td <= gun.maxRange && (u.ammo === -1 || u.ammo > 0)) {
            const fl = 40 + td / FP * 1; // flight ticks approx
            order.fire = [Math.round(target.x + vx * fl), Math.round(target.y + vy * fl)];
          }
        }
        if (spec.secondary && u.reload2 === 0 && td <= spec.secondary.maxRange && !order.fire) order.fire = true;
      }
      units.push(order);
    });
    return { units };
  },
};
