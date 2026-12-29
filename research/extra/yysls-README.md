# yysls-sign

一个自动签到燕云十六声小程序的脚本

## 使用

1. 安装依赖

   ```
   // node >=21
   npm install
   ```
2. 填写签到用户

   ```js
   // 修改 config.js L15
   const users = [
     {
        name: "",  // 账号备注
        token: '', // 小程序获取的 token
        barkUrl: "" // 可选，bark 推送地址，不填则不推送
     },
   ];
   ```
3. 启动

    ```bash
    npm run start
    ```

