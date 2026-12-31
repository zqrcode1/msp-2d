// ==================== 出舱（EVA）：香草飘出飞船 ====================
//
// 香草（XiangCao，白猫局长）可以从飞船里出来，穿着宇航服在太空里飘。
//
// 【状态】
//   eva = { active: false, x, y, vx, vy, angle, t }
//     active = false → 没出舱（香草在飞船里）
//     active = true  → 在外面漂着
//
// 【谁在控制】
//   猫出舱后，方向键改为「控制香草」（飞船不再吃输入）：
//     A/D 左右推、↑/↓ 上下推 —— 太空里没有空气阻力，推了就飘
//   再按 F → 回舱（如果离飞船 ≤ 60px）
//
// 【碰撞】
//   猫有碰撞体积（半径 CAT_R）：
//     · 撞星球表面：停在表面（不能穿进地里）
//     · 撞飞船：会被弹开
//     · 撞观察站：会被挡住

export function makeEva(deps) {
    const {
        getRocket, getPlanet,
        gravityAt, groundRadiusAt,
        hasCapsule,     // 有指令舱才能出舱
        toastPush,
    } = deps;

    const eva = {
        active: false,
        x: 0, y: 0,
        vx: 0, vy: 0,
        angle: 0,
        t: 0,
    };

    const CAT_R = 6;          // 猫的碰撞半径（px）
    const THRUST = 24;        // 喷气背包推力加速度（px/s^2）
    const BounceE = 0.35;     // 撞东西的弹性

    function toggle() {
        if (!eva.active) {
            // ---- 出舱：必须有指令舱（航天员在指令舱里）----
            if (typeof hasCapsule === 'function' && !hasCapsule()) {
                toastPush({
                    title: '不 能 出 舱',
                    name: '没有指令舱',
                    desc: '指令舱没了（损毁/分离），航天员出不来',
                });
                return false;
            }
            const rk = getRocket();
            const a = (rk.angle - 90) * Math.PI / 180;
            const rx = Math.cos(a), ry = Math.sin(a);   // 飞船「右」
            eva.active = true;
            eva.x = rk.x + rx * 14;
            eva.y = rk.y + ry * 14;
            eva.vx = rk.vx + rx * 3;
            eva.vy = rk.vy + ry * 3;
            eva.angle = rk.angle;
            eva.t = 0;
            toastPush({
                title: '出 舱',
                name: '香草出舱了',
                desc: 'A/D 左右推、↑/↓ 上下推 —— 相机跟着它。回舱：零件条点控制舱 → 回舱',
            });
            return true;
        }
        // ---- 回舱 ----
        const rk = getRocket();
        const d = Math.hypot(eva.x - rk.x, eva.y - rk.y);
        if (d > 60) {
            toastPush({
                title: '回 不 来',
                name: '离飞船太远',
                desc: '得先飘近一点（离飞船 ' + Math.round(d) + ' px）',
            });
            return false;
        }
        eva.active = false;
        toastPush({
            title: '回 舱',
            name: '香草回来了',
            desc: '舱门关好了',
        });
        return true;
    }

    // 每步物理（dt 秒）；keys 是飞船的按键状态（猫出舱时方向键归猫用）
    function step(dt, keys) {
        if (!eva.active) return;
        eva.t += dt;

        // ---- 引力（和飞船用同一个函数）----
        const g = gravityAt(eva.x, eva.y);
        eva.vx += g.ax * dt;
        eva.vy += g.ay * dt;

        // ---- 喷气背包：方向键 ----
        if (keys && keys.left)  eva.vx -= THRUST * dt;
        if (keys && keys.right) eva.vx += THRUST * dt;
        if (keys && keys.throttleUp)   eva.vy -= THRUST * dt;
        if (keys && keys.throttleDown) eva.vy += THRUST * dt;

        // ---- 积分 ----
        eva.x += eva.vx * dt;
        eva.y += eva.vy * dt;

        // ---- 碰撞 1：星球表面 ----
        const pl = getPlanet();
        if (typeof groundRadiusAt === 'function') {
            const gr = groundRadiusAt(eva.x, eva.y);
            const dx = eva.x - pl.x, dy = eva.y - pl.y;
            const dist = Math.hypot(dx, dy) || 1;
            // 猫的「底」离球心距离 = dist - CAT_R；要比地表半径大（在外面）
            if (dist - CAT_R < gr) {
                // 推出地面
                const push = (gr + CAT_R) - dist;
                const ux = dx / dist, uy = dy / dist;
                eva.x += ux * push;
                eva.y += uy * push;
                // 速度的「向外分量」先归零（简单处理：径向速度反向 × 弹性）
                const vn = eva.vx * ux + eva.vy * uy;
                if (vn < 0) {
                    eva.vx -= ux * vn * (1 + BounceE);
                    eva.vy -= uy * vn * (1 + BounceE);
                }
            }
        }

        // ---- 碰撞 2：飞船（被撞开）----
        {
            const rk = getRocket();
            const dx = eva.x - rk.x, dy = eva.y - rk.y;
            const dist = Math.hypot(dx, dy) || 1;
            const minD = CAT_R + 10;    // 飞船半径粗估
            if (dist < minD) {
                const ux = dx / dist, uy = dy / dist;
                eva.x += ux * (minD - dist);
                eva.y += uy * (minD - dist);
                const vn = eva.vx * ux + eva.vy * uy;
                if (vn < 0) {
                    eva.vx -= ux * vn * (1 + BounceE);
                    eva.vy -= uy * vn * (1 + BounceE);
                }
            }
        }
    }

    function reset() {
        eva.active = false;
        eva.t = 0;
    }

    return { eva, toggle, step, reset, CAT_R };
}
