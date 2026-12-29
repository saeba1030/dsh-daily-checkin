// config.js
module.exports = {
    headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf254181d) XWEB/19339',
        'xweb_xhr': '1',
        'Referer': 'https://servicewechat.com/wx3f78b6f96e5992f4/384/page-frame.html'
    },
    game: {
        baseURL: 'https://s3.game.163.com/7540694694f2dddc',
        signPath: '/user/sign',
        calendarPath: '/integral/cumulative/fig'
    },

    // 多用户配置：每个用户独立通知，通知仅支持bark
    users: [
        { 
            name: "账号1", 
            token: 'TOKEN_1',
            barkUrl: "" 
        },
        { 
            name: "账号2", 
            token: "TOKEN_2", 
            barkUrl: "" 
        },
    ],

    cron: {
        schedule: '0 0 6 * * *',
        maxRandomDelayMin: 10 
    }
};