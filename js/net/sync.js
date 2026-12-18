// ==================== 远程世界同步（观战端用）====================
//
// 【职责】
//   观战端 / 协同端把收到的主控端状态插值到本地：
//     收到 remoteNext（远程快照）后，按时间在 remotePrev 和 remoteNext 之间插值，
//     让远端飞船在本地看起来是平滑移动的，而不是一跳一跳。
//
// 【为什么单独成文件】
//   这是纯「网络状态 -> 本地状态」的映射，和物理/渲染都无关。
//   以后要加更多同步字段（比如多艘船）就改这一个文件。

export function makeNet(deps) {
    const {
        rocket, camera, getStats,
        getRemoteNext, setRemoteNext,
        getRemotePrev, setRemotePrev,
        getRemoteRecvTime, setRemoteRecvTime,
        getLastRecvAt, setLastRecvAt,
        hudEl,
        REMOTE_TIMEOUT_MS, POLL_INTERVAL_MS,
    } = deps;

    function applyRemoteWorld() {
        const now = performance.now();
        const stale = (now - getLastRecvAt()) > REMOTE_TIMEOUT_MS;

        const remoteNext = getRemoteNext();
        const remotePrev = getRemotePrev();

        if (!remoteNext) {
            if (stale && hudEl) hudEl.innerText = "等待操控端连接...";
            return;
        }
        const t = Math.min(1, (now - getRemoteRecvTime()) / POLL_INTERVAL_MS);
        const a = remotePrev && remotePrev.rocket ? remotePrev.rocket : remoteNext.rocket;
        const b = remoteNext.rocket;
        const lerp = (p, q) => p + (q - p) * t;

        // 角度走最短弧，避免从 359° 转到 1° 时整圈乱转
        let da = b.angle - a.angle;
        while (da > 180) da -= 360;
        while (da < -180) da += 360;

        rocket.x = lerp(a.x, b.x);
        rocket.y = lerp(a.y, b.y);
        rocket.vx = b.vx; rocket.vy = b.vy;
        rocket.angle = ((a.angle + da * t) % 360 + 360) % 360;
        rocket.throttle = b.throttle;
        rocket.fuel = b.fuel;
        rocket.state = b.state;
        rocket.landed = b.landed;

        if (remoteNext.camera) {
            camera.x = lerp(camera.x, remoteNext.camera.x);
            camera.y = lerp(camera.y, remoteNext.camera.y);
            camera.zoom = lerp(camera.zoom, remoteNext.camera.zoom);
        }
        const stats = getStats();
        if (typeof remoteNext.orbits === "number" && remoteNext.orbits > stats.orbits) {
            stats.orbits = remoteNext.orbits;
        }
    }

    return { applyRemoteWorld };
}
