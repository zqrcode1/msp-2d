// ==================== 地形系统 ====================
// 从资源文件读取地形数据，提供按经纬度 / 按世界坐标查询的接口。
//
// 为什么用资源文件而不是运行时生成：
//   · 运行时生成要几秒，玩家每次进游戏都得等
//   · 固定文件 = 地形永远一样，玩家能记住地图
//   · 所有存档共用同一套地形（设计如此）
//
// 资源文件在 assets/terrain/：
//   miaoxing.json        元数据（尺寸、海平面、生物群系表）
//   miaoxing_height.png  高度场（灰度，0..255 映射 -1..1）
//   miaoxing_biomes.png  生物群系图（调色板）

export const BIOME = {
    OCEAN_ABYSS: 0,
    OCEAN_DEEP: 1,
    OCEAN: 2,
    SHELF: 3,
    SHORE: 4,
    GRASS: 5,
    FOREST: 6,
    HIGHLAND: 7,
    DESERT: 8,
    ROCK: 9,
    MOUNTAIN: 10,
    SNOW: 11,
    ICE: 12,
};

export const BIOME_NAME = {
    0: '深渊', 1: '深海', 2: '海洋', 3: '大陆架', 4: '海岸',
    5: '草原', 6: '森林', 7: '高地', 8: '沙漠', 9: '裸岩',
    10: '山脉', 11: '雪原', 12: '冰盖',
};

// 某个生物群系能不能站上去（能不能当发射场）
export function isLandable(biome) {
    return biome >= BIOME.SHORE && biome !== BIOME.ICE ? true : biome === BIOME.ICE;
}

// 是不是水面（含冰）
export function isWater(biome) {
    return biome <= BIOME.SHELF;
}

const TERRAIN_BASE = 'assets/terrain/';
const META_URL = TERRAIN_BASE + 'miaoxing.json';

const terrain = {
    ready: false,
    failed: false,
    loading: false,

    meta: null,

    // 高度场：Float32Array，长度 w*h，值域 -1..1，行优先
    heights: null,
    // 生物群系：Uint8Array，长度 w*h
    biomes: null,

    w: 0,
    h: 0,
    seaLevel: 0.02,
};

/**
 * 加载地形资源。失败时不算致命 —— 游戏会退回「无地形」模式。
 */
export async function loadTerrain() {
    if (terrain.ready || terrain.loading || terrain.failed) return terrain.ready;

    // node 测试环境没有 Image / document
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
        terrain.failed = true;
        return false;
    }

    terrain.loading = true;

    try {
        // 1. 元数据
        const metaRes = await fetch(META_URL + '?t=' + Date.now(), { cache: 'no-store' });
        if (!metaRes.ok) throw new Error('meta HTTP ' + metaRes.status);
        const meta = await metaRes.json();
        terrain.meta = meta;
        terrain.w = meta.width;
        terrain.h = meta.height;
        terrain.seaLevel = typeof meta.seaLevel === 'number' ? meta.seaLevel : 0.02;

        // 2. 高度场
        const hImg = await loadImage(TERRAIN_BASE + meta.heightMap);
        terrain.heights = imageToFloat(hImg, meta.width, meta.height);

        // 3. 生物群系
        if (meta.biomeMap) {
            const bImg = await loadImage(TERRAIN_BASE + meta.biomeMap);
            terrain.biomes = imageToBiome(bImg, meta.width, meta.height);
        }

        terrain.ready = true;
        terrain.loading = false;
        console.log('[地形] 已加载 ' + meta.name + ' ' + meta.width + 'x' + meta.height +
                    '，陆地 ' + (meta.landFraction * 100).toFixed(0) + '%');
        return true;
    } catch (e) {
        terrain.failed = true;
        terrain.loading = false;
        console.warn('[地形] 加载失败:', e && e.message);
        return false;
    }
}

