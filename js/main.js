// ==================== 模块导入 ====================
import { PART_TYPES, PART_PX } from './ship/partTypes.js';
import { shipSpec, shipCenterOfMass } from './ship/shipSpec.js';
import {
    FIXED_DT, TIME_SCALES, ROTATE_SPEED, THROTTLE_RATE, THROTTLE_FINE_RATE,
    ZOOM_RATE_PER_SEC, FUEL_BURN_SECONDS, FUEL_FILL_RATE,
    M_PER_PX, PHYS_M_PER_PX, DIST_M_PER_PX, PLANET_RADIUS_KM, PLANET_RADIUS_M,
    ATMO_TOP_KM, ATMO_TOP_M, ATMO_RATIO, ATMO_SCALE_HEIGHT_KM, ATMO_FADE_KM,
    SURFACE_GRAVITY_MS2, G0_PX, LANDING_SPEED, DAMAGE_SPEED, DESTROY_SPEED, PART_HP,
    HEAT_LIMIT, HEAT_COOL_RATE, AMBIENT_TEMP, DRAG_COEF, REENTRY_SPEED, GROUND_FRICTION,
} from './core/constants.js';
import { fmtDistance, fmtSpeed } from './core/format.js';
import { planet, GRAVITY_MU, gravityAt, atmosphereDensity, atmoThickness } from './world/planet.js';
import { loadTerrain, isTerrainReady, heightAtAngle, biomeAtAngle,
         BIOME_NAME, isWater, getTerrainMeta,
         bindPlanet, terrainHeightAtWorld, groundRadiusAtWorld,
         describeTerrainAt } from './world/terrain.js';
import { predictPath, predictPathOrigin } from './physics/prediction.js';
import { camera } from './render/camera.js';
import { skyTint, starVisibility, skyAmount, atmoView } from './render/sky.js';
import { buildStarfield, drawStarfield, resetStarfield } from './render/starfield.js';
import { drawPlanetBody, drawAtmosphereHalo, tracePlanetGround } from './render/planet.js';
import { placeStation, getStation, drawStation, resolveStationCollision,
         hitsStation } from './world/station.js';
import { makePhysics } from './game/physics.js';
import { makeVesselSystem } from './game/vessel.js';
import { makeInput } from './game/input.js';
import { makeHud } from './game/hud.js';
import { makeStep } from './game/step.js';
import { makeSave } from './game/save.js';
import { makeCats, CAT_MEMBERS } from './game/cats.js';
import { makeEva } from './game/eva.js';
import { drawCat } from './render/catRender.js';
import { makeWorldLayer } from './render/worldLayer.js';
import { makeStationPlace } from './world/stationPlace.js';
import { makeLaunch } from './world/launch.js';
import { makeShipRender } from './render/shipRender.js';
import { makeNet } from './net/sync.js';
import { drawShipPart, chuteAnchor } from './render/shipParts.js';
import { unlock, settleMission, updateAchievementToast, toggleAchievementPanel,
         resetToasts, toastQueue, achieved, achievements,
    exportAchievements, importAchievements, checkAchievements } from './ui/achievements.js';
