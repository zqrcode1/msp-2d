// ==================== 星球渲染（贴图圆盘 + 地形轮廓 + 大气光晕） ====================
// 喵星本体：程序生成的等距柱状贴图（assets/textures/miaoxing_albedo.png）
// 按球面坐标烘焙成正交投影圆盘，再叠径向暗角做出体积感。
//
// 【地形轮廓 —— 看到的地表就是撞到的地表】
// 碰撞走 groundRadiusAtWorld（宏观 ±25 km 山脉/海沟 + 中观 ±800 m 丘陵），
// 轮廓就按同一个函数逐角度采样。修这层之前星球轮廓是完美圆，
// 船停在山顶会视觉悬空 25 km。
//
// 【为什么全画在屏幕坐标】
// 世界坐标 250 万 px，深度缩放（zoom 最大 12）下设备坐标到 3e7 px，
// 画布路径是 float32，边缘会抖几像素；屏幕坐标恒在几万 px 内，精度稳。
// 世界→屏幕映射沿用渲染循环的同一套公式：
//   screen = (world - camera) * zoom + viewSize / 2
//
// 【为什么所有绘制操作都裁到视口】
// 贴地的星球屏幕半径是几百万 px —— 巨型 drawImage/填充配合路径裁剪，
// 会逼光栅化器为整个操作边界生成蒙版（几十万亿像素），浏览器直接假死。
// 所以：裁剪区域是「沿轮廓的等厚条带」（厚度只到视口对角线），
// drawImage 只画视口内的子矩形，渐变填充用 fillRect 视口矩形。
//
// 【为什么用贴图而不是直接画多边形】
//   · 多边形放大后边缘是硬折线，像色块拼贴
//   · 贴图的海岸线是连续的，任意缩放都不失真
//   · 换个星球只要换张贴图，不用改绘制代码
//
// 无头环境（node 测试）没有 Image/canvas —— 贴图加载直接标 failed，
// 绘制退到「实色球 + 地形轮廓」，不炸。绘制接线在 main.js 渲染循环。

import { groundRadiusAtWorld, MACRO_AMPLITUDE_PX, MESO_AMPLITUDE_PX } from '../world/terrain.js';
import { atmoThickness } from '../world/planet.js';
import { ATMO_SCALE_HEIGHT } from '../core/constants.js';

// 【卡通贴图】不是真实星球的样子 —— 扁平色块大陆 + 极地冰盖
const MIAOXING_TEX_URL = 'assets/textures/miaoxing_albedo_cartoon.png';

// ==================== 视角旋转：屏幕坐标变换 ====================
// 飞船视角下整幅画面绕屏幕中心旋转 viewRot（弧度，屏幕空间 +顺时针）。
// 下面的星球绘制全用「屏幕坐标」直算（psx/psy + 视口矩形），
// 旋转后必须把这套屏幕坐标也转过来，否则星球会位置错 / 被斜切。
//
// 约定：viewRot=0 时是恒等变换（星球视角，行为完全不变）。
// 星球在屏幕上的位置。返回 [psx, psy, prs]
// 【注意】ctx 已经被旋转了（main.js 里整幅旋转）——
//   这里用「未旋转」的屏幕坐标是对的：在旋转的 ctx 里画这个点，
//   它正好落在旋转后的正确位置。所以这里**不能再旋转**（会转两次）。
function _planetScreen(planet, cam, viewW, viewH, viewRot) {
    const zoom = cam.zoom;
    const sx = (planet.x - cam.x) * zoom + viewW / 2;
    const sy = (planet.y - cam.y) * zoom + viewH / 2;
    return [sx, sy, planet.radius * zoom];
}

const _miaoxingTex = {
    img: null,
    ready: false,
    failed: false,
    loading: false,
    cache: null,        // { size, rot, canvas }
};

function loadMiaoxingTexture() {
    if (_miaoxingTex.loading || _miaoxingTex.ready || _miaoxingTex.failed) return;

    // 无头环境（node 测试）没有 Image / document，直接标记失败
    if (typeof Image === 'undefined' || typeof document === 'undefined') {
        _miaoxingTex.failed = true;
        return;
    }

    _miaoxingTex.loading = true;
    const img = new Image();
    img.onload = function () {
        _miaoxingTex.img = img;
        _miaoxingTex.ready = true;
        _miaoxingTex.loading = false;
        _miaoxingTex.cache = null;
        _srcData = null;   // 新图到位，源像素缓存作废
        console.log('[喵星] 贴图已加载 ' + img.width + 'x' + img.height);
    };
    img.onerror = function () {
        _miaoxingTex.failed = true;
        _miaoxingTex.loading = false;
        console.warn('[喵星] 贴图加载失败，退回纯色底');
    };
    img.src = MIAOXING_TEX_URL;
}
loadMiaoxingTexture();

