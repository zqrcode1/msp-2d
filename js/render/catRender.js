// ==================== 香草（XiangCao）—— 穿宇航服的白猫 ====================
//
// 香草是喵星航天局的局长（白猫）。出舱（EVA）时穿着宇航服在太空飘。
//
// 【画什么】
//   白猫头（圆脸 + 两只三角耳 + 胡子）+ 白色宇航服（圆筒 + 头盔玻璃罩）
//   配色：白 = #f4f6fa，宇航服淡蓝灰 = #c8d4e4，头盔罩 = #4a6a8a（半透明）
//
// 【坐标系】
//   调用方已经 translate 到香草的位置并 rotate 到朝向（和飞船同约定：
//   angle=90 → 朝上，-y 是「上」）。

export function drawCat(c, angle, t) {
    // 尺寸（px）：猫很小，约 12px 高（飞船 14 x 63 px）
    const S = 1.5;    // 单位缩放（猫约 8px 高，飞船 63px）

    c.save();

    // ---- 脚下的小喷气机（出舱服的样子）----
    // 空气：出舱时冒一点点（t 是出舱后的时间）
    // 简单点：把「氧气背包」画出来

    // ---- 身体（宇航服）----
    c.fillStyle = '#e8eef6';
    c.beginPath();
    c.ellipse(0, 0, S * 1.5, S * 2.2, 0, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = '#9db2c9';
    c.lineWidth = 0.8;
    c.stroke();

    // ---- 宇航服上的腰带（橙色）----
    c.fillStyle = '#ff8a2a';
    c.fillRect(-S * 1.2, -S * 0.7, S * 2.4, S * 0.35);

    // ---- 头盔（圆顶 + 玻璃罩）----
    c.beginPath();
    c.arc(0, -S * 2.2, S * 1.7, 0, Math.PI * 2);
    c.fillStyle = '#f4f6fa';
    c.fill();
    c.strokeStyle = '#9db2c9';
    c.lineWidth = 0.8;
    c.stroke();

    // 玻璃罩（半透明蓝）
    c.beginPath();
    c.arc(0, -S * 2.2, S * 1.25, 0, Math.PI * 2);
    c.fillStyle = 'rgba(70, 120, 170, 0.55)';
    c.fill();

    // ---- 白猫脸（在头盔里）----
    // 脸
    c.beginPath();
    c.arc(0, -S * 2.1, S * 1.0, 0, Math.PI * 2);
    c.fillStyle = '#ffffff';
    c.fill();

    // 耳朵（两只三角）
    c.fillStyle = '#ffffff';
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * S * 0.55, -S * 2.8);
        c.lineTo(sx * S * 0.85, -S * 3.5);
        c.lineTo(sx * S * 0.2, -S * 3.05);
        c.closePath();
        c.fill();
    }
    // 耳内（粉）
    c.fillStyle = '#ffc8d0';
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * S * 0.6, -S * 2.85);
        c.lineTo(sx * S * 0.78, -S * 3.3);
        c.lineTo(sx * S * 0.35, -S * 3.02);
        c.closePath();
        c.fill();
    }

    // 眼睛（黑点）
    c.fillStyle = '#1a1a22';
    c.beginPath();
    c.arc(-S * 0.38, -S * 2.15, S * 0.16, 0, Math.PI * 2);
    c.arc(S * 0.38, -S * 2.15, S * 0.16, 0, Math.PI * 2);
    c.fill();

    // 鼻子（粉）
    c.fillStyle = '#ff9aa8';
    c.beginPath();
    c.arc(0, -S * 1.95, S * 0.1, 0, Math.PI * 2);
    c.fill();

    // 胡子（左右各两根）
    c.strokeStyle = 'rgba(255,255,255,0.9)';
    c.lineWidth = 0.4;
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * S * 0.55, -S * 1.9);
        c.lineTo(sx * S * 0.95, -S * 1.8);
        c.moveTo(sx * S * 0.55, -S * 1.95);
        c.lineTo(sx * S * 0.95, -S * 2.05);
        c.stroke();
    }

    // ---- 喷气背包（背部小盒子）----
    c.fillStyle = '#8a949e';
    c.fillRect(-S * 0.55, S * 0.9, S * 1.1, S * 1.0);
    c.strokeStyle = '#5c6874';
    c.lineWidth = 0.6;
    c.strokeRect(-S * 0.55, S * 0.9, S * 1.1, S * 1.0);

    // ---- 手臂（左右）----
    c.strokeStyle = '#c8d4e4';
    c.lineWidth = S * 0.55;
    c.lineCap = 'round';
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * S * 1.3, -S * 0.5);
        c.lineTo(sx * S * 2.0, S * 0.2);
        c.stroke();
    }

    // ---- 腿（两条短腿）----
    for (const sx of [-1, 1]) {
        c.beginPath();
        c.moveTo(sx * S * 0.6, S * 1.8);
        c.lineTo(sx * S * 0.8, S * 2.8);
        c.stroke();
    }

    c.restore();
}
