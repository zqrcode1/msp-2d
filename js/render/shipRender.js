// ==================== 飞船 / 降落伞绘制 ====================
//
// 【两个函数】
//   drawShip(c, engineOn, now)  把船体部件按你拼的样子画出来
//   drawChute(c, vx, vy, dens, heat, part)  画一把打开的伞
//
// 【调用方负责坐标变换】
//   worldLayer.js 在调 drawShip 之前已经：
//     translate(船的世界位置) -> rotate((angle-90)) -> translate(-质心)
//   这里只画「本地坐标」里的形状，不管世界在哪。
//
// 【依赖】
//   getShipDef() / getDestroyed() / getSpec()  —— 读当前船的状态
//   chuteStateOf(id) —— 这把伞是 packed / open / cut

import { PART_TYPES, PART_PX } from '../ship/partTypes.js';
import { drawShipPart, chuteAnchor } from './shipParts.js';

export function makeShipRender(deps) {
    const {
        getShipDef, getDestroyed, getSpec, chuteStateOf,
        // 鼠标停在零件菜单里的某一项时，这里会返回那个零件的 id →
        //   drawShip 给它画一圈高亮描边，能看清点的是哪个
        getHighlightPartId,
        // 这台发动机有没有在出力（「只点一台」时只给它在喷口画火焰）
        engineOn,
    } = deps;

    function drawShip(c, shipFiring, now) {
        const spec = getSpec();
        const P = PART_PX;
        // 中轴、底面在船体本地坐标里的位置
        const midX = spec.centerX * P;        // 中轴（格 → 像素）
        const bottomLocal = spec.box.maxY * P; // 底面在本地坐标的 y（向下为正）
        const hlId = typeof getHighlightPartId === 'function' ? getHighlightPartId() : null;

        for (const p of getShipDef().parts) {
            const t = PART_TYPES[p.type];
            if (!t) continue;
            if (getDestroyed().has(p.id)) continue;   // 炸掉的部件不再画出来
            // 网格坐标（左下角，y 向上）→ 本地像素（左上角，y 向下）
            const x = p.x * P - midX;
            const y = bottomLocal - (p.y + t.h) * P;
            const w = t.w * P;
            const h = t.h * P;
            drawShipPart(c, p.type, t, x, y, w, h, chuteAnchor(getShipDef(), p));

            // 【高亮】鼠标停在菜单里某个零件上时，船体上这个零件描一圈蓝边
            if (hlId === p.id) {
                c.save();
                c.strokeStyle = 'rgba(120, 200, 255, 0.95)';
                c.lineWidth = Math.max(1.5, P * 0.18);
                c.strokeRect(x - 1, y - 1, w + 2, h + 2);
                c.restore();
            }
        }

        // 点火时在发动机喷口画火焰
        // 【逐台】只给「真在出力」的发动机画（菜单里点开的那一台）
        if (shipFiring) {
            const engines = getShipDef().parts.filter(p =>
                p.type === 'engine' && !getDestroyed().has(p.id)
                && (typeof engineOn === 'function' ? engineOn(p) : true));
            const flick = 0.75 + Math.random() * 0.45;
            for (const p of engines) {
                const cx = (p.x + PART_TYPES.engine.w / 2) * P - midX;
                const y = bottomLocal - p.y * P;     // 喷口在部件底面
                const fw = P * 1.5, fh = P * (2.2 + 1.6 * flick);
                const g = c.createLinearGradient(cx, y, cx, y + fh);
                g.addColorStop(0, 'rgba(255, 240, 180, 0.95)');
                g.addColorStop(0.35, 'rgba(255, 170, 40, 0.85)');
                g.addColorStop(1, 'rgba(255, 80, 0, 0)');
                c.beginPath();
                c.moveTo(cx - fw / 2, y);
                c.lineTo(cx + fw / 2, y);
                c.lineTo(cx, y + fh);
                c.closePath();
                c.fillStyle = g;
                c.fill();
            }
        }
    }
    function drawChute(c, vx, vy, dens, heat, part) {
        const P = PART_PX;
        if (chuteStateOf(part.id) !== 'open') return;
        const sp = Math.hypot(vx, vy);
        if (sp < 0.5) return;   // 几乎静止时不画（避免抖动）

        // 气流方向（速度反方向 = 伞要找的方向）
        const ux = vx / sp, uy = vy / sp;

        // 伞的“饱满程度”：密度越高越鼓，1.0 = 全开
        const fill = Math.max(0, Math.min(1, dens / 0.35));
        const spinNow = 0.35 + fill * 0.65;

        // 伞面尺寸：按降落伞部件自身尺寸算（不是整船）
        const pt0 = PART_TYPES[part.type];
        const partSpan = Math.max(pt0.w, pt0.h) * P;
        const ropeLen = partSpan * 0.55;
        const R = partSpan * (1.05 + fill * 0.85);   // 伞面半径

        const pt = PART_TYPES[part.type];
        const partCX = (part.x + pt.w / 2 - getSpec().centerX) * P;
        const partCY = (getSpec().box.maxY - (part.y + pt.h / 2)) * P;
        const hang = ropeLen + R * 0.35;
        const cx = partCX - ux * hang;
        const cy = partCY - uy * hang;

        c.save();
        if (heat > 0.05) c.globalAlpha = Math.max(0.45, 1 - heat * 0.6);

        // ==================== 伞面：半球形穹顶 ====================
        // 局部坐标系（rotate(ang) 之后）：
        //   +x = 速度方向（伞顶朝这里 —— 风从前面来，把伞兜住）
        //   +y = 垂直方向（伞口左右展开）
        // 所以：伞顶在 (+R, 0)，伞口在 (0, ±R)
        const ang = Math.atan2(uy, ux);      // 气流方向（rotate 用）
        c.translate(cx, cy);
        c.rotate(ang);

        // --- 伞面主体：半球壳 ---
        // 从伞口左 (-rx, 0) 出发，经伞顶 (0, +ry) 到伞口右 (rx, 0)
        // 伞口稍微往里凹一点（真实伞口是弧形的）
        const rx = R * 0.78;    // 伞顶到伞口的距离（纵向）
        const ry = R;           // 伞口展开宽度的一半（横向）

        c.beginPath();
        c.moveTo(0, -ry);                                  // 伞口左
        // 左半边向上拱到伞顶
        c.bezierCurveTo(rx * 0.55, -ry * 0.98, rx * 0.98, -ry * 0.55, rx, 0);
        // 右半边向下拱回伞口
        c.bezierCurveTo(rx * 0.98, ry * 0.55, rx * 0.55, ry * 0.98, 0, ry);
        // 伞口：一条略凹的弧（往回凹）
        c.bezierCurveTo(-rx * 0.25, ry * 0.55, -rx * 0.25, -ry * 0.55, 0, -ry);
        c.closePath();

        // 伞布渐变（左亮右暗：光从左上来）
        const grad = c.createLinearGradient(0, -ry, rx, ry);
        grad.addColorStop(0.0, '#ffd7a2');
        grad.addColorStop(0.30, '#ffb35c');
        grad.addColorStop(0.65, '#ff9030');
        grad.addColorStop(1.0, '#cf5f10');
        c.fillStyle = grad;
        c.fill();

        // --- 伞面暗部（右下）---
        c.save();
        c.beginPath();
        c.moveTo(rx * 0.3, ry * 0.2);
        c.bezierCurveTo(rx * 0.72, ry * 0.35, rx * 0.85, ry * 0.62, rx * 0.6, ry * 0.86);
        c.bezierCurveTo(rx * 0.4, ry * 0.55, rx * 0.35, ry * 0.4, rx * 0.3, ry * 0.2);
        c.closePath();
        c.fillStyle = 'rgba(120, 48, 8, 0.32)';
        c.fill();
        c.restore();

        // --- 伞面高光（左上）---
        c.save();
        c.beginPath();
        c.ellipse(rx * 0.42, -ry * 0.5, rx * 0.2, ry * 0.16, -0.4, 0, Math.PI * 2);
        c.fillStyle = 'rgba(255, 250, 228, 0.42)';
        c.fill();
        c.restore();

        // --- 分瓣（经线）：从伞顶往伞口散开 ---
        c.strokeStyle = 'rgba(150, 70, 20, 0.42)';
        c.lineWidth = Math.max(0.8, R * 0.04);
        for (let i = -2; i <= 2; i++) {
            const t = i / 2.5;      // -0.8 .. 0.8
            c.beginPath();
            c.moveTo(rx * 0.95, 0);
            c.quadraticCurveTo(rx * 0.4, t * ry * 0.62, -rx * 0.05, t * ry * 0.92);
            c.stroke();
        }

        // --- 轮廓描边 ---
        c.strokeStyle = 'rgba(120, 55, 15, 0.85)';
        c.lineWidth = Math.max(1, R * 0.055);
        c.stroke();

        // --- 伞口边缘 ---
        c.beginPath();
        c.moveTo(0, -ry * 0.96);
        c.quadraticCurveTo(-rx * 0.18, 0, 0, ry * 0.96);
        c.strokeStyle = 'rgba(140, 62, 15, 0.5)';
        c.lineWidth = Math.max(0.8, R * 0.045);
        c.stroke();

        c.restore();

        // ==================== 伞绳 ====================
        // 【画在伞面之后】—— 之前先画伞绳，被伞面盖住了看不见。
        // 多根绳从伞包撑开连到伞口边缘（真实降落伞的样子），
        // 用世界坐标（不 rotate），这样从伞口连到船上的伞包很自然。
        c.strokeStyle = 'rgba(205, 210, 218, 0.85)';
        c.lineWidth = Math.max(0.5, R * 0.032);
        c.beginPath();
        const nRopes = 5;
        const perp2X = -uy, perp2Y = ux;       // 垂直速度（伞口展开方向）
        for (let i = 0; i < nRopes; i++) {
            const t = (i / (nRopes - 1)) * 2 - 1;       // -1 .. 1
            // 伞口边缘的点（世界坐标）
            const ex = cx - ux * R * 0.16 + perp2X * R * 0.70 * t;
            const ey = cy - uy * R * 0.16 + perp2Y * R * 0.70 * t;
            // 起点：伞包上对应的点
            const sxp = partCX + perp2X * (pt.w * P * 0.25) * t;
            const syp = partCY + perp2Y * (pt.w * P * 0.25) * t;
            c.moveTo(sxp, syp);
            c.lineTo(ex, ey);
        }
        c.stroke();
    }
    return { drawShip, drawChute };
}
