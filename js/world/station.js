// ==================== 喵星地面观察站 ====================
//
// 玩法定位：飞船发射场旁边的一栋固定建筑，玩家可以撞到它。
//
// 结构（从下往上）：
//   ╱▔▔╲          圆顶 + 观察窗
//  ▕    ▏
//  ▕████▏         主体（带竖向板材缝）
//  └────┘
//   ╱ ╲           四根支架腿
//
// 坐标系：和飞船/星球一样用世界坐标（1 px = 1 m）。
// 朝向：站在地表上，「上」就是背离球心的方向。

import { PART_PX } from '../ship/partTypes.js';

// ==================== 尺寸 ====================

// 观察站占地（世界像素）。1 px = 1 m，所以：
//   宽 240 px = 240 m
//   高 180 px = 180 m
// 这个尺寸比飞船（63 px 长）大不少 —— 是「一栋楼」而不是「一个箱子」。
// 飞船 63 px 长，观察站做成 1.4 倍长、1.2 倍高 ——
// 看着像「一栋小楼」，又不至于把发射位挤没。
const STATION_W = 88;
const STATION_H = 76;
const LEG_H = 12;             // 支架腿高度

// 碰撞箱：主体 + 圆顶，不含支架腿（腿太细，碰不上不合理）
const BODY_W = STATION_W * 0.86;
const BODY_H = STATION_H - LEG_H;
// 圆顶半径（要和 drawStation 里的 domeR 保持一致）
const DOME_R = BODY_W * 0.34;
// 碰撞框总高 = 主体 + 圆顶。画出来的楼顶在 BODY_H + DOME_R，
// 碰撞框必须同样高 —— 否则飞船能从圆顶位置穿过去（玩家看到的就是穿墙）。
const HIT_TOP = BODY_H + DOME_R;

// ==================== 状态 ====================

const station = {
    // 世界坐标（球心到建筑底部的方向，放在发射点旁边）
    x: 0,
    y: 0,
    // 朝向：机头方向（度），和当地地表垂直
    angle: 0,
    // 是否已经摆好位置
    placed: false,
};

export function getStation() { return station; }

/**
 * 把观察站摆到发射点旁边。
 * @param {object} planet   {x, y, radius}
 * @param {number} launchDeg 发射点角度（0 = 正上方，顺时针）
 * @param {number} offsetDeg 相对发射点偏开多少度（正数 = 往那边偏）
 */
export function placeStation(planet, launchDeg, offsetDeg) {
    // 「发射角」：0 = 正上方，顺时针。用来算位置。
    const deg = launchDeg + (offsetDeg || 0);
    const rad = deg * Math.PI / 180;
    const r = planet.radius;
    station.x = planet.x + Math.sin(rad) * r;
    station.y = planet.y - Math.cos(rad) * r;

    // 【关键】station.angle 用的是「绘制约定」：90 = 圆顶朝屏幕上方。
    // 而上面算位置用的是「发射角约定」：0 = 正上方。
    // 两者差 90°，必须在这里换算 —— 之前直接把 deg 赋给 angle，
    // 结果 0° 的站被画成了 rotate(-90)，圆顶歪到左边（实测截图确认）。
    station.angle = deg + 90;

    station.placed = true;
    return station;
}

// ==================== 碰撞 ====================

/**
 * 观察站的世界坐标包围盒（4 个角）。
 * 和飞船用同一套「局部坐标 -> 世界坐标」的旋转方式。
 */