// 源图像素缓存：烘焙只跟「哪张图」有关，跟尺寸/角度无关 —— 解码一次反复用。
// 旧实现每 ~0.3s 重烘一次，每次都把整张 2048×1024 源图重新 drawImage +
// getImageData，纯浪费。
let _srcData = null;   // { img, data, sw, sh }

function _sourceData() {
    const img = _miaoxingTex.img;
    if (typeof document === 'undefined' || !img) return null;
    if (_srcData && _srcData.img === img) return _srcData;

    const sw = img.width, sh = img.height;
    const srcCv = document.createElement('canvas');
    srcCv.width = sw;
    srcCv.height = sh;
    const sc = srcCv.getContext('2d');
    sc.drawImage(img, 0, 0);
    let sd;
    try {
        sd = sc.getImageData(0, 0, sw, sh).data;
    } catch (e) {
        // canvas 被污染（file:// 直接双击打开时图片按跨域资源处理）：像素读不了
        // = 整条烘焙管线不可用。标记失败退纯色球 —— 绝不能让异常冒出去，
        // 否则渲染循环每帧都炸（表现就是「游戏坏掉啥都没法做」）。
        _miaoxingTex.ready = false;
        _miaoxingTex.failed = true;
        _miaoxingTex.cache = null;
        console.warn('[喵星] 贴图像素不可读（canvas 污染，可能是 file:// 直开），退回纯色球');
        return null;
    }
    _srcData = { img: img, data: sd, sw: sw, sh: sh };
    return _srcData;
}

// 把贴图按球面投影烘成一张正方形离屏图
function _bakeMiaoxingDisc(sizePx, rotRad) {
    const src = _sourceData();
    if (!src) return null;
    const sd = src.data, sw = src.sw, sh = src.sh;

    const cv = document.createElement('canvas');
    cv.width = sizePx;
    cv.height = sizePx;
    const c2 = cv.getContext('2d');
    const out = c2.createImageData(sizePx, sizePx);
    const od = out.data;

    const half = sizePx / 2;
    const R = half;
    const cosR = Math.cos(rotRad), sinR = Math.sin(rotRad);

    for (let py = 0; py < sizePx; py++) {
        const dy = (py + 0.5 - half) / R;
        for (let px2 = 0; px2 < sizePx; px2++) {
            const dx = (px2 + 0.5 - half) / R;
            const d2 = dx * dx + dy * dy;
            const oi = (py * sizePx + px2) * 4;

            if (d2 > 1.0) {
                od[oi + 3] = 0;
                continue;
            }

            // 正交投影的逆：屏幕 (dx, dy) -> 球面 (x, y, z)
            const z = Math.sqrt(Math.max(0, 1.0 - d2));
            let sx3 = dx, sy3 = dy, sz3 = z;

            // 自转：绕 Y 轴旋转，三个分量一起转
            if (cosR !== 1 || sinR !== 0) {
                const rx = sx3 * cosR + sz3 * sinR;
                const rz = -sx3 * sinR + sz3 * cosR;
                sx3 = rx;
                sz3 = rz;
            }

            // 球面 -> 经纬度 -> UV
            const latv = Math.asin(Math.max(-1, Math.min(1, sy3)));
            const lonv = Math.atan2(sx3, sz3);
            let u = (lonv / (Math.PI * 2)) + 0.5;
            let v = 0.5 - latv / Math.PI;

            u = u - Math.floor(u);
            v = Math.max(0, Math.min(1, v));

            let tx = Math.floor(u * sw);
            let ty = Math.floor(v * sh);
            if (tx >= sw) tx = sw - 1;
            if (ty >= sh) ty = sh - 1;
            if (tx < 0) tx = 0;
            if (ty < 0) ty = 0;

            const si = (ty * sw + tx) * 4;
            od[oi]     = sd[si];
            od[oi + 1] = sd[si + 1];
            od[oi + 2] = sd[si + 2];
            od[oi + 3] = 255;
        }
    }

    c2.putImageData(out, 0, 0);
    return cv;
}

// ---- 屏幕几何：地形轮廓采样 ----

