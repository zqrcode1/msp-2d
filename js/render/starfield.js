// ==================== 星空（离屏预渲染 + 轻视差）====================
//
// 分两层：
//   远层：钉死屏幕（真·无穷远，零视差）—— 直接画一张，不平铺
//   近层：按「相机屏幕位移」累积 6%，四周留 128px 余量做可平铺瓦片
//
// 每帧只有 2~5 次 drawImage，成本可以忽略。
//
// 【为什么拆出来】
//   这块逻辑独立、只依赖画布尺寸，是 main.js 里最容易分离的一块。

import { makeStarLayer, STAR_COLORS } from './sky.js';

const STAR_PARALLAX = 0.06;      // 近层视差比例
const STAR_NEAR_MARGIN = 128;    // 近层四周留的余量（做可平铺瓦片）
const MAX_STEP = 48;             // 单帧视差最大位移：传送/开档时硬夹住，不瞬间横移

let farCv = null;
let nearCv = null;
let ox = 0, oy = 0;              // 近层视差累积位移
let camX = null, camY = null;    // 上一帧相机位置（求屏幕位移用）

function paintStars(c, stars) {
    for (const s of stars) {
        const [r, g, b] = STAR_COLORS[s.c];
        c.globalAlpha = s.a;
        c.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
        c.beginPath();
        c.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        c.fill();
        if (s.cross) {      // 十字亮星：横竖两道细光晕
            c.globalAlpha = s.a * 0.5;
            c.strokeStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
            c.lineWidth = 1;
            c.beginPath();
            c.moveTo(s.x - s.crossR, s.y); c.lineTo(s.x + s.crossR, s.y);
            c.moveTo(s.x, s.y - s.crossR); c.lineTo(s.x, s.y + s.crossR);
            c.stroke();
        }
    }
    c.globalAlpha = 1;
}

/**
 * 重建星空离屏图。画布尺寸变了要调这个。
 */
export function buildStarfield(w, h) {
    if (typeof document === 'undefined' || !document.createElement) return;

    // 远层：贴满画布，细小黯淡
    farCv = document.createElement('canvas');
    farCv.width = Math.max(1, w);
    farCv.height = Math.max(1, h);
    paintStars(farCv.getContext('2d'),
        makeStarLayer(20261031, farCv.width, farCv.height, 240,
            { rMin: 0.4, rMax: 1.1, aMin: 0.25, aMax: 0.7 }));

    // 近层：四周各留 128px 余量做成可平铺瓦片，稍大稍亮 + 十字亮星
    nearCv = document.createElement('canvas');
    nearCv.width = Math.max(1, w + STAR_NEAR_MARGIN * 2);
    nearCv.height = Math.max(1, h + STAR_NEAR_MARGIN * 2);
    paintStars(nearCv.getContext('2d'),
        makeStarLayer(975310, nearCv.width, nearCv.height, 84,
            { rMin: 0.8, rMax: 1.8, aMin: 0.5, aMax: 0.95, crosses: 7 }));

    resetStarfield();
}

/**
 * 每帧绘制星空。
 * @param {CanvasRenderingContext2D} c
 * @param {number} cx   相机 x（世界坐标）
 * @param {number} cy   相机 y
 * @param {number} zoom 当前缩放
 * @param {number} w    逻辑宽度
 * @param {number} h    逻辑高度
 * @param {number} alpha 整体不透明度（0..1，大气内淡出）
 */
export function drawStarfield(c, cx, cy, zoom, w, h, alpha) {
    if (!farCv || alpha <= 0.01) return;

    // 近层视差：相机屏幕位移累积，每帧硬夹 ±48px
    if (camX === null) {
        camX = cx; camY = cy;
    } else {
        const sdx = Math.max(-MAX_STEP, Math.min(MAX_STEP, (cx - camX) * zoom));
        const sdy = Math.max(-MAX_STEP, Math.min(MAX_STEP, (cy - camY) * zoom));
        ox += sdx * STAR_PARALLAX;
        oy += sdy * STAR_PARALLAX;
        camX = cx; camY = cy;
    }

    c.save();
    c.globalAlpha = alpha;

    // 远层：钉死屏幕，一次画完
    c.drawImage(farCv, 0, 0);

    // 近层：按累积位移平铺
    if (nearCv) {
        const tw = nearCv.width, th = nearCv.height;
        let sx = (-ox) % tw; if (sx > 0) sx -= tw;   // 归一到 (-tw, 0]
        let sy = (-oy) % th; if (sy > 0) sy -= th;
        for (let bx = sx; bx < w; bx += tw) {
            for (let by = sy; by < h; by += th) {
                c.drawImage(nearCv, bx, by);
            }
        }
    }

    c.restore();
}

/** 重置视差状态（换场景 / resize 时用） */
export function resetStarfield() {
    camX = null; camY = null;
    ox = 0; oy = 0;
}