function stationCorners() {
    // 【必须和 drawStation 用同一个约定】
    //   drawStation 用的是 rotate((angle - 90) * PI/180)
    //   局部 x 轴（右）旋转后 = (cos(a-90), sin(a-90)) = (sin(a), -cos(a))
    //   局部 y 轴（下）旋转后 = (-sin(a-90), cos(a-90)) = (cos(a), sin(a))
    //   但我们的「局部坐标」里 y 向上为负（圆顶在 -y），
    //   所以「上」方向 = -局部y轴 = (-cos(a), -sin(a))？
    //   —— 不对，请用下面这个等价写法：
    //       a2 = (angle - 90) * PI/180
    //       右 = (cos(a2), sin(a2))
    //       上 = (sin(a2), -cos(a2))   （canvas 里 -y 是上）
    const a2 = (station.angle - 90) * Math.PI / 180;
    const cos = Math.cos(a2), sin = Math.sin(a2);

    // 局部坐标：x 向右，y 向上（0 = 建筑底部中线）
    //
    // 【碰撞框必须盖住画出来的东西】
    //   drawStation 画的主体是 bw x bh，但顶上还有一个圆顶（domeR = bw * 0.34）
    //   和天线（13 px）。原来碰撞框只到 BODY_H，圆顶和天线完全在框外 ——
    //   玩家看到的「楼顶」可以穿过去，表现为「飞船穿墙」。
    //   这里把圆顶高度一起算进碰撞框。
    const local = [
        [-BODY_W / 2, 0],
        [ BODY_W / 2, 0],
        [ BODY_W / 2, HIT_TOP],
        [-BODY_W / 2, HIT_TOP],
    ];

    return local.map(function (p) {
        // 局部 (x, y) -> 世界：y 轴朝「上」（背离球心）
        //  上方向向量 = (sin(angle), -cos(angle))
        //  右方向向量 = (cos(angle),  sin(angle))
        const ux = Math.sin(a2), uy = -Math.cos(a2);   // 上
        const rx = Math.cos(a2), ry = Math.sin(a2);    // 右
        return {
            x: station.x + p[0] * rx + p[1] * ux,
            y: station.y + p[0] * ry + p[1] * uy,
        };
    });
}

/**
 * 线段与观察站矩形是否相交（分离轴定理）。
 * 用于「飞船任意一条边穿过观察站」的检测 —— 比只测角点更准。
 */
function segmentHitsRect(x1, y1, x2, y2, corners) {
    // 矩形四条边
    for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        if (segsIntersect(x1, y1, x2, y2, a.x, a.y, b.x, b.y)) return true;
    }
    // 线段完全在矩形内
    return pointInPoly(x1, y1, corners) || pointInPoly(x2, y2, corners);
}

function segsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
    const d1 = cross(cx, cy, dx, dy, ax, ay);
    const d2 = cross(cx, cy, dx, dy, bx, by);
    const d3 = cross(ax, ay, bx, by, cx, cy);
    const d4 = cross(ax, ay, bx, by, dx, dy);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
        ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
        return true;
    }
    return false;
}

function cross(ax, ay, bx, by, px, py) {
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax);
}

function pointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, yi = poly[i].y;
        const xj = poly[j].x, yj = poly[j].y;
        if (((yi > py) !== (yj > py)) &&
            (px < (xj - xi) * (py - yi) / (yj - yi) + xi)) {
            inside = !inside;
        }
    }
    return inside;
}

/**
 * 检测飞船某个碰撞点是否撞到观察站。
 * @param {Array} corners 飞船的碰撞点世界坐标数组 [{x, y}, ...]（按顺序连成多边形）
 * @returns {boolean}
 */
export function hitsStation(corners) {
    if (!station.placed || !corners || corners.length < 2) return false;

    // 快速剔除：离得太远直接返回
    let minD = Infinity;
    for (const p of corners) {
        const d = Math.hypot(p.x - station.x, p.y - station.y);
        if (d < minD) minD = d;
    }
    if (minD > STATION_H * 2 + 200) return false;

    const rect = stationCorners();

    // 任意一条船体边穿过矩形，或者任意一个顶点落在矩形里
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        if (segmentHitsRect(a.x, a.y, b.x, b.y, rect)) return true;
    }
    return false;
}

/**
 * 把飞船推离观察站（沿最近的边推出）。
 * @returns {{x: number, y: number, dist: number}|null}
 *   需要施加的位移向量，null 表示没撞
 */