// 可见弧段的半角（度）。视口矩形整体落在「以屏幕中心为圆心、halfDiag 为
// 半径」的圆内，于是任何可见点与「屏幕中心方向」的夹角满足正弦定理：
//   sin(角) = |可见点-屏幕中心| / dist ≤ halfDiag / dist
// dist ≤ halfDiag（星球中心就在屏内）时返回 180，即整圈都可能可见。
export function visibleArcSpan(dist, halfDiag) {
    if (dist <= 1e-6 || dist <= halfDiag) return 180;
    return Math.asin(Math.min(1, halfDiag / dist)) * 180 / Math.PI;
}

// 轮廓采样步长（度）：相邻采样点在屏幕上相距约 1px，
// 钳在 [0.001, 0.5] —— 下限保深 zoom 的帧成本，上限保远 zoom 的形状。
export function silhouetteStepDeg(zoom, baseRadius) {
    const d = (1 / (zoom * baseRadius)) * 180 / Math.PI;
    return Math.max(0.001, Math.min(0.5, d));
}

const SILHOUETTE_MAX_POINTS = 6000;   // 安全阀：极端参数下采样点数封顶

// 采样可见弧段。返回 null 表示起伏在屏幕上不足半像素（圆快路径）；
// 否则 [{ax, ay, ux, uy, rs}]：屏幕坐标 + 从星球屏幕中心出发的单位径向 + 屏幕地表半径。
function sampleGroundArc(planet, cam, viewW, viewH, viewRot) {
    const zoom = cam.zoom;
    const screenAmp = (MACRO_AMPLITUDE_PX + MESO_AMPLITUDE_PX) * zoom;
    if (screenAmp < 0.5) return null;

    const [psx, psy, prs] = _planetScreen(planet, cam, viewW, viewH, viewRot);
    const rot = viewRot || 0;
    const cs = Math.cos(rot), sn = Math.sin(rot);

    // 星球整体（含余量）都在视口内 → 画整圈；否则只画朝向屏幕中心的那段弧
    const slack = Math.max(viewW, viewH) * 0.15 + prs * 0.1 + 64;
    let fromDeg, spanDeg;
    if (!rot && psx - prs >= -slack && psx + prs <= viewW + slack &&
        psy - prs >= -slack && psy + prs <= viewH + slack) {
        fromDeg = -180;
        spanDeg = 360;
    } else if (rot) {
        // 旋转后坐标系不是轴对齐矩形，可见弧的判定会算错 → 直接画整圈（保底）
        fromDeg = -180;
        spanDeg = 360;
    } else {
        const dx = viewW / 2 - psx, dy = viewH / 2 - psy;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const halfDiag = Math.sqrt(viewW * viewW + viewH * viewH) / 2;
        const centerDeg = Math.atan2(dy, dx) * 180 / Math.PI;
        // 1.3 倍余量：吃掉「边界圆 vs 矩形互切」的松量。必须按比例给——
        // 深 zoom 下可见弧只有百分之几度，常数余量会白白放大采样数。
        // 钳 180：星球中心就在屏内时按整圈处理。
        const half = Math.min(180, visibleArcSpan(dist, halfDiag) * 1.3);
        fromDeg = centerDeg - half;
        spanDeg = half * 2;
    }

    let step = silhouetteStepDeg(zoom, planet.radius);
    if (spanDeg / step > SILHOUETTE_MAX_POINTS) {
        step = spanDeg / SILHOUETTE_MAX_POINTS;
    }

    const samples = [];
    for (let a = fromDeg; a <= fromDeg + spanDeg + step * 0.5; a += step) {
        const rad = a * Math.PI / 180;
        const ca = Math.cos(rad), sa = Math.sin(rad);
        // 碰撞真值：这个方向上的地表半径（宏观高度场 + 中观正弦）
        const gr = groundRadiusAtWorld(planet.x + ca * planet.radius,
                                       planet.y + sa * planet.radius);
        const ax = (planet.x + ca * gr - cam.x) * zoom + viewW / 2;
        const ay = (planet.y + sa * gr - cam.y) * zoom + viewH / 2;
        // 【视角】不再旋转采样点 —— ctx 已经被整幅旋转了，
        //   在这里再转会「转两次」。画出来的点跟着 ctx 一起转，位置就对。
        const dxs = ax - psx, dys = ay - psy;
        const len = Math.sqrt(dxs * dxs + dys * dys) || 1;
        samples.push({ ax: ax, ay: ay, ux: dxs / len, uy: dys / len, rs: gr * zoom });
    }
    return samples;
}

// 地形轮廓采样点（屏幕坐标数组）。返回 null 表示起伏在屏幕上不足半像素
// —— 完美圆就是碰撞真值，走圆快路径。导出供测试。
export function groundOutlinePoints(planet, cam, viewW, viewH, viewRot) {
    const samples = sampleGroundArc(planet, cam, viewW, viewH, viewRot);
    if (!samples) return null;
    return samples.map(s => ({ x: s.ax, y: s.ay }));
}

