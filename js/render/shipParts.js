// ==================== 飞船零件绘制（纯函数） ====================
// 全部「参数进、画布副作用出」：不读任何游戏状态，Node 可直接 import。
// 颜色/尺寸来源：PART_TYPES 条目（t.body/t.edge/t.accent）+ 硬编码色值。
// 调用方：main.js 的 drawShip（主船）与残骸循环。
// 注意：build.html 造船厂里还有一份同款内联副本，
// 「三方收敛成共享模块」是 Phase 3 的既定计划，不在本文件职责内。

import { PART_TYPES } from '../ship/partTypes.js';

// 零件轮廓：直角矩形（去掉了所有圆角 —— 圆角在像素风的太空游戏里很违和）
// 名字保留 shipRoundRect 是为了不改几十个调用点
export function shipRoundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.rect(x, y, w, h);
}

// 真正的直角矩形（语义清晰版，新代码用这个）
export function shipRect(c, x, y, w, h) {
    c.beginPath();
    c.rect(x, y, w, h);
}

// 切角矩形：左上 / 右下各切一个 45° 小角，比纯矩形有机械感
//   控舱、发动机这类「硬边」部件用这个
export function shipBeveledRect(c, x, y, w, h, bevel) {
    const b = Math.min(bevel, w * 0.3, h * 0.3);
    c.beginPath();
    c.moveTo(x + b, y);
    c.lineTo(x + w, y);
    c.lineTo(x + w, y + h - b);
    c.lineTo(x + w - b, y + h);
    c.lineTo(x, y + h);
    c.lineTo(x, y + b);
    c.closePath();
}

