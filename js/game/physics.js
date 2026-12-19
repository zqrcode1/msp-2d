// ==================== 物理：燃料 / 质量 / 推力 / 热 / 撞击 ====================
//
// 【为什么用工厂函数而不是直接 export】
//   这些函数要从闭包里读 rocket / shipDef / partHP / destroyed / SPEC 等
//   模块级可变状态。main.js 里那些是 `let`（会被整体重新赋值），
//   没法作为固定引用传进来。
//
//   所以：main.js 调用 makePhysics(deps)，把「读状态的方法」注入进来。
//   这些函数搬出去后，main.js 只留一行 `const phys = makePhysics({...})`。
//
// 【依赖清单】
//   rocket        主船物理量（对象引用，字段会变，但引用不变）
//   getShipDef()  取当前船定义
//   getSpec()     取当前船质心/包围盒
//   getPartHP()   取部件血量表
//   getPartTemp() 取部件温度表
//   getDestroyed()取已毁部件 Set
//   getMainView() 取主船视图（和残骸同形状）
//   toast(obj)    弹横幅
//   invalidateShipCache()  部件损毁后让渲染缓存失效

import { PART_TYPES, PART_PX } from '../ship/partTypes.js';
import {
    PART_HP, DAMAGE_SPEED, DESTROY_SPEED,
    HEAT_LIMIT, HEAT_COOL_RATE, AMBIENT_TEMP,
    REENTRY_SPEED, DIST_M_PER_PX, SURFACE_GRAVITY_MS2,
} from '../core/constants.js';
import { fmtSpeed } from '../core/format.js';
import { atmosphereDensity, planet } from '../world/planet.js';

// ==================== 依赖注入 ====================
// 【为什么要注入而不是直接 import】
//   这些函数要读写 main.js 的模块级 let 变量（shipDef / SPEC / partHP / destroyed…）。
//   那些变量会被整体重新赋值（换船 / 读档 / 分离），不能作为固定引用传进来。
//
//   所以 main.js 把「读/写它们的方法」注入进来：
//     读：getShipDef() / getSpec() / getPartHP() …
//     写：setShipDef(v) / setPartHP(v) …（换船时才调用）
//
//   另外几个「副作用」（弹横幅、让缓存失效、触发分离检查）也是注入的，
//   这样 physics.js 不需要知道 UI 和船体结构怎么实现。

