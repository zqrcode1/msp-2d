// ==================== 船体 / 多船 / 分级 ====================
//
// 【职责】
//   · 船体规格缓存（质心、包围盒、碰撞角点）
//   · 航天器对象（vessel）的创建与查询
//   · 多船：分裂成多截、切换、残骸管理
//   · 分级：分离器触发、抛离下级
//
// 【依赖注入】
//   这些函数读写 main.js 的模块级可变状态（shipDef / SPEC / partHP /
//   destroyed / vessels / activeVesselId / rocket…），那些是 let，
//   会被整体重新赋值，所以注入 getter/setter。
//
//   另外要把别的模块的能力也注入进来（物理、渲染、UI），
//   这样 vessel.js 不需要 import 那些，避免循环依赖。

import { PART_TYPES, PART_PX } from '../ship/partTypes.js';
import { shipSpec, shipCenterOfMass } from '../ship/shipSpec.js';
import {
    FIXED_DT,
    TIME_SCALES,
    ROTATE_SPEED,
    THROTTLE_RATE,
    THROTTLE_FINE_RATE,
    ZOOM_RATE_PER_SEC,
    FUEL_BURN_SECONDS,
    FUEL_FILL_RATE,
    M_PER_PX,
    PLANET_RADIUS_KM,
    PLANET_RADIUS_M,
    ATMO_TOP_KM,
    ATMO_TOP_M,
    PHYS_M_PER_PX,
    DIST_M_PER_PX,
    SURFACE_GRAVITY_MS2,
    G0_PX,
    LANDING_SPEED,
    DAMAGE_SPEED,
    DESTROY_SPEED,
    PART_HP,
    HEAT_LIMIT,
    HEAT_COOL_RATE,
    AMBIENT_TEMP,
    ATMO_RATIO,
    DRAG_COEF,
    REENTRY_SPEED,
    ATMO_SCALE_HEIGHT_KM,
    ATMO_SCALE_HEIGHT,
    ATMO_FADE_KM,
    GROUND_FRICTION,
} from '../core/constants.js';
import { planet, gravityAt, atmosphereDensity } from '../world/planet.js';
import { groundRadiusAtWorld } from '../world/terrain.js';

