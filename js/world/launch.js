// ==================== 发射台：找角度 / 摆到地面 ====================
//
// 【三个函数】
//   snapInterp()      —— 插值状态归位（读档/传送/分离后用）
//   findLaunchAngle() —— 扫描 60 个角度，找没有站/没有碰撞的那个
//   placeOnSurface()  —— 把飞船摆到地表发射台（含角度、贴地、碰撞点）
//
// 【为什么放一起】
//   这三个都是「船怎么出现在地面上」这一件事：
//     找角度 -> 摆位置 -> 归位插值
//   调用顺序也是这个顺序（setShipDef -> placeOnSurface -> snapInterp）。
//
// 【依赖】
//   rocket / interp / vessels / debris  —— 状态（注入）
//   _launchAngleCache —— 角度缓存（注入；扫描 60 个角度太慢，缓存住）
//   lowestCollisionPoint —— 找船的最低点（来自 vessel.js 的逻辑）

import {
    groundRadiusAtWorld, isTerrainReady, heightAtAngle, biomeAtAngle, isWater,
} from './terrain.js';
import { getStation } from './station.js';
import { planet } from './planet.js';

export function makeLaunch(deps) {
    const {
        rocket,
        getInterp, getVessels, getDebris,
        getLaunchAngleCache, setLaunchAngleCache,
        lowestCollisionPoint,
        placeStationNear,
    } = deps;

    function placeOnSurface(offsetDeg) {
        // 每艘船都从「陆地上的平地」起飞 —— 地形就一套，角度也固定
        const baseDeg = (offsetDeg === undefined || offsetDeg === null)
            ? findLaunchAngle()
            : offsetDeg;

        rocket.x = planet.x;
        rocket.y = planet.y - planet.radius;
        if (baseDeg) {
            // 发射台被占：位置绕球心旋转挪开，机头保持垂直于当地表面
            const rad = baseDeg * Math.PI / 180;
            const cosO = Math.cos(rad), sinO = Math.sin(rad);
            const rx = rocket.x - planet.x, ry = rocket.y - planet.y;
            rocket.x = planet.x + rx * cosO - ry * sinO;
            rocket.y = planet.y + rx * sinO + ry * cosO;
            rocket.angle = ((rocket.angle + baseDeg) % 360 + 360) % 360;
        }
        for (let i = 0; i < 8; i++) {
            const hit = lowestCollisionPoint(rocket.angle);
            if (!hit || hit.dist <= 0) break;
            const push = hit.dist - hit.ground;
            if (Math.abs(push) < 0.01) break;
            const ux = (hit.world.x - planet.x) / hit.dist;
            const uy = (hit.world.y - planet.y) / hit.dist;
            rocket.x -= ux * push;
            rocket.y -= uy * push;
        }
        rocket.vx = 0;
        rocket.vy = 0;
        rocket.landed = true;

        // 观察站跟着发射场走，摆在飞船旁边。
        // 【为什么用「世界像素」而不是「角度」】
        //   星球半径 250 万 px，1° 就是 43 公里 —— 用角度偏移的话
        //   观察站会跑到 130 公里外，zoom=1 时根本看不见。
        //   这里直接按世界像素偏开，保证它在玩家的初始视野里。
        placeStationNear(planet, rocket.x, rocket.y, rocket.angle);
    }
    function findLaunchAngle() {
        if (getLaunchAngleCache() !== null) return getLaunchAngleCache();
        if (typeof isTerrainReady !== 'function' || !isTerrainReady()) return 0;

        // 在 0..360 里找一个平坦的陆地
        let best = 0, bestScore = -Infinity;
        for (let deg = 0; deg < 360; deg += 6) {
            const h = heightAtAngle(deg, 0);
            const biome = biomeAtAngle(deg, 0);
            // 不要水面
            if (isWater(biome)) continue;
            // 偏好低海拔（平地），远离海岸线一点点
            const score = -Math.abs(h - 0.06);
            if (score > bestScore) { bestScore = score; best = deg; }
        }
        // 【修】_launchAngleCache 是 main.js 的变量（通过 setter 注入），
        //   这里直接赋值会抛 ReferenceError（strict 模式下）——
        //   findLaunchAngle 一抛，placeOnSurface 后面的 placeStationNear 就执行不到，
        //   观察站坐标停在旧值 → 屏幕上看不到站。
        setLaunchAngleCache(best);
        return best;
    }
    function snapInterp() {
        // curr → prev，然后把当前逻辑状态采样为 curr。角度解回绕（±180 内）。
        const shift = (e, x, y, a) => {
            e.px = e.cx; e.py = e.cy; e.pa = e.ca;
            e.cx = x; e.cy = y; e.ca = a;
            if (e.ca - e.pa > 180) e.ca -= 360;
            else if (e.ca - e.pa < -180) e.ca += 360;
        };
        shift(getInterp().rocket, rocket.x, rocket.y, rocket.angle);
        for (const v of getVessels()) {
            let e = getInterp().vessels.get(v.id);
            if (!e) {
                getInterp().vessels.set(v.id, { px: v.x, py: v.y, pa: v.angle, cx: v.x, cy: v.y, ca: v.angle });
                continue;
            }
            shift(e, v.x, v.y, v.angle);
        }
        if (getInterp().debris.length !== getDebris().length) {
            getInterp().debris = getDebris().map(d => ({ px: d.x, py: d.y, cx: d.x, cy: d.y }));
        } else {
            for (let i = 0; i < getDebris().length; i++) shift(getInterp().debris[i], getDebris()[i].x, getDebris()[i].y, 0);
        }
    }
    return { placeOnSurface, findLaunchAngle, snapInterp };
}
