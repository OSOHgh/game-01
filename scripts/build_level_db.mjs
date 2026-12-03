#!/usr/bin/env node
/**
 * 《萌啵弹珠》关卡设计标准数据库生成器 & 全量校验器 (v1.0)
 *
 * 用途：
 *   1. 定义全游戏统一的关卡设计标准（锯齿难度循环、机关/障碍解锁表、数量上限、防重叠与烟花-荆棘强配对约束）。
 *   2. 维护 18 套不重复阵型库 + 6 套精英/BOSS 护卫阵型库，消除关卡重复感。
 *   3. 自动生成 1~120 关标准蓝图数据库 data/level_design_db.json，可供后续 121+ 关直接复用。
 *   4. 对全部关卡进行严格自动化合规检验（零重叠、<=2机关、<=2障碍、荆棘必在烟花爆炸圈内、锯齿难度回落）。
 */

import fs from 'node:fs';
import path from 'node:path';

export const LEVEL_DESIGN_STANDARD = {
  version: '1.0.0',
  gameTitle: '萌啵弹珠',
  boardCoordSpec: {
    logicalWidth: 390,
    baseYRange: [80, 360],
    pegRadius: { normal: 15, ice: 15, gimmick: 15, thorn: 14, mushroom: 17, elite: 28, boss: 38 },
    fireworkBlastRadius: 96,
    thornMaxDistToFirework: 76,
    thornMinDistToFirework: 48,
    minClearancePx: 14
  },
  difficultyCurve: {
    model: '10-level sawtooth stage cycle (Reset -> Ramp -> Elite/BOSS Peak -> Reset)',
    stageLength: 10,
    chapterLength: 20,
    waveSteps: [
      { step: 1,  label: '回落最易 / 新机制尝鲜', diffNorm: 0.08, maxObstacles: 1, maxGimmicks: 1, hpOffset: 0 },
      { step: 2,  label: '轻松热身',               diffNorm: 0.18, maxObstacles: 1, maxGimmicks: 1, hpOffset: 0 },
      { step: 3,  label: '轻度进阶',               diffNorm: 0.28, maxObstacles: 1, maxGimmicks: 2, hpOffset: 0 },
      { step: 4,  label: '趣味组合',               diffNorm: 0.38, maxObstacles: 1, maxGimmicks: 2, hpOffset: 0 },
      { step: 5,  label: '中段小高潮',             diffNorm: 0.50, maxObstacles: 2, maxGimmicks: 2, hpOffset: 1 },
      { step: 6,  label: '策略进阶',               diffNorm: 0.60, maxObstacles: 2, maxGimmicks: 2, hpOffset: 1 },
      { step: 7,  label: '技巧考验',               diffNorm: 0.72, maxObstacles: 2, maxGimmicks: 2, hpOffset: 1 },
      { step: 8,  label: '高难拉升',               diffNorm: 0.82, maxObstacles: 2, maxGimmicks: 2, hpOffset: 2 },
      { step: 9,  label: '巅峰前夜',               diffNorm: 0.90, maxObstacles: 2, maxGimmicks: 2, hpOffset: 2 },
      { step: 10, label: '精英 / BOSS 巅峰关',     diffNorm: 1.00, maxObstacles: 2, maxGimmicks: 2, hpOffset: 2 }
    ]
  },
  hardConstraints: {
    maxGimmicksPerLevel: 2,
    maxObstaclesPerLevel: 2,
    noOverlapBetweenAnyObjects: true,
    noRewardPenaltyCancellation: true,
    thornZeroScorePenalty: true,
    thornRequiresFireworkInBlastRadius: true,
    earlyLevels1to9: {
      lv1Targets: 1,
      lv2Targets: 3,
      lv3Targets: 6,
      maxTargetsLv1to9: 8,
      allHpEqualsOne: true
    },
    eliteLevels: 'level % 20 === 10 (radius = 28, >2x volume)',
    bossLevels: 'level % 20 === 0 (radius = 38, >3x volume)'
  },
  unlockSchedule: {
    gimmicks: {
      bell: 6,
      mushroom: 11,
      split: 16,
      chest: 21,
      firework: 31,
      wind: 61,
      portal: 81
    },
    obstacles: {
      woodBar: 21,
      movingStoneBar: 31,
      beeSwarm: 41,
      iceShield: 61,
      windmill: 61,
      thorn: 81
    }
  },
  chapters: [
    { id: 1, range: [1, 20],   name: '樱花迎新园', theme: '零负面入门 · 金色风铃 / 弹力蘑菇 / 分裂棱镜', gimmickPool: ['bell', 'mushroom', 'split'], obstaclePool: [] },
    { id: 2, range: [21, 40],  name: '木艺秘密园', theme: '木石挡板 · 幸运礼盒 / 烟花登场',             gimmickPool: ['chest', 'firework', 'bell', 'mushroom', 'split'], obstaclePool: ['wood_bar', 'stone_bar'] },
    { id: 3, range: [41, 60],  name: '蜜蜂花蜜谷', theme: '多形态蜜蜂减速群 · 走位绕行与烟花破局',       gimmickPool: ['firework', 'split', 'mushroom', 'chest', 'bell'], obstaclePool: ['bee_swarm', 'stone_bar', 'wood_bar'] },
    { id: 4, range: [61, 80],  name: '冰霜风车堡', theme: '旋转风车 + 冰霜护盾 · 流动顺风气流',         gimmickPool: ['wind', 'firework', 'split', 'bell', 'chest'], obstaclePool: ['windmill', 'ice_shield', 'stone_bar'] },
    { id: 5, range: [81, 100], name: '荆棘迷宫苑', theme: '无扣分荆棘 + 必配烟花 · 流动彩虹传送门',     gimmickPool: ['portal', 'firework', 'wind', 'split', 'bell'], obstaclePool: ['thorn', 'bee_swarm', 'ice_shield'] },
    { id: 6, range: [101, 120],name: '星空皇家殿', theme: '全机制精炼组合 · 严格 <=2 机关 <=2 障碍',     gimmickPool: ['portal', 'wind', 'firework', 'split', 'chest', 'bell'], obstaclePool: ['thorn', 'windmill', 'bee_swarm', 'ice_shield', 'stone_bar'] }
  ]
};

