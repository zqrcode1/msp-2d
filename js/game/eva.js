// ==================== 出舱（EVA）：香草飘出飞船 ====================
//
// 香草（XiangCao，白猫局长）可以从飞船里出来，穿着宇航服在太空里飘。
//
// 【状态】
//   eva = { active: false, x, y, vx, vy, angle, t }
//     active = false → 没出舱（香草在飞船里）
//     active = true  → 在外面漂着
//
// 【物理】
//   出舱后受重力（和飞船一样的引力）+ 可以被「推进」（喷气背包）——
//   由玩家按方向键控制（太空中没有空气阻力，飘着不会停）。
//
// 【回舱】
//   再按一次出舱键 → 回舱（如果香草离飞船足够近）。
//   飞太远回不来？按 R 重置飞船时自动回舱。

export function makeEva(deps) {
    const {
        getRocket, getPlanet,
        gravityAt,
        toastPush,
    } = deps;

    const eva = {
        active: false,
        x: 0, y: 0,
        vx: 0, vy: 0,
        angle: 0,     // 朝向（度和飞船一致：90 = 朝上）
        t: 0,         // 出舱后的时间（动画用）
    };

    // 出舱时离飞船的初始偏移（从飞船侧面出来）
    const SIDE_OFFSET = 14;

    function toggle() {
        if (!eva.active) {
            // ---- 出舱 ----
            const a = (getRocket().angle - 90) * Math.PI / 180;
            // 飞船的「右」方向（垂直于机头）
            const rx = Math.cos(a), ry = Math.sin(a);
            eva.active = true;
            eva.x = getRocket().x + rx * SIDE_OFFSET;
            eva.y = getRocket().y + ry * SIDE_OFFSET;
            // 速度 = 飞船速度 + 一点点向外飘
            eva.vx = getRocket().vx + rx * 3;
            eva.vy = getRocket().vy + ry * 3;
            eva.angle = getRocket().angle;
            eva.t = 0;
            toastPush({
                title: '出 舱',
                name: '香草出舱了',
                desc: '白猫局长穿着宇航服飘在太空里 —— 再按一次回舱',
            });
            return true;
        }
        // ---- 回舱 ----
        const d = Math.hypot(eva.x - getRocket().x, eva.y - getRocket().y);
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

    // 每步物理（dt 秒）
    function step(dt, keys) {
        if (!eva.active) return;
        eva.t += dt;

        // 引力（和飞船用同一个函数）—— gravityAt 返回 { ax, ay, dist }
        const g = gravityAt(eva.x, eva.y);
        eva.vx += g.ax * dt;
        eva.vy += g.ay * dt;

        // 喷气背包：方向键（和飞船同一个 keys）
        const THRUST = 24;
        if (keys && keys.left)  eva.vx -= THRUST * dt;
        if (keys && keys.right) eva.vx += THRUST * dt;
        if (keys && keys.throttleUp)   eva.vy -= THRUST * dt;
        if (keys && keys.throttleDown) eva.vy += THRUST * dt;

        eva.x += eva.vx * dt;
        eva.y += eva.vy * dt;
    }

    function reset() {
        eva.active = false;
        eva.t = 0;
    }

    return { eva, toggle, step, reset };
}
