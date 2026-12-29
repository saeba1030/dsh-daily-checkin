const axios = require('axios');
const cron = require('node-cron');
const config = require('./config');

/**
 * 独立的通知发送函数
 * @param {string} barkUrl 用户的私有Bark地址
 * @param {string} title 标题
 * @param {string} content 内容
 */
async function sendPrivateNotify(barkUrl, title, content) {
    if (!barkUrl) return; // 如果没有配置URL，直接跳过
    try {
        const url = `${barkUrl.endsWith('/') ? barkUrl : barkUrl + '/'}${encodeURIComponent(title)}/${encodeURIComponent(content)}`;
        await axios.get(url);
    } catch (err) {
        console.error(`[通知失败] 无法发送至 ${barkUrl}: ${err.message}`);
    }
}

/**
 * 单个用户签到逻辑
 */
async function runUserTask(user) {
    console.log(`[${new Date().toLocaleTimeString()}] 开始处理: ${user.name}`);
    
    const client = axios.create({
        baseURL: config.game.baseURL,
        timeout: 10000,
        headers: config.headers
    });

    try {
        // 1. 模拟进入
        await client.get(config.game.calendarPath, { params: { access_token: user.token } });
        
        // 随机延迟 2-5 秒
        await new Promise(r => setTimeout(r, Math.random() * 3000 + 2000));

        // 2. 签到请求
        const res = await client.get(config.game.signPath, { params: { access_token: user.token } });
        const { success, msg } = res.data;

        let statusText = '';
        if (success) {
            statusText = "✅ 签到成功！";
        } else if (msg.includes("已签到")) {
            statusText = "ℹ️ 今日已签到，无需重复操作。";
        } else {
            statusText = `⚠️ 签到失败: ${msg}`;
        }

        console.log(`[${user.name}] ${statusText}`);
        
        // 发送个人通知
        await sendPrivateNotify(user.barkUrl, `签到提醒: ${user.name}`, statusText);

    } catch (err) {
        const errorDetail = `💥 运行异常: ${err.message}`;
        console.error(`[${user.name}] ${errorDetail}`);
        await sendPrivateNotify(user.barkUrl, `签到失败: ${user.name}`, errorDetail);
    }
}

/**
 * 批量调度器
 */
async function scheduleAllUsers() {
    console.log(`\n--- 批处理启动: ${new Date().toLocaleString()} ---`);
    
    for (const user of config.users) {
        // 账号之间随机间隔 10-30 秒，模拟真实不同人的行为
        const wait = Math.floor(Math.random() * 20000) + 10000;
        await runUserTask(user);
        
        if (config.users.indexOf(user) !== config.users.length - 1) {
            console.log(`等待 ${Math.round(wait/1000)} 秒后处理下一个账号...`);
            await new Promise(r => setTimeout(r, wait));
        }
    }
    console.log(`--- 所有账号处理完毕 ---\n`);
}

// --- Cron 定时器 ---
cron.schedule(config.cron.schedule, () => {
    // 整体随机延迟 0-N 分钟启动
    const startDelay = Math.floor(Math.random() * config.cron.maxRandomDelayMin * 60 * 1000);
    console.log(`[系统] 计划在 ${Math.round(startDelay/1000)} 秒后启动批量任务...`);
    
    setTimeout(scheduleAllUsers, startDelay);
});

console.log(`多用户方案B已启动。共计 ${config.users.length} 个账号。`);

// 测试代码：立即跑一遍
scheduleAllUsers();