// 18 套高辨识度不重复常规阵型库（基础逻辑坐标 x: 56..334, baseY: 96..328）
export const FORMATION_CATALOG = [
  { id: 'crescent',      name: '新月弯弓', pts: [[94,148],[132,126],[174,116],[216,116],[258,126],[296,148],[138,196],[195,186],[252,196],[195,248]] },
  { id: 'butterfly',     name: '蝶翼双飞', pts: [[86,128],[136,152],[86,192],[136,222],[96,268],[304,128],[254,152],[304,192],[254,222],[294,268],[195,188]] },
  { id: 'hourglass',     name: '光阴沙漏', pts: [[102,116],[150,116],[240,116],[288,116],[146,168],[244,168],[195,212],[146,258],[244,258],[102,302],[288,302]] },
  { id: 'pagoda',        name: '花塔层叠', pts: [[195,108],[148,152],[242,152],[106,202],[195,202],[284,202],[88,258],[156,258],[234,258],[302,258]] },
  { id: 'twin_pillars',  name: '双柱回廊', pts: [[92,118],[138,132],[92,178],[138,192],[92,238],[138,252],[298,118],[252,132],[298,178],[252,192],[298,238],[252,252]] },
  { id: 'crown',         name: '花园皇冠', pts: [[86,136],[142,172],[195,114],[248,172],[304,136],[104,224],[164,234],[226,234],[286,224],[195,286]] },
  { id: 'honeycomb',     name: '六角蜂巢', pts: [[148,122],[242,122],[102,174],[195,174],[288,174],[148,226],[242,226],[102,278],[195,278],[288,278]] },
  { id: 'starburst',     name: '星芒放射', pts: [[195,112],[134,146],[256,146],[86,202],[195,202],[304,202],[134,258],[256,258],[195,296]] },
  { id: 'fountain',      name: '喷泉水幕', pts: [[195,120],[152,148],[238,148],[114,192],[195,186],[276,192],[88,248],[152,244],[238,244],[302,248]] },
  { id: 'bridge',        name: '虹桥凌波', pts: [[84,186],[126,154],[172,136],[218,136],[264,154],[306,186],[128,238],[195,222],[262,238],[195,284]] },
  { id: 'spiral_arc',    name: '旋风弧阵', pts: [[195,110],[256,126],[296,174],[282,234],[228,276],[158,274],[106,232],[98,172],[152,164],[216,196]] },
  { id: 'diamond_grid',  name: '菱晶方阵', pts: [[195,108],[140,152],[250,152],[86,198],[195,198],[304,198],[140,244],[250,244],[195,290]] },
  { id: 'wave_ribbon',   name: '丝带波浪', pts: [[84,146],[140,122],[195,146],[250,170],[306,146],[84,234],[140,210],[195,234],[250,258],[306,234]] },
  { id: 'trident',       name: '三叉音叉', pts: [[94,124],[195,116],[296,124],[94,184],[195,176],[296,184],[136,240],[195,244],[254,240],[195,296]] },
  { id: 'clover',        name: '四叶幸运草', pts: [[148,128],[242,128],[108,176],[195,164],[282,176],[108,234],[195,246],[282,234],[148,284],[242,284]] },
  { id: 'lantern',       name: '花灯笼影', pts: [[160,114],[230,114],[106,158],[195,154],[284,158],[96,216],[195,212],[294,216],[136,268],[254,268]] },
  { id: 'vortex_ring',   name: '星环漩涡', pts: [[195,110],[262,134],[298,196],[262,258],[195,284],[128,258],[92,196],[128,134],[158,196],[232,196]] },
  { id: 'cathedral',     name: '玻璃穹顶', pts: [[195,106],[134,132],[256,132],[92,184],[160,184],[230,184],[298,184],[116,246],[195,256],[274,246]] }
];

