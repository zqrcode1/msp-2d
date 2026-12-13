// ==================== 任务存档的 localStorage 读写 ====================
//
// 单独抽出来是因为：
//   · localStorage 在隐私模式 / 沙箱 iframe 里会抛异常，要统一兜底
//   · 测试环境（node）没有 localStorage，要能优雅失败

const KEY = 'msp2d-mission-v1';

export function saveMissionStorage(obj) {
    try {
        localStorage.setItem(KEY, JSON.stringify(obj));
        return true;
    } catch (e) {
        return false;
    }
}

export function loadMissionStorage() {
    try {
        const raw = localStorage.getItem(KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

export function clearMissionStorage() {
    try {
        localStorage.removeItem(KEY);
    } catch (e) {}
}