function loadImage(url) {
    return new Promise(function (resolve, reject) {
        const img = new Image();
        img.onload = function () { resolve(img); };
        img.onerror = function () { reject(new Error('图片加载失败: ' + url)); };
        img.src = url;
    });
}

function imageToFloat(img, w, h) {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    c.drawImage(img, 0, 0, w, h);
    const data = c.getImageData(0, 0, w, h).data;
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        // 取 R 通道（灰度图），0..255 -> -1..1
        out[i] = (data[i * 4] / 255) * 2 - 1;
    }
    return out;
}

function imageToBiome(img, w, h) {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const c = cv.getContext('2d');
    c.drawImage(img, 0, 0, w, h);
    const data = c.getImageData(0, 0, w, h).data;
    const out = new Uint8Array(w * h);

    // 调色板 -> 索引（和 gen_terrain.py 里的 palette 对应）
    const palette = [
        [10, 25, 55], [14, 38, 72], [24, 58, 100], [44, 92, 132],
        [120, 140, 96], [94, 116, 62], [54, 78, 44], [110, 118, 70],
        [176, 150, 100], [110, 104, 96], [86, 82, 78], [238, 242, 246],
        [226, 234, 242],
    ];

    for (let i = 0; i < w * h; i++) {
        const r = data[i * 4], g = data[i * 4 + 1], b = data[i * 4 + 2];
        let best = 255, bestK = 0;
        for (let k = 0; k < palette.length; k++) {
            const p = palette[k];
            const d = (r - p[0]) * (r - p[0]) + (g - p[1]) * (g - p[1]) + (b - p[2]) * (b - p[2]);
            if (d < best) { best = d; bestK = k; }
        }
        out[i] = bestK;
    }
    return out;
}

/**
 * 按经纬度（0..1）取高度。-1..1
 */
export function heightAtUV(u, v) {
    if (!terrain.ready) return 0;
    const w = terrain.w, h = terrain.h;
    let x = Math.floor(u * w);
    let y = Math.floor(v * h);
    x = ((x % w) + w) % w;         // 经度环绕
    y = Math.max(0, Math.min(h - 1, y));
    return terrain.heights[y * w + x];
}

/**
 * 按经纬度取生物群系
 */
export function biomeAtUV(u, v) {
    if (!terrain.ready || !terrain.biomes) return BIOME.OCEAN;
    const w = terrain.w, h = terrain.h;
    let x = Math.floor(u * w);
    let y = Math.floor(v * h);
    x = ((x % w) + w) % w;
    y = Math.max(0, Math.min(h - 1, y));
    return terrain.biomes[y * w + x];
}

/**
 * 按「星球表面的角度」取地形。
 * @param {number} angleDeg 星球表面上的角度（0 = 最高点/北极方向，360 一圈）
 * @param {number} latDeg   纬度（-90..90，可选，默认 0 赤道）
 */
export function heightAtAngle(angleDeg, latDeg) {
    const u = ((angleDeg / 360) % 1 + 1) % 1;
    const v = 0.5 - (latDeg || 0) / 180;
    return heightAtUV(u, v);
}

export function biomeAtAngle(angleDeg, latDeg) {
    const u = ((angleDeg / 360) % 1 + 1) % 1;
    const v = 0.5 - (latDeg || 0) / 180;
    return biomeAtUV(u, v);
}

/**
 * 把高度换算成「离海平面多少像素」—— 直接用于渲染地形起伏。
 * @param {number} hgt -1..1
 * @param {number} amplitude 最大起伏（像素）
 */
export function heightToPx(hgt, amplitude) {
    const above = hgt - terrain.seaLevel;
    return above * amplitude;
}

export function isTerrainReady() { return terrain.ready; }
export function isTerrainFailed() { return terrain.failed; }
export function getTerrainMeta() { return terrain.meta; }
export function getSeaLevel() { return terrain.seaLevel; }

