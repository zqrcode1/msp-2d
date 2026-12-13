// ==================== 世界层绘制 + 飞行 HUD ====================
//
// 【两个函数】
//   drawWorldLayer2(rr, SPEC)  —— 残骸 / 碎片 / 飞船 / 再入热 / 降落伞
//   updateFlightHud(hud)       —— 距离、轨道速度、推重比、状态栏文本
//
// 【从 main.js 搬出来的理由】
//   这两段原本在 gameLoopInner 里各占 100 行左右，
//   让主循环从 357 行膨胀到没法一眼看完。
//   它们的依赖都是「画/算」：画布、相机、船、HUD 元素 —— 不碰物理状态，
//   所以可以整段搬走，只注入读接口。
//
// 【依赖注入】
//   drawWorldLayer2 需要：ctx / canvasW / rocket / vessels / debris / activeVesselId
//   updateFlightHud 需要：HUD 的 DOM 元素 + 几个显示用函数
//   全部通过 deps 注入 —— 换船/换画布时自动读到新值。

import { PART_TYPES, PART_PX } from '../ship/partTypes.js';
import { planet } from '../world/planet.js';
import { atmosphereDensity } from '../world/planet.js';
import {
    FIXED_DT, ZOOM_RATE_PER_SEC, FUEL_BURN_SECONDS, FUEL_FILL_RATE,
    M_PER_PX, PLANET_RADIUS_M, ATMO_TOP_M, SURFACE_GRAVITY_MS2, G0_PX,
    LANDING_SPEED, PART_HP, HEAT_LIMIT,
} from '../core/constants.js';
import { fmtDistance, fmtSpeed } from '../core/format.js';

