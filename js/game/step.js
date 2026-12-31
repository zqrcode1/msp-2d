// ==================== 物理步进（每 1/60 秒一次）====================
//
// 【职责】
//   游戏最核心的一个函数：一次固定步长的物理推进。
//   输入处理 -> 推力/重力/阻力 -> 再入热 -> 碰撞 -> 分离检查 -> 网络同步
//
// 【为什么单独成文件】
//   它是 main.js 里最长的一个函数（388 行），而且依赖 34 个外部函数。
//   拆出来后 main.js 的 gameLoopInner 只剩「累加器 + 调用 + 插值」。
//
// 【依赖注入】
//   34 个依赖全部注入。这些函数分散在 vessel / physics / 渲染 / UI 各模块，
//   step.js 只负责「按正确顺序调用它们」，不关心实现。

import {
    FIXED_DT, ROTATE_SPEED, THROTTLE_RATE, THROTTLE_FINE_RATE,
    ZOOM_RATE_PER_SEC, FUEL_BURN_SECONDS, FUEL_FILL_RATE,
    M_PER_PX, PLANET_RADIUS_M, SURFACE_GRAVITY_MS2, G0_PX,
    LANDING_SPEED, DAMAGE_SPEED, DESTROY_SPEED,
    HEAT_LIMIT, HEAT_COOL_RATE, AMBIENT_TEMP,
    DRAG_COEF, REENTRY_SPEED, GROUND_FRICTION,
} from '../core/constants.js';
import { gravityAt, atmosphereDensity, planet } from '../world/planet.js';
import { shipCenterOfMass } from '../ship/shipSpec.js';
import { PART_TYPES, PART_PX } from '../ship/partTypes.js';
import { fmtSpeed, fmtDistance } from '../core/format.js';
import { settleMission, unlock } from '../ui/achievements.js';
import { groundRadiusAtWorld } from '../world/terrain.js';
import { resolveStationCollision } from '../world/station.js';

