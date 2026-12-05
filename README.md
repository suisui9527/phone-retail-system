# 手机零售销售系统

多租户手机零售管理系统：平台超级管理员开通商户，商户管理员管理自己的门店、员工、商品、库存、采购、POS 销售、会员与积分，支持串号（IMEI）商品全流程跟踪与 CSV 导入。

技术栈：前端 React 18 + Vite 5 + TypeScript；后端 Express 4 + Drizzle ORM + PostgreSQL；会话为 Cookie（`rs_session`，7 天有效）。

## 项目结构

```
phone-retail-deploy/
├── package.json            # 根脚本：dev / build / start / migrate / db:migrate
├── render.yaml             # Render 一键部署蓝图（Web Service + 免费 PostgreSQL）
├── drizzle.config.ts       # drizzle-kit 配置（DATABASE_URL）
├── drizzle/
│   └── 0001_initial.sql    # 初始建表迁移（含全部 14 张表）
├── .env.example            # 环境变量模板（复制为 .env 后填真实值，不要提交 .env）
├── client/                 # 前端（React + Vite）
│   ├── index.html          # 含启动提示与 8 秒看门狗（超时显示重试，不无限转圈）
│   ├── src/
│   │   ├── api.ts          # 后端 API 唯一入口（同源 /api，错误原样展示后端 error 文本）
│   │   ├── lib/safeStorage.ts  # 全项目唯一允许接触 localStorage 的地方
│   │   ├── pages/          # Auth / Platform（超管）/ Workbench / Pos / Products /
│   │   │                   #   Inventory / Orders / Members / Manage / Dashboard
│   │   └── components/ui.tsx
│   └── dist/               # 前端生产产物（npm run build 生成，部署时由服务端托管）
└── server/                 # 后端（Express + Drizzle）
    ├── src/
    │   ├── index.ts        # 入口：/api 路由；生产环境托管 client/dist
    │   ├── routes.ts       # 全部业务接口
    │   ├── auth.ts         # 会话、权限（super / tenant）、密码哈希
    │   └── db/
    │       ├── index.ts    # pg Pool + drizzle 实例
    │       └── schema.ts   # 表结构（与 drizzle/0001_initial.sql 对应）
    └── dist/               # 后端编译产物（tsc 生成，npm start 运行它）
```

关键约定（前后端已对齐）：

- `GET /api/stock`：每行一个「商品 × 门店」，含 `qty`；串号商品另有 `serials: string[]`（仅在库串号）。
- `GET /api/platform/stats`：返回双套键名 `{ tenants, tenantCount, stores, storeCount, totalSalesToday, todaySales, totalSalesMonth, monthSales, totalStockValue, memberCount, totalOrders }`。
- `POST /api/auth/change-password`：`{ oldPassword, newPassword }`，原密码错误返回 401；前端「账号设置」页已接通此接口。
- 订单号格式：`XS + 8 位日期 + - + 6 位数字`，如 `XS20261205-452392`。
- 积分规则：消费 1 元积 1 分；100 积分抵 1 元；赠分 = floor(实付金额)。
- 租户隔离：商户只能看到和操作自己租户的数据；越权操作返回 403，未登录返回 401。

## 本地运行

### 前置条件

- Node.js 20+（已验证 Node 24）
- PostgreSQL 14+（本地开发用；如无本地库，见下「无数据库时的冒烟测试」）

### 步骤

```bash
# 1. 安装依赖（根目录 + 前端）
npm install
cd client && npm install && cd ..

# 2. 配环境变量
cp .env.example .env
# 编辑 .env：
#   DATABASE_URL=postgres://用户名:密码@localhost:5432/phone_retail
#   SESSION_SECRET=随便填一个长随机字符串（生产务必改掉）
#   PORT=3001

# 3. 建库并跑迁移（两种方式任选其一）
createdb phone_retail            # 若数据库已存在可跳过
npm run migrate                  # = drizzle-kit migrate，执行 drizzle/0001_initial.sql

# 4. 启动开发模式（前端 Vite + 后端 tsx watch，两个终端或一个命令）
npm run dev
# 前端默认 http://localhost:5173，后端默认 http://localhost:3001

# 5. 生产模式本地验证
npm run build                    # 先编前端（tsc + vite build），再编后端（tsc）
npm start                        # NODE_ENV=production 时后端同时托管 client/dist
```