// ==================== 指令舱（Spaceflight Simulator 风格）====================
// 顶部对接环 → 银白锥形舱体 → 侧面舷窗 → 底部黑色隔热盾。全部矢量绘制。
export function drawCapsule(c, x, y, w, h) {
    const cx = x + w / 2;

    // 1) 顶部对接环
    //    宽度 = 舱体顶部的宽度（0.58 w），这样和上面的降落伞底部正好对齐。
    //    直角矩形，不用圆角。
    const ringH = h * 0.10, ringW = w * 0.58;
    shipRect(c, cx - ringW / 2, y, ringW, ringH);
    c.fillStyle = '#b8c2cd';
    c.fill();
    // 左亮右暗
    c.fillStyle = 'rgba(255, 255, 255, 0.42)';
    c.fillRect(cx - ringW / 2 + 1, y + 1, Math.max(1.5, ringW * 0.14), ringH - 2);
    c.fillStyle = 'rgba(0, 0, 0, 0.20)';
    c.fillRect(cx + ringW / 2 - Math.max(2, ringW * 0.14), y + 1,
               Math.max(1.5, ringW * 0.14), ringH - 2);
    c.strokeStyle = '#5a636d'; c.lineWidth = 1;
    shipRect(c, cx - ringW / 2 + 0.5, y + 0.5, ringW - 1, ringH - 1);
    c.stroke();

    // 2) 舱体：上窄下宽的直角梯形
    //    顶部宽度 = 降落伞底部宽度，保证接得上
    const bodyTop = y + ringH * 0.75, bodyBot = y + h * 0.80;
    const topW = w * 0.58, botW = w * 0.98;
    c.beginPath();
    c.moveTo(cx - topW / 2, bodyTop);
    c.lineTo(cx + topW / 2, bodyTop);
    c.lineTo(cx + botW / 2, bodyBot);
    c.lineTo(cx - botW / 2, bodyBot);
    c.closePath();
    // 舱体：实色，靠左右两条明暗带做出圆柱感（不用渐变）
    c.fillStyle = '#e2e8ef'; c.fill();
    c.strokeStyle = '#6f7a86'; c.lineWidth = 1.2; c.stroke();

    c.save(); c.clip();
    // 左侧亮带 / 右侧暗带：模拟圆柱受光
    c.fillStyle = 'rgba(255, 255, 255, 0.55)';
    c.fillRect(cx - botW / 2, bodyTop, botW * 0.16, bodyBot - bodyTop);
    c.fillStyle = 'rgba(90, 105, 120, 0.22)';
    c.fillRect(cx + botW / 2 - botW * 0.16, bodyTop, botW * 0.16, bodyBot - bodyTop);
    c.strokeStyle = 'rgba(120, 132, 146, 0.55)'; c.lineWidth = 1;
    for (const f of [0.32, 0.68]) {
        const px = cx - botW / 2 + botW * f;
        c.beginPath(); c.moveTo(px, bodyTop); c.lineTo(px, bodyBot); c.stroke();
    }
    c.fillStyle = 'rgba(255,255,255,0.35)';
    c.fillRect(cx - botW / 2, bodyBot - h * 0.06, botW, h * 0.025);
    c.restore();

    // 3) 舷窗：一个深蓝色梯形（不是圆形，和舱体形状呼应）
    //    位置在舱体上部，形状跟着舱体的斜率走
    const winTopY = bodyTop + (bodyBot - bodyTop) * 0.18;
    const winBotY = bodyTop + (bodyBot - bodyTop) * 0.52;
    // 该高度处舱体的实际左右边界（线性插值）
    function bodyHalfWAt(f) {
        return (topW + (botW - topW) * f) / 2;
    }
    const fTop = (winTopY - bodyTop) / (bodyBot - bodyTop);
    const fBot = (winBotY - bodyTop) / (bodyBot - bodyTop);
    // 舷窗比舱体窄一圈，留出边框
    const winTopHalf = bodyHalfWAt(fTop) * 0.62;
    const winBotHalf = bodyHalfWAt(fBot) * 0.62;

    c.beginPath();
    c.moveTo(cx - winTopHalf, winTopY);
    c.lineTo(cx + winTopHalf, winTopY);
    c.lineTo(cx + winBotHalf, winBotY);
    c.lineTo(cx - winBotHalf, winBotY);
    c.closePath();
    // 深蓝色玻璃
    c.fillStyle = '#16303f';
    c.fill();
    c.strokeStyle = '#0d1f2a';
    c.lineWidth = Math.max(1, w * 0.012);
    c.stroke();

    // 玻璃上的反光：左上角一道斜的高光
    c.save();
    c.clip();
    c.fillStyle = 'rgba(140, 200, 240, 0.28)';
    c.beginPath();
    c.moveTo(cx - winTopHalf, winTopY);
    c.lineTo(cx - winTopHalf + winTopHalf * 0.9, winTopY);
    c.lineTo(cx - winBotHalf + winBotHalf * 0.9, winBotY);
    c.lineTo(cx - winBotHalf, winBotY);
    c.closePath();
    c.fill();
    c.restore();

    // 4) 底部隔热盾
    c.beginPath();
    c.moveTo(cx - botW / 2, bodyBot - 1);
    c.lineTo(cx + botW / 2, bodyBot - 1);
    c.lineTo(cx + botW * 0.44, y + h);
    c.lineTo(cx - botW * 0.44, y + h);
    c.closePath();
    // 隔热盾：实色深灰（去掉横向渐变）
    c.fillStyle = '#3d444c'; c.fill();
    c.strokeStyle = '#1a1d21'; c.lineWidth = 1; c.stroke();
    c.save(); c.clip();
    c.strokeStyle = 'rgba(15, 17, 20, 0.8)'; c.lineWidth = 0.9;
    for (const f of [0.25, 0.5, 0.75]) {
        const px = cx - botW * 0.44 + botW * 0.88 * f;
        c.beginPath(); c.moveTo(px, bodyBot); c.lineTo(px, y + h); c.stroke();
    }
    c.restore();
}

// 和造船厂里是同一套画法，只是尺寸参数不同
// 伞包自动吸附：探测四边/四角的相邻部件，返回吸附方向。
// 伞包画得小（格内 55%），若总是居中会在自己的格子里悬空——
// 贴向有结构的那一侧/那个角，视觉上才算装在船上。
export function chuteAnchor(def, part) {
    const t = PART_TYPES[part.type];
    const band = (x0, x1, y0, y1) => def.parts.some(q => {
        if (q.id === part.id) return false;
        const qt = PART_TYPES[q.type];
        return x0 < q.x + qt.w && x1 > q.x && y0 < q.y + qt.h && y1 > q.y;
    });
    const W = part.x, E = part.x + t.w, S = part.y, N = part.y + t.h;
    // 注意网格 y 轴向上：S-1..S 是网格下方（屏幕上也是下方），
    // N..N+1 是网格上方。字段名用 below/above（网格语义），避免与屏幕方向混淆。
    return {
        below: band(W - 1, E + 1, S - 1, S),
        above: band(W - 1, E + 1, N, N + 1),
        left:  band(W - 1, W, S - 1, N + 1),
        right: band(E, E + 1, S - 1, N + 1),
    };
}