export function makeStep(deps) {
    const {
        rocket,
        getShipDef, getSpec, getPartHP, getPartTemp, getDestroyed, getSevered,
        getChuteStates, getVessels, getActiveId, getMainView, getDebris,
        getAccumulator, setAccumulator,
        getPaused, getNetMode, getKeys, getTimeScaleIdx, getLastLogTime, setLastLogTime,
        // —— vessel 模块
        alivePartCount, hasWorkingEngine, checkSeparation, updateDebris,
        updateDerelicts, collideVessels, lowestCollisionPoint,
        // —— physics 模块
        aliveChutes, aliveTanks, applyImpact, drainFuel, totalCap, totalFuel,
        totalRatio, tankFuel, thrustAccel, updateHeat,
        chuteStateOf,
        // —— main.js 里的
        shipPointWorld, shipTiltDeg, repackChuteIfLanded, zoomBy,
        isSpectator, timeScale,
        // —— 副作用
        toast, sendState, fetchState, applyRemoteWorld, resetInterp,
        updateToast,
        getChuteDragNow,
        getFuelMsgTimer,
        getImpactCooldown,
        getLastComFuel,
        getShipTotalLoss,
        getStats,
        setShipTotalLoss,
        setFuelMsgTimer,
        setChuteDragNow,
        setImpactCooldown,
        setLastComFuel,
        checkAchievements,
        onOrbit,   // 绕行一圈时回调（猫成员点评用）
        getEvaActive,   // 香草出舱了吗（出舱时方向键归猫，飞船不吃输入）
        onCrash,   // 飞船全毁时回调（猫成员点评用）
        shipInfo,
        toastPush, getChuteMinDensity,
        getChuteArea,
    } = deps;

function physicsStep(dt) {
    // 输入响应速率按真实时间：高倍时间加速下旋转/油门/加泄油不再被放大
    // 上百倍（旧实现 100x 下转一圈只要一帧，根本没法控制）。
    // 物理受力（引力/推力/阻力）仍按游戏时间走。
    const inputDt = dt / timeScale();
    // ==== 全毁锁定 ====
    // 一个活部件都不剩：船已是空壳。熄火、锁死全部操控，弹一次「任务失败」，
    // 按 R 修复重开。以前这里什么都不做 —— 玩家会开着一艘画不出来的
    // 「隐形船」继续飞、继续存档。
    const shipAlive = alivePartCount() > 0;
    if (shipAlive) {
        setShipTotalLoss(false);
    } else {
        rocket.state = 'idle';
        rocket.throttle = 0;
        if (!getShipTotalLoss()) {
            setShipTotalLoss(true);
            settleMission();   // 这一趟攒下的成就当场结算
            toastPush({
                title: '任 务 失 败',
                name: '航天器已完全损毁',
                desc: '按 R 修复飞船重新开始',
            });
            if (typeof onCrash === 'function') { try { onCrash(); } catch (e) {} }
        }
    }

    // 旋转放在最前面：停在地上也能先转好方向，再点火起飞
    const _evaOn = typeof getEvaActive === 'function' && getEvaActive();
    if (shipAlive && !_evaOn && getKeys().left) rocket.angle -= ROTATE_SPEED * inputDt;
    if (shipAlive && !_evaOn && getKeys().right) rocket.angle += ROTATE_SPEED * inputDt;
    rocket.angle = ((rocket.angle % 360) + 360) % 360;

    // 缩放：按住 [ / ] 持续缩放（和滚轮、双指捏合同一个 zoomBy）
    if (shipAlive && (getKeys().zoomIn || getKeys().zoomOut)) {
        const zoomFactor = Math.pow(1 + ZOOM_RATE_PER_SEC, dt);
        if (getKeys().zoomIn) zoomBy(zoomFactor);
        if (getKeys().zoomOut) zoomBy(1 / zoomFactor);
    }

    // 节流阀：按住 ↑/↓ 调油门，按住 Shift 变成微调
    const rate = getKeys().fine ? THROTTLE_FINE_RATE : THROTTLE_RATE;
    if (shipAlive && !_evaOn && getKeys().throttleUp) rocket.throttle = Math.min(1, rocket.throttle + rate * inputDt);
    if (shipAlive && !_evaOn && getKeys().throttleDown) rocket.throttle = Math.max(0, rocket.throttle - rate * inputDt);
    if (shipAlive && getKeys().fine && (getKeys().throttleUp || getKeys().throttleDown)) unlock('fine_tune');

    // 加油 / 卸油：只能停在星球上的时候做（在空中按只会提醒你）
    if (shipAlive && (getKeys().refuel || getKeys().dump)) {
        if (rocket.landed) {
            if (getKeys().refuel) {
                for (const p of aliveTanks()) {
                    const t = PART_TYPES[p.type];
                    p.fuel = Math.min(t.fuel, tankFuel(p) + FUEL_FILL_RATE * t.fuel * inputDt);
                }
                if (totalRatio() >= 0.999) unlock('refuel_full');
            }
            if (getKeys().dump) {
                const before = totalFuel();
                for (const p of aliveTanks()) {
                    const t = PART_TYPES[p.type];
                    p.fuel = Math.max(0, tankFuel(p) - FUEL_FILL_RATE * t.fuel * inputDt);
                }
                getStats().dumpedFuel += totalCap() > 0 ? (before - totalFuel()) / totalCap() : 0;
                if (getStats().dumpedFuel >= 0.5) unlock('dump_half');
            }
            setFuelMsgTimer(0);
        } else {
            setFuelMsgTimer(2);
        }
    }
    // 引力
    const g = gravityAt(rocket.x, rocket.y);
    rocket.vx += g.ax * dt;
    rocket.vy += g.ay * dt;

    // 发动机烧燃料：油门越大烧得越快；燃料烧完就自动熄火
    let thrusting = false;
    if (rocket.state === 'firing' && rocket.throttle > 0) {
        if (!hasWorkingEngine() || shipInfo().fuelCap <= 0) {
            // 发动机已烧毁/撞毁/随断船分离，或油箱全毁：想飞也飞不起来
            rocket.state = 'idle';
        } else if (totalFuel() > 0) {
            thrusting = true;
            drainFuel(rocket.throttle * dt / FUEL_BURN_SECONDS);
            rocket.fuel = totalRatio();   // 兼容镜像（HUD/上报/测试读这个）
            if (totalFuel() <= 0.0001) {
                rocket.state = 'idle';                          // 没油了，熄火
                if (!rocket.landed) unlock('out_of_fuel');      // 在天上烧干 = 弹尽粮绝
            }
        } else {
            rocket.state = 'idle';
        }
    }

    if (thrusting) {
        // 推力沿着“船头”方向 (-cos, -sin)，大小 = 满油推力 × 油门 ÷ 当前质量。
        // 油烧掉一半，飞船就轻了，同样油门能推得更猛 —— 这就是“燃料减少重量也减少”。
        const a = rocket.angle * Math.PI / 180;
        const power = thrustAccel(rocket.throttle);
        rocket.vx += -Math.cos(a) * power * dt;
        rocket.vy += -Math.sin(a) * power * dt;
    }

    // ---- 空气阻力：只在大气层内有效，速度越快、密度越大，减速越狠 ----
    const dens = atmosphereDensity(rocket.x, rocket.y);
    let heating = 0;
    setChuteDragNow(0);
    if (dens > 0) {
        const sp = Math.hypot(rocket.vx, rocket.vy);
        if (sp > 1) {
            // 阻力始终一致 —— 不管发动机开不开，物理都一样。
            // SFS 里没有「点火时阻力打折」这种 hack。
            const drag = DRAG_COEF * dens * sp * sp;
            rocket.vx -= (rocket.vx / sp) * drag * dt;
            rocket.vy -= (rocket.vy / sp) * drag * dt;

            // ---- 降落伞：每把打开的伞独立提供减速 ----
            // 面积 = 单伞面积 × 打开数量；分级系统里各伞可分别展开。
            const openChutes = aliveChutes().filter(p => chuteStateOf(p.id) === 'open');
            if (openChutes.length > 0 && dens > getChuteMinDensity()) {
                const chuteDrag = DRAG_COEF * getChuteArea() * openChutes.length * dens * sp * sp;
                setChuteDragNow(chuteDrag);
                rocket.vx -= (rocket.vx / sp) * chuteDrag * dt;
                rocket.vy -= (rocket.vy / sp) * chuteDrag * dt;
            }
        }
        // 再入加热辉光：与损毁系统（updateHeat）同一套触发条件——
        // ①密度足够（>1%）②速度超再入阈值 ③确实在朝地面俯冲。
        // 旧实现只看速度：上升段也发光、稀薄高空也发光——出现时机错误。
        // 强度：速度 800→1200 线性爬升，按密度饱和放大（不再 ×3 一步到满）。
        if (dens > 0.01 && sp > REENTRY_SPEED) {
            const rx = rocket.x - planet.x, ry = rocket.y - planet.y;
            const r = Math.hypot(rx, ry) || 1;
            const radialSpeed = (rocket.vx * rx + rocket.vy * ry) / r;
            if (radialSpeed < -20) {   // 真的在朝地面俯冲
                heating = Math.min(1, (sp - REENTRY_SPEED) / 400) * Math.min(1, dens * 4);
            }
        }
    }
    rocket.heat = heating;

    rocket.x += rocket.vx * dt;
    rocket.y += rocket.vy * dt;

    // ==== 着陆判定（按碰撞箱，不再把飞船当成一个点）====
    // 找出整艘船上离星球中心最近的那个点：
    // 船头朝上垂直落地时是喷口先着地，斜着落是侧面先着地，
    // 所以船不会插进地里，也不会悬在半空。
    // 防穿地：一帧位移超过半个船身时，把这一步拆成几个小步走，
    // 免得高速下落时「一步跨过地面」，直接穿到星球里面去。
    // 上面已经按整帧加过一次位移了，所以这里先退回来，再按小步重新走。
    const fullMoveX = rocket.vx * dt;
    const fullMoveY = rocket.vy * dt;
    const moveLen = Math.hypot(fullMoveX, fullMoveY);
    const maxStep = Math.max(4, PART_PX * 0.5);
    if (moveLen > maxStep) {
        rocket.x -= fullMoveX;
        rocket.y -= fullMoveY;
        const sub = Math.min(16, Math.ceil(moveLen / maxStep));
        const sdt = dt / sub;
        for (let i = 0; i < sub; i++) {
            rocket.x += rocket.vx * sdt;
            rocket.y += rocket.vy * sdt;
            const h2 = lowestCollisionPoint(rocket.angle);
            if (h2 && h2.dist > 0 && h2.dist < h2.ground) break;
        }
    }

    // ---- 观察站碰撞 ----
    // 和撞地不同：撞建筑不会让飞船「贴上去」，而是弹开 + 扣血。
    // 观战端不跑物理，跳过。
    if (!isSpectator()) {
        try {
            const shipPts = getSpec().corners.map(function (p) {
                return shipPointWorld(p.x, p.y, rocket.angle);
            });
            const res = resolveStationCollision(shipPts);
            if (res) {
                // 推出去
                rocket.x += res.x;
                rocket.y += res.y;
                // 速度反弹：法线方向反转 + 衰减
                const len = Math.hypot(res.x, res.y) || 1;
                const nx = res.x / len, ny = res.y / len;
                const vn = rocket.vx * nx + rocket.vy * ny;
                if (vn < 0) {
                    const REST = 0.28;   // 建筑比地面软一点，吸能
                    rocket.vx -= (1 + REST) * vn * nx;
                    rocket.vy -= (1 + REST) * vn * ny;
                }
                // 撞击伤害（复用撞地那套）
                const impactSpeed = Math.hypot(rocket.vx, rocket.vy) + res.dist * 4;
                applyImpact(impactSpeed);
                if (rocket.state === 'firing' && !rocket._stationHitToast) {
                    rocket._stationHitToast = true;
                    toastPush({
                        title: '撞 到 观 察 站',
                        name: '喵星地面观察站',
                        desc: '小心点，那里面有猫在看',
                    });
                    setTimeout(function () { rocket._stationHitToast = false; }, 3000);
                }
            }
        } catch (e) { /* 碰撞出错不能影响渲染循环 */ }
    }

    const hit = lowestCollisionPoint(rocket.angle);

    if (hit && hit.dist > 0 && hit.dist < hit.ground) {
        // 1) 把船整体推回去，让那个碰撞点正好贴在地表
        const push = hit.ground - hit.dist;
        const ux = (hit.world.x - planet.x) / hit.dist;   // 从球心指向那个点
        const uy = (hit.world.y - planet.y) / hit.dist;
        rocket.x += ux * push;
        rocket.y += uy * push;

        // 2) 用同一个方向分解速度
        const nx = -ux, ny = -uy;                        // 指回球心
        const intoGround = rocket.vx * nx + rocket.vy * ny;   // >0 表示正在往地里扎
        const slideX = rocket.vx - intoGround * nx;
        const slideY = rocket.vy - intoGround * ny;

        // 结结实实砸了一下 —— 不管接下来是弹起来还是停住，都算数
        if (intoGround > 250) unlock('hard_landing');

        // ---- 撞击损毁：撞太狠就震坏 / 炸掉部件，并吃掉一部分速度 ----
        if (intoGround > DAMAGE_SPEED) {
            const blew = applyImpact(intoGround);
            if (blew > 0) {
                unlock('true_hard_landing');
                toastPush({
                    title: '撞 击 警 报',
                    name: blew + ' 个部件被撞毁',
                    desc: '还有 ' + alivePartCount() + ' / ' + getShipDef().parts.length + ' 个部件完好',
                });
            }
            // 撞击消耗能量：残骸越破，速度掉得越多
            const wreckRatio = 1 - alivePartCount() / Math.max(1, getShipDef().parts.length);
            const damp = Math.max(0.25, 0.75 - wreckRatio * 0.5);
            rocket.vx *= damp;
            rocket.vy *= damp;
            // 没发动机了就彻底飞不起来
            if (!hasWorkingEngine() && rocket.state === 'firing') rocket.state = 'idle';
            // 炸断了吗？
            if (blew > 0) checkSeparation();
        }

        // ---- 姿态警告：一碰地就检查，不用等停稳 ----
        {
            const tiltHit = shipTiltDeg(rocket.angle);
            if (tiltHit > 55 && intoGround > 1.5) {
                if (!rocket._tiltNotified || Date.now() - rocket._tiltNotified > 4000) {
                    rocket._tiltNotified = Date.now();
                    toastPush({
                        title: '姿 态 不 正',
                        name: '飞船横着砸到地上了',
                        desc: '倾角 ' + Math.round(tiltHit) + '°，要机头朝上才能稳稳着陆',
                    });
                }
            }
        }

        if (intoGround > 2 && rocket.state !== 'firing') {
            // 只要砸到地上就弹一下（以前要 >180 才弹，10~30 的速度
            // 直接被判成「稳稳停住」，看起来就是瞬间停）。
            // 恢复系数随速度增长：
            //   10 → 弹起 0.9 （轻微一跳）  30 → 弹起 4.5（明显一跳）
            //  150 → 弹起 67 （摔得狠弹得高）
            const restitution = Math.min(0.45, 0.06 + intoGround * 0.003);
            // 姿态越歪弹得越猛（不是用「脚」着地）
            const tiltB = shipTiltDeg(rocket.angle);
            const tiltFactor = 1 + (tiltB / 90) * 1.5;
            const bounce = intoGround * restitution * tiltFactor;

            rocket.vx = slideX * GROUND_FRICTION - bounce * nx;
            rocket.vy = slideY * GROUND_FRICTION - bounce * ny;

            // 弹起来一点就别算着陆
            if (bounce > 0.5) rocket.landed = false;
        } else {
            // 没点火、稳稳停在地上：扎向地面的速度归零，
            // 贴着地面滑的速度被摩擦慢慢磨掉，但"向外飞"的速度要留着
            // —— 不然停在星球上就再也起不来了。
            const outSpeed = Math.max(0, -intoGround);
            rocket.vx = slideX * GROUND_FRICTION - outSpeed * nx;
            rocket.vy = slideY * GROUND_FRICTION - outSpeed * ny;

            if (!rocket.landed) {
                // ---- 姿态判定 ----
                // 机头偏离竖直方向多少度：0 = 完全竖直（正常着陆）
                //                       >55 = 横躺/倒扣，不算正常着陆
                const tilt = shipTiltDeg(rocket.angle);

                if (tilt > 55) {
                    // 横着 / 倒扣着砸下来 —— 不是正常着陆，损失大部分能量
                    rocket.vx = slideX * 0.25;
                    rocket.vy = slideY * 0.25;
                    if (Math.hypot(rocket.vx, rocket.vy) > 2.5) {
                        rocket.landed = false;      // 还在滚
                    } else {
                        rocket.landed = true;
                        if (rocket.state === 'firing') rocket.state = 'idle';
                        repackChuteIfLanded();
                    }
                    if (!rocket._tiltNotified || Date.now() - rocket._tiltNotified > 4000) {
                        rocket._tiltNotified = Date.now();
                        toastPush({
                            title: '姿 态 不 正',
                            name: '飞船横着砸到地上了',
                            desc: '倾角 ' + Math.round(tilt) + '°，要机头朝上才能稳稳着陆',
                        });
                    }
                } else {
                    // 正常着陆（倾角 <= 55°）
                    rocket.landed = true;
                    if (rocket.state === 'firing') rocket.state = 'idle';
                    repackChuteIfLanded();

                    // ---- 着陆成就（倾角越大越严格）----
                    if (tilt < 30) {
                        if (intoGround < 20) unlock('soft_landing');    // 轻轻落下
                        if (intoGround < 5) unlock('no_scratch');       // 毫发无伤
                    } else if (intoGround < 20) {
                        toastPush({
                            title: '勉 强 着 陆',
                            name: '倾角 ' + Math.round(tilt) + '°',
                            desc: '机头没朝上，下次注意姿态',
                        });
                    }
                    if (alivePartCount() < getShipDef().parts.length / 2) unlock('survive_wreck');  // 残骸归来
                    if (rocket.fuel < 0.05) unlock('low_fuel_land');// 快没油了还能落回来
                    if (getStats().escaped) unlock('homing_cat');        // 飞出去又自己回来了
                    if (Math.hypot(rocket.x - getStats().launchX, rocket.y - getStats().launchY) > 3000) {
                        unlock('round_trip');                       // 落点离起飞点很远
                    }
                    getStats().escaped = false;

                    // 着陆结算：这一趟任务里拿到的成就一次性揭晓
                    settleMission();
                }
            }
        }
    } else {
        // 离开地面 = 自由飞行
        rocket.landed = false;
    }

    // 质心随燃料变化：油烧掉，重心会往船头偏（真实火箭也是这样）。
    // 只在燃料真变了时重算 —— 100x 滑行时这里每帧要白跑 260 次。
    if (totalFuel() !== getLastComFuel()) {
        getSpec().com = shipCenterOfMass(getShipDef(), getSpec(), q => tankFuel(q));
        setLastComFuel(totalFuel());
    }

    // 失控的航天器（惯性飞行，不能操控）
    updateDerelicts(dt);
    collideVessels();

    // 边界保护：飞出行星系统太远时给个提示，别让玩家莫名其妙一直飘
    {
        const r = Math.hypot(rocket.x - planet.x, rocket.y - planet.y);
        const farLimit = planet.radius * 60;
        if (r > farLimit && !getStats().escapedFar) {
            getStats().escapedFar = true;
            toastPush({
                title: '脱 离 引 力 范 围',
                name: '你飞出了行星系统',
                desc: '没有回头路了 —— 回不去的话按 R 重开这一趟',
            });
        } else if (r < farLimit * 0.8) {
            getStats().escapedFar = false;
        }
    }

    // 再入加热（主船）
    updateHeat(dt, getMainView());
    updateDebris(dt);
    // 主船的撞击冷却要随时间恢复。
    // 以前这里减的是另一个没人用的 getImpactCooldown()，而 applyImpact 用的是
    // 每艘船自己的 v._impactCooldown —— 主船这个值一旦被设成 0.35 就永远不归零，
    // 于是第一次撞击之后，后面所有撞击都被判成「还在冷却」而免疫，船就撞不坏了。
    getMainView()._impactCooldown = Math.max(0, getMainView()._impactCooldown - dt);
    if (getImpactCooldown() > 0) setImpactCooldown(getImpactCooldown() - dt);

    // 成就检查（横幅计时已移到渲染循环：用真实时间，不受时间倍率影响）
    checkAchievements(dt);

    // 【猫成员】绕行一圈时让成员点评（detectOrbit 由 main.js 注入）
    if (typeof onOrbit === 'function') {
        try { onOrbit(); } catch (e) {}
    }
}
    return { physicsStep };
}