> **注意：服务端启动时不会自动跑迁移。** 每次更新表结构后，部署时必须手动执行一次 `npm run migrate`（见下 Render 部署步骤）。迁移需要 `DATABASE_URL` 指向目标数据库。

### 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 前后端开发模式并行启动 |
| `npm run build` | 前端构建 + 后端编译 |
| `npm start` | 运行编译后的后端（生产） |
| `npm run migrate` / `npm run db:migrate` | 执行 drizzle 迁移（建表/改表） |
| `npm run db:generate` | 根据 schema 生成新的迁移文件 |
| `cd client && npx tsc --noEmit` | 前端类型检查 |
| `npx tsc -p server/tsconfig.json --noEmit` | 后端类型检查 |

### 首次使用流程

1. 打开系统，页面提示「系统未初始化」→ 设置超级管理员账号密码（只允许一次，之后重复设置会报「系统已初始化」）。
2. 超管登录 →「开通新商户」→ 填商户名称、首家门店、商户管理员账号密码。
3. 商户管理员登录 → 录入商品（串号商品勾选「串号管理」）→ 采购入库（串号商品必须贴足串号）→ POS 开单销售。

## Render 部署（精确步骤）

### 第 1 步：把代码推到 GitHub

```bash
cd phone-retail-deploy
git init
git add .
git commit -m "手机零售销售系统 v1.0"
# 在 GitHub 上新建一个空仓库（Private 即可），不要勾选 README / .gitignore
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git branch -M main
git push -u origin main
```

> 不要提交 `.env`（里面是真实数据库密码）。`.env.example` 可以提交。

### 第 2 步：在 Render 建服务