import { GAME_VERSION, checkForUpdate, applyUpdate, serverSupportsUpdate } from './ui/update.js';
import { initPauseMenu, setPauseMenuOpen, isPauseMenuOpen } from './ui/pauseMenu.js';


        const canvas = document.getElementById('game');
        const ctx = canvas.getContext('2d');

        // ==================== 喵星航天局 · 猫成员 ====================
        // 成员名单 + 事件台词（见 game/cats.js）
        const _cats = makeCats({
            toastPush: (o) => toastQueue.push(o),
        });

        // ==================== 出舱（EVA）：香草飘出飞船 ====================
        // 香草（白猫局长）可以穿着宇航服出舱漂浮。
        // 注意：rocket / planet / gravityAt 都在下面定义 —— 这里用箭头函数
        // 延迟到运行时才取（那时变量已初始化）。
        const _eva = makeEva({
            // rocket/planet 在下面才定义 —— 用 getter 延迟读取（避免 TDZ）
            getRocket: () => rocket,
            gravityAt: (x, y) => gravityAt(x, y),
            groundRadiusAt: (x, y) => groundRadiusAtWorld(x, y),   // 撞星球用
            hasCapsule: () => hasWorkingCapsule(),   // 有指令舱才能出舱
            getPlanet: () => planet,
            toastPush: (o) => toastQueue.push(o),
        });

        // 绕行圈数变化 → 让猫成员点评一次
        // 注意：stats 在下面才定义 —— 这里只装回调，运行时（step 循环）才读 stats
        let _lastOrbitCount = 0;
        let _getStatsFn = null;   // 等 stats 定义后由下面赋值
        function _catsCheckOrbit() {
            if (!_getStatsFn) return;
            const n = (_getStatsFn().orbits) || 0;
            if (n > _lastOrbitCount) {
                _lastOrbitCount = n;
                _cats.say('orbit');
            }
        }

        // ==================== 画布自适应 ====================
        // 画布铺满窗口，宇宙才有足够的显示面积。
        // 渲染分辨率跟着窗口走（考虑高 DPI），物理坐标不变。
        // 逻辑画布尺寸（绘制时统一用这两个，替代以前写死的 1000 / 700）
        let canvasW = 1000, canvasH = 700;


        function fitCanvas() {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const w = Math.max(320, window.innerWidth);
            const h = Math.max(240, window.innerHeight);
            canvas.width = Math.round(w * dpr);      // canvas.width 是物理像素
            canvas.height = Math.round(h * dpr);
            canvas.style.width = w + 'px';
            canvas.style.height = h + 'px';
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);  // 之后所有绘制都用逻辑坐标
            canvasW = w; canvasH = h;
            buildStarfield(canvasW, canvasH);                        // 星空 offscreen 跟着画布尺寸重建
        }
        fitCanvas();
        window.addEventListener('resize', () => { fitCanvas(); });
        window.addEventListener('orientationchange', () => setTimeout(fitCanvas, 120));
        const hud = document.getElementById('hud');
        const throttleFill = document.getElementById('throttle-fill');
        const throttleText = document.getElementById('throttle-text');
        const fuelFill = document.getElementById('fuel-fill');
        const fuelText = document.getElementById('fuel-text');
        const touchControlsEl = document.getElementById('touch-controls');

        // ==================== 多端协同 ====================
        // 服务器上的服主决定每个端是「操控」还是「观战」。
        // 操控端算物理并上报；观战端不跑物理，只把服务器状态插值渲染出来。
        let clientId = "";
        try {
            clientId = localStorage.getItem("msp2d-client-id") || "";
            if (!clientId) {
                clientId = "c" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
                localStorage.setItem("msp2d-client-id", clientId);
            }
        } catch (e) { clientId = "c" + Math.random().toString(36).slice(2, 10); }

        let myRole = "control";        // 默认单人自己玩，就是操控端
        let isAdmin = false;
        let onlineCount = 1;
        let controllerId = null;
        let netMode = false;           // 有没有连上协同服务器
        let lastSentAt = 0;
        let lastCtrlPollAt = 0;
        let lastStatePollAt = 0;
        let lastRecvAt = 0;
        let lastWorldRev = -1;      // 已拿到的世界版本：>0 后走 since 增量，省流量

        // 观战端用：服务器状态 + 插值
        let remotePrev = null;
        let remoteNext = null;
        let remoteRecvTime = 0;
        const SEND_INTERVAL_MS = 100;   // 操控端每 100ms 上报一次
        const POLL_INTERVAL_MS = 100;   // 观战端每 100ms 拉一次
        const CTRL_INTERVAL_MS = 1000;  // 每 1 秒问一次自己是什么角色
        const REMOTE_TIMEOUT_MS = 3000;

        function isSpectator() { return netMode && myRole !== "control"; }

        function apiUrl(path) {
            return path + (path.indexOf("?") >= 0 ? "&" : "?") + "cid=" + encodeURIComponent(clientId);
        }

        async function pollControl() {
            try {
                const r = await fetch(apiUrl("/api/ctrl"));
                const d = await r.json();
                netMode = true;
                const changed = (d.role !== myRole);
                myRole = d.role;
                isAdmin = !!d.is_admin;
                onlineCount = d.online_count || 1;
                controllerId = d.controller || null;
                if (changed) {
                    const spectating = myRole !== "control";
                    toastQueue.push({
                        name: spectating ? "观战模式" : "操控模式",
                        desc: spectating ? "服主把你设为观战端，跟操控端一起看" : "服主把操控权交给你了，开始操作吧",
                        title: "协 同 通 知"
                    });
                }
            } catch (e) {
                netMode = false;   // 服务器不在（比如直接双击打开 html），就单机自己玩
            }
        }

        async function sendState() {
            if (isSpectator()) return;
            const now = performance.now();
            if (now - lastSentAt < SEND_INTERVAL_MS) return;
            lastSentAt = now;
            const payload = {
                rocket: { x: rocket.x, y: rocket.y, vx: rocket.vx, vy: rocket.vy, angle: rocket.angle,
                          throttle: rocket.throttle, fuel: rocket.fuel, state: rocket.state, landed: rocket.landed },
                camera: { x: camera.x, y: camera.y, zoom: camera.zoom },
                orbits: stats.orbits,
                // 给「喵星地面观察站」看的信息
                shipName: shipDef.name || '当前航天器',
                hasCapsule: hasWorkingCapsule(),
                parts: shipDef.parts.map(p => ({ type: p.type, alive: !destroyed.has(p.id) })),
                derelicts: vessels.filter(v => v.id !== activeVesselId).map(v => ({
                    id: v.id,
                    name: v.def.name || ('残骸 ' + v.id),
                    x: v.x, y: v.y, vx: v.vx, vy: v.vy, angle: v.angle,
                    fuel: v.fuel, landed: v.landed,
                    parts: v.def.parts.map(p => ({ type: p.type, alive: !v.destroyed.has(p.id) })),
                })),
                planet: { x: planet.x, y: planet.y, radius: planet.radius },
            };
            try {
                await fetch(apiUrl("/api/state"), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(payload)
                });
            } catch (e) { /* 掉线了也不影响本地继续玩 */ }
        }

        async function fetchState() {
            if (!isSpectator()) return;
            const now = performance.now();
            if (now - lastStatePollAt < POLL_INTERVAL_MS) return;
            lastStatePollAt = now;
            try {
                const r = await fetch(apiUrl("/api/state" + (lastWorldRev >= 0 ? "?since=" + lastWorldRev : "")));
                const d = await r.json();
                if (d && typeof d.rev === 'number') lastWorldRev = d.rev;
                if (d && d.changed && d.world) {
                    // 忽略和本端比例不一致的旧世界：
                    // 如果操控端还是旧版本（星球半径 50000 等），照搬过来会把画面缩小几十倍。
                    const wp = d.world.planet;
                    if (wp && Math.abs((wp.radius || 0) - planet.radius) > 1) return;
                    remotePrev = remoteNext || d.world;
                    remoteNext = d.world;
                    remoteRecvTime = performance.now();
                    lastRecvAt = remoteRecvTime;
                }
            } catch (e) {}
        }

        // 观战端：把服务器来的状态插值到当前帧，画面才顺滑

        // ==================== 背景音乐：miaosic / Higher ====================
        const bgm = new Audio('miaosic/BGM-Higher.mp3');
        bgm.loop = true;
        bgm.volume = 0.45;

        let bgmMuted = false;
        try { bgmMuted = localStorage.getItem('msp2d-bgm-muted') === '1'; } catch (e) {}
        if (bgmMuted) bgm.volume = 0;

        function startBgm() {
            if (bgmMuted) return;
            try {
                const p = bgm.play();
                if (p && p.catch) p.catch(() => {});   // 浏览器不让自动播放就先算了
            } catch (e) {}
        }

        function toggleBgm() {
            bgmMuted = !bgmMuted;
            try { localStorage.setItem('msp2d-bgm-muted', bgmMuted ? '1' : '0'); } catch (e) {}
            if (bgmMuted) {
                bgm.pause();
            } else {
                bgm.volume = 0.45;
                startBgm();
            }
        }

        // 浏览器规定：必须先有用户操作（点击 / 按键）才允许放声音
        canvas.addEventListener('pointerdown', startBgm);
        window.addEventListener('pointerdown', startBgm);
        window.addEventListener('keydown', startBgm);

        const rocket = {
            x: planet.x, y: planet.y - (planet.radius + 8), vx: 0, vy: 0,   // 一开始就停在星球表面（跟着半径自动算，改星球大小不用再改这里）
            angle: 90,
            throttle: 1,                      // 节流阀：0 ~ 1
            fuel: 1,                          // 燃料：0 ~ 1（1 = 满格）
            state: 'idle',                    // idle = 关机，firing = 点火
            landed: true                      // 是否正停在星球上
        };

        let accumulator = 0;

        // ==================== 渲染插值（Fix Your Timestep）====================
        // 物理固定 60Hz 步进，显示器往往 120~240Hz：不插值的话世界会
        // 「每 4 帧硬跳一步」（240Hz 下 75% 的渲染帧零运动——实测数据见
        // 2026-11-01 排查）。做法：每个物理帧快照「步进前/步进后」两个状态，
        // 渲染时按 alpha = 累加器余量/步长 在两者之间线性插值。
        // 物理本身一行不改；传送类场景（换船/重开/读档/观战）调 resetInterp 归位。
        const interp = {
            alpha: 0,
            rocket: { px: 0, py: 0, pa: 0, cx: 0, cy: 0, ca: 0 },   // p=prev c=curr a=angle
            vessels: new Map(),                                     // id -> 同上结构
            debris: [],                                             // 与 debris 按下标对齐
        };


        function resetInterp() {
            // 传送后归位：prev = curr = 当前逻辑状态（下一帧起重新积累）
            interp.alpha = 0;
            interp.vessels.clear();
            const r = interp.rocket;
            r.px = r.cx = rocket.x; r.py = r.cy = rocket.y; r.pa = r.ca = rocket.angle;
            for (const v of vessels) {
                interp.vessels.set(v.id, { px: v.x, py: v.y, pa: v.angle, cx: v.x, cy: v.y, ca: v.angle });
            }
            interp.debris = debris.map(d => ({ px: d.x, py: d.y, cx: d.x, cy: d.y }));
        }

        // 渲染取值：逻辑状态在两个物理快照之间的插值位置
        function rocketRenderPos() {
            const r = interp.rocket, a = interp.alpha;
            return { x: r.px + (r.cx - r.px) * a,
                     y: r.py + (r.cy - r.py) * a,
                     angle: r.pa + (r.ca - r.pa) * a };
        }
        function vesselRenderPos(v) {
            const e = interp.vessels.get(v.id);
            if (!e) return { x: v.x, y: v.y, angle: v.angle };
            const a = interp.alpha;
            return { x: e.px + (e.cx - e.px) * a,
                     y: e.py + (e.cy - e.py) * a,
                     angle: e.pa + (e.ca - e.pa) * a };
        }
        function debrisRenderPos(i) {
            const e = interp.debris[i];
            if (!e) return null;
            const a = interp.alpha;
            return { x: e.px + (e.cx - e.px) * a, y: e.py + (e.cy - e.py) * a };
        }

        // ==================== 时间加速 ====================
        // 主循环是「固定步长 + 累加器」，所以加速只要把累加器乘个倍率，
        // 物理本身一行都不用改（每步还是 1/60 秒，只是每帧跑更多步）。
        //
        // 可选的倍率档位（按 . 加速 / , 减速，或点屏幕右上角的按钮）
        let timeScaleIdx = 0;
        function timeScale() { return TIME_SCALES[timeScaleIdx]; }
        function cycleTimeScale(dir) {
            timeScaleIdx = (timeScaleIdx + (dir || 1) + TIME_SCALES.length) % TIME_SCALES.length;
            toastQueue.push({
                title: '时 间 倍 率',
                name: timeScale() === 1 ? '恢复正常速度' : timeScale() + ' 倍速',
                desc: '按 . 加速 ｜ 按 , 减速',
            });
        }
        let lastTime = performance.now();

        // ==================== ESC 暂停 ====================
        // 独立标志、不占用时间倍率档（0 档会让 inputDt = dt/timeScale 除零）。
        // 暂停时主循环跳过整条物理分支，渲染/网络/横幅计时照常跑——
        // 画面冻结但页面活着，观战端看到的也是一致的冻结世界。
        let paused = false;
        function togglePauseMenu() {
            paused = setPauseMenuOpen(!isPauseMenuOpen());
        }

        // 【视角模式】
        //   'planet' = 星球视角（默认）：画面不转，地面在哪就在哪
        //   'ship'   = 飞船视角：整幅画面旋转，让指令舱（飞船朝向）永远朝上
        let viewMode = 'planet';
        function toggleViewMode() {
            viewMode = (viewMode === 'planet') ? 'ship' : 'planet';
            toastQueue.push({
                title: '视 角',
                name: viewMode === 'ship' ? '飞船视角' : '星球视角',
                desc: viewMode === 'ship' ? '画面跟着指令舱转，飞船朝向永远朝上' : '星球视角：地面永远是「下」',
            });
            return viewMode;
        }

        // 飞船尺寸（米）—— 和其他一切共用同一个比例
        // 数值虽大（公里级），但和星球 1000 km 是同一把尺子，量纲自洽。
        function shipSizeMeters() {
            return { w: SPEC.width * M_PER_PX,
                     h: SPEC.height * M_PER_PX };
        }

        function defaultShip() {
            return { version: 1, name: '默认船', parts: [
                { id: 'd1', type: 'engine',  x: 0, y: 0 },
                { id: 'd2', type: 'tank',    x: 0, y: 2 },
                { id: 'd3', type: 'capsule', x: 0, y: 5 },
            ]};
        }

        function loadShipLocal() {
            try {
                const raw = localStorage.getItem('msp2d-ship');
                if (!raw) return defaultShip();
                const s = JSON.parse(raw);
                if (!s || !Array.isArray(s.parts) || s.parts.length === 0) return defaultShip();
                s.parts = s.parts.filter(p => p && PART_TYPES[p.type]);
                const fix = sanitizeShipDef(s);
                s.parts = fix.def.parts;
                return s.parts.length ? s : defaultShip();
            } catch (e) { return defaultShip(); }
        }

        let shipDef = loadShipLocal();

        // 从部件算出：空船质量、燃料容量、总推力、包围盒
        // ==================== 飞船状态缓存 ====================
        // 以前每次上报（10Hz）都要遍历全部部件去数「还有没有控制舱 / 发动机 / 多少油」，
        // 部件多了就是白白浪费。改成缓存：只在部件被毁 / 船体变化时重算一次。
        let shipCache = {
            alive: 0,            // 还活着的部件数
            total: 0,            // 总部件数
            capsule: 0,          // 活着的控制舱数
            engine: 0,           // 活着的发动机数
            fuelCap: 0,          // 活着的燃料容量
            dryMass: 0,          // 空船质量
            thrust: 0,           // 总推力
            dirty: true,
        };







        // 活着的部件算出来的燃料容量（炸掉的箱子不再提供容量）
        function aliveFuelCap() { return shipInfo().fuelCap; }


        // 把船的本地坐标点转到世界坐标（考虑位置和旋转）
        // 本地坐标（以船底中轴为原点）→ 世界坐标
        // 旋转中心是「质心」：先把点相对于质心摆好，再转，再平移回去。
        function shipPointWorld(lx, ly, angleDeg) {
            const a = (angleDeg - 90) * Math.PI / 180;   // 和绘制用的是同一个旋转
            const cos = Math.cos(a), sin = Math.sin(a);
            const rx = lx - SPEC.com.x;                  // 相对质心
            const ry = ly - SPEC.com.y;
            return { x: rocket.x + rx * cos - ry * sin,
                     y: rocket.y + rx * sin + ry * cos };
        }

        // 找出离星球中心最近的那个碰撞点（也就是"最低"的那个）
        // ==================== 着陆姿态 ====================
        // 机头偏离「星球正上方」的角度（度）
        //   0   = 完全竖直（正常着陆）
        //   55+ = 横躺 / 倒扣，不该算正常着陆
        function shipTiltDeg(angleDeg) {
            // 飞船角度约定：90° = 机头朝上（游戏里默认的竖直状态）
            // 用和渲染同一套换算：rotate((angle - 90) * PI/180)
            const a = (angleDeg - 90) * Math.PI / 180;
            // 机头方向在本地是 (0, -1)，旋转后：
            const noseX = Math.sin(a);
            const noseY = -Math.cos(a);
            // 星球在飞船的哪个方向 -> 反方向就是「天空」
            const dxG = planet.x - rocket.x;
            const dyG = planet.y - rocket.y;
            const len = Math.hypot(dxG, dyG) || 1;
            const upX = -dxG / len;
            const upY = -dyG / len;
            const dot = Math.max(-1, Math.min(1, noseX * upX + noseY * upY));
            return Math.acos(dot) * 180 / Math.PI;
        }

        function lowestCollisionPoint(angleDeg) {
            let best = null, bestD = Infinity;
            for (const p of SPEC.corners) {
                const w = shipPointWorld(p.x, p.y, angleDeg);
                const dx = w.x - planet.x, dy = w.y - planet.y;
                const d = Math.sqrt(dx * dx + dy * dy);
                if (d < bestD) { bestD = d; best = { local: p, world: w, dist: d }; }
            }
            if (best) {
                // 【地形碰撞】把「该方向上的地表半径」附在结果上
                // 调用方用 hit.ground 判断有没有撞地，而不是 hit.dist < planet.radius
                best.ground = groundRadiusAtWorld(best.world.x, best.world.y);
                best.intoGround = best.dist - best.ground;   // <0 表示已经陷进地里
            }
            return best;
        }

        // 真正的「离地高度」：量到船底（离星球最近的那个碰撞点），不是量飞船原点。
        // 飞船原点在船体内部，直接量它会虚高半个船身 ——
        // 默认船的质心离底面约 25 px，旧比例 1px=50m 时就是 1.26 km，
        // 停在地上却显示「高度 1.26 km」，看着像浮在半空 / 碰撞失效。
        function surfaceAltitudePx() {
            const hit = lowestCollisionPoint(rocket.angle);
            if (hit && hit.dist > 0) return hit.dist - hit.ground;
            const r = Math.hypot(rocket.x - planet.x, rocket.y - planet.y) || 1;
            // 没有碰撞点时，用飞船原点方向的坡度
            return r - groundRadiusAtWorld(rocket.x, rocket.y);
        }

        // 把飞船放到「碰撞箱最深点正好贴在地表」的位置。
        // 不能简单写 planet.radius —— rocket.y 是船体本地原点，
        // 最深的碰撞点可能在原点下方（取决于你拼的船形）。
        // 找一个「适合当发射场」的角度：地形必须是陆地，且不要高山
        // 地形没加载好时退回默认角度（正上方）
        //
        // 【缓存】这个结果只和地形数据有关，算一次就够了。
        // 不缓存的话，每次 placeOnSurface（包括测试里的 resetToGround）
        // 都要扫 60 个角度，帧时间会被拖长，影响按帧数推演的回归测试。
        let _launchAngleCache = null;



        // 把观察站摆在飞船旁边
        //
        // 【为什么不用「两点采样求切线」】
        //   我最初想采样站底左右两点、用它们的连线的法线当「上」方向，
        //   听起来合理，实际行不通：
        //   站宽 88 px，而星球半径 250 万 px —— 两点的角度差只有
        //   88/2500000 = 0.0000352 弧度。浮点数下这两个点投影到球面后
        //   几乎完全重合，切线算出来是 (0, 0)，法线退化成随机方向，
        //   圆顶就被画到下面去了（实测过，角度算成 3.3° 而不是 180°）。
        //
        // 【正确做法】
        //   一个点的「上」方向就是这个点的**径向方向**（背离球心）。
        //   直接用它，不需要任何邻点采样。
        //   地形起伏让地表不是完美球面，但在这个尺度上（站 88 px 宽）
        //   径向方向已经足够精确 —— 真正需要坡度倾斜的是几百米级的山，
        //   而那种山在游戏里本来就该用「贴合地表轮廓」去处理。

        // ==================== 物理模块（js/game/physics.js）====================
        //
        // 燃料 / 质量 / 推力 / 再入热 / 撞击损伤 都在那个文件里。
        // 这里把状态读写器注入进去，再把函数名接回本地，所以后面代码
        // 写 `shipMass()` `applyImpact(sp)` 这些照常工作。
        //
        // 【为什么注入读函数而不是传变量】
        //   shipDef / SPEC / partHP / destroyed 是 let，会被整体重新赋值
        //   （换船 / 读档 / 分离 / 读档重置）。如果传值进去，
        //   换船后 physics 里拿到的还是旧引用 —— 那是很隐蔽的 bug。
        //   传 getter 就永远读到当前值。
        const _phys = makePhysics({
            rocket,
            getShipDef:   () => shipDef,
            getSpec:      () => SPEC,
            getPartHP:    () => partHP,
            getPartTemp:  () => partTemp,
            getDestroyed: () => destroyed,
            getSevered:   () => severed,
            getMainView:  () => mainView,
            getVessels:   () => vessels,
            getDebris:    () => debris,
            getImpactBudget: () => impactBudget,
            setImpactBudget: (v) => { impactBudget = v; },
            addWrecked:   (n) => { wreckedCount += (n || 1); },
            addHeatWrecked: (n) => { heatWrecked += (n || 1); },
            toast:        (obj) => toastQueue.push(obj),
            unlock:       (id) => unlock(id),
            invalidateShipCache: () => invalidateShipCache(),
            bubbleUp:     (v) => checkSeparation(v),
            shipInfoFn:   () => shipInfo(),
            alivePartCountFn:     (v) => alivePartCount(v),
            hasWorkingCapsuleFn:  (v) => hasWorkingCapsule(v),
            surfaceAltPxFn: () => surfaceAltitudePx(),
            engineOn: (p) => engineOn(p),
        });

        // 接回本地名字（测试和后面的代码都按这些名字调用）
        const {
            tankFuel, aliveTanks, totalFuel, totalCap, totalRatio,
            drainFuel, setFuelRatio, partsRatio, shipMass, thrustAccel,
            initPartTemp, partWindExposure, updateHeat, hottestPart,
            atmoStatusText, resetImpactBudget, impactExposure, applyImpact,
            blowUpPart,
        } = _phys;

        // ==================== 船体 / 多船（js/game/vessel.js）====================
        const _vessel = makeVesselSystem({
            rocket,
            getShipDef: () => shipDef,     assignShipDefRef: (v) => { shipDef = v; },
            getSpec:    () => SPEC,        assignSpecRef:    (v) => { SPEC = v; },
            getPartHP:  () => partHP,      assignPartHPRef:  (v) => { partHP = v; },
            getPartTemp:() => partTemp,    assignPartTempRef:(v) => { partTemp = v; },
            getDestroyed: () => destroyed, assignDestroyedRef: (v) => { destroyed = v; },
            getSevered: () => severed,     assignSeveredRef: (v) => { severed = v; },
            getPristine: () => pristineShip, assignPristineRef: (v) => { pristineShip = v; },
            getChuteStates: () => chuteStates, assignChuteStatesRef: (v) => { chuteStates = v; },
            getVessels: () => vessels,     assignVesselsRef: (v) => { vessels = v; },
            getActiveId: () => activeVesselId, assignActiveIdRef: (v) => { activeVesselId = v; },
            getDebris: () => debris,       assignDebrisRef: (v) => { debris = v; },
            nextVesselId: () => 'v' + (vesselSeq++),
            getMainView: () => mainView,
            assignMainViewRef: (v) => { mainView = v; },
            getShipCache: () => shipCache,
            getLastComFuel: () => lastComFuel,
            setLastComFuel: (v) => { lastComFuel = v; },
            chuteStateOfFn: (id) => chuteStateOf(id),
            placeOnSurfaceFn: (d) => placeOnSurface(d),
            saveMissionFn: () => saveMission(),
            phys: _phys,
            toast: (o) => toastQueue.push(o),
            unlock: (id) => unlock(id),
            invalidateShipCacheHook: () => invalidateShipCacheLocal(),
            reconstructVesselView: (v) => reconstructVesselView(v),
            resetInterp: () => resetInterp(),
            fixParts: (def) => def,
        });

        const {
            invalidateShipCache, rebuildShipCache, shipInfo,
            bindMainView, makeVessel, vesselHasCapsule, vesselHasEngine,
            vesselAliveParts, vesselMass, vesselControllable, initPartHP,
            allDead, checkSeparation, updateDebris, respawnOnGround,
            setShipDef, archiveCurrentShip,
            shipPartsSig, findConnectedGroups, sanitizeShipDef, splitVessel,
            activateVessel, cycleVessel, stageOf, computeStageActions,
            stagePending, activateNextStage, detachSeveredParts,
            updateDerelicts, collideVessels, lowestCollisionPointFor,
            alivePartCount, hasWorkingEngine, hasWorkingCapsule,
        } = _vessel;

        // ==================== 输入（js/game/input.js）====================
        const _input = makeInput({
            rocket, camera, getKeys: () => keys,
            getPaused: () => paused, setPaused: (v) => { paused = v; },
            getTimeScaleIdx: () => timeScaleIdx, setTimeScaleIdx: (v) => { timeScaleIdx = v; },
            getTouchPanelOn: () => touchPanelOn, setTouchPanelOn: (v) => { touchPanelOn = v; },
            getNetMode: () => netMode, getMyRole: () => myRole,
            getChuteStates: () => chuteStates,
            getShipDef: () => shipDef, getDestroyed: () => destroyed,
            toggleEngine: () => toggleEngine(),
            cycleTimeScale: (dir) => cycleTimeScale(dir),
            togglePauseMenu: () => togglePauseMenu(),
            toggleChute: () => toggleChute(),
            hasChute: () => hasChute(),
            activateNextStage: () => activateNextStage(),
            splitVessel: (axial) => splitVessel(axial),
            cycleVessel: (dir) => cycleVessel(dir),
            activateVessel: (id) => activateVessel(id),
            toggleBgm: () => toggleBgm(),
            toggleAchievementPanel: () => toggleAchievementPanel(),
            toggleEva: () => _eva.toggle(),   // 香草出舱 / 回舱
            setFuelRatio: (r) => setFuelRatio(r),
            drainFuel: (dt) => drainFuel(dt),
            repackChuteIfLanded: () => repackChuteIfLanded(),
            isSpectator: () => isSpectator(),
            toast: (o) => toastQueue.push(o),
            showCoopInfo: () => showCoopInfo(),
            showHelp: () => showHelp && showHelp(),
            touchControlsEl,
            ZOOM_RATE_PER_SEC, THROTTLE_RATE, THROTTLE_FINE_RATE, ROTATE_SPEED,
            PLANET_RADIUS_M,
        });

        const {
            spectatorAllows, onKeyDown, onKeyUp,
            applyTouchPanel, toggleTouchPanel,
            zoomBy, pointerDistance, endPointer,
        } = _input;

        // ==================== HUD（js/game/hud.js）====================
        const _hud = makeHud({
            rocket,
            getShipDef: () => shipDef, getDestroyed: () => destroyed,
            getPartHP: () => partHP, getPartTemp: () => partTemp,
            getSevered: () => severed, getChuteStates: () => chuteStates,
            getTimeScaleIdx: () => timeScaleIdx,
            getNetMode: () => netMode, getMyRole: () => myRole,
            getOnlineCount: () => onlineCount,
            getActiveId: () => activeVesselId, getVessels: () => vessels,
            fmtDistance: (m) => fmtDistance(m),
            chuteStateOf: (id) => chuteStateOf(id),
            heatLineImpl: (t) => heatLineImpl(t),
            getPartsBarEl: () => partsBarEl,
            getStageStackEl: () => stageStackEl,
            getTimeValueEl: () => timeValueEl,
            aliveChutes: () => aliveChutes(),
            alivePartCount: () => alivePartCount(),
            atmosphereDensity: (h) => atmosphereDensity(h),
            computeStageActions: () => computeStageActions(),
            hasWorkingCapsule: () => hasWorkingCapsule(),
            hasWorkingEngine: () => hasWorkingEngine(),
            hottestPart: (v) => hottestPart(v),
            getMainView: () => mainView,
            getChuteDragNow: () => chuteDragNow,
            isSpectator: () => isSpectator(),
            stagePending: (a) => stagePending(a),
            timeScale: () => timeScale(),
            getChuteMinDensity: () => CHUTE_MIN_DENSITY,
        });
        const {
            renderTimeBtn, renderStageStack, renderPartsBar,
            heatLine, chuteHudLine, coopLine,
        } = _hud;

        // ==================== 物理步进（js/game/step.js）====================
        const _achCtx = {
            rocket, planet, getStats: () => stats, GRAVITY_MU,
            surfaceAltitudePx: () => surfaceAltitudePx(),
            unlock: (id) => unlock(id),
        };
        const _step = makeStep({
            rocket,
            getShipDef: () => shipDef, getSpec: () => SPEC,
            getPartHP: () => partHP, getPartTemp: () => partTemp,
            getDestroyed: () => destroyed, getSevered: () => severed,
            getChuteStates: () => chuteStates,
            getVessels: () => vessels, getActiveId: () => activeVesselId,
            getMainView: () => mainView, getDebris: () => debris,
            getAccumulator: () => accumulator, setAccumulator: (v) => { accumulator = v; },
            getPaused: () => paused, getNetMode: () => netMode,
            getKeys: () => keys, getTimeScaleIdx: () => timeScaleIdx,
            getLastLogTime: () => lastLogTime, setLastLogTime: (v) => { lastLogTime = v; },
            alivePartCount: () => alivePartCount(),
            hasWorkingEngine: () => hasWorkingEngine(),
            checkSeparation: (a) => checkSeparation(a),
            updateDebris: (dt) => updateDebris(dt),
            updateDerelicts: (dt) => updateDerelicts(dt),
            collideVessels: () => collideVessels(),
            lowestCollisionPoint: (a) => lowestCollisionPoint(a),
            aliveChutes: () => aliveChutes(),
            aliveTanks: () => aliveTanks(),
            applyImpact: (s, v) => applyImpact(s, v),
            drainFuel: (dt) => drainFuel(dt),
            totalCap: () => totalCap(), totalFuel: () => totalFuel(),
            totalRatio: () => totalRatio(), tankFuel: (p) => tankFuel(p),
            thrustAccel: (t) => thrustAccel(t),
            updateHeat: (dt) => updateHeat(dt),
            chuteStateOf: (id) => chuteStateOf(id),
            shipPointWorld: (x, y, a) => shipPointWorld(x, y, a),
            shipTiltDeg: (a) => shipTiltDeg(a),
            repackChuteIfLanded: () => repackChuteIfLanded(),
            zoomBy: (f) => zoomBy(f),
            isSpectator: () => isSpectator(), timeScale: () => timeScale(),
            toast: (o) => toastQueue.push(o),
            sendState: () => sendState(), fetchState: () => fetchState(),
            applyRemoteWorld: () => applyRemoteWorld(),
            resetInterp: () => resetInterp(),
            updateToast: (dt) => updateAchievementToast(dt),
            getChuteDragNow: () => chuteDragNow,
            getFuelMsgTimer: () => fuelMsgTimer,
            getImpactCooldown: () => impactCooldown,
            getLastComFuel: () => lastComFuel,
            getShipTotalLoss: () => shipTotalLoss,
            getStats: () => stats,
            setShipTotalLoss: (v) => { shipTotalLoss = v; },
            setFuelMsgTimer: (v) => { fuelMsgTimer = v; },
            setChuteDragNow: (v) => { chuteDragNow = v; },
            setImpactCooldown: (v) => { impactCooldown = v; },
                    setLastComFuel: (v) => { lastComFuel = v; },
            aliveChutes: () => aliveChutes(),
            checkAchievements: (dt) => checkAchievements(dt, _achCtx),
            onOrbit: () => _catsCheckOrbit(),
            getEvaActive: () => _eva.eva.active,   // 猫出舱时方向键归猫
            onCrash: () => _cats.say('crash'),
            isSpectator: () => isSpectator(),
            lowestCollisionPoint: (a) => lowestCollisionPoint(a),
            repackChuteIfLanded: () => repackChuteIfLanded(),
            shipPointWorld: (x, y, a) => shipPointWorld(x, y, a),
            shipTiltDeg: (a) => shipTiltDeg(a),
            timeScale: () => timeScale(),
            shipInfo: () => shipInfo(),
            toastPush: (o) => toastQueue.push(o),
            getChuteMinDensity: () => CHUTE_MIN_DENSITY,
            getChuteArea: () => CHUTE_AREA,
});
        const { physicsStep } = _step;

        // ==================== 存档（js/game/save.js）====================
        const _save = makeSave({
            rocket,
            getShipDef: () => shipDef, getSpec: () => SPEC,
            getPartHP: () => partHP, getPartTemp: () => partTemp,
            getDestroyed: () => destroyed, getSevered: () => severed,
            getChuteStates: () => chuteStates,
            getVessels: () => vessels, getActiveId: () => activeVesselId,
            getMainView: () => mainView, getDebris: () => debris,
            getPristine: () => pristineShip, getCamera: () => camera,
            getMissionSig: () => missionSig, setMissionSig: (v) => { missionSig = v; },
            getMissionRestored: () => missionRestored, setMissionRestored: (v) => { missionRestored = v; },
            getLastComFuel: () => lastComFuel, setLastComFuel: (v) => { lastComFuel = v; },
            getPaused: () => paused, getTimeScaleIdx: () => timeScaleIdx,
            getNetMode: () => netMode, getKeys: () => keys,
            setShipDef: (d, o) => setShipDef(d, o),
            makeVessel: (p, x, y, vx, vy, a, f) => makeVessel(p, x, y, vx, vy, a, f),
            sanitizeShipDef: (d) => sanitizeShipDef(d),
            invalidateShipCache: () => invalidateShipCache(),
            initPartTemp: () => initPartTemp(),
            resetInterp: () => resetInterp(),
            applyRemoteWorld: () => applyRemoteWorld(),
            resetToasts: () => resetToasts(),
            isSpectator: () => isSpectator(),
            totalRatio: () => totalRatio(),
            shipSpec: (d) => shipSpec(d),
            toast: (o) => toastQueue.push(o),
            unlock: (id) => unlock(id),
            apiUrl: (p) => apiUrl(p),
            sendState: () => sendState(),
            PLANET_RADIUS_M,
                    shipPartsSig: (parts) => shipPartsSig(parts),
            placeOnSurface: (o) => placeOnSurface(o),
            setChuteStates: (v) => { chuteStates = v; },
            setDestroyed: (v) => { destroyed = v; },
            setFuelRatio: (v) => setFuelRatio(v),
            setItem: (v) => { item = v; },
            setPartHP: (v) => { partHP = v; },
            setPartTemp: (v) => { partTemp = v; },
            setSpec: (v) => { SPEC = v; },
            setVessels: (v) => { vessels = v; },
});
        const { saveMission, clearMission, loadMission, saveGame, loadGame } = _save;

        // ==================== 世界层 + 飞行 HUD（js/render/worldLayer.js）====================
        const _worldLayer = makeWorldLayer({
            getCtx: () => ctx, getCanvasW: () => canvasW, getCanvasH: () => canvasH,
            rocket, getVessels: () => vessels, getDebris: () => debris,
            getActiveId: () => activeVesselId,
            getShipDef: () => shipDef, getSpec: () => SPEC,
            drawShip: (c, f, t) => drawShip(c, f, t),
            drawChute: (c, vx, vy, dens, heat, part) => drawChute(c, vx, vy, dens, heat, part),
            vesselRenderPos: (v) => vesselRenderPos(v),
            debrisRenderPos: (i) => debrisRenderPos(i),
            aliveChutes: () => aliveChutes(),
            chuteAnchor: (d, p) => chuteAnchor(d, p),
            shipMass: () => shipMass(), shipInfo: () => shipInfo(),
            shipSizeMeters: () => shipSizeMeters(),
            surfaceAltitudePx: () => surfaceAltitudePx(),
            thrustAccel: (t) => thrustAccel(t),
            totalCap: () => totalCap(), totalFuel: () => totalFuel(),
            totalRatio: () => totalRatio(),
            atmoStatusText: () => atmoStatusText(), heatLine: () => heatLine(),
            chuteHudLine: () => chuteHudLine(), coopLine: () => coopLine(),
            renderPartsBar: () => renderPartsBar(),
            renderStageStack: () => renderStageStack(),
            renderTimeBtn: () => renderTimeBtn(),
            fuelFill, fuelText, throttleFill, throttleText,
            getFuelMsgTimer: () => fuelMsgTimer,
            getStats: () => stats, getBgmMuted: () => bgmMuted,
            getAchieved: () => achieved, getAchievements: () => achievements,
            isSpectator: () => isSpectator(),
            fmtDistanceI: (m2) => fmtDistance(m2), fmtSpeedI: (v) => fmtSpeed(v),
            camera,
            drawShipPart,
            alivePartCount,
            GRAVITY_MU,
});
        const { drawWorldLayer2, updateFlightHud } = _worldLayer;

        // ==================== 观察站摆位（js/world/stationPlace.js）====================
        const _stationPlace = makeStationPlace();
        const { placeStationNear } = _stationPlace;

        // ==================== 发射台（js/world/launch.js）====================
        const _launch = makeLaunch({
            rocket,
            getInterp: () => interp, getVessels: () => vessels, getDebris: () => debris,
            getLaunchAngleCache: () => _launchAngleCache,
            setLaunchAngleCache: (v) => { _launchAngleCache = v; },
            lowestCollisionPoint: (a) => lowestCollisionPoint(a),
            placeStationNear: (p, x, y, a) => placeStationNear(p, x, y, a),
        });
        const { placeOnSurface, findLaunchAngle, snapInterp } = _launch;

        // ==================== 飞船 / 降落伞绘制（js/render/shipRender.js）====================
        const _shipRender = makeShipRender({
            getShipDef: () => shipDef,
            getDestroyed: () => destroyed,
            getSpec: () => SPEC,
            chuteStateOf: (id) => chuteStateOf(id),
            // 鼠标停在菜单里的零件上时，船体对应零件要高亮
            getHighlightPartId: () => highlightPartId,
            engineOn: (p) => engineOn(p),
        });
        const { drawShip, drawChute } = _shipRender;

        // ==================== 网络同步（js/net/sync.js）====================
        const _net = makeNet({
            rocket, camera, getStats: () => stats,
            getRemoteNext: () => remoteNext, setRemoteNext: (v) => { remoteNext = v; },
            getRemotePrev: () => remotePrev, setRemotePrev: (v) => { remotePrev = v; },
            getRemoteRecvTime: () => remoteRecvTime, setRemoteRecvTime: (v) => { remoteRecvTime = v; },
            getLastRecvAt: () => lastRecvAt, setLastRecvAt: (v) => { lastRecvAt = v; },
            hudEl: hud,
            REMOTE_TIMEOUT_MS, POLL_INTERVAL_MS,
        });
        const { applyRemoteWorld } = _net;

        // ==================== 质量模型（燃料会变轻）====================
        // 总质量 = 空船质量 + 燃料质量
        // 加速度 = 推力 / 总质量
        // 所以：油越少 → 飞船越轻 → 同样的油门加速越快。
        // 这也是真实火箭的脾气（齐奥尔科夫斯基公式讲的就是这件事）。
        // 质量 / 推力 全部由「你造的飞船」决定：
        //   空船质量 = Σ 部件质量
        //   燃料质量 = Σ 燃料箱容量
        //   总推力   = Σ 发动机推力
        // 燃料烧掉多少，质量就减轻多少 —— 这就是「燃料减少，重量也减少」。
        let SPEC = shipSpec(shipDef);   // 分离/换船后要重算，所以是 let
        let lastComFuel = -1;           // 上次算质心时的燃料量（变了才重算）

        // 质量/推力永远按「现在还活着的部件」实时算（shipInfo 有缓存，开销可忽略）。
        // 以前这里用页面加载时冻结的 DRY_MASS / FUEL_MASS / FULL_THRUST 三个 const：
        // 发动机烧毁、撞毁、随断船分离之后，飞船照样有满推力、质量也不变 —— 已废除。
        // ==================== 燃料按箱存储 ====================





        // 等比抽取：所有油箱同比例下降（frac = 占总容量的比例）





        // 当前实际加速度（已经算上油门和质量）


        let fuelMsgTimer = 0;           // 在空中按 +/- 时的提示，显示 2 秒

        const stats = {
            orbits: 0, sweep: 0, lastAngle: 0,
            maxSpeed: 0, maxAlt: 0, hoverTime: 0,
            escaped: false, dumpedFuel: 0,
            launchX: 0, launchY: 0
        };
        _getStatsFn = () => stats;   // 猫成员（_catsCheckOrbit）读圈数用


        // 每个物理步都会检查一遍

        // 每个部件的当前温度
        let partTemp = {};
        let heatWrecked = 0;             // 这一趟烧毁了几个


        partTemp = initPartTemp();





        // 最热的那个部件（用于 HUD 显示）




        // 时间倍率按钮的显示
        const timeValueEl = document.getElementById('time-value');
        const timeDownEl = document.getElementById('time-down');
        const timeUpEl = document.getElementById('time-up');


        if (timeDownEl) timeDownEl.addEventListener('click', () => cycleTimeScale(-1));
        if (timeUpEl) timeUpEl.addEventListener('click', () => cycleTimeScale(1));



        // 顶部「本航天器还剩什么零件」
        const partsBarEl = document.getElementById('parts-bar');
        const stageStackEl = document.getElementById('stage-stack');
        // 零件操作菜单（点零件条里的某个零件时弹出）
        const partMenuEl = document.getElementById('part-menu');




        // 当前飞船所在位置的大气密度
        function myAtmosphere() {
            return atmosphereDensity(rocket.x, rocket.y);
        }
        // HUD 上那行再入温度提示


        // 是否算「已在太空」：密度低到可以忽略（不再用硬边界）
        function inSpace() {
            return atmosphereDensity(rocket.x, rocket.y) < 0.005;
        }

        // ==================== 统一航天器抽象 ====================
        // 问题是「飞船有两套物理」：玩家船走完整流程（损伤/加热/分离），
        // 残骸只走引力+阻力+撞地反弹。任何改动只改一边就出不一致。
        //
        // 这层把两者统一成同一个接口，物理只认这个接口：
        //   v.x v.y v.vx v.vy v.angle v.fuel v.landed v.state v.throttle
        //   v.def   ← 部件列表     v.spec  ← 质量/质心/碰撞箱
        //   v.hp    ← 部件耐久     v.temp  ← 部件温度
        //   v.dead  ← 已毁部件集合
        //
        // 玩家船的「主视图」直接指向 rocket / shipDef / SPEC / partHP
        // 这些老变量，所以老的 147 处 rocket.xxx 一行都不用改。
        function mainVesselView() {
            return mainView;
        }
        let mainView = null;   // 在初始化时建立

        // 建立「玩家船」的统一视图（字段和残骸一一对应）


        // 给残骸建一个同样形状的对象（用在 makeVessel 里）
        // 残骸有自己的 hp/temp/dead，和被毁后剩下的部件

        // ==================== 多航天器 ====================
        // 中间炸断之后，飞船会分离成好几截，每截都是独立航天器。
        // 为了不动那 147 处 rocket.xxx 的代码，这里保持一个约定：
        //   · rocket         = 当前正在操控的那一艘（有控制舱的）
        //   · vessels[]      = 全部航天器（包含 rocket 自己）
        //   · 失控的那些每帧只跑引力和惯性，不能操控
        let vessels = [];
        let activeVesselId = null;


        let vesselSeq = 1;

        // 这艘船还有控制舱吗

        // 这艘船还有发动机吗

        // 这艘船的存活部件数

        // 这艘船当前的质量

        // 这艘船能不能被操控


        let wreckedCount = 0;         // 这一趟撞炸了几个部件
        let shipTotalLoss = false;    // 是否已经弹过「任务失败」（全毁只弹一次）
        let debris = [];              // 爆炸碎片（纯视觉）

        // 给每个部件建一份耐久表（和 shipDef.parts 一一对应）

        let partHP = initPartHP();
        let destroyed = new Set();    // 已经炸掉的部件 id
        let severed = new Set();      // 已被分离器切断的部件 id：还活着还画着，
                                      // 但不再把两侧粘在一起（与 destroyed 分开算）

        // 撞了一下：按撞击速度给所有部件掉耐久，太狠的直接炸。
        // 用「单次撞击配额」避免连续弹跳把伤害累积起来 ——
        // 不然轻轻颠两下就把整艘船震碎了。
        let impactCooldown = 0;
        let impactBudget = {};       // 本次着陆每个部件最多掉多少血


        resetImpactBudget();



        // 撞击伤害：对任意船体都适用（玩家船 v=mainView，残骸 v=那个残骸）


        // 炸毁 ∪ 切断：两者都不再把部件粘在一起（分离器切断用）


        // 炸完之后检查：船是不是断成几截了（axial=true 走分级轴向冲量）


        // 爆炸：生成碎片；燃料箱炸了还会把里面的油一起烧掉


        // 碎片淡出


        // 这一局开局时用的飞船（重置时回到它，而不是重新读 localStorage）
        let pristineShip = JSON.parse(JSON.stringify(shipDef));

        // 重置：把飞船放回地面，恢复燃料和部件（飞丢了、炸惨了、卡住了都能用）






        // ==================== 本局任务自动存档 ====================
        // 目的：把「当前飞船（含已炸掉的部件、耐久、分离出的残骸、位置）」存到浏览器本地。
        // 以前这些只在内存里 —— 页面一刷新、或从观察站点「进入」重开页面就全没了，
        // 于是明明炸光的飞船会「奇迹复原」成完好状态，观察站里也一直显示那艘完好的旧船。
        const MISSION_KEY = 'msp2d-mission-v1';
        let missionRestored = false;    // 这一局是不是从本地任务存档恢复的
        let missionSig = '';            // 恢复时那艘船的类型签名（用于判断「换船了就作废」）
        let lastMissionSave = 0;

        // 船的类型签名：只看部件种类，不看位置/耐久。换了一艘不同搭配的船就作废旧任务。






        // 恢复上一次的任务。成功返回 true（调用方就别再把船摆回地面了）。










        // V 键：在所有「含活着控制舱的航天器」之间循环接管





        // 空格：激活序号最小的未完成分级（执行该级全部动作）


        // 侧挂 / 末端的分离器切不断船体：整个脱离成一艘单件小船






        // 任意一艘船的碰撞检测（和主船同一套逻辑，只是换了对象）


        let lastLogTime = 0;
        const LOG_INTERVAL = 1000; // 每秒输出一次日志

        // ==== 键盘监听（所有操作都有对应的键）====
        // A/D 旋转、↑/↓ 油门，都用“按住”状态，在 physicsStep 里按时间处理，又快又稳
        const keys = { left: false, right: false, throttleUp: false, throttleDown: false, fine: false, refuel: false, dump: false, zoomIn: false, zoomOut: false };

        // 观战端：除了音乐、成就、协同面板，其它按键一律不生效






        // 键盘和屏幕按键都走这两个函数，两条输入路径永远一致
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('keyup', onKeyUp);

        // 切走窗口时松开所有键，免得回来飞船还在自己转、油门自己往上涨
        window.addEventListener('blur', () => {
            keys.left = false;
            keys.right = false;
            keys.throttleUp = false;
            keys.throttleDown = false;
            keys.fine = false;
            keys.refuel = false;
            keys.dump = false;
            keys.zoomIn = false;
            keys.zoomOut = false;
        });

        // ==================== 触控按键 ====================
        // 屏幕按键“按下” = 按下对应的键，所以键鼠和触控能做到的事完全一样
        // 【注意】点火/降落伞这俩按钮原来模拟的是 KeyE / KeyP ——
        //   那两个键已经删掉了（改成零件菜单），所以按钮要直接调函数。
        const touchButtons = [
            ['t-left', 'KeyA'], ['t-right', 'KeyD'],
            ['t-thr-up', 'ArrowUp'], ['t-thr-down', 'ArrowDown'],
            ['t-zoom-in', 'BracketRight'], ['t-zoom-out', 'BracketLeft'],
            ['t-fuel', 'Equal'], ['t-dump', 'Minus'], ['t-vessel', 'KeyV'],
            ['t-sep', 'Space'],
        ];

        touchButtons.forEach((pair) => {
            const btn = document.getElementById(pair[0]);
            if (!btn || !btn.addEventListener) return;
            const code = pair[1];
            const press = (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (isSpectator() && !spectatorAllows(code)) return;   // 观战端不能操控
                if (btn.classList) btn.classList.add('active');
                startBgm();     // 手机上第一次摸屏幕，顺便把音乐带起来
                onKeyDown({ code: code, repeat: false, shiftKey: false, preventDefault() {} });
            };
            const release = (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (btn.classList) btn.classList.remove('active');
                onKeyUp({ code: code });
            };
            btn.addEventListener('pointerdown', press);
            btn.addEventListener('pointerup', release);
            btn.addEventListener('pointercancel', release);
            btn.addEventListener('pointerleave', release);
            btn.addEventListener('contextmenu', (ev) => { if (ev.preventDefault) ev.preventDefault(); });
        });

        // 出舱按钮：直接调 toggle（不再模拟按键）
        {
            const evaBtn = document.getElementById('t-eva');
            if (evaBtn && evaBtn.addEventListener) {
                evaBtn.addEventListener('pointerdown', (ev) => {
                    if (ev && ev.preventDefault) ev.preventDefault();
                    if (evaBtn.classList) evaBtn.classList.add('active');
                    _eva.toggle();
                });
                const rel = (ev) => {
                    if (ev && ev.preventDefault) ev.preventDefault();
                    if (evaBtn.classList) evaBtn.classList.remove('active');
                };
                evaBtn.addEventListener('pointerup', rel);
                evaBtn.addEventListener('pointercancel', rel);
                evaBtn.addEventListener('pointerleave', rel);
            }
        }

        // 点火 / 降落伞按钮：直接调函数（不再模拟已删除的 KeyE / KeyP）
        //   点火 = 整船 mainView 的 toggleEngine（起飞/关机）
        //   伞   = 批量 toggleChute（和以前的 P 键行为一致）
        const igniteBtn = document.getElementById('t-ignite');
        if (igniteBtn && igniteBtn.addEventListener) {
            igniteBtn.addEventListener('pointerdown', (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (isSpectator()) return;
                if (igniteBtn.classList) igniteBtn.classList.add('active');
                startBgm();
                toggleEngine();
            });
            const rel = (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (igniteBtn.classList) igniteBtn.classList.remove('active');
            };
            igniteBtn.addEventListener('pointerup', rel);
            igniteBtn.addEventListener('pointercancel', rel);
            igniteBtn.addEventListener('pointerleave', rel);
            igniteBtn.addEventListener('contextmenu', (ev) => { if (ev.preventDefault) ev.preventDefault(); });
        }

        const chuteBtn = document.getElementById('t-chute');
        if (chuteBtn && chuteBtn.addEventListener) {
            chuteBtn.addEventListener('pointerdown', (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (isSpectator()) return;
                if (chuteBtn.classList) chuteBtn.classList.add('active');
                startBgm();
                toggleChute();
            });
            const rel = (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                if (chuteBtn.classList) chuteBtn.classList.remove('active');
            };
            chuteBtn.addEventListener('pointerup', rel);
            chuteBtn.addEventListener('pointercancel', rel);
            chuteBtn.addEventListener('pointerleave', rel);
            chuteBtn.addEventListener('contextmenu', (ev) => { if (ev.preventDefault) ev.preventDefault(); });
        }

        // “微调”是个开关（键盘上是按住 Shift），触控点一下就切换
        const fineBtn = document.getElementById('t-fine');
        if (fineBtn && fineBtn.addEventListener) {
            fineBtn.addEventListener('pointerdown', (ev) => {
                if (ev && ev.preventDefault) ev.preventDefault();
                keys.fine = !keys.fine;
                if (fineBtn.classList) {
                    if (keys.fine) fineBtn.classList.add('active');
                    else fineBtn.classList.remove('active');
                }
            });
        }

        // 触控面板：**默认打开**（桌面、手机都显示，鼠标点也行）。
        // 想收起来按 T 或点右上角「触控」，选择会记住。
        let touchPanelOn = true;
        try {
            // 换了新的存档键：以前记得「关」的旧记录一律作废，保证这次一定显示出来
            const savedTouch = localStorage.getItem('msp2d-touch-v2');
            if (savedTouch === '1') touchPanelOn = true;
            if (savedTouch === '0') touchPanelOn = false;
        } catch (e) {}





        applyTouchPanel();

        // ==== 发动机状态机（冷启动已去掉：按 E 直接点火 / 关机） ====
        function toggleEngine() {
            if (rocket.state === 'firing') {
                rocket.state = 'idle';        // 关机
                return;
            }
            if (!hasWorkingEngine()) {
                // 点火入口必须拦住死发动机：以前只有「撞击路径」会熄火，
                // 烧毁和分离路径都能让已经不存在的发动机满推力复活。
                toastQueue.push({
                    title: '无 法 点 火',
                    name: '没有能用的发动机',
                    desc: '发动机已被毁坏或随断船分离，按 R 修复飞船重新开始',
                });
                return;
            }
            if (rocket.landed) {
                unlock('first_flight');
                stats.launchX = rocket.x; // 记下起飞点，着陆时用来算飞了多远
                stats.launchY = rocket.y;
                stats.escaped = false;    // “迷路的猫”只算同一次飞行：逃逸了又自己回来
                resetImpactBudget();      // 新的一趟，重新计算能承受的撞击
            }
            rocket.state = 'firing';      // 点火；停在星球上按就是重新起飞
            rocket.landed = false;
            _cats.say('launch');          // 喵星航天局：起飞时的成员点评
        }

        // 【零件菜单】切换「这一台」发动机的开关。
        //   和以前的 P/E 键不同：这里「点火」就是真的点火（整船起飞），
        //   「熄火」就是真的关掉这一台 —— 不是只改个状态。
        //   判断依据：这台发动机「现在是不是在出力」：
        //     rocket.state === 'firing' 且 engineStates[partId] !== false
        //   （初始 engineStates 是空的 = 没有单独关过 = 默认开）
        function toggleEngineOne(part) {
            if (!part || part.type !== 'engine') return false;
            if (destroyed.has(part.id) || severed.has(part.id)) return false;

            // 这台现在在出力吗？（整船点火中 + 这台没被单独关）
            const active = rocket.state === 'firing' && engineStates[part.id] !== false;

            if (active) {
                // —— 在出力 → 熄火（只关这一台）
                engineStates[part.id] = false;
                toastQueue.push({
                    title: '发 动 机 关 闭',
                    name: '这一台已熄火',
                    desc: '其它发动机照常工作；从零件菜单再点一次可以重新点火',
                });
                // 所有发动机都关了 → 整船熄火（否则状态栏会显示「点火中」却没推力）
                const anyOn = shipDef.parts.some(p =>
                    p.type === 'engine' &&
                    !destroyed.has(p.id) && !severed.has(p.id) &&
                    engineStates[p.id] !== false);
                if (!anyOn) rocket.state = 'idle';
            } else {
                // —— 没在出力 → 点火：只点这一台，其它发动机保持关闭。
                //    （用户要的是「菜单点哪台就只烧哪台」）
                //    整船还是要点火状态才会真的飞：
                //      rocket.state = 'firing'（总开关），
                //      engineStates：这一台 true，其余全部 false。
                for (const p of shipDef.parts) {
                    if (p.type !== 'engine') continue;
                    if (destroyed.has(p.id) || severed.has(p.id)) continue;
                    engineStates[p.id] = (p.id === part.id);
                }
                if (rocket.state !== 'firing') {
                    toggleEngine();     // 复用整船点火逻辑（含解锁成就、重置撞击预算）
                }
                toastQueue.push({
                    title: '发 动 机 点 火',
                    name: '这一台已启动',
                    desc: '只点这一台，其它发动机保持关闭',
                });
            }
            invalidateShipCache();
            return true;
        }

        // ==================== 零件菜单（取代 P / E 键）====================
        // 点顶部「零件条」里的某个零件 → 在它下面弹出菜单，列出能对它做的事：
        //   发动机：点火 / 熄火（只这一台）
        //   降落伞：展开 / 切断（只这一把）
        // 点空白处 / 按 Esc 关闭。
        //
        // 【为什么不再用 P / E 键】
        //   P = 所有伞一起开/切，E = 整船点火/关机 —— 没法单独控制某一个零件。
        //   菜单就能做到「只动这一台」，而且能看清当前状态。
        let currentMenuPartId = null;
        // 鼠标停在菜单里的零件上时，船体上对应那个零件要高亮。
        //   null = 没有高亮。drawShip 会用它加一圈描边。
        let highlightPartId = null;

        function closePartMenu() {
            if (partMenuEl) {
                partMenuEl.classList.remove('open');
                partMenuEl.innerHTML = '';
            }
            currentMenuPartId = null;
            highlightPartId = null;      // 关菜单也把高亮清掉
        }

        // 在 anchor 元素下方弹出菜单（anchor 是零件条里的那个 .p 元素）
        function openPartMenu(part, anchorEl) {
            if (!partMenuEl || !part) return;
            const t = PART_TYPES[part.type];
            if (!t) return;

            // 只给「能操作」的零件弹菜单（发动机 / 降落伞 / 分离器 / 指令舱）
            const isEngine = part.type === 'engine';
            const isChute = part.type === 'chute';
            const isDecoupler = part.type === 'decoupler';
            const isCapsule = part.type === 'capsule';
            if (!isEngine && !isChute && !isDecoupler && !isCapsule) return;

            const dead = destroyed.has(part.id) || severed.has(part.id);
            let html = '<div class="menu-title">' + t.name + (dead ? '（已损毁）' : '') + '</div>';

            if (isCapsule) {
                // 【指令舱】只有指令舱（有航天员的地方）才能出舱
                const evaOn = _eva.eva.active;
                if (dead) {
                    html += '<div class="menu-item" style="opacity:.45;pointer-events:none">'
                        + '<span class="mi-icon">×</span>已损毁</div>';
                    html += '<div class="menu-hint">指令舱坏了，不能用</div>';
                } else if (evaOn) {
                    html += '<div class="menu-item" data-act="eva-toggle">'
                        + '<span class="mi-icon">回</span>回舱</div>';
                    html += '<div class="menu-hint">香草回舱（要离飞船 60px 以内）</div>';
                } else {
                    html += '<div class="menu-item" data-act="eva-toggle">'
                        + '<span class="mi-icon">出</span>出舱</div>';
                    html += '<div class="menu-hint">香草穿宇航服飘出去（方向键控制）</div>';
                }
            } else if (isEngine) {
                // 显示「在不在出力」的状态：整船点火中 + 这台没被关 = 熄火按钮
                const on = engineActive(part);
                html += '<div class="menu-item" data-act="engine-toggle">'
                    + '<span class="mi-icon">' + (on ? '●' : '○') + '</span>'
                    + (on ? '熄火' : '点火')
                    + '</div>';
                html += '<div class="menu-hint">'
                    + (on ? '关掉这一台，其它发动机不受影响' : '点火起飞（整船也会一起点火）')
                    + '</div>';
            } else if (isDecoupler) {
                // 【分离器】和降落伞一样：菜单里点一下就能触发
                const used = dead;
                html += '<div class="menu-item" data-act="decoupler-sep"'
                    + (used ? ' style="opacity:.45;pointer-events:none"' : '')
                    + '>'
                    + '<span class="mi-icon">' + (used ? '已' : '分') + '</span>'
                    + (used ? '已分离' : '分离')
                    + '</div>';
                html += '<div class="menu-hint">'
                    + (used ? '这一级已经分离过了' : '切断这一级，上面级继续飞')
                    + '</div>';
            } else {
                const st = dead ? 'cut' : chuteStateOf(part.id);
                const label = st === 'open' ? '切断' : (st === 'packed' ? '展开' : '重新包好');
                html += '<div class="menu-item" data-act="chute-toggle">'
                    + '<span class="mi-icon">' + (st === 'open' ? '×' : '○') + '</span>'
                    + label
                    + '</div>';
                html += '<div class="menu-hint">'
                    + (st === 'open' ? '切断这一把伞' : (st === 'packed' ? '展开这一把伞' : '落地后才能重新包好'))
                    + '</div>';
            }

            partMenuEl.innerHTML = html;
            partMenuEl.classList.add('open');
            currentMenuPartId = part.id;

            // 定位到零件下方（用 getBoundingClientRect + 窗口滚动）
            const r = anchorEl.getBoundingClientRect();
            partMenuEl.style.left = Math.max(4, r.left) + 'px';
            partMenuEl.style.top = (r.bottom + 6) + 'px';

            // 鼠标停在菜单项上 → 船体上对应的零件高亮（好让你看清点的是哪个）
            partMenuEl.onmouseover = (ev) => {
                if (ev.target.closest && ev.target.closest('.menu-item')) {
                    highlightPartId = part.id;
                }
            };
            partMenuEl.onmouseout = (ev) => {
                if (ev.target.closest && ev.target.closest('.menu-item')) {
                    highlightPartId = null;
                }
            };

            // 菜单里的点击（一次绑定：用 onclick 属性省得反复 addEventListener）
            partMenuEl.onclick = (ev) => {
                const item = ev.target.closest && ev.target.closest('.menu-item');
                if (!item) return;
                const act = item.getAttribute('data-act');
                if (act === 'engine-toggle') toggleEngineOne(part);
                else if (act === 'chute-toggle') toggleChuteOne(part);
                else if (act === 'decoupler-sep') severDecouplerOne(part);
                else if (act === 'eva-toggle') _eva.toggle();
                closePartMenu();
            };
        }

        // 点顶部零件条里的某个零件 → 开菜单
        partsBarEl.addEventListener('click', (ev) => {
            const chip = ev.target.closest && ev.target.closest('.p');
            if (!chip) return;
            const id = chip.getAttribute('data-part-id');
            const part = shipDef.parts.find(p => p.id === id);
            if (!part) return;
            openPartMenu(part, chip);
        });

        // 【零件条 hover 高亮】鼠标停在零件条的某个零件上 → 船体上对应零件描边
        if (partsBarEl) {
            partsBarEl.addEventListener('mouseover', (ev) => {
                const chip = ev.target.closest && ev.target.closest('.p');
                if (!chip) return;
                highlightPartId = chip.getAttribute('data-part-id');
            });
            partsBarEl.addEventListener('mouseout', (ev) => {
                const chip = ev.target.closest && ev.target.closest('.p');
                if (!chip) return;
                highlightPartId = null;
            });
        }

        // 点别处 / 按 Esc 关菜单
        document.addEventListener('click', (ev) => {
            if (!partMenuEl) return;
            if (partMenuEl.classList.contains('open')
                && !partMenuEl.contains(ev.target)
                && !(ev.target.closest && ev.target.closest('#parts-bar'))) {
                closePartMenu();
            }
        });
        window.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && partMenuEl && partMenuEl.classList.contains('open')) {
                closePartMenu();
            }
        });



        canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            zoomBy(e.deltaY > 0 ? 0.9 : 1.1);
        }, { passive: false });

        // ==================== 双指捏合缩放（手机 / 触摸屏）====================
        // 和按钮、滚轮走的是同一个 zoomBy，所以三种方式效果完全一样
        const activePointers = new Map();   // 每根手指的当前位置
        let pinchStartDist = 0;
        let pinchStartZoom = 1;



        canvas.addEventListener('pointerdown', (e) => {
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (activePointers.size === 2) {
                pinchStartDist = pointerDistance();
                pinchStartZoom = camera.zoom;
            }
        });

        // ==================== 右键单个零件 ====================
        // 右键点中船上的某个部件 → 只操作那一个（降落伞：开/切；发动机：点火/熄火）。
        // 和 P / E 的「批量」分开：P 是所有伞一起，E 是整船总开关。
        //
        // 【坐标换算】
        //   渲染时做的变换是：
        //     translate(canvasW/2, canvasH/2) → scale(zoom) → translate(-camera.x, -camera.y)
        //   所以世界里的一点 (wx, wy) 落在屏幕的：
        //     screenX = canvasW/2 + (wx - camera.x) * zoom
        //   反过来：
        //     wx = camera.x + (screenX - canvasW/2) / zoom
        //   screenX 用相对画布的像素（clientX - rect.left）。
        //
        // 【怎么判断点中哪个部件】
        //   部件在船体「本地坐标」里是一块矩形（格坐标 × PART_PX）。
        //   船体本地坐标系：
        //     x 向右（0 = 中轴），y 向上（0 = 船底）
        //   画的时候船被 translate(rr.x, rr.y) + rotate((angle-90)) + translate(-com)。
        //   所以先把鼠标点反向变换到「以质心为原点、已旋转」的坐标，
        //   再按质点系算回本地矩形，逐个比对。
        function pickPartAt(clientX, clientY) {
            const rect = canvas.getBoundingClientRect();
            const sx = clientX - rect.left;
            const sy = clientY - rect.top;
            // 屏幕 → 世界
            const wx = camera.x + (sx - canvasW / 2) / camera.zoom;
            const wy = camera.y + (sy - canvasH / 2) / camera.zoom;

            // 世界 → 船的本地坐标（质心为原点，已旋转）
            const a = (rocket.angle - 90) * Math.PI / 180;
            const dx = wx - rocket.x, dy = wy - rocket.y;
            const lx = dx * Math.cos(a) + dy * Math.sin(a);    // 沿船体「右」
            const ly = -dx * Math.sin(a) + dy * Math.cos(a);   // 沿船体「上」

            // 本地坐标里每个部件的矩形（和 drawShip 用同一套换算）
            const P = PART_PX;
            const spec = SPEC;
            const comX = spec.com.x, comY = spec.com.y;
            for (const p of shipDef.parts) {
                if (destroyed.has(p.id) || severed.has(p.id)) continue;
                const t = PART_TYPES[p.type];
                if (!t) continue;
                // drawShip 里的本地像素坐标（左上角为原点，y 向下）
                const px = p.x * P - spec.centerX * P;
                const py = spec.box.maxY * P - (p.y + t.h) * P;
                const pw = t.w * P, ph = t.h * P;
                // 转换到「质心为原点」的坐标
                const x0 = px - comX, y0 = py - comY;
                // 命中判定
                if (lx >= x0 && lx <= x0 + pw && ly >= y0 && ly <= y0 + ph) {
                    return p;
                }
            }
            return null;
        }

        // 右键：阻止浏览器菜单，然后按命中部件切换
        canvas.addEventListener('contextmenu', (ev) => {
            if (ev.preventDefault) ev.preventDefault();
            const part = pickPartAt(ev.clientX, ev.clientY);
            if (!part) return;
            if (part.type === 'chute') toggleChuteOne(part);
            else if (part.type === 'engine') toggleEngineOne(part);
        });

        canvas.addEventListener('pointermove', (e) => {
            if (!activePointers.has(e.pointerId)) return;
            activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (activePointers.size >= 2 && pinchStartDist > 0) {
                if (e.preventDefault) e.preventDefault();
                const ratio = pointerDistance() / pinchStartDist;
                // 直接按手指间距的比例缩放，跟手
                camera.zoom = Math.max(camera.minZoom, Math.min(camera.maxZoom, pinchStartZoom * ratio));
                if (camera.zoom <= camera.minZoom * 1.02) unlock('zoom_min');
            }
        });


        canvas.addEventListener('pointerup', endPointer);
        canvas.addEventListener('pointercancel', endPointer);
        canvas.addEventListener('pointerleave', endPointer);

        // ==================== 降落伞 ====================
        // 状态按部件 id 存（packed/open/cut）——分级系统里每把伞独立展开。
        // 减速 = DRAG_COEF × 伞面积 × 打开数量 × 大气密度 × 速度²，实时按密度算：
        // 高空几乎没用，越往下越猛，和真实降落伞一样。
        const CHUTE_AREA = 1400;          // 等效阻力面积（每伞）
        const CHUTE_MIN_DENSITY = 0.004;  // 密度低于 0.4% 时伞基本没用
        let chuteStates = {};             // { 部件id: packed/open/cut }
        let chuteDragNow = 0;             // 当前伞总减速度（HUD 显示用）

        // ==================== 发动机逐台开关 ====================
        // rocket.state 是「整船」点火/关机；engineStates 是「这一台」的开关。
        // 右键点某个发动机 → 只关掉/打开它，其它发动机照常工作。
        //   { 部件id: false } = 这台被手动关了；没有记录 = 默认开着（跟 rocket.state 走）
        // thrustAccel() 里按这个过滤 —— 所以关掉一台推力就是真的少了。
        let engineStates = {};
        // 这台发动机「有没有被单独关掉」（纯 per-part，thrustAccel 用这个）
        function engineOn(part) {
            if (!part || part.type !== 'engine') return false;
            if (engineStates[part.id] === false) return false;
            return true;
        }
        // 这台发动机「现在在不在出力」= 整船点火中 + 没被单独关
        // （菜单显示「点火/熄火」用这个，否则整机关机时会显示「熄火」）
        function engineActive(part) {
            if (!rocket.state || rocket.state !== 'firing') return false;
            return engineOn(part) && !destroyed.has(part.id) && !severed.has(part.id);
        }
        function chuteStateOf(id) { return chuteStates[id] || 'packed'; }
        function aliveChutes() {
            return shipDef.parts.filter(p => p.type === 'chute' && !destroyed.has(p.id) && !severed.has(p.id));
        }

        // 船上有没有降落伞（决定 P 键有没有意义）
        function hasChute() {
            return shipDef.parts.some(p => p.type === 'chute' && !destroyed.has(p.id));
        }
        // 【右键单个零件】切换「这一把」降落伞的状态（和 P 键的批量切换分开）。
        //   右键点中某个 chute 部件 → 只动它自己：
        //     open   -> cut     （切断这把）
        //     packed -> open    （展开这把）
        //     cut    -> packed  （只有落地后能重包）
        //   返回 true 表示「处理了」，false 表示「这把伞现在不能操作」。
        function toggleChuteOne(part) {
            if (!part || part.type !== 'chute') return false;
            if (destroyed.has(part.id) || severed.has(part.id)) return false;
            const st = chuteStateOf(part.id);
            if (st === 'open') {
                chuteStates[part.id] = 'cut';
                toastQueue.push({
                    title: '降 落 伞 切 断',
                    name: '伞飘走了',
                    desc: '这块部件上的伞收不回来，落地后自动重包',
                });
                return true;
            }
            if (st === 'packed') {
                chuteStates[part.id] = 'open';
                toastQueue.push({
                    title: '降 落 伞 展 开',
                    name: '高度 ' + fmtDistance(surfaceAltitudePx() * M_PER_PX),
                    desc: '右键再点一次可以切断这一把',
                });
                unlock('chute_open');
                _cats.say('chute');      // 喵星航天局：开伞点评
                return true;
            }
            // cut
            if (rocket.landed) {
                chuteStates[part.id] = 'packed';
                toastQueue.push({ title: '重 新 包 伞', name: '降落伞已折好', desc: '右键可以再次展开' });
                return true;
            }
            toastQueue.push({ title: '伞 已 切 断', name: '在空中没法重新包', desc: '落地后会自动重新包好' });
            return false;
        }

        // 【分离器】菜单里点「分离」—— 只触发这一级（等同原来的空格，但只动这一级）
        function severDecouplerOne(part) {
            if (!part || part.type !== 'decoupler') return false;
            if (destroyed.has(part.id) || severed.has(part.id)) return false;
            const before = vessels.length;
            severed.add(part.id);
            checkSeparation(true);                 // 轴向分离（若有截断）
            if (vessels.length === before) {
                detachSeveredParts();              // 没切断任何东西 → 侧挂/末端分离器整根脱离
            }
            unlock('first_staging');
            toastQueue.push({
                title: '分 离 器 触 发',
                name: '这一级已分离',
                desc: '分离器已断开，上面级继续飞行',
            });
            return true;
        }

        // P 键：批量切换——有展开的→全部切断；有包好的→全部展开；全切断→落地重包
        function toggleChute() {
            const chutes = aliveChutes();
            if (chutes.length === 0) {
                toastQueue.push({ title: '没 有 降 落 伞', name: '造船厂里装一个吧', desc: '部件列表 > 降落伞' });
                return;
            }
            const states = chutes.map(p => chuteStateOf(p.id));
            if (states.includes('open')) {
                chutes.forEach(p => { chuteStates[p.id] = 'cut'; });
                toastQueue.push({ title: '降 落 伞 切 断', name: '伞飘走了', desc: '降落回地面后可以重新包伞' });
            } else if (states.includes('packed')) {
                chutes.forEach(p => { chuteStates[p.id] = 'open'; });
                toastQueue.push({
                    title: '降 落 伞 展 开',
                    name: '高度 ' + fmtDistance(surfaceAltitudePx() * M_PER_PX),
                    desc: '再按 P 可以切断',
                });
                unlock('chute_open');
            } else if (rocket.landed) {
                chutes.forEach(p => { chuteStates[p.id] = 'packed'; });
                toastQueue.push({ title: '重 新 包 伞', name: '降落伞已折好', desc: '按 P 可以再次展开' });
            } else {
                toastQueue.push({ title: '伞 已 切 断', name: '在空中没法重新包', desc: '落地后会自动重新包好' });
            }
        }

        // 落地自动重包（切断的伞也能折回来）
        function repackChuteIfLanded() {
            const chutes = aliveChutes();
            if (chutes.length === 0) return;
            const wasCut = chutes.some(p => chuteStateOf(p.id) === 'cut');
            chutes.forEach(p => { chuteStates[p.id] = 'packed'; });
            if (wasCut) {
                toastQueue.push({
                    title: '降 落 伞 已 重 新 包 好',
                    name: '按 P 可以再次展开',
                    desc: '',
                });
            }
        }

        // HUD 上那行降落伞状态


        // ==== 物理更新 ====


        // ==================== 画飞船（按部件逐块绘制）====================
        // 船的坐标：以「最底下那条边」为 y=0，向上为正，和造船厂一致。
        // 绘制时把中轴对齐到 rocket 的位置，所以船怎么摆都转得对。

        // ==================== 画降落伞 ====================
        // 伞面永远朝「速度的反方向」张开（迎风面）——船往哪掉，伞就撑在哪边。
        // 展开程度随大气密度变化：密度低时伞瘪瘪的，越往下鼓得越圆。

        // ==== 渲染循环 ====
        // ==================== drawWorldLayer2 ====================

        // ==================== updateFlightHud ====================

        function gameLoopInner(now) {
            // 【为什么要 clamp】
            // lastTime 是模块加载时的 performance.now()，而第一帧的 now
            // 可能比它小（无头测试的假时钟从加载前起步），差值是负数。
            // 负数 dt 会让「横幅倒计时」不减反增（toastTimer -= 负数 = 变大），
            // 表现为横幅永远不消失。真实浏览器里也可能是负的（时钟回拨），
            // 所以这里统一夹到 [0, 0.25]，和累加器那行用的是同一个上限。
            const rawDt = (now - lastTime) / 1000;
            const frameTime = Math.max(0, Math.min(rawDt, 0.25));
            lastTime = now;

            // 横幅/提示计时走真实时间：100x 加速下提示不该一闪而过
            updateAchievementToast(frameTime);
            if (fuelMsgTimer > 0) fuelMsgTimer -= frameTime;

            if (isSpectator()) {
                // 观战端：不跑物理，只把操控端的状态插值渲染出来
                applyRemoteWorld();
                resetInterp();   // 观战端不做物理插值，直接渲染服务器插值结果
                accumulator = 0;
            } else {
                // ESC 暂停：跳过整条物理分支（累加器冻结，插值状态留在原地，
                // 画面即静止）。渲染/网络同步在分支外照常跑。
                if (!paused) {
                    // 时间加速：把这一帧代表的「游戏时间」乘上倍率
                    accumulator += Math.min(frameTime, 0.25) * timeScale();
                    // 单帧最多跑这么多步，防止高倍率下卡死（超过就丢弃剩余时间）
                    const MAX_STEPS_PER_FRAME = 260;
                    let steps = 0;
                    if (accumulator >= FIXED_DT) {
                        snapInterp();    // prev ← 本帧步进前的状态
                        while (accumulator >= FIXED_DT && steps < MAX_STEPS_PER_FRAME) {
                            physicsStep(FIXED_DT);
                            // 香草出舱时也跟着走物理（引力 + 喷气背包）
                            _eva.step(FIXED_DT, keys);
                            accumulator -= FIXED_DT;
                            steps++;
                        }
                        snapInterp();    // curr ← 本帧步进后的状态
                    }
                    if (accumulator > FIXED_DT * MAX_STEPS_PER_FRAME) {
                        accumulator = 0;   // 追不上就丢弃，避免越积越多
                    }
                    interp.alpha = Math.max(0, Math.min(1, accumulator / FIXED_DT));
                }
            }

            // 和服务器同步：操控端上报，观战端拉取
            if (netMode) { sendState(); fetchState(); }

            // 相机对准质心 —— 原点在船底，直接跟原点的话大船会偏在屏幕下方看不全
            // 相机硬锁「渲染位置」（插值后的船）：锁的是画出来的那艘船。
            // 硬锁原因：任何平滑系数的滞后都与速度成正比（见 4243a2a），
            // 而连续性现在由渲染插值保证 —— 两件事各司其职。
            const rr = rocketRenderPos();
            // 【出舱视角】香草出舱后，相机跟着香草（已出舱的航天员视角）
            if (_eva.eva.active) {
                camera.x = _eva.eva.x;
                camera.y = _eva.eva.y;
            } else {
                camera.x = rr.x;
                camera.y = rr.y;
            }

            // ---- 天空色 + 星空（背景层，画在世界之前）----
            // 【注意】背景要在旋转之前画 —— 旋转之后坐标系是斜的，
            //   fillRect(0,0,W,H) 盖不满屏幕，会露黑色三角形。
            const shipDens = atmosphereDensity(rocket.x, rocket.y);
            const skyAmt = skyAmount(shipDens,
                atmoView(planet.radius * camera.zoom, Math.min(canvasW, canvasH)));
            const tint = skyTint(skyAmt);
            ctx.fillStyle = 'rgb(' + tint.r + ',' + tint.g + ',' + tint.b + ')';
            ctx.fillRect(0, 0, canvasW, canvasH);

            // ==================== 视角（星球视角 / 飞船视角）====================
            // 飞船视角：整幅画面绕屏幕中心旋转，让「指令舱朝向」（rocket.angle）
            // 永远朝屏幕正上方。angle=90 时本来就朝上 → 旋转 0。
            //   屏幕坐标下 rotate(+θ) 是顺时针；要让朝向 (angle-90) 转回 0，
            //   要旋转 -(angle-90)。
            //
            // 【整幅旋转】（星球也转）—— planet.js 的 4 个绘制函数加了 viewRot 参数，
            //   它们内部的屏幕坐标（psx/psy、轮廓采样、视口矩形）都跟着转了。
            //   背景（天空色/星空）在旋转之前画，不跟着转。
            const _viewRad = (viewMode === 'ship')
                ? -((rocket.angle - 90) * Math.PI / 180) : 0;
            if (_viewRad !== 0) {
                ctx.save();
                ctx.translate(canvasW / 2, canvasH / 2);
                ctx.rotate(_viewRad);
                ctx.translate(-canvasW / 2, -canvasH / 2);
            }

            const starVis = starVisibility(skyAmt);
            // 星空交给 render/starfield.js（离屏预渲染 + 轻视差）
            drawStarfield(ctx, camera.x, camera.y, camera.zoom, canvasW, canvasH, starVis);

            // ---- 星球 + 大气（屏幕空间，ctx 不带世界变换）----
            // 本体 = 贴图圆盘裁进地形轮廓；轮廓按碰撞真值 groundRadiusAtWorld
            // 采样 —— 「看到的地表就是撞到的地表」，船停山顶不再悬空。
            // 全画在屏幕坐标：世界坐标 250 万 px 会被画布 float32 路径精度
            // 吃掉（深度缩放下边缘抖动），屏幕坐标恒在几万 px 内。
            // 描边同理走屏幕空间：world 空间「px/zoom」的线宽在缩小视野时
            // 会膨胀成几万 px 宽的路径，渲染成本随 1/zoom 爆炸。
            // 【不自转】rotRad 固定 0（原来是 performance.now()*0.00004 在转）
            drawPlanetBody(ctx, planet, camera, canvasW, canvasH, 0, _viewRad);
            drawAtmosphereHalo(ctx, planet, camera, canvasW, canvasH, _viewRad);

            // ---- 屏幕层：描边与预测线（线宽恒定屏幕像素，任意缩放成本恒定）----
            const psx = (planet.x - camera.x) * camera.zoom + canvasW / 2;
            const psy = (planet.y - camera.y) * camera.zoom + canvasH / 2;
            const prs = planet.radius * camera.zoom;
            if (prs > 8 && prs < 40000) {          // 星球边缘太小看不清/大到出屏时都不描
                tracePlanetGround(ctx, planet, camera, canvasW, canvasH, _viewRad);
                ctx.strokeStyle = '#2a5f9a';
                ctx.lineWidth = 2;
                ctx.stroke();
            }
            const ars = (planet.radius + atmoThickness()) * camera.zoom;
            if (ars > 8 && ars < 40000) {          // 参考线：大气顶，帮助判断「出大气了没」
                ctx.beginPath();
                ctx.arc(psx, psy, ars, 0, Math.PI * 2);
                ctx.strokeStyle = 'rgba(120, 190, 255, 0.22)';
                ctx.lineWidth = 1.2;
                ctx.setLineDash([6, 8]);
                ctx.stroke();
                ctx.setLineDash([]);
            }

            // 轨道预测线（蓝色虚线，像 SFS 里那条线）。
            // 语义是「假设此刻关机滑行」：稳定绕轨走解析椭圆，点火/再入走数值积分。
            const path = predictPath({
                x: rocket.x, y: rocket.y, vx: rocket.vx, vy: rocket.vy,
            }, rocket.state === 'firing' && rocket.throttle > 0 && rocket.fuel > 0, now);
            if (path.length >= 4) {
                // 线按「计算时的逻辑位置」生成，船画在「插值渲染位置」（最多落后
                // 一个物理步）—— 把整条线平移 (渲染船位 - 锚点)，线头才贴着
                // 画出来的船，否则轨道线会甩在船前面来回游。
                const po = predictPathOrigin();
                const oxd = rr.x - po.x, oyd = rr.y - po.y;
                const sx = (wx) => (wx + oxd - camera.x) * camera.zoom + canvasW / 2;
                const sy = (wy) => (wy + oyd - camera.y) * camera.zoom + canvasH / 2;
                ctx.setLineDash([14, 10]);
                ctx.lineWidth = 2;
                ctx.strokeStyle = 'rgba(120, 220, 255, 0.9)';
                ctx.beginPath();
                ctx.moveTo(sx(path[0]), sy(path[1]));
                for (let i = 2; i < path.length; i += 2) ctx.lineTo(sx(path[i]), sy(path[i + 1]));
                ctx.stroke();
                ctx.setLineDash([]);
            }

            // ---- 世界层 2：观察站 / 残骸 / 碎片 / 飞船 ----
            // （视角旋转已经在最外层做了 —— 这里不再重复旋转）
            ctx.save();
            ctx.translate(canvasW / 2, canvasH / 2);
            ctx.scale(camera.zoom, camera.zoom);
            ctx.translate(-camera.x, -camera.y);

            // 观察站画在世界坐标里、飞船之前（飞船压在上面）
            drawStation(ctx);

            drawWorldLayer2(rr, SPEC);

            // ---- 香草（出舱时）：穿宇航服的白猫 ----
            // 在世界坐标里画（已经 translate 到 -camera.x），和飞船同一套。
            if (_eva.eva.active) {
                ctx.save();
                ctx.translate(_eva.eva.x, _eva.eva.y);
                ctx.rotate((_eva.eva.angle - 90) * Math.PI / 180);
                drawCat(ctx, _eva.eva.angle, _eva.eva.t);
                ctx.restore();
            }

            const _fh = updateFlightHud(hud);
            const statusText = _fh.statusText, speed = _fh.speed, surfaceDist = _fh.surfaceDist;
            // ==== 本局任务自动存档（每秒一次；观战端不存，免得用别人的画面覆盖自己的局）====
            if (!isSpectator() && now - lastMissionSave > 1000) {
                lastMissionSave = now;
                saveMission();
            }

            // ==== 终端日志（每秒输出一次） ====
            if (now - lastLogTime > LOG_INTERVAL) {
                lastLogTime = now;
                console.log(
                    `[${new Date().toLocaleTimeString()}] ` +
                    `状态=${statusText} | 速度=${speed} | 角度=${Math.round(rocket.angle)}° | ` +
                    `高度=${fmtDistance(surfaceDist)} | 坐标=(${rocket.x.toFixed(1)}, ${rocket.y.toFixed(1)})`
                );
            }

            // 【收尾】世界层 2 的 save 要 restore —— 否则变换会叠加到下一帧
            ctx.restore();
            // 整幅视角旋转的 save 也要 restore
            if (_viewRad !== 0) ctx.restore();

        }

        // 渲染循环不能因为一帧的异常整个停摆：记录错误、继续下一帧。
        // 无头桩测不出真 canvas 的运行时差异，靠 window.__lastGameError 暴露问题。
        function gameLoop(now) {
            try {
                gameLoopInner(now);
            } catch (e) {
                console.error('[gameLoop] 本帧出错:', e);
                window.__lastGameError = e;
            }
            requestAnimationFrame(gameLoop);
        }

        // 观战端在 HUD 上显示自己的角色


        function showCoopInfo() {
            const role = !netMode ? "单机" : (isSpectator() ? "观战" : "操控");
            let msg = `当前模式：${role}\n在线端数：${netMode ? onlineCount : 1}`;
            if (netMode && isSpectator()) msg += "\n\n你现在是观战端，画面跟着操控端走。\n想自己操作？让服主在管理面板里把你设成「操控」。";
            if (netMode && !isSpectator()) msg += "\n\n你现在是操控端，其他端都在看你的操作。";
            if (!netMode) msg += "\n\n（没连上服务器，现在是本地单机模式）";
            if (isAdmin) msg += "\n\n你是服主，管理面板：http://localhost:" + location.port + "/admin";
            alert(msg);
        }

        // 【喵星航天局 · 猫成员】右上角「成员」按钮 / 暂停菜单「猫成员」→ 开关面板
        let memberPanelOpen = false;
        function showCatMembers() {
            const el = document.getElementById('member-panel');
            if (!el) return;
            if (memberPanelOpen) {
                el.classList.remove('open');
                memberPanelOpen = false;
                return;
            }
            let html = '<div class="mem-head">喵 星 航 天 局  ·  猫 成 员</div>';
            for (const c of CAT_MEMBERS) {
                html += '<div class="mem-row">'
                    + '<span class="mem-name">' + c.name + '</span>'
                    + '<span class="mem-role">' + c.role + '</span>'
                    + '<span class="mem-breed">' + c.breed + '</span>'
                    + '<span class="mem-catch">' + c.catch + '</span>'
                    + '</div>';
            }
            el.innerHTML = html;
            el.classList.add('open');
            memberPanelOpen = true;
        }

        // 游戏主循环启动 + 和服务器建立协同
        // 把星球参数告诉地形模块（它需要知道球心在哪、基础半径多大）
        bindPlanet(planet.x, planet.y, planet.radius);

        // 加载地形资源（不阻塞启动，失败也能玩）
        loadTerrain().then(function (ok) {
            if (!ok) return;
            const meta = getTerrainMeta();
            console.log('[地形] ' + meta.name + ' 就绪，陆地 ' +
                        (meta.landFraction * 100).toFixed(0) + '%');

            // 【重要】地形是异步加载的，第一次 placeOnSurface() 时地形还没到，
            // 飞船被放在「默认角度」，那个位置可能在海面以下（HUD 显示负高度）。
            // 地形一到就必须重新摆一次。
            //
            // 注意：观战端也要摆 —— 它只是不跑物理，位置照样要正确。
            try {
                _launchAngleCache = null;      // 地形刚到，清缓存重新探测
                placeOnSurface();
                console.log('[地形] 飞船已重新摆到陆地发射场，角度 ' +
                            Math.round(rocket.angle) + '° 高度 ' +
                            fmtDistance(surfaceAltitudePx() * M_PER_PX));
            } catch (e) {
                console.warn('[地形] 重新摆位失败:', e);
            }
        }).catch(function (err) {
            // loadTerrain 目前内部全 try/catch、只 resolve 不 reject ——
            // 这层是保险丝：将来加载逻辑改动抛了错，也别变成 unhandled rejection。
            console.warn('[地形] 加载异常（无地形继续玩）:', err);
        });

        requestAnimationFrame(gameLoop);

