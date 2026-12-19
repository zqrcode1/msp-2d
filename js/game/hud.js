import {
    FIXED_DT,
    TIME_SCALES,
    ROTATE_SPEED,
    THROTTLE_RATE,
    THROTTLE_FINE_RATE,
    ZOOM_RATE_PER_SEC,
    FUEL_BURN_SECONDS,
    FUEL_FILL_RATE,
    M_PER_PX,
    PLANET_RADIUS_KM,
    PLANET_RADIUS_M,
    ATMO_TOP_KM,
    ATMO_TOP_M,
    PHYS_M_PER_PX,
    DIST_M_PER_PX,
    SURFACE_GRAVITY_MS2,
    G0_PX,
    LANDING_SPEED,
    DAMAGE_SPEED,
    DESTROY_SPEED,
    PART_HP,
    HEAT_LIMIT,
    HEAT_COOL_RATE,
    AMBIENT_TEMP,
    ATMO_RATIO,
    DRAG_COEF,
    REENTRY_SPEED,
    ATMO_SCALE_HEIGHT_KM,
    ATMO_SCALE_HEIGHT,
    ATMO_FADE_KM,
    GROUND_FRICTION,
} from '../core/constants.js';
import { PART_TYPES } from '../ship/partTypes.js';
// ==================== HUD 文本生成 ====================
//
// 【职责】
//   生成状态栏上显示的文字，不直接操作 DOM
//   （渲染到元素由 main.js 负责，这里只管「算出该显示什么」）。
//
// 【为什么单独拆】
//   HUD 文本是「读一堆状态 + 拼字符串」，没有副作用，
//   最容易单独测试和修改（以后要改措辞只动这一个文件）。

export function makeHud(deps) {
    const {
        rocket,
        getShipDef, getDestroyed, getPartHP, getPartTemp, getSevered,
        getChuteStates, getTimeScaleIdx,
        getNetMode, getMyRole, getOnlineCount, getActiveId, getVessels,
        fmtDistance,
        chuteStateOf,
        heatLineImpl,
        // —— main.js / 其它模块
        aliveChutes, alivePartCount, atmosphereDensity, computeStageActions, hasWorkingCapsule, hasWorkingEngine, hottestPart, isSpectator, stagePending, timeScale,
        // —— DOM
        getPartsBarEl, getStageStackEl, getTimeValueEl,
        getMainView,
        getChuteMinDensity,
        getChuteDragNow,
    } = deps;
    // HUD 自己的缓存（避免每帧重建 DOM）
    let timeBtnCache = '';
    let stageStackSig = '';
    let partsBarCache = '';

function renderTimeBtn() {
    if (!getTimeValueEl()) return;
    const s = timeScale();
    const label = s + 'x';
    if (label === timeBtnCache) return;
    timeBtnCache = label;
    getTimeValueEl().innerText = label;
    getTimeValueEl().className = s >= 100 ? 'ultra' : (s > 1 ? 'fast' : '');
}

// ==================== 分级堆栈面板 ====================
// 每帧比对签名，只有分级状态变化才重建 DOM。
// 显示：自底向上，最下面一行 = 下一次按空格将激活的分级。
function renderStageStack() {
    if (!getStageStackEl()) return;
    const acts = computeStageActions();
    const sig = acts.map(a => a.stage + a.kind[0] + (stagePending(a) ? '1' : '0')).join(',');
    if (sig === stageStackSig) return;
    stageStackSig = sig;
    const stages = [];
    for (const a of acts) (stages[a.stage] = stages[a.stage] || []).push(a);
    let html = '';
    for (let i = stages.length - 1; i >= 0; i--) {
        const items = stages[i] || [];
        const pending = items.some(stagePending);
        const tags = items.map(a => a.kind === 'sever' ? '分' : '伞').join('+');
        html += '<div class="stg' + (pending ? ' next' : ' done') + '">'
            + '<span class="stg-n">' + (i + 1) + '</span><span>' + tags + '</span></div>';
    }
    getStageStackEl().innerHTML = html;
}

function renderPartsBar() {
    if (!getPartsBarEl()) return;
    const v = getMainView();
    if (!v) return;

    const total = v.def.parts.length;
    const alive = alivePartCount();
    let html = '';

    for (const p of v.def.parts) {
        const t = PART_TYPES[p.type];
        if (!t) continue;
        const dead = v.dead.has(p.id);
        const hp = v.hp[p.id] || 0;
        const hpMax = PART_HP[p.type] || 100;
        const ratio = Math.max(0, Math.min(1, hp / hpMax));
        const temp = v.temp[p.id] || 0;
        const limit = HEAT_LIMIT[p.type] || 800;
        const burning = !dead && temp > limit * 0.6;

        let cls = 'ok';
        if (dead) cls = 'gone';
        else if (burning) cls = 'hot';
        else if (ratio < 0.6) cls = 'hurt';

        const hpTxt = dead ? '' : '<span class="hp">' + Math.round(ratio * 100) + '%</span>';
        // 【可点击】data-part-id 让 main.js 的点击处理器知道点的是哪个零件
        //   （原来零件条 pointer-events:none，看得到点不了）
        html += '<span class="p ' + cls + '" data-part-id="' + p.id + '" data-part-type="' + p.type + '">'
            + '<span class="dot"></span>' + t.name + hpTxt + '</span>';
    }

    html += '<span class="summary">' + alive + '/' + total;
    if (!hasWorkingCapsule()) html += ' <span class="warn">无控制舱</span>';
    else if (!hasWorkingEngine()) html += ' <span class="warn">无发动机</span>';
    html += '</span>';

    if (html === partsBarCache) return;
    partsBarCache = html;
    getPartsBarEl().innerHTML = html;
}

function heatLine() {
    const h = hottestPart();
    if (!h || h.temp < AMBIENT_TEMP + 30) return '';
    const pct = Math.round(h.temp / h.limit * 100);
    const t = PART_TYPES[h.part.type];
    return `  🔥 ${t ? t.name : '部件'} ${Math.round(h.temp)}°C / ${h.limit}°C（${pct}%）`;
}

function chuteHudLine() {
    const chutes = aliveChutes();
    if (chutes.length === 0) return '无伞';
    const openCount = chutes.filter(p => chuteStateOf(p.id) === 'open').length;
    if (openCount > 0) {
        const dens = atmosphereDensity(rocket.x, rocket.y);
        if (dens < getChuteMinDensity()) return '伞: 展开(无大气,无效)';
        const g = SURFACE_GRAVITY_MS2 / M_PER_PX;
        const ratio = getChuteDragNow() / Math.max(1e-9, g);
        return '伞: 展开 ' + ratio.toFixed(1) + 'x重力 ×' + openCount;
    }
    if (chutes.every(p => chuteStateOf(p.id) === 'cut')) return '伞: 已切断';
    return '伞: 包好(P)';
}

function coopLine() {
    if (!getNetMode()) return '单机模式';
    const role = isSpectator() ? '观战' : '操控';
    let line = `协同: ${role} | 在线 ${getOnlineCount()} 端`;
    if (isSpectator()) line += '（你只能看，服主可把操控权交给你）';
    return line;
}
    return {
        renderTimeBtn, renderStageStack, renderPartsBar,
        heatLine, chuteHudLine, coopLine,
    };
}
