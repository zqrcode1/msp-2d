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
        const fill = Math.max(0, Math.min(1, dens / 0.35));   // 35% 密度以上全鼓
        const spinNow = 0.35 + fill * 0.65;

        // 伞绳长度和伞面半径都按「降落伞部件自身」的尺寸算，
        // 不再用整艘飞船的最大尺寸 —— 否则飞船一长，伞就跟着变得巨大。
        //   部件 4x4 格 x PART_PX 3.5 = 14px
        //   radius 约 14~21px，直径 28~42px
        const pt0 = PART_TYPES[part.type];
        const partSpan = Math.max(pt0.w, pt0.h) * P;   // 部件自身的边长（像素）
        // 伞面尺寸：张开后要和飞船"有个伞样"——
        // 真实降落伞张开直径通常是船体的 2~4 倍，这里取大约 1.8~3.6 倍。
        //   组件 4x4 格 x P3.5 = 14px
        //   半径 12.6~25.2px -> 直径 25~50px（飞船宽 14 高 49）
        const ropeLen = partSpan * 0.5;                // 伞绳约半个部件长
        const radius = partSpan * (0.9 + fill * 0.9);  // 伞面半径：瘪 0.9 倍 / 鼓 1.8 倍

        // 伞心位置：从伞包部件出发，朝速度反方向升起（每把伞锚在自身部件上）
        const pt = PART_TYPES[part.type];
        const partCX = (part.x + pt.w / 2 - getSpec().centerX) * P;
        const partCY = (getSpec().box.maxY - (part.y + pt.h / 2)) * P;
        const hang = ropeLen + radius * 0.35;   // 绳子短了，悬挂距离自然跟着小
        const cx = partCX - ux * hang;
        const cy = partCY - uy * hang;

        c.save();
        if (heat > 0.05) c.globalAlpha = Math.max(0.45, 1 - heat * 0.6);   // 热流中布面变暗

        // ---- 伞绳：从伞包部件连到伞心 ----
        c.strokeStyle = 'rgba(220, 220, 220, 0.85)';
        c.lineWidth = Math.max(0.4, 0.6);
        c.beginPath();
        const anchors = [
            [partCX - pt.w * P * 0.35, partCY],
            [partCX + pt.w * P * 0.35, partCY],
            [partCX, partCY],
        ];
        for (const a of anchors) {
            c.moveTo(a[0], a[1]);
            c.lineTo(cx, cy);
        }
        c.stroke();

        // ---- 伞面：椭圆，短轴沿速度方向（被气流压扁一点） ----
        const ang = Math.atan2(uy, ux);      // 气流方向
        c.translate(cx, cy);
        c.rotate(ang);
        // 伞面：沿气流方向压扁到 0.72，垂直方向保持 1.0
        c.scale(0.72, 1.0);

        c.beginPath();
        c.arc(0, 0, radius * spinNow, 0, Math.PI * 2);
        // 橙色伞布 + 深浅条纹
        const grad = c.createLinearGradient(-radius, -radius, radius, radius);
        grad.addColorStop(0, '#ffb35c');
        grad.addColorStop(0.5, '#ff8f2e');
        grad.addColorStop(1, '#e07018');
        c.fillStyle = grad;
        c.fill();
        c.strokeStyle = '#a8541a';
        c.lineWidth = Math.max(1, radius * 0.055);
        c.stroke();

        // 几条深色分割线（让伞看起来有褶皱）
        c.strokeStyle = 'rgba(150, 70, 20, 0.55)';
        c.lineWidth = Math.max(0.6, radius * 0.035);
        for (let k = -2; k <= 2; k++) {
            const yy = k * radius * 0.38 * spinNow;
            const half = Math.sqrt(Math.max(0, (radius * spinNow) ** 2 - yy * yy));
            c.beginPath();
            c.moveTo(-half, yy);
            c.lineTo(half, yy);
            c.stroke();
        }

        c.restore();
    }
    return { drawShip, drawChute };
}