// ==================== 地形碰撞 ====================
//
// 【核心概念】地面不是一个完美圆，而是在圆的基础上叠了一层地形。
//
// 对飞船来说，唯一重要的是「脚底下那块地有多高」。
// 所以提供 groundRadiusAtWorld(worldX, worldY)：
//   传入世界坐标，返回该方向上的「地表半径」
//   飞船碰撞点的「离地距离」= 该点到球心距离 - 地表半径
//
// 地形高度由两层叠加：
//   1. 宏观（高度场，512x256，全球尺度）±25 km
//   2. 中观（低频正弦，几公里尺度）   ±800 m
//
// 【为什么不加微观层】
// 试过叠一层高频率噪声（几十米起伏），后果是：
//   飞船推出地面 1 px -> 高频噪声跳变几 px -> 地形变高 -> 再推出 -> 抖动死循环
// 量级上也不合理：2500 km 半径的星球上，1 px = 1 m 的碎石对碰撞没有意义。

export const MACRO_AMPLITUDE_PX = 25000;   // 宏观：山脉/海沟
export const MESO_AMPLITUDE_PX = 800;      // 中观：丘陵

/**
 * 给定世界坐标，返回该方向上的地形高度（相对平均半径，单位像素，正=高）
 */
export function terrainHeightAtWorld(wx, wy) {
    const dx = wx - planetX;
    const dy = wy - planetY;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) return 0;

    // 1. 宏观：查高度场
    let macro = 0;
    if (terrain.ready) {
        const ang = Math.atan2(dx, -dy);
        let u = ang / (Math.PI * 2) + 0.5;
        u = u - Math.floor(u);
        const h = heightAtUV(u, 0.5);
        macro = (h - terrain.seaLevel) * MACRO_AMPLITUDE_PX;
    }

    // 2. 中观：输入用**角度**而不是世界坐标
    //    角度只在绕星球移动时才变，飞船原地推挤几像素不会让地形跳变
    //
    // 【频率怎么算的】
    // 星球半径 250 万 px，走 1 px 对应 1/2500000 弧度 = 0.0000229 度。
    // 想做出波长 W 像素的丘陵，频率 f = 1 / (W / 2500000 * 180/π)。
    //   波长  50 km (50000 px) -> f = 0.87   （大丘陵）
    //   波长  10 km (10000 px) -> f = 4.36   （中丘陵）
    //   波长   3 km ( 3000 px) -> f = 14.53  （小丘/坡）
    // 之前写 0.0031 是错的 —— 那对应波长 14000 km，比星球直径还大，
    // 所以走多远高度都不变，看起来「完全没有地形」。
    const arcDeg = Math.atan2(dx, -dy) * 180 / Math.PI;
    const meso =
        Math.sin(arcDeg * 0.87 + 1.3) * 0.52 +
        Math.sin(arcDeg * 4.36 + 4.1) * 0.30 +
        Math.sin(arcDeg * 14.53 + 2.7) * 0.18;

    return macro + meso * MESO_AMPLITUDE_PX;
}

/**
 * 给定世界坐标，返回该方向上的地表半径。
 * 碰撞判定用这个，而不是 planet.radius。
 */
export function groundRadiusAtWorld(wx, wy) {
    return baseRadius + terrainHeightAtWorld(wx, wy);
}

// 这两个由 main.js 在初始化时注入（避免模块循环依赖）
let planetX = 0;
let planetY = 0;
let baseRadius = 2500000;

export function bindPlanet(cx, cy, r) {
    planetX = cx;
    planetY = cy;
    baseRadius = r;
}


export function describeTerrainAt(angleDeg) {
    if (!terrain.ready) return '地形加载中';
    const u = ((angleDeg / 360) % 1 + 1) % 1;
    const biome = biomeAtUV(u, 0.5);
    const h = heightAtUV(u, 0.5);
    const name = BIOME_NAME[biome] || '未知';
    const elevKm = ((h - terrain.seaLevel) * MACRO_AMPLITUDE_PX) / 1000;
    return name + ' ' + (elevKm >= 0 ? '+' : '') + elevKm.toFixed(1) + ' km';
}
