// ==================== 喵星航天局 · 猫成员 ====================
//
// 猫咪航天局（Meows Space Project）的成员全是猫。
// 这个模块管：
//   · 成员名单（名字 / 品种 / 职务 / 口头禅）
//   · 触发随机事件时说话（起飞、入轨、撞毁、开伞……）
//
// 【为什么单独成文件】
//   名单是「内容」而不是「逻辑」 —— 以后要加猫/改台词只改这里，
//   不用碰 physics / render。
//
// 【和观察站的关系】
//   观察站里「有猫在看」（见 step.js 撞站提示）。成员名单就是那些猫。

export const CAT_MEMBERS = [
    {
        id: 'huzi', name: '胡子', breed: '橘猫', role: '局长',
        catch: '我们的目标是——没有猫毛！',
    },
    {
        id: 'xuegao', name: '雪糕', breed: '布偶猫', role: '指令长',
        catch: '燃料箱再检查一遍。',
    },
    {
        id: 'dabao', name: '大宝', breed: '狸花猫', role: '工程师',
        catch: '这个螺丝……拧反了。',
    },
    {
        id: 'xiaomang', name: '小芒', breed: '三花猫', role: '气象员',
        catch: '今天的风，适合发射。',
    },
    {
        id: 'heidou', name: '黑豆', breed: '黑猫', role: '安全员',
        catch: '你确定不要降落伞吗？',
    },
    {
        id: 'naigai', name: '奶盖', breed: '白猫', role: '实习生',
        catch: '我……我负责卖萌。',
    },
    {
        id: 'juzi', name: '橘子', breed: '橘猫', role: '厨子',
        catch: '谁去把饭热一下？',
    },
    {
        id: 'lizi', name: '栗子', breed: '虎斑猫', role: '观察员',
        catch: '我在窗边看着你飞。',
    },
];

// 按事件类型取「说话人」
const CAT_BY_EVENT = {
    launch:  'xuegao',    // 指令长
    orbit:   'xiaomang',  // 气象员
    reentry: 'heidou',    // 安全员
    crash:   'huzi',      // 局长
    chute:   'lizi',      // 观察员
};

export function makeCats(deps) {
    const { toastPush, achieved, unlock } = deps;

    // 每个事件的台词（随机挑一个 cat 说）
    //   node 测试里没有 toastPush —— 就只记下来，不弹
    const LINES = {
        launch: [
            '指令长说：点火！',
            '雪糕：燃料 100%，可以起飞。',
            '小芒：气象条件良好。',
        ],
        orbit: [
            '小芒：入轨了！',
            '胡子：干得漂亮！',
        ],
        reentry: [
            '黑豆：注意再入角度！',
            '黑豆：伞呢？伞呢？',
        ],
        crash: [
            '胡子：……修一下船吧。',
            '大宝：我就说那个螺丝是反的。',
        ],
        chute: [
            '栗子：伞开了，稳。',
            '黑豆：我早就说了要伞。',
        ],
    };

    // 已经说过的话，避免刷屏
    const _said = new Set();

    function say(event) {
        const lines = LINES[event];
        if (!lines || lines.length === 0) return false;
        // 同一个事件最多说两次（避免刷屏）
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
