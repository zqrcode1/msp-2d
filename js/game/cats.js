// ==================== 喵星航天局 · 猫成员 ====================
//
// 猫咪航天局（Meows Space Project）的成员只有一只猫：XiangCao（香草）。
// 这个模块管：
//   · 成员名单（名字 / 品种 / 职务 / 口头禅）
//   · 触发事件时说话（起飞、入轨、撞毁、开伞……）
//
// 【为什么单独成文件】
//   名单是「内容」而不是「逻辑」 —— 以后要加猫/改台词只改这里，
//   不用碰 physics / render。
//
// 【和观察站的关系】
//   观察站里「有猫在看」（见 step.js 撞站提示）。成员名单就是那些猫。

export const CAT_MEMBERS = [
    {
        id: 'xiangcao', name: 'XiangCao', breed: '香草猫', role: '局长',
        catch: '我们的目标是——没有猫毛！',
    },
];

// 按事件类型取「说话人」——只有一只猫，所以都是它
const CAT_BY_EVENT = {
    launch:  'xiangcao',
    orbit:   'xiangcao',
    reentry: 'xiangcao',
    crash:   'xiangcao',
    chute:   'xiangcao',
};

export function makeCats(deps) {
    const { toastPush } = deps;

    // 每个事件的台词（XiangCao 说的）
    const LINES = {
        launch: [
            '点火！可以起飞。',
            '燃料 100%，出发。',
            '风向合适，发射。',
        ],
        orbit: [
            '入轨了！干得漂亮！',
            '绕一圈，漂亮。',
        ],
        reentry: [
            '注意再入角度！',
            '伞呢？伞呢？',
        ],
        crash: [
            '……修一下船吧。',
            '下次注意点。',
        ],
        chute: [
            '伞开了，稳。',
            '我早就说了要伞。',
        ],
    };

    // 已经说过的话，避免刷屏
    const _said = new Set();

    function say(event) {
        const lines = LINES[event];
        if (!lines || lines.length === 0) return false;
        // 同一个事件最多说一次（避免刷屏）
        const key = event + ':' + lines.length;
        if (_said.has(key)) return false;
        _said.add(key);

        const idx = Math.floor(Math.random() * lines.length);
        const line = lines[idx];
        const who = CAT_MEMBERS.find(c => c.id === CAT_BY_EVENT[event]) || CAT_MEMBERS[0];

        if (typeof toastPush === 'function') {
            toastPush({
                title: '喵 星 航 天 局',
                name: who.name + '（' + who.role + '）',
                desc: line,
            });
        }
        return true;
    }

    return { say, members: CAT_MEMBERS };
}