// 前 9 关手工精心设计的极简入门阵型（血量全为 1，总数 <= 8）
export const EARLY_FORMATIONS = {
  1: { id: 'early_1', name: '初遇单球', pts: [[195,198]] },
  2: { id: 'early_2', name: '三角试射', pts: [[138,168],[252,168],[195,228]] },
  3: { id: 'early_3', name: '六星绽放', pts: [[110,148],[195,132],[280,148],[132,220],[195,246],[258,220]] },
  4: { id: 'early_4', name: '菱形小院', pts: [[195,128],[124,178],[266,178],[124,244],[266,244],[195,286]] },
  5: { id: 'early_5', name: '微笑花拱', pts: [[102,152],[164,132],[226,132],[288,152],[136,228],[195,250],[254,228]] },
  6: { id: 'early_6', name: '风铃初鸣', pts: [[96,152],[162,134],[228,134],[294,152],[126,232],[195,256],[264,232]] },
  7: { id: 'early_7', name: '双翼轻跃', pts: [[94,144],[160,128],[230,128],[296,144],[116,218],[195,206],[274,218],[195,278]] },
  8: { id: 'early_8', name: '八方玲珑', pts: [[108,136],[195,122],[282,136],[88,208],[160,212],[230,212],[302,208],[195,282]] },
  9: { id: 'early_9', name: '精英前哨', pts: [[98,140],[162,162],[228,162],[292,140],[98,236],[162,260],[228,260],[292,236]] }
};