export function makeVesselSystem(deps) {
    const {
        // —— 主船物理量
        rocket,
        // —— 船体状态读写
        getShipDef, assignShipDefRef,
        getSpec, assignSpecRef,
        getPartHP, assignPartHPRef,
        getPartTemp, assignPartTempRef,
        getDestroyed, assignDestroyedRef,
        getSevered, assignSeveredRef,
        getPristine, assignPristineRef,
        getChuteStates, assignChuteStatesRef,
        // —— 多船
        getVessels, assignVesselsRef,
        getActiveId, assignActiveIdRef,
        getDebris, assignDebrisRef,
        nextVesselId,
        // —— 主视图
        getMainView, assignMainViewRef,
        // —— 物理（来自 physics.js）
        getShipCache,
        getLastComFuel, setLastComFuel,
        phys,
        // —— 副作用 / UI
        toast, unlock, invalidateShipCacheHook,
        reconstructVesselView,   // splitVessel 里重建视图用
        resetInterp,
        fixParts,
        placeOnSurfaceFn, chuteStateOfFn, saveMissionFn,
    } = deps;

function invalidateShipCache() { getShipCache().dirty = true; }

function rebuildShipCache() {
    let alive = 0, capsule = 0, engine = 0, fuelCap = 0, dryMass = 0, thrust = 0;
    for (const p of getShipDef().parts) {
        if (getDestroyed().has(p.id)) continue;
        const t = PART_TYPES[p.type];
        if (!t) continue;
        alive++;
        if (p.type === 'capsule') capsule++;
        if (p.type === 'engine') engine++;
        fuelCap += t.fuel;
        dryMass += t.mass;
        thrust += t.thrust;
    }
    getShipCache().alive = alive;
    getShipCache().total = getShipDef().parts.length;
    getShipCache().capsule = capsule;
    getShipCache().engine = engine;
    getShipCache().fuelCap = fuelCap;
    getShipCache().dryMass = dryMass;
    getShipCache().thrust = thrust;
    getShipCache().dirty = false;
    return getShipCache();
}

function shipInfo() {
    return getShipCache().dirty ? rebuildShipCache() : getShipCache();
}

function bindMainView() {
    const mv = {
        id: 'v0',
        isMain: true,
        get x() { return rocket.x; }, set x(v) { rocket.x = v; },
        get y() { return rocket.y; }, set y(v) { rocket.y = v; },
        get vx() { return rocket.vx; }, set vx(v) { rocket.vx = v; },
        get vy() { return rocket.vy; }, set vy(v) { rocket.vy = v; },
        get angle() { return rocket.angle; }, set angle(v) { rocket.angle = v; },
        get fuel() { return rocket.fuel; }, set fuel(v) { rocket.fuel = v; },
        get state() { return rocket.state; }, set state(v) { rocket.state = v; },
        get throttle() { return rocket.throttle; }, set throttle(v) { rocket.throttle = v; },
        get landed() { return rocket.landed; }, set landed(v) { rocket.landed = v; },
        get heat() { return rocket.heat; }, set heat(v) { rocket.heat = v; },
        // 这些直接操作同一份状态（换船/读档时整体替换），所以走 assign 系列
        get def() { return getShipDef(); }, set def(v) { assignShipDefRef(v); },
        get spec() { return getSpec(); }, set spec(v) { assignSpecRef(v); },
        get hp() { return getPartHP(); }, set hp(v) { assignPartHPRef(v); },
        get temp() { return getPartTemp(); }, set temp(v) { assignPartTempRef(v); },
        get dead() { return getDestroyed(); }, set dead(v) { assignDestroyedRef(v); },
        // 兼容别名：与 makeVessel 的残骸对象用同一套字段名
        // （vesselMass 等通用函数读 v.destroyed / v.partHP / v.partTemp，
        //   别让「主视图」和「残骸」的字段名分叉 —— 曾经因此炸过）
        get partHP() { return getPartHP(); },
        get partTemp() { return getPartTemp(); },
        get destroyed() { return getDestroyed(); },
    };
    assignMainViewRef(mv);
}

function makeVessel(parts, x, y, vx, vy, angle, fuel) {
    const def = { version: 1, name: '', parts: parts };
    const spec = shipSpec(def);
    return {
        id: nextVesselId(),
        def: def,
        spec: spec,
        x: x, y: y, vx: vx, vy: vy, angle: angle,
        fuel: fuel,
        throttle: 1,
        state: 'idle',
        landed: false,
        heat: 0,
        spin: 0,              // 角速度（°/s）：分离/撞击带来的翻滚
        chutes: {},           // 这艘船的伞状态（部件id → packed/open/cut）
        // 注意：下面三个用「短名字」hp/temp/dead，
        // 和主船视图（getMainView()）保持同一套字段名，
        // 这样物理代码不需要区分「这是玩家船还是残骸」。
        hp: (function () { const h = {}; for (const p of parts) h[p.id] = PART_HP[p.type] || 100; return h; })(),
        temp: (function () { const t = {}; for (const p of parts) t[p.id] = AMBIENT_TEMP; return t; })(),
        dead: new Set(),
        // 兼容老代码用的名字
        get partHP() { return this.hp; },
        get partTemp() { return this.temp; },
        get destroyed() { return this.dead; },
    };
}

function vesselHasCapsule(v) {
    return v.def.parts.some(p => p.type === 'capsule' && !v.destroyed.has(p.id));
}

function vesselHasEngine(v) {
    return v.def.parts.some(p => p.type === 'engine' && !v.destroyed.has(p.id));
}

function vesselAliveParts(v) {
    return v.def.parts.filter(p => !v.destroyed.has(p.id)).length;
}

function vesselMass(v) {
    let dry = 0, cap = 0, thrust = 0;
    for (const p of v.def.parts) {
        if (v.destroyed.has(p.id)) continue;
        const t = PART_TYPES[p.type];
        if (!t) continue;
        dry += t.mass; cap += t.fuel; thrust += t.thrust;
    }
    return { dry, cap, thrust, total: dry + cap * v.fuel };
}

function vesselControllable(v) {
    return v && vesselHasCapsule(v) && !v.landed ? true : (v ? vesselHasCapsule(v) : false);
}

function initPartHP() {
    const hp = {};
    for (const p of getShipDef().parts) hp[p.id] = PART_HP[p.type] || 80;
    return hp;
}

function allDead() { return new Set([...getDestroyed(), ...getSevered()]); }

function checkSeparation(axial) {
    if (findConnectedGroups(getShipDef().parts, allDead()).length > 1) {
        splitVessel(axial);
        if (getVessels().length >= 3) unlock('derelict_keeper');
    }
}

function updateDebris(dt) {
    for (let i = getDebris().length - 1; i >= 0; i--) {
        const d = getDebris()[i];
        d.life -= dt;
        if (d.life <= 0) { getDebris().splice(i, 1); continue; }
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        const g = gravityAt(d.x, d.y);
        d.vx += g.ax * dt;
        d.vy += g.ay * dt;
    }
    if (getDebris().length > 400) getDebris().splice(0, getDebris().length - 400);
}

function respawnOnGround() {
    // 清掉所有失控航天器
    assignVesselsRef(getVessels().filter(v => v.id === getActiveId()));
    // 修好所有部件
    getDestroyed().clear();
    getSevered().clear();
    assignChuteStatesRef({});   // 伞全部重新包好
    assignPartHPRef(initPartHP());
    assignPartTempRef(phys.initPartTemp());
    assignDebrisRef([]);
    wreckedCount = 0; heatWrecked = 0;
    phys.resetImpactBudget();
    impactCooldown = 0;
    // 还原飞船定义（分离后 getShipDef() 可能被截断了）
    // 注意：这里要用「这一局开局时的船」，不能重新读 localStorage ——
    // 否则玩家在造船厂造的船会被默认船覆盖掉。
    assignShipDefRef(JSON.parse(JSON.stringify(getPristine())));
    assignSpecRef(shipSpec(getShipDef()));
    invalidateShipCache();
    const main = getVessels().find(v => v.id === getActiveId());
    if (main) { main.def = getShipDef(); main.spec = getSpec(); }
    // 满油落地（pristine 的油箱本身是满的，这里显式归位）
    for (const p of getShipDef().parts) {
        const t = PART_TYPES[p.type];
        if (t && t.fuel > 0) p.fuel = t.fuel;
    }
    setLastComFuel(-1);
    rocket.throttle = 1;
    rocket.state = 'idle';
    rocket.angle = 90;
    rocket.vx = 0; rocket.vy = 0;
    rocket.heat = 0;
    stats.escapedFar = false;
    placeOnSurfaceFn();
    resetInterp();   // 重开是传送：插值状态归位
    if (main) {
        main.x = rocket.x; main.y = rocket.y;
        main.vx = 0; main.vy = 0; main.landed = true;
        main.fuel = 1; main.destroyed = getDestroyed();
    }
    toast({
        title: '重 新 开 始',
        name: '飞船已修复并放回地面',
        desc: '燃料满格，部件全好',
    });
    saveMission();   // 把「修好的新一局」写进本地任务存档
}

// ==================== 换船唯一入口 ====================
// 不管新船来自本地、任务存档还是服务器，都必须走这一个函数换：
// getShipDef() / getSpec() / 血量表 / 温度表 / 已毁集合 / 撞击配额 要一起重建。
// 少换任何一个，就会出现「旧船碰撞箱 + 新船部件」的缝合船：
// 部件血量查不到 id 变 NaN（撞击永远免疫）、渲染错位、质心错、开局即毁。
function setShipDef(def, opts) {
    assignShipDefRef(def);
    assignPristineRef(JSON.parse(JSON.stringify(def)));   // 重置（R）时回到这艘
    assignSpecRef(shipSpec(getShipDef()));
    assignDestroyedRef(new Set());
    getSevered().clear();   // 新船没有已切断的分离器
    assignChuteStatesRef({});  // 新船的伞全部包好
    for (const p of getShipDef().parts) {
        const t = PART_TYPES[p.type];
        if (t && t.fuel > 0) p.fuel = t.fuel;   // 新船油箱满油
    }
    assignPartHPRef(initPartHP());
    assignPartTempRef(phys.initPartTemp());
    invalidateShipCache();
    phys.resetImpactBudget();
    rocket.fuel = 1;
    setLastComFuel(-1);   // 换船后质心必须重算
    rocket.throttle = 1;
    rocket.state = 'idle';
    rocket.angle = 90;   // 新发射的船竖直立在发射台（别继承上一艘的姿态）
    placeOnSurfaceFn(opts && opts.offsetDeg);
    resetInterp();
}

// ==================== 多船共存：旧船归档 ====================
// 换船发射时不再覆盖旧船 —— 把当前主船整体物化成世界里的一艘
// 可接管船（原位保留：在飞就继续飞，着陆就停在原地）。
const SHIP_CAP = 8;   // 世界并存船只上限（含当前操控的）
function archiveCurrentShip() {
    const others = getVessels().filter(v => v.id !== getActiveId());
    if (others.length >= SHIP_CAP - 1) {
        const retired = others.find(v => v.landed) || others[0];
        if (!retired) return false;
        assignVesselsRef(getVessels().filter(v => v !== retired));
        toast({
            title: '船 舶 退 役',
            name: (retired.def.name || '最老的一艘船') + ' 已移出世界',
            desc: '世界最多保留 ' + SHIP_CAP + ' 艘船',
        });
    }
    const old = makeVessel(getShipDef().parts, rocket.x, rocket.y,
                           rocket.vx, rocket.vy, rocket.angle, rocket.fuel);
    old.hp = getPartHP();
    old.temp = getPartTemp();
    old.dead = getDestroyed();
    old.def = getShipDef();
    old.spec = getSpec();
    old.def.name = getShipDef().name || '旧船';
    old.throttle = rocket.throttle;
    old.state = rocket.state === 'firing' ? 'idle' : rocket.state;
    old.landed = rocket.landed;
    old.heat = rocket.heat || 0;
    old._impactCooldown = 0;
    old._impactBudget = {};
    old.chutes = getChuteStates();   // 伞状态跟着船走
    const idx = getVessels().indexOf(getMainView());
    if (idx >= 0) getVessels()[idx] = old; else getVessels().push(old);
    return true;
}

function shipPartsSig(parts) {
    return JSON.stringify((parts || []).map(p => p && p.type).sort());
}

// ==================== 分离 ====================
// 中间炸断了，船就断成两截（甚至更多）。
// 用「并查集」找出哪些部件还连在一起 —— 挨着的算同一截。
function findConnectedGroups(parts, destroyed) {
    const alive = parts.filter(p => !destroyed.has(p.id));
    const parent = {};
    for (const p of alive) parent[p.id] = p.id;
    function find(x) { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; }
    function union(a, b) { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }

    // 两个部件的格子区域是否相邻（含重叠）
    function touching(a, b) {
        const ta = PART_TYPES[a.type], tb = PART_TYPES[b.type];
        if (!ta || !tb) return false;
        const aL = a.x, aR = a.x + ta.w, aB = a.y, aT = a.y + ta.h;
        const bL = b.x, bR = b.x + tb.w, bB = b.y, bT = b.y + tb.h;
        // 允许 1 格容差（斜对角也算连着）
        return aL <= bR + 1 && aR >= bL - 1 && aB <= bT + 1 && aT >= bB - 1;
    }

    for (let i = 0; i < alive.length; i++) {
        for (let j = i + 1; j < alive.length; j++) {
            if (touching(alive[i], alive[j])) union(alive[i].id, alive[j].id);
        }
    }
    const groups = {};
    for (const p of alive) {
        const r = find(p.id);
        (groups[r] = groups[r] || []).push(p);
    }
    return Object.values(groups);
}

// ==================== 载入过滤：悬空零件 ====================
// 造船厂有「必须相邻」的放置规则，但旧存档/手改数据可能带着悬空零件
//（发射时整船是一个刚体，悬空件跟着飞，视觉上就是「浮空零件」）。
// 载入时只保留一个连通组：优先保留含控制舱的组，否则保留最大的组。
function sanitizeShipDef(def) {
    if (!def || !Array.isArray(def.parts) || def.parts.length === 0) return { def, dropped: 0 };
    const groups = findConnectedGroups(def.parts, new Set());
    if (groups.length <= 1) return { def, dropped: 0 };
    let best = groups[0];
    for (const g of groups) {
        const bestCap = best.some(p => p.type === 'capsule');
        const gCap = g.some(p => p.type === 'capsule');
        if (gCap && !bestCap) best = g;
        else if (gCap === bestCap && g.length > best.length) best = g;
    }
    return { def: { version: def.version, name: def.name, parts: best },
             dropped: def.parts.length - best.length };
}

// 把当前飞船按「还连在一起的部件」拆成若干航天器
// 返回新产生的那些（不含仍然操控中的那艘）
function splitVessel(axial) {
    const groups = findConnectedGroups(getShipDef().parts, allDead());
    // 先捕获被切断部件的对象引用（此刻 getShipDef() 里还有它们；
    // 主分支重设 getShipDef() 后就只能靠这里的引用找回）
    const severedParts = getShipDef().parts.filter(p => getSevered().has(p.id));
    if (groups.length <= 1) return [];

    // 挑出有控制舱的那组当主角；没有就挑最大的那组
    let mainIdx = groups.findIndex(g => g.some(p => p.type === 'capsule'));
    if (mainIdx < 0) {
        let best = 0;
        groups.forEach((g, i) => { if (g.length > groups[best].length) best = i; });
        mainIdx = best;
    }

    const born = [];
    // 主段会在循环中途替换 getSpec()、挪动 rocket，先存住「分离前整船」的
    // 质心 / 中轴 / 底面 / 原点，给摆放公式用
    const prevCom = { x: getSpec().com.x, y: getSpec().com.y };
    const oldCx = getSpec().centerX;
    const oldMaxY = getSpec().box.maxY;
    const originX = rocket.x, originY = rocket.y;
    groups.forEach((g, i) => {
        if (i === mainIdx) {
            // 主控那截：留在 rocket 里继续用
            assignShipDefRef({ version: 1, name: getShipDef().name, parts: g });
            assignSpecRef(shipSpec(getShipDef()));
            invalidateShipCache();
            // 锚点跟着新质心挪，主段部件才不会跳位（推导同下方 born 分支）
            {
                const dXm = (getSpec().centerX - oldCx) * PART_PX;
                const dYm = (oldMaxY - getSpec().box.maxY) * PART_PX;
                const oXm = getSpec().com.x - prevCom.x + dXm;
                const oYm = getSpec().com.y - prevCom.y + dYm;
                const am = (rocket.angle - 90) * Math.PI / 180;
                rocket.x += oXm * Math.cos(am) - oYm * Math.sin(am);
                rocket.y += oXm * Math.sin(am) + oYm * Math.cos(am);
            }
            // 燃料按箱存储：分离后各截带走自己格子里的油箱和油，
            // 无需重新归一（per-tank 模型天然正确）。
            // 同步更新登记在 getVessels() 里的主船记录
            for (const v of getVessels()) {
                if (v.id === getActiveId()) {
                    v.def = getShipDef();
                    v.spec = getSpec();
                }
            }
            return;
        }
        // 其它截：变成失控的航天器。
        // 摆放公式：要求分离瞬间每个部件的世界位置不变 ——
        //   v + R(l' - com2) = origin + R(l - prevCom)，其中 l' = l - (Δx,Δy)，
        //   Δx = (cx新 - cx老)·P，Δy = (maxY老 - maxY新)·P（同一部件在两套
        //   本地坐标里的差，对整组恒定）。解出
        //   v = origin + R( com2 - prevCom + (Δx, Δy) )。
        // 旧实现只算了水平 offX、offY 算了没用，各截全叠在主段原点附近。
        const spec = shipSpec({ version: 1, parts: g });
        const dX = (spec.centerX - oldCx) * PART_PX;
        const dY = (oldMaxY - spec.box.maxY) * PART_PX;
        const offX = spec.com.x - prevCom.x + dX;
        const offY = spec.com.y - prevCom.y + dY;
        const a = (rocket.angle - 90) * Math.PI / 180;
        const wx = originX + offX * Math.cos(a) - offY * Math.sin(a);
        const wy = originY + offX * Math.sin(a) + offY * Math.cos(a);
        const v = makeVessel(g, wx, wy, rocket.vx, rocket.vy, rocket.angle, phys.partsRatio(g));
        // 带伤分离：血量/温度从主船表按 id 切过去（旧实现满血复活）
        for (const p of g) {
            if (getPartHP()[p.id] !== undefined) v.hp[p.id] = getPartHP()[p.id];
            if (getPartTemp()[p.id] !== undefined) v.temp[p.id] = getPartTemp()[p.id];
        }
        v.def.name = '残骸 ' + v.id.slice(1);
        v.spin = (Math.random() - 0.5) * 40;   // 爆炸冲量 → 随机翻滚
        // 伞状态跟着部件走到对应截
        for (const p of g) {
            if (getChuteStates()[p.id] !== undefined) v.chutes[p.id] = getChuteStates()[p.id];
        }
        getVessels().push(v);
        born.push(v);
    });

    // 分离本身给两边一点推开的力
    if (axial) {
        // 分离器分级：沿船体轴向确定性分离——下级向船尾抛出，主机反冲。
        // 轴向冲量是分级手感的灵魂：干净、可控、不翻滚。
        const a = (rocket.angle - 90) * Math.PI / 180;
        const downX = -Math.sin(a), downY = Math.cos(a);
        rocket.vx -= downX * 3;
        rocket.vy -= downY * 3;
        for (const v of born) {
            v.vx += downX * 12;
            v.vy += downY * 12;
            v.spin = (Math.random() - 0.5) * 15;
        }
    } else {
        const push = 30;
        rocket.vx += (Math.random() - 0.5) * push;
        rocket.vy += (Math.random() - 0.5) * push;
        for (const v of born) {
            v.vx -= (Math.random() - 0.5) * push;
            v.vy -= (Math.random() - 0.5) * push;
        }
    }

    toast({
        title: '结 构 分 离',
        name: '飞船断成 ' + groups.length + ' 截',
        desc: born.length + ' 截失控，只有带控制舱的那截能操控',
    });
    // getSevered()（分离器切断）的部件不在任何组里——重新挂到相邻的 born 截，
    // 并带走自己的伞状态。分离器本体跟着被抛的那一级走。
    const orphans = severedParts;
    for (const op of orphans) {
        const ot = PART_TYPES[op.type];
        const home = born.find(v => v.def.parts.some(q => {
            const qt = PART_TYPES[q.type];
            return op.x <= q.x + qt.w + 1 && op.x + ot.w >= q.x - 1 &&
                   op.y <= q.y + qt.h + 1 && op.y + ot.h >= q.y - 1;
        })) || born[0];
        if (home) {
            home.def.parts.push(op);
            home.spec = shipSpec(home.def);
            home.hp[op.id] = home.hp[op.id] || (PART_HP[op.type] || 80);
            home.temp[op.id] = home.temp[op.id] || AMBIENT_TEMP;
            if (getChuteStates()[op.id] !== undefined) home.chutes[op.id] = getChuteStates()[op.id];
        }
        getSevered().delete(op.id);
    }
    invalidateShipCache();
    setLastComFuel(-1);

    unlock('split_vessel');
    if (getVessels().length >= 3) unlock('derelict_keeper');
    return born;
}

// ==================== 切换操控（多飞船核心）====================
// 把目标航天器提升为主视图，当前主船降级为世界里可接管的船。
// getMainView() 是「模块级船位」的门面（getter 跟随模块变量）——
// 所以接管 = 把目标的状态换入船位，成本极低且所有 HUD/存档自动正确。
function activateVessel(id) {
    if (!id || id === getActiveId()) return false;
    const target = getVessels().find(v => v.id === id);
    if (!target) return false;
    if (!vesselHasCapsule(target)) {
        toast({
            title: '无 法 接 管',
            name: '这艘船没有能用的控制舱',
            desc: '只有带控制舱的航天器可以操控',
        });
        return false;
    }
    // 1) 旧主船降级：把主视图当前状态物化成一个残骸对象（带伤原样带出）
    const old = makeVessel(getShipDef().parts, rocket.x, rocket.y,
                           rocket.vx, rocket.vy, rocket.angle, rocket.fuel);
    old.hp = getPartHP();
    old.temp = getPartTemp();
    old.dead = getDestroyed();
    old.def = getShipDef();
    old.spec = getSpec();
    old.def.name = getShipDef().name || '旧船';
    old.throttle = rocket.throttle;
    old.state = rocket.state === 'firing' ? 'idle' : rocket.state;
    old.landed = rocket.landed;
    old.heat = rocket.heat || 0;
    old._impactCooldown = 0;
    old._impactBudget = {};
    old.chutes = getChuteStates();   // 旧船的伞状态跟着船走
    const idx = getVessels().indexOf(getMainView());
    if (idx >= 0) getVessels()[idx] = old; else getVessels().push(old);
    // 2) 目标状态换入船位
    assignShipDefRef(target.def);
    assignSpecRef(target.spec);
    assignPartHPRef(target.hp);
    assignPartTempRef(target.temp);
    assignDestroyedRef(target.dead);
    rocket.x = target.x; rocket.y = target.y;
    rocket.vx = target.vx; rocket.vy = target.vy;
    rocket.angle = target.angle;
    rocket.fuel = phys.partsRatio(target.def.parts);   // 接管目标的燃料比
    rocket.throttle = target.throttle;
    rocket.state = target.state === 'firing' ? 'idle' : target.state;
    rocket.landed = target.landed;
    rocket.heat = target.heat || 0;
    assignChuteStatesRef(target.chutes || {});   // 接管目标的伞状态
    // 3) 目标槽位换回主视图：getMainView() 必须留在 getVessels() 里
    //    （船-船碰撞、状态上报都遍历 getVessels()；invariant：列表里
    //    恒有且仅有一个 getMainView() 条目，id = getActiveId()）
    const tIdx = getVessels().indexOf(target);
    if (tIdx >= 0) getVessels()[tIdx] = getMainView();
    setLastComFuel(-1);
    invalidateShipCache();
    phys.resetImpactBudget();
    resetInterp();
    toast({
        title: '切 换 操 控',
        name: getShipDef().name || '已接管航天器',
        desc: '按 V 可在航天器之间切换',
    });
    return true;
}

function cycleVessel() {
    const curIdx = getVessels().findIndex(v => v.id === getActiveId());
    for (let i = 1; i <= getVessels().length; i++) {
        const v = getVessels()[(curIdx + i) % getVessels().length];
        if (v.id !== getActiveId() && vesselHasCapsule(v)) {
            activateVessel(v.id);
            return;
        }
    }
    toast({
        title: '没 有 其 他 船',
        name: '没有可接管的航天器',
        desc: '只有带控制舱的船可以接管（炸断船体可获得多截）',
    });
}

// ==================== 分级系统（KSP 式）====================
// 分级 = 一组待触发动作（切断分离器 / 展开该级降落伞）。
// 自动规则：分离器按 y 升序（自底向上）= 第 0..n-1 级；
// 降落伞默认属于「所在段 +1」级（段被抛离后下一回合开伞）。
// 造船厂可为每个动作部件指定 stage 覆盖默认值。
function stageOf(part) {
    if (typeof part.stage === 'number') return part.stage;
    const decs = getShipDef().parts
        .filter(p => p.type === 'decoupler' && !getDestroyed().has(p.id) && !getSevered().has(p.id))
        .sort((a, b) => b.y - a.y);   // 底级先抛（分级惯例）：y 最大的分离器 = 第 0 级
    if (part.type === 'decoupler') return decs.indexOf(part);
    // 降落伞：所在段 = 比它位置低的分离器数量；开伞排在下一段
    return Math.min(decs.filter(d => d.y < part.y).length, decs.length);
}

function computeStageActions() {
    const list = [];
    for (const p of getShipDef().parts) {
        if (getDestroyed().has(p.id) || getSevered().has(p.id)) continue;
        if (p.type === 'decoupler') list.push({ stage: stageOf(p), kind: 'sever', part: p });
        else if (p.type === 'chute') list.push({ stage: stageOf(p), kind: 'chute', part: p });
    }
    list.sort((a, b) => a.stage - b.stage);
    return list;
}

function stagePending(a) {
    if (a.kind === 'sever') return !getSevered().has(a.part.id);
    return chuteStateOfFn(a.part.id) === 'packed';
}

function activateNextStage() {
    const acts = computeStageActions().filter(stagePending);
    if (acts.length === 0) {
        toast({ title: '没 有 分 级', name: '所有分级已用尽', desc: '分离器/降落伞都已动作完毕' });
        return;
    }
    const stage = acts[0].stage;
    const batch = acts.filter(a => a.stage === stage);
    const before = getVessels().length;
    for (const a of batch) {
        if (a.kind === 'sever') {
            getSevered().add(a.part.id);
        } else {
            getChuteStates()[a.part.id] = 'open';
        }
    }
    checkSeparation(true);                 // 轴向分离（若有截断）
    if (getVessels().length === before) {
        detachSeveredParts();              // 没切断任何东西 → 侧挂/末端分离器整根脱离
    }
    unlock('first_staging');
    if (getVessels().length > before && hasWorkingEngine() && phys.totalCap() === 0) {
        toast({
            title: '警 告',
            name: '上面级没有燃料箱',
            desc: '分离后发动机无法点火——上面级需要自己的油箱',
        });
    }
    const names = batch.map(a => a.kind === 'sever' ? '分离' : '开伞').join(' + ');
    toast({
        title: '激 活 分 级 ' + (stage + 1),
        name: names,
        desc: '剩余分级 ' + computeStageActions().filter(stagePending).length + ' 个',
    });
}

function detachSeveredParts() {
    const loose = getShipDef().parts.filter(p => getSevered().has(p.id));
    if (loose.length === 0) return;
    getShipDef().parts = getShipDef().parts.filter(p => !getSevered().has(p.id));
    assignSpecRef(shipSpec(getShipDef()));
    const v = makeVessel(loose, rocket.x, rocket.y, rocket.vx, rocket.vy, rocket.angle, phys.partsRatio(loose));
    v.def.name = '分离器';
    // 沿「部件相对船体质心的方向」弹开
    const P = PART_PX;
    const ty = PART_TYPES[loose[0].type];
    const cxL = (loose[0].x + ty.w / 2 - getSpec().centerX) * P;
    const cyL = (getSpec().box.maxY - (loose[0].y + ty.h / 2)) * P;
    const a = (rocket.angle - 90) * Math.PI / 180;
    const wx = rocket.x + (cxL - getSpec().com.x) * Math.cos(a) - (cyL - getSpec().com.y) * Math.sin(a);
    const wy = rocket.y + (cxL - getSpec().com.x) * Math.sin(a) + (cyL - getSpec().com.y) * Math.cos(a);
    v.x = wx; v.y = wy;
    const ddx = wx - rocket.x, ddy = wy - rocket.y;
    const dl = Math.hypot(ddx, ddy) || 1;
    v.vx = rocket.vx + (ddx / dl) * 10;
    v.vy = rocket.vy + (ddy / dl) * 10;
    for (const p of loose) getSevered().delete(p.id);
    invalidateShipCache();
    setLastComFuel(-1);
    getVessels().push(v);
}

// 失控航天器：走**和玩家船同一套**物理（引力/大气阻力/撞击损伤/再入加热）
// 以前残骸只有引力和阻力，于是「残骸永远不会被烧毁、不会掉血」，
// 和玩家船形成两套逻辑 —— 这就是各种不一致的根源。
function updateDerelicts(dt) {
    for (const v of getVessels()) {
        if (v.id === getActiveId()) continue;

        // 冷却计时（和主船同一套机制）
        if (v._impactCooldown > 0) v._impactCooldown -= dt;

        // 再入加热 —— 残骸也会被烧毁
        phys.updateHeat(dt, v);

        // 自旋：分离/撞击带来的翻滚（着陆后停转）
        if (v.landed) {
            if (v.spin) v.spin = 0;
        } else if (v.spin) {
            v.angle = ((v.angle + v.spin * dt) % 360 + 360) % 360;
        }

        if (v.landed) continue;

        // 引力
        const g = gravityAt(v.x, v.y);
        v.vx += g.ax * dt;
        v.vy += g.ay * dt;

        // 大气阻力
        const dens = atmosphereDensity(v.x, v.y);
        if (dens > 0) {
            const sp = Math.hypot(v.vx, v.vy);
            if (sp > 1) {
                const drag = DRAG_COEF * dens * sp * sp;
                v.vx -= (v.vx / sp) * drag * dt;
                v.vy -= (v.vy / sp) * drag * dt;
            }
        }

        v.x += v.vx * dt;
        v.y += v.vy * dt;

        // 撞地：和主船一样的处理 —— 推出地面、分解速度、算撞击损伤
        const hit = lowestCollisionPointFor(v, v.angle);
        if (hit && hit.dist > 0 && hit.dist < hit.ground) {
            const push = hit.ground - hit.dist;
            const ux = (hit.world.x - planet.x) / hit.dist;
            const uy = (hit.world.y - planet.y) / hit.dist;
            v.x += ux * push;
            v.y += uy * push;

            const nx = -ux, ny = -uy;
            const intoGround = v.vx * nx + v.vy * ny;
            const slideX = v.vx - intoGround * nx;
            const slideY = v.vy - intoGround * ny;

            // 撞击损伤 —— 残骸也会被撞坏
            if (intoGround > DAMAGE_SPEED) {
                phys.applyImpact(intoGround, v);
            }

            if (intoGround > LANDING_SPEED) {
                // 弹一下
                const bounce = intoGround * 0.28;
                v.vx = slideX * GROUND_FRICTION - nx * bounce;
                v.vy = slideY * GROUND_FRICTION - ny * bounce;
            } else {
                // 停下
                v.vx = slideX * GROUND_FRICTION;
                v.vy = slideY * GROUND_FRICTION;
                if (Math.hypot(v.vx, v.vy) < 12) {
                    v.vx = 0; v.vy = 0; v.landed = true;
                }
            }
        }
    }
}

// ==================== 船-船碰撞 ====================
// 主船与残骸、残骸互相之间：包围球粗检 → 沿质心连线推开（按质量分配）
// → 法向动量交换（恢复系数 0.3）→ 相对速度够大时双方掉血/翻滚。
// 以前飞船互相穿过 —— 多飞船没有物理存在感的一大来源。
function collideVessels() {
    for (let i = 0; i < getVessels().length; i++) {
        for (let j = i + 1; j < getVessels().length; j++) {
            const va = getVessels()[i], vb = getVessels()[j];
            // 【不跳过 landed】两艘都停在地上时也要判定碰撞 ——
            //   否则飞船 1 和 2 都在地面上，靠在一起/对撞都毫无反应
            //   （玩家把两艘船停一起会直接穿模）。
            const ra = Math.max(va.spec.width, va.spec.height) * 0.55;
            const rb = Math.max(vb.spec.width, vb.spec.height) * 0.55;
            const dx = vb.x - va.x, dy = vb.y - va.y;
            const dist = Math.hypot(dx, dy) || 0.001;
            if (dist >= ra + rb) continue;
            const nx = dx / dist, ny = dy / dist;
            const ma = Math.max(1, vesselMass(va).total);
            const mb = Math.max(1, vesselMass(vb).total);
            // 推开重叠（重的一方少动）
            const overlap = (ra + rb) - dist;
            va.x -= nx * overlap * (mb / (ma + mb));
            va.y -= ny * overlap * (mb / (ma + mb));
            vb.x += nx * overlap * (ma / (ma + mb));
            vb.y += ny * overlap * (ma / (ma + mb));
            // 法向冲量（只在相互接近时）
            const rv = (vb.vx - va.vx) * nx + (vb.vy - va.vy) * ny;
            if (rv < 0) {
                const e = 0.3;
                const j = -(1 + e) * rv / (1 / ma + 1 / mb);
                va.vx -= (nx * j) / ma;
                va.vy -= (ny * j) / ma;
                vb.vx += (nx * j) / mb;
                vb.vy += (ny * j) / mb;
                // 着陆的船被撞醒
                if (j / ma > 5) va.landed = false;
                if (j / mb > 5) vb.landed = false;
                // 自旋扰动（主船姿态归玩家管）
                if (!va.isMain) va.spin = Math.max(-360, Math.min(360, (va.spin || 0) + (Math.random() - 0.5) * (-rv) * 0.1));
                if (!vb.isMain) vb.spin = Math.max(-360, Math.min(360, (vb.spin || 0) + (Math.random() - 0.5) * (-rv) * 0.1));
                // 相对速度够大 → 双方掉血
                if (-rv > DAMAGE_SPEED) {
                    phys.applyImpact(-rv, va);
                    phys.applyImpact(-rv, vb);
                }
            }
        }
    }
}

function lowestCollisionPointFor(v, angleDeg) {
    let best = null, bestD = Infinity;
    for (const p of v.spec.corners) {
        const a = (angleDeg - 90) * Math.PI / 180;
        const rx = p.x - v.spec.com.x, ry = p.y - v.spec.com.y;
        const wx = v.x + rx * Math.cos(a) - ry * Math.sin(a);
        const wy = v.y + rx * Math.sin(a) + ry * Math.cos(a);
        const dx = wx - planet.x, dy = wy - planet.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < bestD) { bestD = d; best = { local: p, world: { x: wx, y: wy }, dist: d }; }
    }
    if (best) {
        // 【地形碰撞】必须和主船的 lowestCollisionPoint 同一套口径：
        // 把「该方向上的地表半径」附在结果上，调用方用 hit.ground 判撞地。
        // 缺这两行的旧版让 hit.ground === undefined，`hit.dist < hit.ground`
        // 恒为 false —— 残骸/多船的撞地分支整体成了死代码，残骸直接穿进星球。
        best.ground = groundRadiusAtWorld(best.world.x, best.world.y);
        best.intoGround = best.dist - best.ground;   // <0 表示已经陷进地里
    }
    return best;
}

function alivePartCount() { return shipInfo().alive; }

function hasWorkingEngine() { return shipInfo().engine > 0; }

function hasWorkingCapsule() { return shipInfo().capsule > 0; }
    return {
        invalidateShipCache, rebuildShipCache, shipInfo,
        bindMainView, makeVessel, vesselHasCapsule, vesselHasEngine,
        vesselAliveParts, vesselMass, vesselControllable, initPartHP,
        allDead, checkSeparation, updateDebris, respawnOnGround,
        setShipDef, archiveCurrentShip,
        shipPartsSig, findConnectedGroups, sanitizeShipDef, splitVessel,
        activateVessel, cycleVessel, stageOf, computeStageActions,
        stagePending, activateNextStage, detachSeveredParts,
        updateDerelicts, collideVessels, lowestCollisionPointFor,
        alivePartCount, hasWorkingEngine, hasWorkingCapsule,
    };
}