1. 打开 [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint**。
2. 选择刚才的 GitHub 仓库，Render 会读取 `render.yaml`，自动创建两项：
   - **Web Service** `phone-retail`（Node，Free 计划）
   - **PostgreSQL** `phone-retail-db`（Free 计划）
3. 点 **Apply**，等待首次构建完成。

`render.yaml` 已配好：构建命令 `npm install --include=dev && npm run build`（必须带 `--include=dev`，否则 Render 在 `NODE_ENV=production` 下会跳过构建用的 devDependencies，导致构建失败）；启动命令 `npm start`；`DATABASE_URL` 自动取数据库的连接串；`SESSION_SECRET` 自动生成；`PORT=10000`。

### 第 3 步：跑迁移（必须，服务不会自动跑）

首次部署、以及之后每次改了表结构，都要手动跑一次迁移：

1. 在 Render 打开 Web Service → **Shell** 标签页。
2. 执行：
   ```bash
   npm run migrate
   ```
   看到 drizzle-kit 输出迁移已应用（`0001_initial.sql`）即成功。
3. 也可以在本地跑：`DATABASE_URL=<Render 数据库的 External Database URL> npm run migrate`（URL 在 Render 数据库页面的 **Info** 里找；注意不要把该 URL 发给别人或提交到代码里）。

### 第 4 步：打开网址，建超管

1. 打开 Web Service 的网址（形如 `https://phone-retail-xxxx.onrender.com`）。
2. 首次打开会提示系统未初始化 → 设置超级管理员账号和密码 → 登录。
3. 超管在「开通新商户」里建第一个商户和商户管理员，商户即可开始使用。

> 免费版冷启动：超过 15 分钟没人访问，服务会休眠；下次首次打开要等 30–60 秒唤醒，页面有 8 秒看门狗提示，耐心等它加载完或点「重新打开」即可。

## 免费版限制（Render Free）

| 项目 | 限制 | 应对 |
| --- | --- | --- |
| Web Service | 15 分钟无访问自动休眠；每月 750 小时免费额度；无访问时冷启动约 30–60 秒 | 正常使用即可；如需 24 小时在线，升级到 Starter（约 $7/月） |
| PostgreSQL 免费版 | **创建 30 天后过期删除**，且不可恢复；存储 1GB | **这是最大的风险**：上线前务必升级到付费库（约 $6/月起），或在 30 天到期前手动迁移数据；免费库只适合试用 |
| 备份 | 免费库没有自动备份 | 定期在数据库页面手动导出，或写脚本 `pg_dump` 定时备份到自己的电脑/对象存储；重要数据不要只放在免费库里 |
| 构建 | 免费实例内存较小，构建时间较长 | 构建失败时先在本地跑通 `npm run build` 再推代码 |

## 常见问题

**Q：打开网址一直转圈 / 提示「系统加载时间过长」？**
A：免费版休眠唤醒中，等 30–60 秒后点「重新打开」。若多次仍打不开，去 Render 看服务状态是否为 Live，构建日志有无报错。

**Q：打开后报「系统未初始化」，正常吗？**
A：正常。首次使用必须先设置超级管理员账号密码；设好后该入口即关闭。

**Q：登录提示「账号或密码不正确」？**
A：区分大小写；超管账号是第 1 步自己设的，商户管理员账号是超管开通商户时设的。忘记商户管理员密码时，超管可在「商户管理」里点「重置管理员密码」；忘记超管密码只能直接改数据库（`accounts` 表，`password_hash` 是 bcrypt 哈希）。

**Q：部署后页面是空白 / 接口报 500？**
A：大概率是数据库还没跑迁移。进 Render Shell 执行 `npm run migrate`，再看日志（Logs 标签页）有无报错。

**Q：构建失败，提示找不到 typescript / vite？**
A：`render.yaml` 的构建命令已带 `--include=dev`；若你改过构建命令，确保保留它。

**Q：采购时提示「串号数量必须等于采购数量」？**
A：串号商品每台必须贴一个串号，数量要与采购数量一致，且串号不能重复、不能与库里已有的重复。

**Q：POS 结算提示「串号不在库」？**
A：串号商品下单必须选在库串号；串号已售出或在别的门店时都会报这个错，先在「库存」里核对该串号的状态和门店。

**Q：作废订单后积分/库存会回来吗？**
A：会。作废会把库存、串号状态、会员积分（扣掉赠分、退回抵现积分）和累计消费全部回滚；已作废的订单不能再次作废。

**Q：CSV 导入失败怎么办？**
A：先用「下载模板」拿到正确表头；导入结果会逐行返回失败原因（`errors: [{ row, reason }]`），只修失败行重导即可，成功行不会重复导入（条码/手机号重复会被判为失败行）。

**Q：会员积分不够能抵现吗？**
A：不能。`pointsUsed` 超过会员现有积分会报「会员积分不足」；积分抵现金额也不能超过应付金额。

## 无数据库时的冒烟测试（开发说明）

本机没有 PostgreSQL/Docker 时，可用 `pg-mem`（已装为 devDependency）在内存里跑 Postgres 语义做 API 冒烟测试。垫片与测试脚本在 `/tmp/smoke/`（不随代码部署）：

```bash
# 启动带 pg-mem 垫片的后端（垫片会拦截 require('pg') 并先执行迁移 SQL 建表）
DATABASE_URL=postgres://localhost:5432/phone_retail PORT=3001 \
  node -r /tmp/smoke/pg-shim.cjs server/dist/index.js

# 另开终端跑 105 项断言（初始化→建超管→建租户→登录→商品→采购→库存→
# POS 结算→作废回滚→CSV 导入→越权 403 / 未登录 401；v26 新增：考核毛利、优惠券/抢购/订金
# 结算与作废回滚、财务单据审核流+红冲、国补规则链路、返利价保预挂+应收单、分销收款、
# 运营商办单、以旧换新联动取消、售后/运营/资产/会员看板/库存优化、平台汇总、租户隔离）
node /tmp/smoke/smoke-test.mjs
```

验证记录（2026-12-05）：构建与前后端类型检查 0 错误；105 项 API 冒烟断言全部通过。注意这是内存库冒烟测试，不能替代真实 PostgreSQL 的验证；上线前应在 Render 免费库上再跑一遍核心流程。

已知限制：pg-mem 与 drizzle-orm 0.44 存在三处兼容问题，垫片已处理（`rowMode:'array'` 去除并按 SELECT 顺序转数组行——pg-mem 的结果里 `fields` 恒为空数组、`types.getTypeParser` 去除、`gen_random_uuid()` 注册为 `impure`）；这些只是测试垫片，不影响生产代码与真实 Postgres。