export function resolveStationCollision(corners) {
    if (!hitsStation(corners)) return null;

    // ---- 船在站的局部坐标系下占多大、在哪 ----
    // 和 stationCorners / drawStation 用同一套角度约定
    const a2 = (station.angle - 90) * Math.PI / 180;
    const ux = Math.sin(a2), uy = -Math.cos(a2);     // 「上」
    const rx = Math.cos(a2), ry = Math.sin(a2);      // 「右」

    // 把船的每个角都转到站的局部坐标
    let minLx = Infinity, maxLx = -Infinity;
    let minLy = Infinity, maxLy = -Infinity;
    for (const p of corners) {
        const dx = p.x - station.x, dy = p.y - station.y;
        const lx = dx * rx + dy * ry;
        const ly = dx * ux + dy * uy;
        if (lx < minLx) minLx = lx;
        if (lx > maxLx) maxLx = lx;
        if (ly < minLy) minLy = ly;
        if (ly > maxLy) maxLy = ly;
    }

    // 站的矩形（局部）：x ∈ [-halfW, halfW]，y ∈ [0, HIT_TOP]
    const halfW = BODY_W / 2;

    // ---- 四个方向推出各自需要多少 ----
    // 【关键】不是推「船心」出去，而是要让**船的整个包围盒**离开矩形。
    //   往左推：船的右边缘(maxLx) 要移到 -halfW
    //           需要 (maxLx - (-halfW)) = maxLx + halfW
    //   往右推：船的左边缘(minLx) 要移到 +halfW -> halfW - minLx
    //   往下推：船的顶边缘(maxLy) 要移到 0     -> maxLy
    //   往上推：船的底边缘(minLy) 要移到 HIT_TOP -> HIT_TOP - minLy
    const toLeft = maxLx + halfW;
    const toRight = halfW - minLx;
    const toDown = maxLy;
    const toUp = HIT_TOP - minLy;

    // 只在**真正重叠**的方向里挑最小的推移量。
    // 如果某个方向算出负数，说明那个方向本来就没重叠，不能选它。
    const options = [
        { dir: 'left', dist: toLeft },
        { dir: 'right', dist: toRight },
        { dir: 'down', dist: toDown },
        { dir: 'up', dist: toUp },
    ].filter(function (o) { return o.dist > 0; });

    if (options.length === 0) {
        // 理论上不会走到这（hitsStation 已经确认相交），兜底往上推
        return { x: ux * 2, y: uy * 2, dist: 2 };
    }

    options.sort(function (a, b) { return a.dist - b.dist; });
    const pick = options[0];

    // 局部位移 -> 世界位移（多推 0.5 px 留余量，避免浮点误差又判定相交）
    const d = pick.dist + 0.5;
    let px = 0, py = 0;
    if (pick.dir === 'left') px = -d;
    else if (pick.dir === 'right') px = d;
    else if (pick.dir === 'down') py = -d;
    else py = d;

    return {
        x: px * rx + py * ux,
        y: px * ry + py * uy,
        dist: pick.dist,
        dir: pick.dir,
    };
}

// ==================== 绘制 ====================

/**
 * 画观察站。调用时坐标系已经是「世界坐标 + 相机变换」。
 * @param {CanvasRenderingContext2D} c
 */