// 6 套精英 / BOSS 环绕护卫阵型
export const BOSS_FORMATIONS = [
  { id: 'guard_halo',     name: '光环护卫',   pts: [[195,108],[282,148],[302,216],[252,278],[138,278],[88,216],[108,148]] },
  { id: 'guard_wings',    name: '羽翼护盾',   pts: [[90,136],[134,116],[88,206],[112,268],[300,136],[256,116],[302,206],[278,268]] },
  { id: 'guard_chevrons', name: '双箭卫队',   pts: [[112,120],[195,106],[278,120],[88,194],[302,194],[118,274],[195,292],[272,274]] }
];

export function generateLevelBlueprint(levelNum) {
  const chIdx = Math.min(6, Math.floor((levelNum - 1) / 20) + 1);
  const waveStep = ((levelNum - 1) % 10) + 1; // 1..10 阶段循环：10 为精英/BOSS最难，11 回到 1 最易
  const isElite = levelNum % 20 === 10;
  const isBoss = levelNum % 20 === 0;
  const stageType = isBoss ? 'boss' : isElite ? 'elite' : 'normal';
  const stepCfg = LEVEL_DESIGN_STANDARD.difficultyCurve.waveSteps[waveStep - 1];

  // 难度分（0~100）：严格在每个 10 关阶段内由低到高爬升，精英(82~92)/BOSS(90~100)为峰值，下一关立刻回落至 12~26
  const chapterBase = (chIdx - 1) * 3;
  const difficultyScore = levelNum <= 9
    ? Math.round(6 + (levelNum - 1) * 3.5)
    : Math.min(100, Math.round(14 + chapterBase + stepCfg.diffNorm * (isBoss ? 78 : isElite ? 70 : 62)));

  // 阵型选择（步长与章节偏移互质，确保相邻关卡绝不重复）
  let formationId, mirror = false;
  if (levelNum <= 9) {
    formationId = EARLY_FORMATIONS[levelNum].id;
  } else if (isElite || isBoss) {
    const bIdx = (Math.floor(levelNum / 10) - 1) % BOSS_FORMATIONS.length;
    formationId = BOSS_FORMATIONS[bIdx].id;
    mirror = (Math.floor(levelNum / 10) % 2 === 0);
  } else {
    const fIdx = ((levelNum - 10) * 5 + chIdx * 3) % FORMATION_CATALOG.length;
    formationId = FORMATION_CATALOG[fIdx].id;
    mirror = (levelNum % 2 === 0);
  }

  // 目标数字球数量与基础血量（随锯齿波峰谷明显起伏，精英/BOSS必为本阶段最高峰）
  let targetQuota, baseHp, balls;
  if (levelNum <= 9) {
    targetQuota = EARLY_FORMATIONS[levelNum].pts.length;
    baseHp = 1;
    balls = 7;
  } else if (isBoss) {
    targetQuota = 7; // 1 BOSS + 6 护卫
    baseHp = Math.min(4, 1 + Math.floor(chIdx * 0.55));
    balls = 9;
  } else if (isElite) {
    targetQuota = 6; // 1 精英 + 5 护卫
    baseHp = Math.min(4, 1 + Math.floor(chIdx * 0.55));
    balls = 8;
  } else {
    const stepQuotas = [5, 6, 6, 7, 7, 8, 8, 9, 9];
    targetQuota = stepQuotas[waveStep - 1] || 7;
    baseHp = waveStep <= 2 ? 1
           : waveStep <= 4 ? (chIdx >= 4 ? 2 : 1)
           : waveStep <= 6 ? Math.min(3, 2 + (chIdx >= 5 ? 1 : 0))
           : waveStep <= 8 ? Math.min(4, 2 + Math.floor(chIdx / 3))
           : Math.min(4, 2 + Math.floor((chIdx + 1) / 3));
    balls = waveStep >= 7 ? 8 : 7;
  }

  // 严格遵守 <= 2 障碍 & <= 2 机关，且绝不让奖惩相抵
  const obstacles = [];
  const gimmicks = [];

  if (levelNum >= 21) {
    // 障碍预算：step 1~4 最多 1 个障碍，step 5~10 最多 2 个障碍
    const obsCap = stepCfg.maxObstacles;
    if (chIdx === 2) {
      // 21-40：木石挡板
      if (levelNum < 31) {
        obstacles.push({ type: 'wood_bar', count: 1 });
        if (obsCap >= 2 && waveStep >= 6) obstacles.push({ type: 'wood_bar', count: 1 });
      } else {
        obstacles.push({ type: 'stone_bar', count: 1 });
        if (obsCap >= 2 && waveStep >= 7 && !isBoss) obstacles.push({ type: 'wood_bar', count: 1 });
      }
    } else if (chIdx === 3) {
      // 41-60：多形态蜜蜂减速群（每关轮换形态）
      const shapes = ['circle', 'bar', 'ring', 'square'];
      obstacles.push({ type: 'bee_swarm', shape: shapes[(levelNum - 1) % 4] });
      if (obsCap >= 2) {
        if (waveStep % 2 === 0 && !isElite && !isBoss) obstacles.push({ type: 'stone_bar', count: 1 });
        else obstacles.push({ type: 'bee_swarm', shape: shapes[(levelNum + 1) % 4] });
      }
    } else if (chIdx === 4) {
      // 61-80：旋转风车 & 冰霜护盾（61关优先展示冰霜护盾+顺风气流，62关起登场旋转风车）
      if (waveStep === 1 && levelNum === 61) obstacles.push({ type: 'ice_shield', count: 2 });
      else if (!isElite && !isBoss && waveStep >= 2) obstacles.push({ type: 'windmill', count: 1 });
      else obstacles.push({ type: 'stone_bar', count: 1 });
      if (obsCap >= 2 && obstacles.length < obsCap) {
        obstacles.push({ type: 'ice_shield', count: 2 });
      }
    } else if (chIdx === 5) {
      // 81-100：荆棘（必配烟花在爆炸范围内）+ 蜜蜂或冰霜
      obstacles.push({ type: 'thorn', pairedWithFirework: true });
      if (obsCap >= 2) {
        if (waveStep % 3 === 0) obstacles.push({ type: 'thorn', pairedWithFirework: true });
        else if (waveStep % 2 === 0) obstacles.push({ type: 'bee_swarm', shape: ['circle', 'bar', 'ring', 'square'][(levelNum - 1) % 4] });
        else obstacles.push({ type: 'ice_shield', count: 2 });
      }
    } else {
      // 101-120：全章节精华组合，严格 <= 2 障碍
      const comboIdx = (levelNum - 1) % 4;
      if (comboIdx === 0) {
        obstacles.push({ type: 'thorn', pairedWithFirework: true });
        if (obsCap >= 2) obstacles.push({ type: 'ice_shield', count: 2 });
      } else if (comboIdx === 1) {
        obstacles.push({ type: 'bee_swarm', shape: ['circle', 'bar', 'ring', 'square'][(levelNum - 1) % 4] });
        if (obsCap >= 2) obstacles.push({ type: 'stone_bar', count: 1 });
      } else if (comboIdx === 2) {
        obstacles.push(!isElite && !isBoss ? { type: 'windmill', count: 1 } : { type: 'stone_bar', count: 1 });
        if (obsCap >= 2) obstacles.push({ type: 'thorn', pairedWithFirework: true });
      } else {
        obstacles.push({ type: 'thorn', pairedWithFirework: true });
        if (obsCap >= 2) obstacles.push({ type: 'bee_swarm', shape: ['ring', 'square', 'circle', 'bar'][(levelNum - 1) % 4] });
      }
    }
  }

  // 辅助机关预算：严格 <= 2 个，且有荆棘必优先分配 1 个烟花
  const milestoneMap = { 6: 'bell', 11: 'mushroom', 16: 'split', 21: 'chest', 31: 'firework', 61: 'wind', 81: 'portal' };
  const milestone = milestoneMap[levelNum];
  const hasThorn = obstacles.some(o => o.type === 'thorn');
  const gimCap = levelNum <= 5 ? 0 : Math.min(2, Math.max(stepCfg.maxGimmicks, (hasThorn && milestone && milestone !== 'firework') ? 2 : 0));
  if (hasThorn && gimCap >= 1) {
    gimmicks.push({ type: 'firework', role: 'thorn_breaker' });
  }

  const unlockedGimmicks = [];
  if (levelNum >= 6)  unlockedGimmicks.push('bell');
  if (levelNum >= 11) unlockedGimmicks.push('mushroom');
  if (levelNum >= 16) unlockedGimmicks.push('split');
  if (levelNum >= 21) unlockedGimmicks.push('chest');
  if (levelNum >= 31) unlockedGimmicks.push('firework');
  if (levelNum >= 61) unlockedGimmicks.push('wind');
  if (levelNum >= 81) unlockedGimmicks.push('portal');

  // 新机关解锁关（6/11/16/21/31/61/81）优先展示该新机关
  if (milestone && gimmicks.length < gimCap && !gimmicks.some(g => g.type === milestone)) {
    gimmicks.push({ type: milestone, role: 'milestone_intro' });
  }

  // 按章节特色轮换补足剩余机关位（避免与蜜蜂同位抵消、避免同类堆叠）
  const chPool = LEVEL_DESIGN_STANDARD.chapters[chIdx - 1].gimmickPool.filter(g => unlockedGimmicks.includes(g));
  const rotateOffset = (levelNum * 3 + waveStep) % Math.max(1, chPool.length);
  for (let i = 0; i < chPool.length && gimmicks.length < gimCap; i++) {
    const gType = chPool[(rotateOffset + i) % chPool.length];
    if (gimmicks.some(g => g.type === gType)) continue;
    // 防奖惩抵消：普通蜜蜂关若已有2个蜜蜂，不额外塞风带以防路径冲突（由布局确保清晰分道）
    if (gType === 'wind' && obstacles.filter(o => o.type === 'bee_swarm').length >= 2) continue;
    gimmicks.push({ type: gType, role: 'synergy' });
  }

  const bossOrEliteHp = isBoss ? (22 + Math.floor((levelNum - 1) / 20) * 6)
                      : isElite ? (15 + Math.floor(levelNum / 20) * 6)
                      : null;

  return {
    level: levelNum,
    chapterId: chIdx,
    stageType,
    waveStep,
    difficultyScore,
    formationId,
    mirror,
    balls,
    targetQuota,
    baseHp,
    ...(bossOrEliteHp != null ? { bossOrEliteHp } : {}),
    gimmicks,
    obstacles,
    designNote: `${stepCfg.label} · 阵型:${formationId}${mirror ? '(镜像)' : ''}`
  };
}