export function drawShipPart(c, type, t, x, y, w, h, anchor) {
    if (type === 'capsule') {
        drawCapsule(c, x, y, w, h);

    } else if (type === 'tank') {
        // 燃料箱：实色底部 + 左侧一条亮边做体积感（不用渐变）
        shipRect(c, x, y, w, h);
        c.fillStyle = t.body;
        c.fill();
        // 左缘高光（2px 亮条）
        const hiW = Math.max(1.5, w * 0.09);
        c.fillStyle = 'rgba(255, 255, 255, 0.42)';
        c.fillRect(x + 1, y + 1, hiW, h - 2);
        // 右缘暗边
        c.fillStyle = 'rgba(0, 0, 0, 0.18)';
        c.fillRect(x + w - hiW, y + 1, hiW - 1, h - 2);
        // 边框
        c.strokeStyle = t.edge; c.lineWidth = 1;
        shipRect(c, x + 0.5, y + 0.5, w - 1, h - 1); c.stroke();
        // 橙色警示带
        c.fillStyle = t.accent;
        const bandH = Math.max(2, h * 0.06);
        c.fillRect(x + 2, y + h * 0.32, w - 4, bandH);
        c.fillRect(x + 2, y + h * 0.60, w - 4, bandH);

    } else if (type === 'engine') {
        // 发动机 = 上方扁长方形（机匣） + 下方梯形（喷管）
        //   ┌──────────┐   扁长方形：高度只有 30%
        //   └──────────┘
        //     ╱──────╲     梯形：向上收窄
        //    ╱        ╲
        //   └──────────┘
        const bodyH = h * 0.30;
        const nozTopW = w * 0.64;
        const nozBotW = w * 0.98;
        const nozTopX = x + (w - nozTopW) / 2;
        const nozBotX = x + (w - nozBotW) / 2;

        // 1) 扁长方形机匣
        shipRect(c, x, y, w, bodyH);
        c.fillStyle = t.body;
        c.fill();
        c.fillStyle = 'rgba(255, 255, 255, 0.30)';
        c.fillRect(x + 1, y + 1, Math.max(1.5, w * 0.10), bodyH - 2);
        c.fillStyle = 'rgba(0, 0, 0, 0.20)';
        c.fillRect(x + w - Math.max(2, w * 0.10), y + 1, Math.max(1.5, w * 0.10), bodyH - 2);
        c.strokeStyle = t.edge; c.lineWidth = 1;
        shipRect(c, x + 0.5, y + 0.5, w - 1, bodyH - 1);
        c.stroke();

        // 2) 梯形喷管
        c.beginPath();
        c.moveTo(nozTopX, y + bodyH);
        c.lineTo(nozTopX + nozTopW, y + bodyH);
        c.lineTo(nozBotX + nozBotW, y + h);
        c.lineTo(nozBotX, y + h);
        c.closePath();
        c.fillStyle = '#4e5863';
        c.fill();
        c.strokeStyle = t.edge; c.lineWidth = 1;
        c.stroke();

        // 3) 梯形内部燃烧室（再收窄）
        const inTopW = nozTopW * 0.62;
        const inBotW = nozBotW * 0.64;
        const inTopX = nozTopX + (nozTopW - inTopW) / 2;
        const inBotX = nozBotX + (nozBotW - inBotW) / 2;
        c.beginPath();
        c.moveTo(inTopX, y + bodyH + 1.5);
        c.lineTo(inTopX + inTopW, y + bodyH + 1.5);
        c.lineTo(inBotX + inBotW, y + h - 1);
        c.lineTo(inBotX, y + h - 1);
        c.closePath();
        c.fillStyle = '#2b323a';
        c.fill();

        // 4) 喷口底缘亮线
        c.strokeStyle = 'rgba(255, 255, 255, 0.25)';
        c.lineWidth = Math.max(1, h * 0.018);
        c.beginPath();
        c.moveTo(inBotX + 1, y + h - 1.5);
        c.lineTo(inBotX + inBotW - 1, y + h - 1.5);
        c.stroke();
    } else if (type === 'chute') {
        // 包好的降落伞：格内 55% 的暗橙伞包 + 捆扎带
        // （自动吸附：贴向相邻结构那一侧/那个角，不悬空）
        // 宽度对齐控制舱顶部（0.58 w），高度保持 0.55
        const pw = w * 0.58, ph = h * 0.55;
        const sx = (w - pw) / 2, sy = (h - ph) / 2;
        const anc = anchor || {};
        const px = x + sx + (anc.right ? sx : 0) - (anc.left ? sx : 0);
        // 网格下方 = 屏幕下方：有结构就贴下去
        const py = y + sy + (anc.below ? sy : 0) - (anc.above ? sy : 0);
        // 伞包：梯形（上窄下宽），像收拢的伞衣
        // 底部宽度 = 控制舱顶部宽度（0.58 w），正好接上
        const topW = pw * 0.52;
        const topX = px + (pw - topW) / 2;

        c.beginPath();
        c.moveTo(topX, py);
        c.lineTo(topX + topW, py);
        c.lineTo(px + pw, py + ph);
        c.lineTo(px, py + ph);
        c.closePath();
        c.fillStyle = '#a86a24';
        c.fill();

        // 左右明暗带（裁到梯形内）
        c.save();
        c.clip();
        c.fillStyle = 'rgba(255, 220, 160, 0.30)';
        c.beginPath();
        c.moveTo(topX + 1, py);
        c.lineTo(topX + topW * 0.30, py);
        c.lineTo(px + pw * 0.32, py + ph);
        c.lineTo(px + 1, py + ph);
        c.closePath();
        c.fill();
        c.fillStyle = 'rgba(0, 0, 0, 0.22)';
        c.beginPath();
        c.moveTo(topX + topW * 0.72, py);
        c.lineTo(topX + topW - 1, py);
        c.lineTo(px + pw - 1, py + ph);
        c.lineTo(px + pw * 0.70, py + ph);
        c.closePath();
        c.fill();
        c.restore();

        // 边框
        c.beginPath();
        c.moveTo(topX + 0.5, py + 0.5);
        c.lineTo(topX + topW - 0.5, py + 0.5);
        c.lineTo(px + pw - 0.5, py + ph - 0.5);
        c.lineTo(px + 0.5, py + ph - 0.5);
        c.closePath();
        c.strokeStyle = '#5a3a10'; c.lineWidth = 1;
        c.stroke();

        // 两道横向收紧带
        c.strokeStyle = 'rgba(201, 180, 138, 0.72)';
        c.lineWidth = Math.max(1, ph * 0.06);
        for (const f of [0.40, 0.74]) {
            const yl = py + ph * f;
            const lx = topX + (px - topX) * f;
            const rx = (topX + topW) + ((px + pw) - (topX + topW)) * f;
            c.beginPath();
            c.moveTo(lx + 1, yl);
            c.lineTo(rx - 1, yl);
            c.stroke();
        }

        // 顶部开伞扣
        c.fillStyle = '#c9b48a';
        c.fillRect(topX + topW * 0.32, py - Math.max(1.5, ph * 0.06),
                   topW * 0.36, Math.max(2, ph * 0.09));

    } else if (type === 'decoupler') {
        // 分离器：深灰扁环 + 黄色警示条纹（按空格切断）
        // 分离器：实色薄环 + 上下亮暗边
        shipRect(c, x, y, w, h);
        c.fillStyle = t.body;
        c.fill();
        c.fillStyle = 'rgba(255, 255, 255, 0.16)';
        c.fillRect(x + 1, y + 1, w - 2, Math.max(1, h * 0.12));
        c.fillStyle = 'rgba(0, 0, 0, 0.22)';
        c.fillRect(x + 1, y + h - Math.max(1, h * 0.12) - 1, w - 2, Math.max(1, h * 0.12));
        c.strokeStyle = t.edge; c.lineWidth = 1;
        shipRect(c, x + 0.5, y + 0.5, w - 1, h - 1); c.stroke();
        c.fillStyle = t.accent;
        const bandH = Math.max(1.5, h * 0.18);
        c.fillRect(x + 1, y + h * 0.2, w - 2, bandH);
        c.fillRect(x + 1, y + h * 0.62, w - 2, bandH);
    }
}
