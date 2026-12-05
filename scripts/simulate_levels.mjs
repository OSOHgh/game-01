#!/usr/bin/env node
/**
 * 《萌啵弹珠》无头物理自动验关模拟器 (Headless AI Ball Simulator v1.0)
 * 借鉴 Peggle AIBall / AIMgr 思路：直接加载 prototype/index.html 中的真实关卡构造器与碰撞几何，
 * 用同源物理步进（substeps=5、重力、挡板、风车、蜜蜂、顺风、彩虹传送门、烟花、防卡球、花式击球）
 * 自动跑遍 1~120 关并统计通关率、平均耗球、锯齿难度落差与异常物理检测。
 *
 * 用法：
 *   node scripts/simulate_levels.mjs              # 默认每关模拟 3 局，校验 1~120 关
 *   node scripts/simulate_levels.mjs --runs 5     # 每关模拟 5 局
 *   node scripts/simulate_levels.mjs --level 81   # 单独详细模拟第 81 关
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
let runsPerLevel = 3;
let singleLevel = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--runs' && args[i + 1]) runsPerLevel = Math.max(1, parseInt(args[++i], 10) || 3);
  if (args[i] === '--level' && args[i + 1]) singleLevel = parseInt(args[++i], 10) || null;
}

const protoPath = path.resolve(process.cwd(), 'prototype/index.html');
const html = fs.readFileSync(protoPath, 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error('Could not find <script> block in prototype/index.html');
const js = scriptMatch[1];

function extractFn(name) {
  const idx = js.search(new RegExp(`function ${name}\\b`));
  if (idx < 0) throw new Error(`Function ${name} not found in prototype/index.html`);
  let depth = 0, started = false, end = idx;
  for (let i = idx; i < js.length; i++) {
    if (js[i] === '{') { depth++; started = true; }
    else if (js[i] === '}') { depth--; if (started && depth === 0) { end = i + 1; break; } }
  }
  return js.slice(idx, end);
}

const constStart = js.indexOf('const LEVEL_DB_WAVE_STEPS =');
const constEnd = js.indexOf('function getLevelBlueprint(');
const levelDbConsts = js.slice(constStart, constEnd);

// 从 prototype/index.html 提取完全同源的关卡生成与几何碰撞函数
const core = new Function(`
  const W = 390, H = 806, TOP_WALL = 96, LAUNCHER_X = 195, LAUNCHER_Y = H - 64;
  const CHAPTERS = [{id:1},{id:2},{id:3},{id:4},{id:5},{id:6}];
  const getChapter = lv => CHAPTERS[Math.min(5, Math.floor((lv - 1) / 20))];
  const isTargetPeg = p => p.type === 'normal' || p.type === 'ice';
  ${extractFn('getBoardYBounds')}
  ${extractFn('mapBoardY')}
  ${extractFn('mulberry32')}
  ${extractFn('makePegObj')}
  ${extractFn('createBeeSwarm')}
  ${extractFn('sampleWindStream')}
  ${extractFn('createRainbowPortal')}
  ${extractFn('distToBarEnvelope')}
  ${extractFn('distToBeeSwarmEnvelope')}
  ${extractFn('distToWindStream')}
  ${extractFn('distToPortalHubs')}
  ${extractFn('isBallInSlowZone')}
  ${extractFn('collideCircleOBB')}
  ${extractFn('collideCircleSegment')}
  ${levelDbConsts}
  ${extractFn('getLevelBlueprint')}
  ${extractFn('buildLevel120')}
  return {
    W, H, TOP_WALL, LAUNCHER_X, LAUNCHER_Y,
    buildLevel120, getLevelBlueprint, isTargetPeg,
    isBallInSlowZone, collideCircleOBB, collideCircleSegment, mulberry32
  };
`)();

const { W, H, TOP_WALL, LAUNCHER_X, LAUNCHER_Y, isTargetPeg, isBallInSlowZone, collideCircleOBB, collideCircleSegment } = core;

function simulateOneGame(levelNum, seed) {
  const rng = core.mulberry32(seed);
  const lvl = core.buildLevel120(levelNum);
  const pegs = lvl.pegs.map(p => ({ ...p }));
  const bars = lvl.bars.map(b => ({ ...b }));
  const slowZones = lvl.slowZones;
  const boostGates = lvl.boostGates;
  const portals = lvl.portals;
  const bins = [
    { x: 68, w: 84, type: 'double' },
    { x: 195, w: 86, type: 'ball' },
    { x: 322, w: 84, type: 'bonus' }
  ];

  let ballsLeft = lvl.balls;
  const initialBalls = lvl.balls;
  let shotsFired = 0;
  let stuckRescues = 0;
  let styleShots = 0;
  let score = 0;
  let combo = 0;
  let globalTime = 0;
  let binOffset = 0, binDir = 1;
  let nanDetected = false;

  const maxBallSpeed = 950 * Math.sqrt(H / 560);
  const gravity = 490;
  const dt = 1 / 60;
  const substeps = 5;
  const subDt = dt / substeps;

  const explodeAt = (cx, cy, radius, dmg) => {
    let thornsCleared = 0, targetsHit = 0;
    for (const o of pegs) {
      if (o.hp <= 0 || Math.hypot(o.x - cx, o.y - cy) > radius) continue;
      if (o.type === 'thorn') { o.hp = 0; thornsCleared++; }
      else if (o.type !== 'mushroom') {
        if (isTargetPeg(o)) targetsHit++;
        if (o.shield > 0) o.shield = 0;
        o.hp -= dmg;
        score += 450;
      }
    }
    if (thornsCleared >= 1 && targetsHit >= 1) { styleShots++; score += 600; }
  };

  while (ballsLeft > 0 && pegs.some(p => p.hp > 0 && isTargetPeg(p)) && shotsFired < 24) {
    ballsLeft--;
    shotsFired++;
    combo = 0;

    // 贪心 AI 瞄准：优先瞄准高优先级烟花（若有荆棘）或剩余目标球，叠加轻微拟人散射角
    const aliveTargets = pegs.filter(p => p.hp > 0 && isTargetPeg(p));
    const aliveBombs = pegs.filter(p => p.hp > 0 && p.type === 'bomb');
    const aimPool = (aliveBombs.length > 0 && shotsFired === 1) ? aliveBombs : aliveTargets;
    const target = aimPool[Math.floor(rng() * aimPool.length)] || aliveTargets[0];
    const baseAngle = Math.atan2(target.y - (LAUNCHER_Y - 18), target.x - LAUNCHER_X);
    const jitter = (rng() - 0.5) * 0.16;
    const angle = Math.max(-Math.PI + 0.30, Math.min(-0.30, baseAngle + jitter));
    const power = 0.72 + rng() * 0.28;
    const speed = (470 + power * 410) * Math.sqrt(H / 560);

    const balls = [{
      x: LAUNCHER_X, y: LAUNCHER_Y - 18,
      vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
      r: 17.5, isClone: false, portalCd: 0, boostCd: 0, inSlow: false,
      stuckAnchorX: LAUNCHER_X, stuckAnchorY: LAUNCHER_Y - 18, stuckTimer: 0, lowSpeedTime: 0,
      wallBounces: 0, viaPortal: false, lastHitX: LAUNCHER_X, lastHitY: LAUNCHER_Y - 18,
      warping: null
    }];

    // 模拟每颗主球最多 12 秒飞行时间（约 720 帧）
    for (let frame = 0; frame < 720 && balls.length > 0; frame++) {
      globalTime += dt;
      for (const bar of bars) {
        if (bar.moveAmp > 0) bar.x = bar.baseX + Math.sin(globalTime * bar.moveSpeed + bar.phase) * bar.moveAmp;
        if (bar.rotSpeed !== 0) bar.angle = bar.baseAngle + globalTime * bar.rotSpeed;
      }
      binOffset += binDir * 42 * dt;
      if (binOffset > 22) { binOffset = 22; binDir = -1; }
      if (binOffset < -22) { binOffset = -22; binDir = 1; }

      for (let s = 0; s < substeps; s++) {
        for (let bi = balls.length - 1; bi >= 0; bi--) {
          const b = balls[bi];
          if (b.portalCd > 0) b.portalCd -= subDt;
          if (b.boostCd > 0) b.boostCd -= subDt;

          if (b.warping) {
            const w = b.warping;
            w.t += subDt / w.duration;
            const pt = w.portal;
            if (w.t >= 1) {
              b.x = pt.bx; b.y = pt.by;
              const launchSpd = Math.max(360, Math.min(maxBallSpeed * 0.86, w.savedSpeed * 1.12));
              b.vx = Math.cos(pt.exitAngle) * launchSpd;
              b.vy = Math.sin(pt.exitAngle) * launchSpd;
              b.portalCd = 0.92; b.viaPortal = true;
              b.lastHitX = pt.bx; b.lastHitY = pt.by;
              b.stuckAnchorX = pt.bx; b.stuckAnchorY = pt.by; b.stuckTimer = 0;
              b.warping = null;
            }
            continue;
          }

          b.inSlow = false;
          for (const sz of slowZones) {
            if (isBallInSlowZone(b, sz)) {
              b.inSlow = true;
              const drag = Math.pow(0.24, subDt); b.vx *= drag; b.vy *= drag;
              if (Math.hypot(b.vx, b.vy) < 95) b.vy += 260 * subDt;
            }
          }
          b.vy += gravity * (b.inSlow ? 0.55 : 1.0) * subDt;
          const spd = Math.hypot(b.vx, b.vy);
          if (spd > maxBallSpeed) { b.vx = (b.vx / spd) * maxBallSpeed; b.vy = (b.vy / spd) * maxBallSpeed; }
          b.x += b.vx * subDt; b.y += b.vy * subDt;

          if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.vx) || !Number.isFinite(b.vy)) {
            nanDetected = true; balls.splice(bi, 1); continue;
          }

          for (const ws of boostGates) {
            if (!ws.pts || ws.pts.length === 0) continue;
            let bestPt = null, bestD = Infinity;
            for (let k = 0; k < ws.pts.length; k++) {
              const d = Math.hypot(b.x - ws.pts[k].x, b.y - ws.pts[k].y);
              if (d < bestD) { bestD = d; bestPt = ws.pts[k]; }
            }
            if (bestPt && bestD < ws.halfWidth + b.r * 0.48) {
              b.vx += bestPt.tx * 1750 * subDt;
              b.vy += bestPt.ty * 1750 * subDt;
              if (b.boostCd <= 0) {
                b.boostCd = 0.52;
                const curS = Math.hypot(b.vx, b.vy) || 1;
                const targetS = Math.min(maxBallSpeed, Math.max(580, curS * (ws.strength || 1.48)));
                b.vx = b.vx * 0.35 + bestPt.tx * targetS * 0.85;
                b.vy = b.vy * 0.35 + bestPt.ty * targetS * 0.85;
              }
            }
          }
          for (const pt of portals) {
            if (b.portalCd <= 0 && Math.hypot(b.x - pt.ax, b.y - pt.ay) < pt.r + b.r * 0.52) {
              b.warping = { portal: pt, t: 0, duration: 0.30, savedSpeed: Math.max(320, Math.hypot(b.vx, b.vy)) };
              b.vx = 0; b.vy = 0; break;
            }
          }
          if (b.warping) continue;

          if (b.x - b.r < 10) { b.x = 10 + b.r; b.vx = Math.abs(b.vx) * 0.90; b.wallBounces++; }
          else if (b.x + b.r > W - 10) { b.x = W - 10 - b.r; b.vx = -Math.abs(b.vx) * 0.90; b.wallBounces++; }
          if (b.y - b.r < TOP_WALL) { b.y = TOP_WALL + b.r; b.vy = Math.abs(b.vy) * 0.88; b.wallBounces++; }
          for (const [x1, y1, x2, y2] of [[10, TOP_WALL + 48, 58, TOP_WALL], [W - 58, TOP_WALL, W - 10, TOP_WALL + 48]]) {
            const hit = collideCircleSegment(b.x, b.y, b.r, x1, y1, x2, y2);
            if (hit) { b.x += hit.nx * hit.pen; b.y += hit.ny * hit.pen; const dot = b.vx * hit.nx + b.vy * hit.ny; if (dot < 0) { b.vx -= 1.9 * dot * hit.nx; b.vy -= 1.9 * dot * hit.ny; b.wallBounces++; } }
          }
          for (const bar of bars) {
            const hit = collideCircleOBB(b.x, b.y, b.r, bar);
            if (hit) {
              b.x += hit.nx * hit.pen; b.y += hit.ny * hit.pen; const dot = b.vx * hit.nx + b.vy * hit.ny;
              if (dot < 0) {
                const bounce = bar.style === 'windmill' ? 1.05 : 0.90;
                b.vx = (b.vx - (1 + bounce) * dot * hit.nx) + (bar.rotSpeed ? hit.ny * 60 : 0);
                b.vy = (b.vy - (1 + bounce) * dot * hit.ny) - (bar.rotSpeed ? hit.nx * 60 : 0);
              }
            }
          }
          for (const peg of pegs) {
            if (peg.hp <= 0) continue;
            const dx = b.x - peg.x, dy = b.y - peg.y, dist = Math.hypot(dx, dy), minDist = b.r + peg.r;
            if (dist < minDist && dist > 0.0001) {
              const nx = dx / dist, ny = dy / dist;
              b.x = peg.x + nx * minDist; b.y = peg.y + ny * minDist;
              const dot = b.vx * nx + b.vy * ny;
              if (dot < 0) {
                if (peg.type === 'mushroom') {
                  const sp = Math.max(610, Math.hypot(b.vx, b.vy) * 1.18);
                  b.vx = nx * sp; b.vy = ny * sp;
                } else {
                  b.vx = (b.vx - 1.91 * dot * nx) + (rng() - 0.5) * 16;
                  b.vy = (b.vy - 1.91 * dot * ny);
                  const outSpd = Math.hypot(b.vx, b.vy);
                  if (outSpd < 250) { const k = 250 / Math.max(1, outSpd); b.vx *= k; b.vy = b.vy * k - 45; }
                }
              }
              if (peg.type === 'thorn') { combo = 0; continue; }
              if (peg.type === 'mushroom') { combo += 2; score += 1000; continue; }
              if (peg.shield > 0) { peg.shield--; continue; }
              peg.hp -= 1; combo++; score += 280 + combo * 85;
              if (isTargetPeg(peg)) {
                const td = Math.hypot(peg.x - b.lastHitX, peg.y - b.lastHitY);
                if (b.viaPortal || b.wallBounces >= 1) { styleShots++; score += 400; b.viaPortal = false; b.wallBounces = 0; }
                else if (!b.isClone && td >= 215 && combo >= 2) { styleShots++; score += 450; }
                b.lastHitX = peg.x; b.lastHitY = peg.y;
              }
              if (peg.type === 'split' && balls.length < 12) {
                balls.push({
                  x: peg.x, y: peg.y, vx: -b.vx * 0.75 + (rng() - 0.5) * 140, vy: -Math.abs(b.vy) * 0.85 - 120,
                  r: 12.5, isClone: true, portalCd: 0, boostCd: 0, inSlow: false,
                  stuckAnchorX: peg.x, stuckAnchorY: peg.y, stuckTimer: 0, lowSpeedTime: 0,
                  wallBounces: 0, viaPortal: false, lastHitX: peg.x, lastHitY: peg.y, warping: null
                });
              }
              if (peg.hp <= 0) {
                score += 400;
                if (peg.type === 'chest') { score += 3000; ballsLeft++; }
                else if (peg.type === 'bomb') explodeAt(peg.x, peg.y, 96, 2);
              }
            }
          }
          if (b.y - b.r > H - 24) {
            for (const bin of bins) {
              const bx = bin.x + binOffset;
              if (Math.abs(b.x - bx) <= bin.w / 2) {
                if (bin.type === 'ball' && !b.isClone) ballsLeft++;
                break;
              }
            }
            balls.splice(bi, 1);
          }
        }
      }

      // 防卡球检测（与 prototype/index.html 完全同源）
      for (const b of balls) {
        if (b.warping) continue;
        const moved = Math.hypot(b.x - b.stuckAnchorX, b.y - b.stuckAnchorY);
        if (moved < 11) {
          b.stuckTimer += dt;
          if (b.stuckTimer >= 1.15) {
            const dir = b.x > W * 0.5 ? -1 : 1;
            b.x = Math.max(24, Math.min(W - 24, b.x + dir * 6));
            b.y = Math.max(TOP_WALL + 24, b.y - 5);
            b.vx = dir * (190 + rng() * 80); b.vy = -260;
            b.stuckAnchorX = b.x; b.stuckAnchorY = b.y; b.stuckTimer = 0; b.lowSpeedTime = 0;
            stuckRescues++;
          }
        } else {
          b.stuckAnchorX = b.x; b.stuckAnchorY = b.y; b.stuckTimer = 0;
        }
        if (Math.hypot(b.vx, b.vy) < 42) {
          b.lowSpeedTime += dt;
          if (b.lowSpeedTime > 0.65) { b.vy -= 190; b.vx += (rng() - 0.5) * 160; b.lowSpeedTime = 0; }
        } else b.lowSpeedTime = 0;
      }

      if (!pegs.some(p => p.hp > 0 && isTargetPeg(p))) break;
    }
  }

  const remTargets = pegs.filter(p => p.hp > 0 && isTargetPeg(p));
  const remHp = remTargets.reduce((s, p) => s + p.hp + (p.shield || 0), 0);
  return {
    cleared: remTargets.length === 0,
    shotsFired, initialBalls, remHp, remTargets: remTargets.length,
    stuckRescues, styleShots, score, nanDetected
  };
}

const levelsToRun = singleLevel ? [singleLevel] : Array.from({ length: 120 }, (_, i) => i + 1);
let totalGames = 0, totalCleared = 0, totalStuck = 0, totalStyle = 0, totalNan = 0;
const waveStepStats = Array.from({ length: 10 }, () => ({ games: 0, cleared: 0, shots: 0, remHp: 0 }));

for (const lv of levelsToRun) {
  let cleared = 0, shotsSum = 0, remHpSum = 0, stuckSum = 0, styleSum = 0;
  for (let r = 0; r < runsPerLevel; r++) {
    const res = simulateOneGame(lv, lv * 1009 + r * 7919 + 42);
    totalGames++;
    if (res.cleared) { cleared++; totalCleared++; }
    if (res.nanDetected) totalNan++;
    shotsSum += res.shotsFired;
    remHpSum += res.remHp;
    stuckSum += res.stuckRescues; totalStuck += res.stuckRescues;
    styleSum += res.styleShots; totalStyle += res.styleShots;
    const ws = (lv - 1) % 10;
    waveStepStats[ws].games++;
    if (res.cleared) waveStepStats[ws].cleared++;
    waveStepStats[ws].shots += res.shotsFired;
    waveStepStats[ws].remHp += res.remHp;
  }
  if (singleLevel) {
    console.log(`Lv${lv} (${runsPerLevel} runs): clearRate=${Math.round(cleared / runsPerLevel * 100)}%, avgShots=${(shotsSum / runsPerLevel).toFixed(1)}, avgRemHp=${(remHpSum / runsPerLevel).toFixed(1)}, stuckRescues=${stuckSum}, styleShots=${styleSum}`);
  }
}

if (!singleLevel) {
  console.log(`\n=== 《萌啵弹珠》1~120 关自动物理模拟报告（无画弦纯发射基准 AI，每关 ${runsPerLevel} 局，共 ${totalGames} 局）===`);
  console.log(`物理异常(NaN): ${totalNan} | 防卡球触发脱困: ${totalStuck} 次 | 触发花式击球: ${totalStyle} 次 | 整体无弦直打通关率: ${(totalCleared / totalGames * 100).toFixed(1)}%`);
  console.log('\n按 10 关锯齿周期步进统计（验证 Step 1 回落最易 -> Step 10 精英/BOSS 最难）：');
  console.log('步进  | 无弦通关率 | 平均耗球 | 平均残余血量');
  console.log('------+------------+----------+------------');
  waveStepStats.forEach((st, idx) => {
    const label = idx === 9 ? 'Step10(峰)' : `Step ${String(idx + 1).padStart(2)}   `;
    const cr = `${(st.cleared / st.games * 100).toFixed(1)}%`.padStart(9);
    const sh = (st.shots / st.games).toFixed(2).padStart(7);
    const rh = (st.remHp / st.games).toFixed(2).padStart(10);
    console.log(`${label}| ${cr}  | ${sh}  | ${rh}`);
  });
  if (totalNan > 0) {
    console.error('FAIL: NaN physics anomaly detected!');
    process.exit(1);
  }
  if (waveStepStats[0].cleared / waveStepStats[0].games <= waveStepStats[9].cleared / waveStepStats[9].games) {
    console.error('FAIL: Sawtooth validation failed (Step 1 not easier than Step 10)!');
    process.exit(1);
  }
  console.log('\nALL HEADLESS PHYSICS CHECKS PASSED!');
}