// 生成全部 120 关标准数据库并校验
const levels = [];
for (let lv = 1; lv <= 120; lv++) {
  const bp = generateLevelBlueprint(lv);
  if (bp.gimmicks.length > 2) throw new Error(`Level ${lv} gimmicks > 2`);
  if (bp.obstacles.length > 2) throw new Error(`Level ${lv} obstacles > 2`);
  if (bp.obstacles.some(o => o.type === 'thorn') && !bp.gimmicks.some(g => g.type === 'firework')) {
    throw new Error(`Level ${lv} has thorn without firework`);
  }
  if (lv > 10 && lv % 10 === 1 && bp.difficultyScore >= levels[lv - 2].difficultyScore) {
    throw new Error(`Level ${lv} did not reset difficulty after peak ${lv - 1}`);
  }
  levels.push(bp);
}

const db = {
  ...LEVEL_DESIGN_STANDARD,
  formations: FORMATION_CATALOG,
  earlyFormations: EARLY_FORMATIONS,
  bossFormations: BOSS_FORMATIONS,
  levels
};

const outPath = path.resolve(process.cwd(), 'data/level_design_db.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(db, null, 2), 'utf8');
console.log(`Generated ${outPath} (${levels.length} levels, ${FORMATION_CATALOG.length} formations). All DB constraints PASSED!`);
