// ==================== 输入：键盘 / 触摸 / 缩放 ====================
//
// 【职责】
//   · 键盘事件分发（起飞、分离、切船、降落伞、时间倍率、缩放…）
//   · 触摸屏虚拟按键
//   · 指针缩放（双指捏合 / 滚轮）
//
// 【依赖注入】
//   输入是「读状态 + 调动作」：
//     读：rocket / camera / keys / paused / timeScaleIdx …
//     调：toggleEngine() / splitVessel() / activateNextStage() …
//   这些全部由 main.js 注入，input.js 不关心它们怎么实现。

export function makeInput(deps) {
    const {
        rocket, camera, getKeys,
        getPaused, setPaused,
        getTimeScaleIdx, setTimeScaleIdx,
        getTouchPanelOn, setTouchPanelOn,
        getNetMode, getMyRole,
        getChuteStates, getShipDef, getDestroyed,
        // —— 动作
        toggleEngine, cycleTimeScale, togglePauseMenu,
        toggleChute, hasChute, activateNextStage, splitVessel,
        cycleVessel, activateVessel,
        toggleBgm, toggleAchievementPanel,
        toggleEva,   // 香草出舱 / 回舱
        setFuelRatio, drainFuel, repackChuteIfLanded,
        isSpectator,
        // —— UI
        toast, showCoopInfo, showHelp,
        // —— 常量
        touchControlsEl,
        ZOOM_RATE_PER_SEC, THROTTLE_RATE, THROTTLE_FINE_RATE, ROTATE_SPEED,
        PLANET_RADIUS_M,
    } = deps;

function spectatorAllows(code) {
    return code === 'KeyM' || code === 'KeyC' || code === 'KeyT' || code === 'KeyS' || code === 'KeyL' || code === 'KeyF';
}

function onKeyDown(e) {
    // ESC 开/关暂停菜单：放最顶上、观战白名单之前——观战端也要能
    // 开菜单（音乐/成就/协同/回主菜单）；菜单开着时游戏键全部失效，
    // 防止隔山打牛（隔菜单空格分级、点火）。
    if (e.code === 'Escape') {
        if (!e.repeat) togglePauseMenu();
        return;
    }
    if (getPaused()) return;
    if (isSpectator() && !spectatorAllows(e.code)) return;
    if (e.code === 'KeyA') { getKeys().left = true; return; }
    if (e.code === 'KeyD') { getKeys().right = true; return; }
    if (e.code === 'ArrowUp') { getKeys().throttleUp = true; e.preventDefault(); return; }
    if (e.code === 'ArrowDown') { getKeys().throttleDown = true; e.preventDefault(); return; }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { getKeys().fine = true; return; }
    // 燃料：+ 加油、- 卸油（按住会持续加减）
    if (e.code === 'Equal' || e.code === 'NumpadAdd') { getKeys().refuel = true; return; }
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') { getKeys().dump = true; return; }
    // 缩放：[ 缩小、] 放大（按住会持续缩放）
    if (e.code === 'BracketLeft') { getKeys().zoomOut = true; return; }
    if (e.code === 'BracketRight') { getKeys().zoomIn = true; return; }
    if (e.repeat) return;   // 单次动作键不吃键盘自动重复：长按 . 不该连跳几十档
    if (e.code === 'KeyC') { toggleAchievementPanel(); return; }
    if (e.code === 'KeyM') { toggleBgm(); return; }
    if (e.code === 'KeyR') { respawnOnGround(); return; }
    // 时间加速：逗号减速、句号加速（T 已经被「触控面板」占用）
    if (e.code === 'Comma') { cycleTimeScale(-1); return; }
    if (e.code === 'Period') { cycleTimeScale(1); return; }
    if (e.code === 'KeyT') { toggleTouchPanel(); return; }
    if (e.code === 'KeyV') cycleVessel();
    if (e.code === 'KeyF') { if (toggleEva) toggleEva(); return; }   // 香草出舱 / 回舱
    if (e.code === 'Space') {
        e.preventDefault();   // 防止空格滚动页面
        activateNextStage();
        return;
    }
    // 【P / E 键已移除】降落伞和发动机改为「左下零件列表 → 左键点开菜单」。
    //   原来 P = 全部伞一起开/切，E = 整船点火/关机。
    //   现在按零件菜单逐个操作（见 main.js 的 toggleChuteOne / toggleEngineOne）。
    if (e.code === 'KeyS') saveGame();
    if (e.code === 'KeyL') loadGame();
}

function onKeyUp(e) {
    if (e.code === 'KeyA') getKeys().left = false;
    if (e.code === 'KeyD') getKeys().right = false;
    if (e.code === 'ArrowUp') getKeys().throttleUp = false;
    if (e.code === 'ArrowDown') getKeys().throttleDown = false;
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') getKeys().fine = false;
    if (e.code === 'Equal' || e.code === 'NumpadAdd') getKeys().refuel = false;
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') getKeys().dump = false;
    if (e.code === 'BracketLeft') getKeys().zoomOut = false;
    if (e.code === 'BracketRight') getKeys().zoomIn = false;
}

function applyTouchPanel() {
    if (touchControlsEl) touchControlsEl.style.display = getTouchPanelOn() ? 'block' : 'none';
}

function toggleTouchPanel() {
    setTouchPanelOn(!getTouchPanelOn());
    try { localStorage.setItem('msp2d-touch-v2', getTouchPanelOn() ? '1' : '0'); } catch (e) {}
    applyTouchPanel();
}

// ==== 缩放（滚轮，或键盘 - / =）====
// 缩放。步进是「自适应」的：缩得越小，每步跨度越大。
// 不然从 0.5 缩到 0.012 要滚 35 次，手都要断了。
// 做法：把 factor 相对 1 的偏差按当前缩放级别放大。
function zoomBy(factor) {
    const span = Math.log(camera.maxZoom / camera.minZoom);
    // 当前处在整个缩放范围的位置（0 = 最近，1 = 最远）
    const depth = Math.log(camera.zoom / camera.minZoom) / span;
    const boost = 1 + depth * 6;            // 越远步子越大
    const f = 1 + (factor - 1) * boost;
    camera.zoom = Math.max(camera.minZoom, Math.min(camera.maxZoom, camera.zoom * f));
    // 放宽判定：缩放范围跨了 500 倍，浮点误差会累积，
    // 用 1e-6 这种绝对值判「到底了」根本判不到。
    // 改成按范围比例判：到了最小值的 1.02 倍以内就算到底。
    if (camera.zoom <= camera.minZoom * 1.02) unlock('zoom_min');
}

function pointerDistance() {
    const pts = [...activePointers.values()];
    if (pts.length < 2) return 0;
    const dx = pts[0].x - pts[1].x;
    const dy = pts[0].y - pts[1].y;
    return Math.sqrt(dx * dx + dy * dy);
}

function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) pinchStartDist = 0;
}
    return {
        spectatorAllows, onKeyDown, onKeyUp,
        applyTouchPanel, toggleTouchPanel,
        zoomBy, pointerDistance, endPointer,
    };
}