// ==================== 启动时检查更新 ====================
// 不阻塞游戏：主循环已经在跑了，这里只是后台问一句官网。
// 查到新版本才弹窗；任何错误都静默跳过，绝不影响玩。
(function bootUpdateCheck() {
    const mask = document.getElementById('update-mask');
    if (!mask) return;
    const elFrom = document.getElementById('up-from');
    const elTo = document.getElementById('up-to');
    const elNotes = document.getElementById('up-notes');
    const elStatus = document.getElementById('up-status');
    const btnYes = document.getElementById('up-yes');
    const btnNo = document.getElementById('up-no');

    function close() { mask.classList.remove('show'); }
    function setStatus(msg, kind) {
        elStatus.textContent = msg || '';
        elStatus.className = 'up-status' + (kind ? ' ' + kind : '');
    }

    if (btnNo) btnNo.addEventListener('click', close);

    if (btnYes) {
        btnYes.addEventListener('click', async () => {
            btnYes.disabled = true;
            btnNo.disabled = true;

            // 先问服务端支不支持
            const supported = await serverSupportsUpdate();
            if (!supported) {
                setStatus('当前是用静态方式打开的，服务端没有更新接口。', 'err');
                setTimeout(() => {
                    close();
                    toastQueue.push({
                        title: '无 法 自 动 更 新',
                        name: '请用 python server.py 启动',
                        desc: '或者手动下载新版覆盖',
                    });
                }, 1200);
                return;
            }

            // 先试增量包（几百 KB），失败再退回完整包（几 MB）
            const tryUrls = [];
            if (window.__pendingUpdatePatch) tryUrls.push(window.__pendingUpdatePatch);
            if (window.__pendingUpdateZip) tryUrls.push(window.__pendingUpdateZip);
            if (tryUrls.length === 0) {
                setStatus('更新失败：没有可用的下载地址', 'err');
                btnYes.disabled = false;
                btnNo.disabled = false;
                return;
            }

            let result = null;
            let lastErr = null;
            for (let i = 0; i < tryUrls.length; i++) {
                const url = tryUrls[i];
                const isPatch = (url === window.__pendingUpdatePatch);
                setStatus(isPatch ? '正在下载增量包…' : '正在下载完整包…');
                try {
                    result = await applyUpdate(url);
                    break;
                } catch (err) {
                    lastErr = err;
                    if (isPatch) {
                        setStatus('增量包失败，改用完整包重试…', 'ok');
                    }
                }
            }

            if (!result) {
                setStatus('更新失败：' + (lastErr && (lastErr.message || lastErr) || '未知错误'), 'err');
                btnYes.disabled = false;
                btnNo.disabled = false;
                return;
            }

            // 告诉玩家存了哪些东西、存档还在不在 —— 更新最怕的就是「存档没了」
            const bits = [];
            if (result.replaced) bits.push(result.replaced + ' 个文件已更新');
            if (result.skipped) bits.push(result.skipped + ' 个存档文件已保护');
            if (result.deleted) bits.push(result.deleted + ' 个旧文件已清理');
            const saveNote = result.saveIntact ? '存档完好' : '当前没有存档';
            setStatus('更新完成（' + bits.join('，') + '）。' + saveNote + '，即将刷新…', 'ok');
            setTimeout(() => location.reload(), 1600);
        });
    }

    // 延迟 1.5 秒再查 —— 别和首屏渲染抢带宽
    setTimeout(async () => {
        const info = await checkForUpdate();
        if (!info.ok || !info.hasUpdate) return;   // 没更新 / 查不到，静默

        window.__pendingUpdateZip = info.zip;       // 完整包（兜底）
        window.__pendingUpdatePatch = info.patch || '';  // 增量包（优先）
        elFrom.textContent = 'v' + GAME_VERSION;
        elTo.textContent = 'v' + info.latest;
        if (info.notes) elNotes.textContent = info.notes;
        if (info.released) elNotes.textContent = (info.notes || '') + (info.notes ? '\n' : '') + '发布于 ' + info.released;
        mask.classList.add('show');
    }, 1500);
})();

        pollControl();

        // 建立统一视图，并把玩家这艘登记进航天器列表。
        // 关键：登记的就是 mainView 本身（字段直接映射到 rocket/shipDef/SPEC），
        // 不再是另一个「快照对象」—— 以前那个快照不会跟着主船更新，是各种不同步的来源。
        bindMainView();
        (function registerMainVessel() {
            const v = mainView;
            v.id = 'v0';
            v._impactCooldown = 0;
            v._impactBudget = {};
            activeVesselId = 'v0';
            vessels.push(v);
            vesselSeq = 1;
        })();
        // 有上一局的任务存档（含损毁、残骸）就接着玩；没有才把船摆到地面上。
        if (!loadMission()) {
            // 把飞船稳稳放在星球表面（按碰撞箱算，船形怎么变都对）
            placeOnSurface();
            // 相机直接对准飞船，别从 (0,0) 慢慢飘过来（那样前几帧像黑屏）
            const camPt = shipPointWorld(SPEC.com.x, SPEC.com.y, rocket.angle);
            camera.x = camPt.x; camera.y = camPt.y;
        }
        resetInterp();   // 开局初始化插值状态（无论是否从任务档恢复）

        // 观察站「进入并操控」：?vessel=<id> 载入后接管指定航天器
        try {
            const urlVessel = new URLSearchParams(location.search).get('vessel');
            if (urlVessel && urlVessel !== activeVesselId && !activateVessel(urlVessel)) {
                toastQueue.push({
                    title: '接 管 失 败',
                    name: '目标航天器不在世界里',
                    desc: '回到观察站刷新后再试',
                });
            }
        } catch (e) { /* 无 location（如无头测试）就跳过 */ }
        setInterval(pollControl, CTRL_INTERVAL_MS);

        // 如果服务器上有造船厂存的飞船，就用它（手机造的船电脑也能飞）
        (async function loadShipFromServer() {
            try {
                // 带 cid：让服务器知道这是哪个端，而不是折叠成一个 anon-IP 幽灵端
                const r = await fetch(apiUrl('/api/ship'));
                const d = await r.json();
                if (!d || !d.ship || !Array.isArray(d.ship.parts) || d.ship.parts.length === 0) return;
                let parts = d.ship.parts.filter(p => p && PART_TYPES[p.type]);
                if (parts.length === 0) return;
                const fix = sanitizeShipDef({ version: 1, name: d.ship.name || '无名', parts });
                parts = fix.def.parts;
                if (parts.length === 0) return;
                if (fix.dropped > 0) {
                    toastQueue.push({ title: '船 体 修 整', name: `已移除 ${fix.dropped} 个悬空部件`,
                                      desc: '悬空零件连不上船体，无法作为一个整体飞行' });
                }
                // 这一局若是从任务存档恢复的，而且服务器上的船和它是同一艘，
                // 就**不要**用完好的船去覆盖当前这艘 —— 否则刚恢复的损毁状态又被抹平了。
                if (missionRestored && shipPartsSig(parts) === missionSig) return;
                // —— 多船共存：换船发射不再覆盖旧船 ——
                // 当前船若还活着，整体归档为世界里可接管的船（原位保留）。
                if (alivePartCount() > 0 && !archiveCurrentShip()) return;
                // 换了一艘船（或在造船厂造了新的搭配）—— 旧任务作废
                clearMission();
                // 走唯一入口换船：SPEC / 血量表 / 温度表 / 已毁集合全部按新船重建，
                // 再把新船摆回地面。（以前只换了 shipDef，SPEC 还是旧船的 —— 缝合船。）
                // 发射台被占（旧船停在那）就沿表面挪一个身位
                const padBusy = vessels.some(v => v.id !== activeVesselId && v.landed &&
                    Math.hypot(v.x - planet.x, v.y - (planet.y - planet.radius)) < 500);
                setShipDef({ version: 1, name: d.ship.name || '无名', parts },
                           { offsetDeg: padBusy ? 12 : 0 });
                try { localStorage.setItem('msp2d-ship', JSON.stringify(shipDef)); } catch (e) {}
                toastQueue.push({
                    name: shipDef.name,
                    desc: `控制舱 ${parts.filter(p=>p.type==='capsule').length}　燃料箱 ${parts.filter(p=>p.type==='tank').length}　发动机 ${parts.filter(p=>p.type==='engine').length}　质量 ${SPEC.dryMass + SPEC.fuelCap}`,
                    title: '飞 船 已 装 载'
                });
            } catch (e) { /* 没服务器就用本地的 */ }
        })();

        // 离开页面（刷新 / 跳去观察站）前，赶紧把这一局存一下，
        // 这样进观察站再回来，飞船还是走之前那个样子（不会奇迹复原）。
        window.addEventListener('pagehide', () => { if (!isSpectator()) saveMission(); });
        document.addEventListener('visibilitychange', () => {
            if (document.hidden && !isSpectator()) saveMission();
        });

        // ==== 存档/读档 ====



    
        // ==================== ESC 暂停菜单：接线 ====================
        // 动作注入给 ui/pauseMenu.js（UI 模块不反向 import 组合根）。
        // 除「继续游戏」外的菜单项执行时都会先关菜单（并经 onResume 解除暂停）。
        initPauseMenu({
            onResume: () => { paused = false; },
            save: saveGame,
            load: loadGame,
            restart: respawnOnGround,
            achievements: toggleAchievementPanel,
            members: showCatMembers,   // 喵星航天局 · 猫成员名单
            music: toggleBgm,
            coop: showCoopInfo,
            touch: toggleTouchPanel,
            quit: () => { location.href = 'index.html'; },   // pagehide 自动存任务档
        });

        // ==================== 模块化桥接 ====================
        // HTML 里的 onclick="..." 走全局作用域，而 ES Module 的顶层函数不是全局的，
        // 所以按钮引用到的函数必须手动挂到 window 上。
        Object.assign(window, {
            saveGame, loadGame, toggleAchievementPanel, toggleBgm, showCoopInfo, toggleTouchPanel,
            togglePauseMenu,
            toggleViewMode,
            showCatMembers,
        });

        // ==================== 测试钩子 ====================
        // 仅供 tools/tests/ 的无头回归脚本使用，浏览器内不会读取这些导出。
        // 模块级 let 变量（shipDef/destroyed/vessels...）会被 setShipDef/splitVessel
        // 重新绑定，所以一律用 getter 取最新值，不能导出快照。
        export const __test = {
            getStation,      // 观察站状态（调试/测试用）
            surfaceAltitudePx,   // 测试用：离地高度（考虑地形起伏）
            groundRadiusAtWorld, // 测试用：某点的地表半径（碰撞真值）
            get rocket() { return rocket; },
            get planet() { return planet; },
            get camera() { return camera; },
            get keys() { return keys; },
            get stats() { return stats; },
            get shipDef() { return shipDef; },
            get pristineShip() { return pristineShip; },
            get SPEC() { return SPEC; },
            get partHP() { return partHP; },
            get partTemp() { return partTemp; },
            get destroyed() { return destroyed; },
            get vessels() { return vessels; },
            get mainView() { return mainView; },
            get toastQueue() { return toastQueue; },
            get achieved() { return achieved; },
            get debris() { return debris; },
            get timeScaleIdx() { return timeScaleIdx; },
            set timeScaleIdx(v) { timeScaleIdx = v; },   // 测试直接设档，避免按键推 toast 污染队列
            get paused() { return paused; },
            set paused(v) { paused = v; },
            // 视角模式：'planet' 星球视角 / 'ship' 飞船视角
            get viewMode() { return viewMode; },
            set viewMode(v) { viewMode = v; },
            toggleViewMode,
            // 喵星航天局 · 猫成员
            CAT_MEMBERS,
            _cats,
            // 出舱（EVA）
            get eva() { return _eva.eva; },
            toggleEva: () => _eva.toggle(),
            // 测试用：菜单开合与 paused 一并归零，防用例间泄漏（模块级 isOpen 粘滞）
            resetPauseState() { paused = false; setPauseMenuOpen(false); },
            shipInfo, shipMass, thrustAccel, shipSpec, gravityAt, atmosphereDensity,
            setShipDef, placeOnSurface, applyImpact, splitVessel, checkSeparation,
            toggleEngine, physicsStep, invalidateShipCache, shipPartsSig, fmtDistance, fmtSpeed,
            onKeyDown, blowUpPart, predictPath, rocketRenderPos, resetInterp,
            toggleChute, hasChute, shipTiltDeg, sanitizeShipDef, activateVessel, cycleVessel, vesselHasCapsule,
            archiveCurrentShip, activateNextStage, computeStageActions, stagePending,
            get severed() { return severed; },
            chuteStateOf, aliveChutes, totalFuel, totalCap, totalRatio,
            get chuteStates() { return chuteStates; },
            get chuteDragNow() { return chuteDragNow; },
            // 右键单个零件（只动这一台/这一把）
            toggleChuteOne, toggleEngineOne, severDecouplerOne, pickPartAt,
            // 发动机逐台状态
            engineOn, engineActive,
            get engineStates() { return engineStates; },
            // 零件菜单（点零件条里的零件 → 弹出菜单）
            openPartMenu, closePartMenu,
            get currentMenuPartId() { return currentMenuPartId; },
            // 鼠标悬停在菜单项上时，船体上对应的零件会高亮（drawShip 用它描边）
            get highlightPartId() { return highlightPartId; },
            set highlightPartId(v) { highlightPartId = v; },
            resetToasts,   // 测试用：清掉正在显示 + 排队中的全部横幅
        };