export function makePhysics(deps) {
    const {
        // —— 主船物理量（对象引用，字段变但引用不变）
        rocket,
        // —— 船体状态的读写器
        getShipDef, getSpec, getPartHP, getPartTemp, getDestroyed, getSevered,
        getMainView, getVessels, getDebris, getImpactBudget, setImpactBudget,
        // —— 统计（读写）
        addWrecked, addHeatWrecked,
        // —— 副作用
        toast, unlock, invalidateShipCache,
        bubbleUp,          // 部件炸掉后触发分级检查
        shipInfoFn,        // 船体摘要（窗口高度等）
        alivePartCountFn,
        hasWorkingCapsuleFn,
        surfaceAltPxFn,    // 离地高度
        engineOn,          // 这台发动机是否在工作（右键可单独关掉）
    } = deps;

// 每个燃料箱部件自带油量 p.fuel（0~容量）。发动机抽全船所有油箱
//（等比消耗，油门手感不变）；分离时各段带走自己格子里的油箱和油——
// 上面级没放油箱就没油烧（分级火箭的物理约束，与 KSP 一致）。
function tankFuel(p) {
    return (p.fuel !== undefined) ? p.fuel : (PART_TYPES[p.type] ? PART_TYPES[p.type].fuel : 0);
}

function aliveTanks() {
    return getShipDef().parts.filter(p => p.type === 'tank' && !getDestroyed().has(p.id) && !getSevered().has(p.id));
}

function totalFuel() {
    return aliveTanks().reduce((s, p) => s + tankFuel(p), 0);
}

function totalCap() {
    return aliveTanks().reduce((s, p) => s + (PART_TYPES[p.type].fuel || 0), 0);
}

function totalRatio() {
    const c = totalCap();
    return c > 0 ? Math.max(0, Math.min(1, totalFuel() / c)) : 0;
}

function drainFuel(frac) {
    for (const p of aliveTanks()) {
        const t = PART_TYPES[p.type];
        p.fuel = Math.max(0, tankFuel(p) - frac * t.fuel);
    }
}

function setFuelRatio(r) {
    for (const p of aliveTanks()) {
        p.fuel = Math.max(0, Math.min(1, r)) * PART_TYPES[p.type].fuel;
    }
}

function partsRatio(parts) {
    let f = 0, c = 0;
    for (const p of parts) {
        const t = PART_TYPES[p.type];
        if (!t || t.fuel <= 0) continue;
        f += tankFuel(p); c += t.fuel;
    }
    return c > 0 ? f / c : 0;
}

function shipMass() {
    let m = 0;
    for (const p of getShipDef().parts) {
        if (getDestroyed().has(p.id) || getSevered().has(p.id)) continue;
        const t = PART_TYPES[p.type];
        if (!t) continue;
        m += t.mass + tankFuel(p);
    }
    return m;
}

function thrustAccel(throttle) {
    const m = shipMass();
    if (m <= 0) return 0;
    // 【逐台开关】推力按「还在工作的发动机」累加，不再用 shipInfo().thrust
    //   —— 因为 shipInfo 里把所有发动机的推力加在一起，没法表达
    //   「这台关了、那台还开着」。
    //   右键点发动机就是改 engineStates[partId]。
    let thrust = 0;
    for (const p of getShipDef().parts) {
        if (p.type !== 'engine') continue;
        if (getDestroyed().has(p.id) || getSevered().has(p.id)) continue;
        if (!engineOn(p)) continue;          // 被手动关掉的
        const t = PART_TYPES[p.type];
        if (!t) continue;
        thrust += t.thrust;
    }
    return thrust * Math.max(0, Math.min(1, throttle)) / m;
}

function initPartTemp() {
    const t = {};
    for (const p of getShipDef().parts) t[p.id] = AMBIENT_TEMP;
    return t;
}

// 冲击加热：算每个部件"迎着气流"的程度（0~1）
// 迎风面 = 部件中心相对飞船质心、在速度反方向上的投影
// 迎风程度：部件在速度方向上越靠前，受热越多（同样支持任意船体）
function partWindExposure(p, v) {
    v = v || getMainView();
    const t = PART_TYPES[p.type];
    if (!t) return 0;
    const P = PART_PX;
    const spec = v.spec;
    const cx = (p.x + t.w / 2 - spec.centerX) * P - spec.com.x;
    const cy = (spec.box.maxY - (p.y + t.h / 2)) * P - spec.com.y;
    const a = (v.angle - 90) * Math.PI / 180;
    const wx = cx * Math.cos(a) - cy * Math.sin(a);
    const wy = cx * Math.sin(a) + cy * Math.cos(a);
    const sp = Math.hypot(v.vx, v.vy);
    if (sp < 1) return 0;
    const ux = v.vx / sp, uy = v.vy / sp;
    const proj = (wx * ux + wy * uy);
    const half = Math.max(spec.width, spec.height) / 2 || 1;
    return Math.max(0, Math.min(1, 0.5 + proj / (half * 2)));
}

// 每帧更新温度
// 再入加热：对任意船体都适用
function updateHeat(dt, v) {
    v = v || getMainView();
    const dens = atmosphereDensity(v.x, v.y);
    const sp = Math.hypot(v.vx, v.vy);

    // 必须「朝地面冲」才算再入加热 —— 否则垂直起飞也会被当成再入
    const rx = v.x - planet.x, ry = v.y - planet.y;
    const r = Math.hypot(rx, ry) || 1;
    const radialSpeed = (v.vx * rx + v.vy * ry) / r;
    const divingIn = radialSpeed < -20;

    const hot = dens > 0.01 && sp > REENTRY_SPEED && divingIn;
    if (v.isMain && dens > 0.05 && sp > 400 && divingIn) unlock('meteor');
    let blew = 0;

    for (const p of v.def.parts) {
        if (v.dead.has(p.id)) continue;
        if (hot) {
            const expo = partWindExposure(p, v);
            const over = sp - REENTRY_SPEED;
            // 系数 3e-4：1500 m/s 再入时约 147 °/s，燃料箱(260°C)撑约 1.7 秒，
            // 返回舱(900°C)能撑到最后 —— 和 README 里说的「燃料箱最先烧穿」一致。
            const rate = over * over * 3e-4 * dens * (0.25 + expo * 1.6);
            v.temp[p.id] += rate * dt;
        } else {
            const d = v.temp[p.id] - AMBIENT_TEMP;
            if (d > 0) v.temp[p.id] -= Math.min(d, HEAT_COOL_RATE * dt);
        }
        const limit = HEAT_LIMIT[p.type] || 800;
        if (v.temp[p.id] >= limit) {
            v.dead.add(p.id);
            blowUpPart(p, v);
            invalidateShipCache();
            blew++;
        }
    }
    // 主船才有成就和提示，残骸静默烧毁
    if (blew > 0 && v.isMain) {
        heatWrecked += blew;
        unlock('burned_up');
        bubbleUp();
        const others = v.def.parts.filter(p => p.type !== 'capsule');
        if (others.length > 0 &&
            others.every(p => v.dead.has(p.id)) &&
            hasWorkingCapsuleFn()) {
            unlock('capsule_survives');
        }
        toast({
            title: '再 入 警 报',
            name: blew + ' 个部件因高温解体',
            desc: '还有 ' + alivePartCountFn() + ' / ' + v.def.parts.length + ' 个部件完好',
        });
    }
    return blew;
}

function hottestPart() {
    let best = null, bestT = -1;
    for (const p of getShipDef().parts) {
        if (getDestroyed().has(p.id)) continue;
        const t = getPartTemp()[p.id] || 0;
        if (t > bestT) { bestT = t; best = p; }
    }
    if (!best) return null;
    return { part: best, temp: bestT, limit: HEAT_LIMIT[best.type] || 800 };
}

// HUD 上那行大气状态文字
// 大气状态文字。
// 大气改成指数衰减后，不再有「内 / 外」这种硬边界 ——
// 所以改成显示**密度等级**，玩家能看到阻力是渐渐消失的。
function atmoStatusText() {
    const alt = surfaceAltPxFn();   // 量到船底，和 HUD 一致
    const d = atmosphereDensity(rocket.x, rocket.y);
    const pct = d * 100;
    const altKm = (alt * DIST_M_PER_PX / 1000);

    if (d <= 0.0005) return '真空（无阻力）🌌';

    // 按密度给个直观的描述
    let label;
    if (pct >= 70) label = '稠密';
    else if (pct >= 30) label = '稀薄';
    else if (pct >= 8) label = '很稀薄';
    else if (pct >= 2) label = '接近真空';
    else label = '几乎真空';

    return `大气 ${label}（密度 ${pct < 1 ? pct.toFixed(1) : Math.round(pct)}%，高度 ${altKm < 10 ? altKm.toFixed(1) : Math.round(altKm)} km）`;
}

function resetImpactBudget() {
    setImpactBudget({});
    const budget = getImpactBudget();
    for (const p of getShipDef().parts) budget[p.id] = 0;
    // 现在撞击伤害实际用的是「每艘船自己的」_impactBudget / _impactCooldown
    // （见 applyImpact）。上面这个旧的 getImpactBudget() 已经没人用了，
    // 所以这里必须把统一视图那份也清掉 ——
    // 否则配额一辈子不清零，攒满之后部件就永久免疫，船又撞不坏了。
    if (getMainView()) {
        getMainView()._impactBudget = {};
        getMainView()._impactCooldown = 0;
    }
}

// 撞击时，每个部件离「撞到地面的那个点」有多近（0 = 最远，1 = 正撞）
// v 可以是玩家船（getMainView()）也可以是任何一艘残骸 —— 同一套算法。
function impactExposure(p, v) {
    v = v || getMainView();
    const t = PART_TYPES[p.type];
    if (!t) return 1;
    const P = PART_PX;
    const spec = v.spec;
    const cx = (p.x + t.w / 2 - spec.centerX) * P - spec.com.x;
    const cy = (spec.box.maxY - (p.y + t.h / 2)) * P - spec.com.y;
    const a = (v.angle - 90) * Math.PI / 180;
    const wx = v.x + cx * Math.cos(a) - cy * Math.sin(a);
    const wy = v.y + cx * Math.sin(a) + cy * Math.cos(a);
    const dx = planet.x - v.x, dy = planet.y - v.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const proj = (wx - v.x) * ux + (wy - v.y) * uy;
    const reach = Math.max(spec.width, spec.height) / 2 || 1;
    return Math.max(0, Math.min(1, 0.5 + proj / (reach * 2)));
}

function applyImpact(speed, v) {
    v = v || getMainView();
    if (speed < DAMAGE_SPEED) return 0;
    // 冷却按「每艘船」各算各的
    if (!v._impactCooldown) v._impactCooldown = 0;
    if (v._impactCooldown > 0) return 0;
    v._impactCooldown = 0.35;

    const over = speed - DAMAGE_SPEED;
    const dmg = over * 0.18;
    if (!v._impactBudget) v._impactBudget = {};

    let blew = 0;
    let instantKillId = null;
    if (speed > DESTROY_SPEED) {
        let best = null, bestExpo = -1;
        for (const p of v.def.parts) {
            if (v.dead.has(p.id)) continue;
            const e = impactExposure(p, v);
            if (e > bestExpo) { bestExpo = e; best = p; }
        }
        if (best) instantKillId = best.id;
    }

    for (const p of v.def.parts) {
        if (v.dead.has(p.id)) continue;
        const expo = impactExposure(p, v);
        const share = 0.15 + expo * 1.7;
        const room = Math.max(0, (PART_HP[p.type] || 100) * 2.5 - (v._impactBudget[p.id] || 0));
        const real = Math.min(dmg * share, room);
        v._impactBudget[p.id] = (v._impactBudget[p.id] || 0) + real;
        v.hp[p.id] -= real;
        if (p.id === instantKillId || v.hp[p.id] <= 0) {
            v.dead.add(p.id);
            blowUpPart(p, v);
            invalidateShipCache();
            blew++;
        }
    }
    if (v.isMain && blew > 0) addWrecked(blew);
    // 非主船的残骸：撞击带来随机翻滚（主船姿态由玩家控制，不在此干预）
    if (!v.isMain) {
        v.spin = Math.max(-360, Math.min(360, (v.spin || 0) + (Math.random() - 0.5) * speed * 0.06));
    }
    return blew;
}

function blowUpPart(p, v) {
    v = v || getMainView();
    const t = PART_TYPES[p.type];
    if (!t) return;

    // 燃料按箱存储：油箱被炸 = 它的油跟着箱子一起没了
    // （按箱独立，旧版「全船共享一个燃料池 + 按份额扣油」的结构已废除）。
    if (t.fuel > 0 && tankFuel(p) > 0) {
        if (v.isMain) {
            toast({
                title: '燃 料 损 失',
                name: `燃料箱炸了，损失 ${Math.round(tankFuel(p))} 单位油`,
                desc: '其余油箱的燃料不受影响',
            });
            rocket.fuel = totalRatio();   // 镜像
        }
    }
    // 碎片从「肇事船」的部件位置喷出：旧实现硬用主船的 getSpec()/rocket，
    // 残骸烧毁/撞毁时碎片会凭空出现在玩家船身上。
    const P = PART_PX;
    const cx = (p.x + t.w / 2 - v.spec.centerX) * P;
    const cy = (v.spec.box.maxY - (p.y + t.h / 2)) * P;
    const da = (v.angle - 90) * Math.PI / 180;
    const rx = cx - v.spec.com.x, ry = cy - v.spec.com.y;
    const world = {
        x: v.x + rx * Math.cos(da) - ry * Math.sin(da),
        y: v.y + rx * Math.sin(da) + ry * Math.cos(da),
    };
    for (let i = 0; i < 14; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = 40 + Math.random() * 160;
        getDebris().push({
            x: world.x, y: world.y,
            vx: v.vx + Math.cos(ang) * sp,
            vy: v.vy + Math.sin(ang) * sp,
            life: 1.6 + Math.random() * 1.4,
            size: 1.5 + Math.random() * 2.5,
            color: t.body,
        });
    }
}
    return {
        tankFuel, aliveTanks, totalFuel, totalCap, totalRatio,
        drainFuel, setFuelRatio, partsRatio, shipMass, thrustAccel,
        initPartTemp, partWindExposure, updateHeat, hottestPart,
        atmoStatusText, resetImpactBudget, impactExposure, applyImpact, blowUpPart,
    };
}