export function drawStation(c) {
    if (!station.placed) return;

    const W = STATION_W;
    const H = STATION_H;
    const bw = BODY_W;
    const bh = BODY_H;

    c.save();
    c.translate(station.x, station.y);
    // 【角度约定必须和飞船一致】
    //   飞船那边是：ctx.rotate((angle - 90) * PI/180)
    //   本地坐标里机头朝 -y（屏幕上方），angle=90 表示「机头朝上」。
    //   观察站用同一套：angle=90 时圆顶朝屏幕上方。
    //   （之前这里是 rotate(angle)，少了 -90，所以站比飞船歪了 90°，圆顶画到侧面去了）
    c.rotate((station.angle - 90) * Math.PI / 180);

    // ---- 1. 地面阴影 ----
    c.beginPath();
    c.ellipse(0, 1.5, W * 0.52, 4, 0, 0, Math.PI * 2);
    c.fillStyle = 'rgba(0, 0, 0, 0.30)';
    c.fill();

    // ---- 2. 支架腿（四根）----
    c.strokeStyle = '#5a6470';
    c.lineWidth = 2.5;
    c.lineCap = 'butt';
    const legSpread = bw * 0.30;
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * legSpread, -LEG_H);
        c.lineTo(sx * legSpread * 1.5, 0);
        c.stroke();
    }
    // 横撑
    c.lineWidth = 3;
    c.beginPath();
    c.moveTo(-legSpread * 1.25, -LEG_H * 0.5);
    c.lineTo(legSpread * 1.25, -LEG_H * 0.5);
    c.stroke();

    // ---- 3. 主体 ----
    c.beginPath();
    c.rect(-bw / 2, -LEG_H - bh, bw, bh);
    c.fillStyle = '#c8d0d8';
    c.fill();
    // 左亮右暗（不做渐变，靠实色带）
    c.fillStyle = 'rgba(255, 255, 255, 0.45)';
    c.fillRect(-bw / 2 + 1, -LEG_H - bh + 1, bw * 0.13, bh - 2);
    c.fillStyle = 'rgba(0, 0, 0, 0.18)';
    c.fillRect(bw / 2 - bw * 0.13 - 1, -LEG_H - bh + 1, bw * 0.13, bh - 2);
    // 边框
    c.strokeStyle = '#6f7a86';
    c.lineWidth = 1.8;
    c.strokeRect(-bw / 2, -LEG_H - bh, bw, bh);

    // 竖向板材缝
    c.strokeStyle = 'rgba(110, 125, 140, 0.5)';
    c.lineWidth = 1.2;
    for (const f of [-0.22, 0.22]) {
        c.beginPath();
        c.moveTo(bw * f, -LEG_H - bh);
        c.lineTo(bw * f, -LEG_H);
        c.stroke();
    }

    // 底部一圈橙色警示带
    c.fillStyle = '#e8933a';
    c.fillRect(-bw / 2 + 1, -LEG_H - 9, bw - 2, 4.5);

    // ---- 4. 圆顶 ----
    const domeR = bw * 0.34;
    const domeCy = -LEG_H - bh;
    c.beginPath();
    c.arc(0, domeCy, domeR, Math.PI, 0);
    c.closePath();
    c.fillStyle = '#dde4ea';
    c.fill();
    c.strokeStyle = '#6f7a86';
    c.lineWidth = 1.8;
    c.stroke();

    // 圆顶上的横向加强环
    c.strokeStyle = 'rgba(110, 125, 140, 0.55)';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(0, domeCy, domeR * 0.62, Math.PI, 0);
    c.stroke();

    // ---- 5. 观察窗 ----
    // 主体中央一个大窗 + 顶部一个小窗，都是直角矩形（和飞船零件同一风格）
    const winW = bw * 0.54;
    const winH = bh * 0.34;
    const winY = -LEG_H - bh * 0.62;

    c.fillStyle = '#16303f';
    c.fillRect(-winW / 2, winY, winW, winH);
    c.strokeStyle = '#0d1f2a';
    c.lineWidth = 1.8;
    c.strokeRect(-winW / 2, winY, winW, winH);

    // 窗内反光：左上角斜条
    c.save();
    c.beginPath();
    c.rect(-winW / 2, winY, winW, winH);
    c.clip();
    c.fillStyle = 'rgba(140, 200, 240, 0.26)';
    c.beginPath();
    c.moveTo(-winW / 2, winY);
    c.lineTo(-winW / 2 + winW * 0.42, winY);
    c.lineTo(-winW / 2 + winW * 0.20, winY + winH);
    c.lineTo(-winW / 2, winY + winH);
    c.closePath();
    c.fill();
    c.restore();

    // 窗框十字分格
    c.strokeStyle = '#2a4050';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(0, winY);
    c.lineTo(0, winY + winH);
    c.stroke();

    // ---- 6. 顶部天线 ----
    c.strokeStyle = '#8a949e';
    c.lineWidth = 1.8;
    c.beginPath();
    c.moveTo(0, domeCy - domeR);
    c.lineTo(0, domeCy - domeR - 13);
    c.stroke();
    // 天线顶端的小灯
    c.beginPath();
    c.arc(0, domeCy - domeR - 14, 2.4, 0, Math.PI * 2);
    c.fillStyle = '#e8933a';
    c.fill();

    c.restore();
}

/**
 * 给调试/测试用：返回碰撞箱尺寸
 */
export function stationBox() {
    return { w: STATION_W, h: STATION_H, bodyW: BODY_W, bodyH: BODY_H, legH: LEG_H };
}