export function makeWorldLayer(deps) {
    const {
        // —— 画布
        getCtx, getCanvasW, getCanvasH,
        // —— 状态
        rocket, getVessels, getDebris, getActiveId,
        getShipDef, getSpec,
        // —— 渲染
        drawShip, drawChute, vesselRenderPos, debrisRenderPos,
        // —— 数据
        aliveChutes, chuteAnchor, shipMass, shipInfo, shipSizeMeters,
        surfaceAltitudePx, thrustAccel, totalCap, totalFuel, totalRatio,
        atmosphereDensity: atmoDensity,
        atmoStatusText, heatLine, chuteHudLine, coopLine,
        renderPartsBar, renderStageStack, renderTimeBtn,
        // —— HUD DOM
        fuelFill, fuelText, throttleFill, throttleText,
        // —— 状态
        getFuelMsgTimer, getStats, getBgmMuted, getAchieved, getAchievements,
        isSpectator,
        // —— 常量/工具
        fmtDistanceI, fmtSpeedI,
        camera,
        drawShipPart,
        alivePartCount,
        GRAVITY_MU,
    } = deps;

    function drawWorldLayer2(rr, SPEC) {
    // ---- 失控的航天器（残骸）：画成暗色的部件块 ----
    for (const v of getVessels()) {
        if (!v || !v.def || v.id === getActiveId()) continue;
        const rv = vesselRenderPos(v);
        getCtx().save();
        getCtx().translate(rv.x, rv.y);
        getCtx().rotate((rv.angle - 90) * Math.PI / 180);
        getCtx().translate(-v.spec.com.x, -v.spec.com.y);
        getCtx().globalAlpha = 0.85;
        for (const p of v.def.parts) {
            if (v.destroyed.has(p.id)) continue;
            const t = PART_TYPES[p.type];
            if (!t) continue;
            const P = PART_PX;
            const x = p.x * P - v.spec.centerX * P;
            const y = v.spec.box.maxY * P - (p.y + t.h) * P;
            drawShipPart(getCtx(), p.type, t, x, y, t.w * P, t.h * P, chuteAnchor(v.def, p));
        }
        getCtx().globalAlpha = 1;
        getCtx().restore();
    }

    // 爆炸碎片（画在飞船下面，看起来像从船体飞出来的）
    for (let di = 0; di < getDebris().length; di++) {
        const d = getDebris()[di];
        const dp = debrisRenderPos(di) || d;
        const alpha = Math.max(0, Math.min(1, d.life / 0.8));
        getCtx().globalAlpha = alpha * 0.5;
        getCtx().fillStyle = '#ffaa33';
        getCtx().beginPath();
        getCtx().arc(dp.x, dp.y, d.size * 2.0, 0, Math.PI * 2);
        getCtx().fill();
        getCtx().globalAlpha = alpha;
        getCtx().fillStyle = d.color;
        getCtx().beginPath();
        getCtx().arc(dp.x, dp.y, d.size, 0, Math.PI * 2);
        getCtx().fill();
    }
    getCtx().globalAlpha = 1;

    // 飞船：按你在造船厂拼的部件逐块画出来
    // 旋转中心 = 质心（和物理判定用的是同一个中心，不会出现"转起来错位"）
    getCtx().save();
    getCtx().translate(rr.x, rr.y);
    getCtx().rotate((rr.angle - 90) * Math.PI / 180);
    getCtx().translate(-SPEC.com.x, -SPEC.com.y);
    drawShip(getCtx(), rocket.state === 'firing' && rocket.fuel > 0, performance.now());

    // ---- 再入加热：高速冲进大气时，船体外面裹一层火光 ----
    const heat = rocket.heat || 0;
    if (heat > 0.01) {
        getCtx().globalAlpha = Math.min(0.85, heat);
        const glow = getCtx().createRadialGradient(0, 0, 1, 0, 0, SPEC.height * 0.9);
        glow.addColorStop(0.0, 'rgba(255, 240, 190, 0.95)');
        glow.addColorStop(0.4, 'rgba(255, 150, 40, 0.60)');
        glow.addColorStop(1.0, 'rgba(255, 80, 0, 0.00)');
        getCtx().beginPath();
        getCtx().arc(0, 0, SPEC.height * 0.9, 0, Math.PI * 2);
        getCtx().fillStyle = glow;
        getCtx().fill();
        getCtx().globalAlpha = 1;
    }

    // ---- 降落伞（画在辉光之后：每把打开的伞各自一顶，锚在自身部件上）----
    for (const cp of aliveChutes()) {
        drawChute(getCtx(), rocket.vx, rocket.vy, atmosphereDensity(rocket.x, rocket.y), rocket.heat || 0, cp);
    }
    getCtx().restore();

    getCtx().restore();

    // 星球屏幕外箭头
    const screenX = (planet.x - camera.x) * camera.zoom + getCanvasW() / 2;
    const screenY = (planet.y - camera.y) * camera.zoom + getCanvasH() / 2;
    const margin = 80;
    if (screenX < margin || screenX > getCanvasW() - margin || screenY < margin || screenY > getCanvasH() - margin) {
        const dx = screenX - getCanvasW() / 2;
        const dy = screenY - getCanvasH() / 2;
        const angle = Math.atan2(dy, dx);
        const halfW = getCanvasW() / 2 - margin;
        const halfH = getCanvasH() / 2 - margin;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const scale = Math.min(halfW / Math.abs(cos || 0.0001), halfH / Math.abs(sin || 0.0001));
        const arrowX = getCanvasW() / 2 + cos * scale;
        const arrowY = getCanvasH() / 2 + sin * scale;

        getCtx().save();
        getCtx().translate(arrowX, arrowY);
        getCtx().rotate(angle);
        getCtx().beginPath();
        getCtx().moveTo(20, 0);
        getCtx().lineTo(-10, -12);
        getCtx().lineTo(-10, 12);
        getCtx().closePath();
        getCtx().fillStyle = '#4a90d9';
        getCtx().fill();
        getCtx().strokeStyle = '#fff';
        getCtx().lineWidth = 2;
        getCtx().stroke();
        getCtx().restore();

        getCtx().fillStyle = '#4a90d9';
        getCtx().font = '14px monospace';
        getCtx().textAlign = 'center';
        getCtx().fillText('星球', arrowX, arrowY + 30);
    }

    }

    function updateFlightHud(hud) {
    // ==== 距离计算 ====
    const dx = rocket.x - planet.x;
    const dy = rocket.y - planet.y;
    const centerDist = Math.sqrt(dx*dx + dy*dy);
    // 离地高度量到船底（碰撞点），停在地上就是 0，不再虚高半个船身
    const surfaceDist = surfaceAltitudePx();

    const speedNum = Math.sqrt(rocket.vx**2 + rocket.vy**2);
    const speed = speedNum.toFixed(1);
    // 圆轨道速度：在这个高度上“一直绕着不掉下来”需要的横向速度
    // v = sqrt(μ / r) = R·sqrt(g0 / r)，全部用**同一个** G0_PX 口径。
    // （以前这里用了 planet.surfaceGravity=19.6，比真实 g0 大 32 倍，
    //   提示玩家加速到 626 px/s —— 那早就飞出引力范围了。）
    const vCirc = planet.radius * Math.sqrt(G0_PX / centerDist);
    const vEsc = vCirc * Math.SQRT2;      // 逃逸速度 = 圆轨道速度 × √2（超了就会飞出引力范围）
    let orbitHint = '';
    // 判定容差按 vCirc 的比例给（15%），这样高低轨道都好用；
    // 固定 15 px/s 在低轨时比 vCirc 本身还大，等于永远显示「差不多是圆轨道」。
    const vTol = Math.max(0.5, vCirc * 0.15);
    if (speedNum > vEsc) orbitHint = '  ⚠️ 超过逃逸速度，要飞走了！';
    else if (Math.abs(speedNum - vCirc) < vTol) orbitHint = '  ← 差不多是圆轨道了！';
    let statusText = rocket.landed ? '已着陆（按 E 起飞）' : '关机';
    if (rocket.state === 'firing') statusText = '点火中';
    if (alivePartCount() === 0) statusText = '已完全损毁（按 R 重开）';

    // 观战端显示角标
    const badge = document.getElementById('spectator-badge');
    if (badge) badge.style.display = isSpectator() ? 'block' : 'none';

    // 节流阀条（左边那根竖条）
    throttleFill.style.height = (rocket.throttle * 100).toFixed(1) + '%';
    throttleText.innerText = '油门 ' + Math.round(rocket.throttle * 100) + '%';

    // 燃料条（右边那根）：快没油的时候变红
    fuelFill.style.height = (totalRatio() * 100).toFixed(1) + '%';
    fuelFill.style.background = totalRatio() < 0.2
        ? 'linear-gradient(#ff7777, #cc2222)'
        : 'linear-gradient(#66ddff, #2288cc)';
    let fuelLine2 = '';
    if (getFuelMsgTimer() > 0) fuelLine2 = '要先降落到星球上才能加油 / 卸油';
    else if (rocket.landed) fuelLine2 = '+ 补充 / - 卸掉';
    // 质量随燃料变化 —— 让“飞船变轻”看得见
    const massNow = shipMass();
    // 推重比 = 当前推力加速度 ÷ 地面引力加速度。
    // 分子是像素制加速度，分母也必须是像素制引力 —— 两边同一口径。
    // （以前分母用 planet.surfaceGravity=19.6，算是算出了 0.09:1，
    //   显示「推不起来」，可实际物理余量是 88 倍，把人吓一跳。）
    const twrNow = thrustAccel(1) / G0_PX;
    const massInfo = shipInfo();
    const massTip = `质量 ${massNow.toFixed(0)}（空船 ${massInfo.dryMass}）· 推重比 ${twrNow.toFixed(2)}:1`
        + (totalRatio() < 0.999 ? `  已减重 ${(totalCap() - totalFuel()).toFixed(0)}` : '');
    fuelText.innerText =
        `燃料 ${Math.round(totalRatio() * 100)}% · 满油门还能烧 ${Math.round(totalRatio() * FUEL_BURN_SECONDS)} 秒`
        + '\n' + massTip
        + (fuelLine2 ? '\n' + fuelLine2 : '');

    // 当前轨道：近地点 / 远地点（就像 SFS 地图里那两个数）
    // 和 GRAVITY_MU 同源，保证 HUD 与成就判定不会互相打架。
    const MU = GRAVITY_MU;
    const v2 = rocket.vx * rocket.vx + rocket.vy * rocket.vy;
    const energy = v2 / 2 - MU / centerDist;
    let orbitLine;
    if (rocket.landed) {
        orbitLine = '轨道: 停在地面上';
    } else if (energy >= 0) {
        orbitLine = '轨道: 已逃逸，要飞出引力范围了 ⚠️';
    } else {
        const hAng = dx * rocket.vy - dy * rocket.vx;   // 角动量
        const a = -MU / (2 * energy);                   // 轨道半长轴
        const ecc = Math.sqrt(Math.max(0, 1 + 2 * energy * hAng * hAng / (MU * MU)));
        const rp = a * (1 - ecc) - planet.radius;
        const ra = a * (1 + ecc) - planet.radius;
        orbitLine = `近地点: ${fmtDistance(rp)} | 远地点: ${fmtDistance(ra)}` + (rp < 0 ? '  ← 会撞上星球' : '');
    }

    // —— 飞行数据 HUD：经典终端风文本块。布局按信息层级重排：
    // 飞行主数据（速度/高度）→ 状态 → 姿态/进度 → 轨道 → 大气 → 飞船 → 统计/协同，
    // 每行控制在 ~30 字符内，窄屏折行也不丢信息。 ——
    hud.innerText =
        `速度: ${fmtSpeed(speedNum)}　高度: ${fmtDistance(surfaceDist)}\n` +
        `状态: ${statusText}　油门: ${Math.round(rocket.throttle * 100)}%　燃料: ${Math.round(rocket.fuel * 100)}%\n` +
        `角度: ${Math.round(rocket.angle)}°　缩放: ${camera.zoom.toFixed(2)}x　已绕: ${getStats().orbits} 圈\n` +
        orbitLine + '\n' +
        `圆轨道: ${fmtSpeed(vCirc)}　逃逸: ${fmtSpeed(vEsc)}${orbitHint}\n` +
        `${atmoStatusText()}${heatLine()}\n` +
        `飞船: ${shipSizeMeters().w.toFixed(2)} × ${shipSizeMeters().h.toFixed(2)} m　质量: ${shipMass().toFixed(0)}　${chuteHudLine()}\n` +
        `成就: ${getAchieved().size} / ${getAchievements().length}（按 C 查看）　音乐: ${getBgmMuted() ? '关' : '开'}\n` +
        coopLine();


    // 顶部的部件清单 + 右上角时间倍率 + 左下分级堆栈
    renderPartsBar();
    renderTimeBtn();
    renderStageStack();

    return { statusText, speed, speedNum, surfaceDist };
    }
    return { drawWorldLayer2, updateFlightHud };
}