// 轮廓线（开放折线，供描边）：只描地表弧线本身，不闭合。
function traceGroundLine(c, psx, psy, prs, samples) {
    c.beginPath();
    if (samples) {
        c.moveTo(samples[0].ax, samples[0].ay);
        for (let i = 1; i < samples.length; i++) c.lineTo(samples[i].ax, samples[i].ay);
    } else {
        c.arc(psx, psy, prs, 0, Math.PI * 2);
    }
}

// 轮廓区域（闭合多边形，供裁剪/填充）：沿地表弧线的等厚条带。
// 【为什么是条带而不是「弧线 + 星球中心」的扇形】贴地时星球屏幕中心在
// 几百万 px 外，扇形路径的边界框同样巨大 —— 会逼光栅化器大面积生成蒙版。
// 条带厚度只需盖过视口对角线：屏幕上「弧线以下」的可见区域全在带内。
// 【为什么不能用弦闭合】局部弧段（贴地时整段弧只有百分之几度）的弦矢高
// 不足 1px，闭合出的是发丝缝，星体本体会整个被裁没。
function traceGroundRegion(c, psx, psy, prs, samples, depth) {
    c.beginPath();
    if (samples) {
        c.moveTo(samples[0].ax, samples[0].ay);
        for (let i = 1; i < samples.length; i++) c.lineTo(samples[i].ax, samples[i].ay);
        // 内圈回程：每点沿径向向星球中心收 depth（整圈入画时收成圆心点）
        for (let i = samples.length - 1; i >= 0; i--) {
            const s = samples[i];
            const rin = Math.max(0, s.rs - depth);
            c.lineTo(psx + s.ux * rin, psy + s.uy * rin);
        }
    } else {
        c.arc(psx, psy, prs, 0, Math.PI * 2);
    }
    c.closePath();
}

// 星球本体。屏幕空间调用 —— ctx 上不应带世界变换。
// viewRot = 视角旋转（弧度，飞船视角）。0 = 星球视角（行为不变）。
export function drawPlanetBody(c, planet, cam, viewW, viewH, rotRad, viewRot) {
    const zoom = cam.zoom;
    const [psx, psy, prs] = _planetScreen(planet, cam, viewW, viewH, viewRot);
    if (prs < 0.5) return;   // 太小看不清 —— 屏幕层有箭头指路

    // 贴图放大 1%：山峰最高长到 1.01R，贴图必须延伸到山体下面
    const ampRatio = MACRO_AMPLITUDE_PX / planet.radius;
    const maxR = prs * (1 + ampRatio);
    // 出屏早退：视口矩形与「星球外接圆」分离才跳过（圆 vs 矩形的最近点判定）
    const cx0 = Math.max(0, Math.min(viewW, psx));
    const cy0 = Math.max(0, Math.min(viewH, psy));
    const dxC = psx - cx0, dyC = psy - cy0;
    if (dxC * dxC + dyC * dyC > maxR * maxR) return;

    const samples = sampleGroundArc(planet, cam, viewW, viewH, viewRot);
    const screenAmp = (MACRO_AMPLITUDE_PX + MESO_AMPLITUDE_PX) * zoom;
    const viewDiag = Math.sqrt(viewW * viewW + viewH * viewH);
    // 条带厚度：整圈入画（星球全部可见）要盖到圆心；局部弧只要盖过视口对角线
    const depth = (samples && samples.length && screenAmp >= 0.5 &&
                   viewDiag < prs * 2)
        ? viewDiag + 128
        : prs * 2 + screenAmp + 128;

    c.save();
    traceGroundRegion(c, psx, psy, prs, samples, depth);
    c.clip();

    // 【视角】旋转后「视口矩形」也跟着转 —— 用大矩形（3× 视口，以屏幕中心为中心）
    //   才能盖满旋转后的画面（否则露出斜的缺口）
    const VR = viewRot || 0;
    const bigX = VR ? -viewW : 0, bigY = VR ? -viewH : 0;
    const bigW = VR ? viewW * 3 : viewW, bigH = VR ? viewH * 3 : viewH;

    if (!_miaoxingTex.ready) {
        // 贴图没到（node 无头 / 加载失败）：实色球 + 地形轮廓，避免纯黑
        c.fillStyle = '#1e3448';
        c.fillRect(bigX, bigY, bigW, bigH);
        c.restore();
        return;
    }

    // 烘焙尺寸跟屏幕直径走；缓存按 (size, rot) 失效
    let size = Math.ceil(prs * 2);
    size = Math.max(64, Math.min(1024, size));
    size = size & ~1;
    const rot = rotRad || 0;
    const cache = _miaoxingTex.cache;
    const needRebake = !cache
        || Math.abs(cache.size - size) > 8
        || Math.abs(cache.rot - rot) > 0.012;
    if (needRebake) {
        const disc = _bakeMiaoxingDisc(size, rot);
        if (disc) _miaoxingTex.cache = { size: size, rot: rot, canvas: disc };
    }
    const disc = _miaoxingTex.cache && _miaoxingTex.cache.canvas;

    if (disc) {
        // 只画视口内的子矩形：贴图圆盘目标矩形有五百万 px 见方，
        // 全量画 + 路径裁剪会逼光栅化器生成巨型蒙版（浏览器假死的元凶）。
        // 【视角】旋转时用大矩形（旋转后的视口包围盒）
        const x0 = Math.max(bigX, Math.floor(psx - maxR));
        const y0 = Math.max(bigY, Math.floor(psy - maxR));
        const x1 = Math.min(bigX + bigW, Math.ceil(psx + maxR));
        const y1 = Math.min(bigY + bigH, Math.ceil(psy + maxR));
        if (x1 > x0 && y1 > y0) {
            const scale = size / (maxR * 2);
            c.imageSmoothingEnabled = true;
            c.drawImage(disc,
                (x0 - (psx - maxR)) * scale, (y0 - (psy - maxR)) * scale,
                (x1 - x0) * scale, (y1 - y0) * scale,
                x0, y0, x1 - x0, y1 - y0);
        }
    } else {
        c.fillStyle = '#1e3448';
        c.fillRect(bigX, bigY, bigW, bigH);   // 烘焙失败兜底（裁剪已是轮廓区域）
    }

    // 边缘暗角：球体体积感（固定左上受光方向）。裁剪已把范围限制在
    // 轮廓条带/圆内，fillRect 视口矩形即可，不必画巨径圆。
    const shade = c.createRadialGradient(
        psx - maxR * 0.35, psy - maxR * 0.35, maxR * 0.28,
        psx, psy, maxR
    );
    shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    shade.addColorStop(0.66, 'rgba(0, 0, 0, 0)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.46)');
    c.fillStyle = shade;
    c.fillRect(bigX, bigY, bigW, bigH);

    c.restore();
}

