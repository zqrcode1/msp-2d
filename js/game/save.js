// ==================== 存档：任务进档 / 服务端存档 ====================
//
// 【两套存档】
//   1. 任务存档（localStorage，msp2d-mission-v1）
//      刷新页面后能接着玩：船、位置、燃料、部件血量、时间倍率
//   2. 服务端存档（/api/save, /api/load）
//      协同模式下多端共享同一份世界
//
// 【依赖注入】
//   存档要读写几乎所有状态，还要调换船/重建视图/重置插值，
//   所以全部注入。它自己不持有任何状态。

import { exportAchievements, importAchievements } from '../ui/achievements.js';
import { planet } from '../world/planet.js';
import { groundRadiusAtWorld } from '../world/terrain.js';
import { PLANET_RADIUS_M } from '../core/constants.js';
import { saveMissionStorage, loadMissionStorage, clearMissionStorage }
    from '../storage/missionStorage.js';

const MISSION_KEY = 'msp2d-mission-v1';

export function makeSave(deps) {
    const {
        rocket,
        getShipDef, getSpec, getPartHP, getPartTemp, getDestroyed, getSevered,
        getChuteStates, getVessels, getActiveId, getMainView, getDebris,
        getPristine, getCamera,
        getMissionSig, setMissionSig, getMissionRestored, setMissionRestored,
        getLastComFuel, setLastComFuel,
        getPaused, getTimeScaleIdx, getNetMode, getKeys,
        // —— 动作
        setShipDef, makeVessel, sanitizeShipDef, invalidateShipCache,
        initPartTemp, resetInterp, applyRemoteWorld, resetToasts,
        isSpectator, totalRatio, shipSpec,
        // —— UI
        toast, unlock,
        // —— 网络
        apiUrl, sendState,
        // —— 常量
        PLANET_RADIUS_M,
        shipPartsSig,
        placeOnSurface,
            setChuteStates, setDestroyed, setFuelRatio, setItem, setPartHP, setPartTemp, setSpec, setVessels,
} = deps;

function saveMission() {
    try {
        const data = {
            v: 1,
            sig: shipPartsSig(getPristine().parts),   // 用「这一局的完好船」做签名
            ship: getShipDef(),                            // 当前主船（分离后可能只剩一截）
            dead: [...getDestroyed()],
            chutes: getChuteStates(),
            hp: getPartHP(),
            rocket: {
                x: rocket.x, y: rocket.y, vx: rocket.vx, vy: rocket.vy,
                angle: rocket.angle, throttle: rocket.throttle, fuel: rocket.fuel,
                state: rocket.state, landed: rocket.landed, heat: rocket.heat || 0,
            },
            camera: { x: getCamera().x, y: getCamera().y, zoom: getCamera().zoom },
            derelicts: getVessels().filter(v => v.id !== getActiveId()).map(v => ({
                def: v.def, hp: v.hp, temp: v.temp, dead: [...v.dead], chutes: v.chutes || {},
                x: v.x, y: v.y, vx: v.vx, vy: v.vy, angle: v.angle,
                fuel: v.fuel, throttle: v.throttle, state: v.state,
                landed: v.landed, heat: v.heat || 0,
            })),
        };
        localStorage.setItem(MISSION_KEY, JSON.stringify(data));
    } catch (e) { /* 浏览器不给用 localStorage 就算了 */ }
}

function clearMission() {
    try { localStorage.removeItem(MISSION_KEY); } catch (e) {}
}

function loadMission() {
    try {
        const raw = localStorage.getItem(MISSION_KEY);
        if (!raw) return false;
        const d = JSON.parse(raw);
        if (!d || d.v !== 1) return false;
        if (!d.ship || !Array.isArray(d.ship.parts) || d.ship.parts.length === 0) return false;
        if (d.sig !== shipPartsSig(getPristine().parts)) return false;   // 换过船，旧任务作废

        const fixed = sanitizeShipDef({ version: 1, name: d.ship.name || '当前航天器',
                                        parts: d.ship.parts.filter(p => p && PART_TYPES[p.type]) });
        const parts = fixed.def.parts;
        if (parts.length === 0) return false;

        // 主船（含被炸掉的部件 id、剩余耐久）
        setShipDef({ version: 1, name: d.ship.name || '当前航天器', parts });
        setSpec(shipSpec(getShipDef()));
        setDestroyed(new Set(Array.isArray(d.destroyed) ? d.destroyed : []));
        setPartHP({});
        for (const p of getShipDef().parts) {
            getPartHP()[p.id] = (d.hp && typeof d.hp[p.id] === 'number') ? d.hp[p.id] : (PART_HP[p.type] || 100);
        }
        setPartTemp(initPartTemp());
        setChuteStates(d.chutes || {});   // 恢复各伞状态（缺省 packed）
        rocket.fuel = totalRatio();
        invalidateShipCache();
        if (d.rocket && typeof d.rocket === 'object') Object.assign(rocket, d.rocket);
        setLastComFuel(-1);
        if (d.camera && typeof d.camera === 'object') Object.assign(getCamera(), d.camera);

        // 分离出去、还在惯性飞的残骸
        setVessels(getVessels().filter(v => v.id === getActiveId()));
        vesselSeq = 1;
        if (Array.isArray(d.vessels)) {
            for (const w of d.vessels) {
                if (!w || !w.def || !Array.isArray(w.def.parts)) continue;
                const wp = w.def.parts.filter(p => p && PART_TYPES[p.type]);
                if (wp.length === 0) continue;
                const v = makeVessel(wp, w.x, w.y, w.vx || 0, w.vy || 0, w.angle || 0,
                                     (typeof w.fuel === 'number' ? w.fuel : 1));
                if (w.hp) v.hp = w.hp;
                if (w.temp) v.temp = w.temp;
                v.dead = new Set(Array.isArray(w.dead) ? w.dead : []);
                v.throttle = (typeof w.throttle === 'number') ? w.throttle : 1;
                v.state = w.state || 'idle';
                v.landed = !!w.landed;
                v.heat = w.heat || 0;
                v.chutes = w.chutes || {};
                getVessels().push(v);
            }
        }
        resetInterp();
        setMissionRestored(true);
        setMissionSig(d.sig);
        return true;
    } catch (e) { return false; }
}

function saveGame() {
    // 观战端保存的是插值出来的「别人的世界」，覆盖共享存档等于存进去一份假数据
    if (isSpectator()) {
        toastQueue.push({
            title: '观 战 模 式',
            name: '观战端不能存档',
            desc: '只有操控端能覆盖共享存档',
        });
        return;
    }
    unlock('save_game');
    // 成就也跟着存档走 —— localStorage 只在这台浏览器，换台电脑就丢了
    const data = { planet, rocket, camera: { x: getCamera().x, y: getCamera().y, zoom: getCamera().zoom }, achievements: exportAchievements() };
    fetch(apiUrl('/api/save'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
    })
        .then(res => {
            if (!res.ok) throw new Error('服务器返回 ' + res.status);
            return res.json();
        })
        .then(() => alert('存档成功！'))
        .catch(err => {
            console.error('[存档] 失败', err);
            alert('存档失败：' + err.message + '\n请确认是用 python server.py 启动的（不要直接双击 html）');
        });
}

function loadGame() {
    fetch(apiUrl('/api/load'))
        .then(res => {
            if (!res.ok) throw new Error('服务器返回 ' + res.status);
            return res.json();
        })
        .then(data => {
            if (!data || !data.rocket) {
                alert('没有找到存档！');
                return;
            }
            Object.assign(rocket, data.rocket);
            setLastComFuel(-1);
            // 星球参数只信代码里的：旧存档里的半径是旧比例（50000 / 20000），
            // 一旦覆盖会把整个世界缩小几十倍，位置也全乱。所以不读存档的 planet。
            // 相机只取 x/y/zoom：旧存档的 minZoom/maxZoom 会悄悄改掉当前
            // 缩放边界（实测旧档 minZoom 0.0008，代码 0.0001，缩野缩水 8 倍）
            if (data.camera && typeof data.camera === 'object') {
                if (Number.isFinite(data.camera.x)) getCamera().x = data.camera.x;
                if (Number.isFinite(data.camera.y)) getCamera().y = data.camera.y;
                if (Number.isFinite(data.camera.zoom)) {
                    getCamera().zoom = Math.max(getCamera().minZoom, Math.min(getCamera().maxZoom, data.camera.zoom));
                }
            }
            // 老存档里可能带着旧的引力字段（gravity / surfaceGravity）。
            // 这些字段已经废弃，而且**必须删掉** —— 留着会覆盖掉新的
            // 单一数据源，又把单位混用的 bug 带回来。
            if ('gravity' in planet) delete planet.gravity;
            if ('surfaceGravity' in planet) delete planet.surfaceGravity;
            // 兼容老存档：以前有“冷启动 cold”和“传送中 teleporting”，现在都没了
            if (rocket.state === 'cold') rocket.state = 'firing';
            if (typeof rocket.landed !== 'boolean') rocket.landed = false;
            if (typeof rocket.throttle !== 'number') rocket.throttle = 1;
            rocket.throttle = Math.max(0, Math.min(1, rocket.throttle));
            if (typeof rocket.fuel !== 'number') rocket.fuel = 1;
            rocket.fuel = Math.max(0, Math.min(1, rocket.fuel));
            delete rocket.thrustPower;   // 老存档里的固定推力已经不用了（现在按质量算）
            if (typeof rocket.teleporting === 'boolean') delete rocket.teleporting;
            rocket.angle = ((rocket.angle % 360) + 360) % 360;
            // 旧比例的存档位置可能落在星球内部（数值也异常）—— 直接放回地面。
            // 【判据必须是地表半径，不是平均半径】海域的地表可比平均半径低
            // 25km（宏观海沟）——合法落在海面的档，用旧判据会被误判成
            // 「在星球内部」而强制重摆回发射场。
            const rr = Math.hypot(rocket.x - planet.x, rocket.y - planet.y);
            if (!isFinite(rr) || rr < groundRadiusAtWorld(rocket.x, rocket.y)) {
                placeOnSurface();
            }
            getCamera().zoom = Math.max(getCamera().minZoom, Math.min(getCamera().maxZoom, getCamera().zoom));
            resetInterp();   // 读档是传送：插值状态归位
            setChuteStates({});   // 读档的船伞全部重新包好
            // 恢复成就（和浏览器里已有的取并集，不会把本机拿到的抹掉）
            const gotAch = importAchievements(data.achievements);
            if (gotAch > 0) {
                toastQueue.push({
                    title: '成 就 恢 复',
                    name: '补回了 ' + gotAch + ' 个',
                    desc: '来自存档文件',
                });
            }
            setFuelRatio(rocket.fuel);   // 旧档的燃料比作用到各油箱
            alert('读档成功！');
        })
        .catch(err => {
            console.error('[读档] 失败', err);
            alert('读档失败：' + err.message);
        });
}
    return {
        saveMission, clearMission, loadMission, saveGame, loadGame, shipPartsSig,
    };
}
