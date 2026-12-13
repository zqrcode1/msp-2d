// ==================== 全局游戏状态 ====================
//
// 【为什么要有这个文件】
//   原来 main.js 一个文件 3756 行、115 个函数，所有状态都是模块级 let/const，
//   physics / vessel / render 互相直接读写对方的变量，没法拆。
//
//   拆法：把「所有模块都要读写的东西」集中到这里，
//   其他模块 import 这一个对象，不再各自持有副本。
//
// 【注意】
//   这里是**可变引用**（用 const 导出对象，改字段）。
//   不要重新赋值 state.xxx = {...}（会打断所有引用），只改 state.xxx.field。
//
//   数组/Map（vessels / destroyed / partHP）也是原地改，
//   不要 state.vessels = [...]，要用 state.vessels.push() / splice()。

// ==================== 星球与相机 ====================
// planet 从 world/planet.js 来（它自己是模块级 object，这里直接复用引用）
export { planet } from './world/planet.js';
export { camera } from './render/camera.js';

// ==================== 主船（当前操控的那艘）====================
// rocket 是「当前操控航天器」的物理状态，字段直接映射到 mainView
export const rocket = {
    x: 0, y: 0, vx: 0, vy: 0,
    angle: 90,
    throttle: 1,
    fuel: 1,
    state: 'idle',      // idle = 关机，firing = 点火
    landed: true,
};

// ==================== 船体 ====================
// shipDef：当前船的部件定义（{version, name, parts:[...]}）
export const ship = {
    def: null,              // 由 setShipDef 填
    spec: null,             // 由 rebuildShipCache 填（质心、包围盒、碰撞角点）
    destroyed: new Set(),   // 已毁部件 id
    partHP: {},             // 部件 id -> 剩余血量
    partTemp: {},           // 部件 id -> 温度
    chuteStates: {},        // 部件 id -> 'packed' | 'open' | 'cut'
};

// ==================== 多船 ====================
// vessels：场上所有航天器（主船是其中一个，id 与 activeVesselId 对应）
export const world = {
    vessels: [],
    activeVesselId: null,
    debris: [],
};

// ==================== 时间 ====================
export const time = {
    scaleIdx: 0,        // TIME_SCALES 的下标
    paused: false,
};

// ==================== 输入 ====================
export const input = {
    keys: {},           // 按住中的键
    pointerDown: false,
};

// ==================== 提示与成就 ====================
export const ui = {
    fuelMsg: '',        // 「加油 / 卸油」临时提示
    fuelMsgTimer: 0,
};

// ==================== 网络 / 协同 ====================
export const net = {
    mode: false,        // 是否连上服务器（协同模式）
    role: 'control',    // 'control' | 'spectator'
    onlineCount: 0,
    isAdmin: false,
};

// ==================== 插值（渲染用）====================
export const interp = {
    alpha: 0,
    rocket: { px: 0, py: 0, pa: 0, cx: 0, cy: 0, ca: 0 },
    vessels: new Map(),     // id -> 同上结构
    debris: [],
};

// ==================== 统计 ====================
export const stats = {
    escapedFar: false,
    wreckedCount: 0,
};
