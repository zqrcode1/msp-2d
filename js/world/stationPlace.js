// ==================== 观察站摆位（贴合坡面）====================
//
// 【为什么单独成文件】
//   这段逻辑有 104 行，其中大半是几何推导的注释：
//     · 为什么不能「球心 + 方向 * 地表半径」定位（会甩到 10 km 外）
//     · 为什么「上」方向不能用径向（坡上一只脚悬空 6 px）
//     · 角度约定（0°/90° 到底哪个是上）
//   它们和 game.js 的其它 2000 行放在一起，读起来很割裂，
//   而且这些推导以后大概率还要再改（比如加更多建筑）。
//
// 【依赖】
//   placeStation()        —— 来自 world/station.js（真正建站）
//   groundRadiusAtWorld() —— 地表半径真值（来自 terrain.js）
//   station               —— 观察站状态对象（main.js 里那个 let）

import { placeStation, getStation } from './station.js';
import { groundRadiusAtWorld } from './terrain.js';

export function makeStationPlace() {

function placeStationNear(pl, shipX, shipY, shipAngle) {
    const rad = shipAngle * Math.PI / 180;
    // 当地「右」方向（沿地表）。
    //
    // 【角度约定】以 shipTiltDeg 的源码为准（它是最可信的来源）：
    //   机头 = (sin(a), -cos(a))，其中 a = (angle - 90) * PI/180
    //   展开：机头 = (-cos(angle), -sin(angle))
    //   把机头顺时针转 90°：右 = (-机头.y, 机头.x) = (sin(angle), -cos(angle))
    //
    //   验证 angle=90（竖直向上）：
    //     机头 = (-cos90, -sin90) = (0, -1)  屏幕上方 ✅
    //     右   = ( sin90, -cos90) = (1,  0)  屏幕右方 ✅
    const rx = Math.sin(rad), ry = -Math.cos(rad);

    const ST_W = 88;
    // 站心相对飞船偏多远。
    // 飞船半宽 7 px、站半宽 44 px，加起来 51 px；再留 39 px 空隙 = 90。
    // 空隙必须够大 —— 一开局就贴上会把飞船推歪，
    // 破坏「竖直 0°」这类静置状态（测试用过）。
    const SIDE_PX = 90;

    // 【重要】不能用「球心 + 方向 * 地表半径」定位。
    // 地表半径只描述**这个方向上**地表离球心多远；
    // 而飞船站在「它自己脚下那个方向」的地表上。
    // 直接按别的方向的半径从球心量过去，会把站甩到十几公里外
    // （实测：飞船脚下 2500266，站的方向 2510643，差了 10 km）。
    //
    // 正确做法：**以飞船位置为基准**平移，
    // 再把高度按两点地表半径之差修正。
    const rawX = shipX + rx * SIDE_PX;
    const rawY = shipY + ry * SIDE_PX;

    const gShip = groundRadiusAtWorld(shipX, shipY);
    const gThere = groundRadiusAtWorld(rawX, rawY);
    // 那个方向的地表比飞船脚下高/低多少，站就跟着抬/降多少
    const dh = gThere - gShip;

    // 抬高方向 = 当地径向（背离球心）
    const sdx = shipX - pl.x, sdy = shipY - pl.y;
    const slen = Math.hypot(sdx, sdy) || 1;
    const centerX = rawX + (sdx / slen) * dh;
    const centerY = rawY + (sdy / slen) * dh;

    // ---- 「上」方向：沿坡面求切线再转 90° ----
    //
    // 【为什么不用径向方向】
    //   径向 = 垂直于「完美球面」。但地表有地形起伏，
    //   站在坡上应该垂直于**坡面**，否则一只脚悬空。
    //   实测：坡约 4°，站宽 88 px，一只脚悬空约 6 px（腿高 12 px，看得出来）。
    //
    // 【怎么求坡面切线】
    //   取站底左右两点（相距 ST_W），各自查地表半径，
    //   两点的高度差就是坡度。
    //   ⚠️ 之前踩过坑：用 88*0.42 = 37 px 采样时，
    //   两点投影到球面后几乎重合（37/2500000 弧度太小），
    //   切线算出来是 (0,0)，法线退化成随机方向。
    //   这次用「高度差 / 水平距离」直接算斜率，不用投影——
    //   高度差本身是 groundRadiusAtWorld 的返回值之差，数值稳定。
    const halfSpan = ST_W * 0.5;
    const gL = groundRadiusAtWorld(shipX - rx * halfSpan, shipY - ry * halfSpan);
    const gR = groundRadiusAtWorld(shipX + rx * halfSpan, shipY + ry * halfSpan);
    // slope = 每单位水平距离的高度变化（沿「右」方向）
    const slope = (gR - gL) / (halfSpan * 2);

    // 坡面切线方向（沿地表）= (右向量) + slope * (径向)
    const radX = (centerX - pl.x), radY = (centerY - pl.y);
    const radLen = Math.hypot(radX, radY) || 1;
    const uxRad = radX / radLen, uyRad = radY / radLen;   // 单位径向（朝外）

    const tx = rx + slope * uxRad;
    const ty = ry + slope * uyRad;
    const tLen = Math.hypot(tx, ty) || 1;
    const utx = tx / tLen, uty = ty / tLen;               // 单位切线

    // 「上」= 切线逆时针转 90°，并且要朝球外
    //   切线在屏幕坐标里，右手系下「逆时针」= (ty, -tx)
    let nx = uty, ny = -utx;
    if (nx * uxRad + ny * uyRad < 0) { nx = -uty; ny = utx; }
    const nLen = Math.hypot(nx, ny) || 1;
    nx /= nLen; ny /= nLen;

    // 由「上」方向反推角度。
    //
    // 约定（实测得出，见 test_rotate.py 的可视化验证）：
    //   rotate 用的是 (angle - 90)，所以
    //     上 = (sin(angle-90), -cos(angle-90))
    //   => sin(angle-90) = nx,  -cos(angle-90) = ny
    //   => angle - 90 = atan2(nx, -ny)
    //   => angle = atan2(nx, -ny) + 90
    //
    // 实测对照：
    //   angle=0   -> 上 = (-1, 0)  朝左
    //   angle=90  -> 上 = (0, -1)  朝上
    //   angle=180 -> 上 = (1, 0)   朝右
    //   angle=270 -> 上 = (0, 1)   朝下
    // 反推：(0,-1) -> atan2(0,1)+90 = 0+90 = 90 ✅
    const deg = Math.atan2(nx, -ny) * 180 / Math.PI + 90;

    const st = getStation();
    st.x = centerX;
    st.y = centerY;
    st.angle = ((deg % 360) + 360) % 360;
    st.placed = true;
}
    return { placeStationNear };
}