// 地表轮廓路径（屏幕空间，只建路径不描边 —— 线宽/颜色由调用方定）。
// main.js 屏幕层用它替代旧的正圆描边。
export function tracePlanetGround(c, planet, cam, viewW, viewH, viewRot) {
    const zoom = cam.zoom;
    const [psx, psy, prs] = _planetScreen(planet, cam, viewW, viewH, viewRot);
    traceGroundLine(c, psx, psy, prs, sampleGroundArc(planet, cam, viewW, viewH, viewRot));
}

// 大气光晕：不再画一大圈蓝雾 —— 只在星球边缘留一层很窄的冷光，
// 像真空中看到的地球边缘那样。浓度可以看出来，但不成蓝色调。
// 原实现画在世界坐标；这里平移到屏幕坐标（长度全部乘 zoom），视觉一致。
export function drawAtmosphereHalo(c, planet, cam, viewW, viewH, viewRot) {
    const zoom = cam.zoom;
    const [psx, psy, prs] = _planetScreen(planet, cam, viewW, viewH, viewRot);
    if (prs < 1) return;

    const outer = Math.min(atmoThickness() * 0.5, ATMO_SCALE_HEIGHT * 2.2) * zoom;
    if (psx + prs + outer < 0 || psx - prs - outer > viewW ||
        psy + prs + outer < 0 || psy - prs - outer > viewH) return;

    const h = ATMO_SCALE_HEIGHT * zoom;
    const atmoGrad = c.createRadialGradient(psx, psy, prs, psx, psy, prs + outer);
    for (let i = 0; i <= 6; i++) {
        const f = i / 6;
        const dens = Math.exp(-(outer * f) / h);
        // 透明度上限 0.14，颜色偏中性灰蓝而不是亮蓝
        const alpha = 0.14 * dens;
        atmoGrad.addColorStop(f, 'rgba(150, 175, 200, ' + alpha.toFixed(3) + ')');
    }
    c.beginPath();
    c.arc(psx, psy, prs + outer, 0, Math.PI * 2);
    c.fillStyle = atmoGrad;
    c.fill();
}
