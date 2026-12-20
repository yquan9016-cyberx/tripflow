# TripFlow · 智能行程工作台

把「一段旅行想法」变成可执行的每日行程：文本解析 → 固定锚点/可调整节点排程 → 真实路网距离与耗时 → 附近地点与导航。

## 技术栈

- Next.js 14（App Router，全部页面动态渲染）
- Prisma + SQLite（本地零配置，可换托管数据库）
- Tailwind CSS + dnd-kit（拖拽排序）
- 地图与地点：Google Maps Platform（Places New / Geocoding / Routes）、Mapbox、OpenStreetMap、高德（中国大陆）

## 本地启动

```bash
npm install
cp .env.example .env.local   # Windows: copy .env.example .env.local
# 在 .env.local 填入 DATABASE_URL 与所需 Key
npx prisma db push           # 初始化数据库
npm run dev                  # http://localhost:3000
```

> 需要 Node 18+（推荐 Node 24，`scripts/dev.mjs` 会为服务端启用环境变量代理）。

## 环境变量

真实 Key 只写在 `.env.local`（已被 `.gitignore` 忽略）或部署平台的环境变量面板。

> `DATABASE_URL` 请放 `.env`（Prisma CLI 只读取 `.env`，不读 `.env.local`）；其余 Key 放 `.env.local` 即可。

| 变量名 | 必填 | 用途 |
| --- | --- | --- |
| `DATABASE_URL` | ✅ | 数据库连接串；本地 `file:./dev.db` |
| `GOOGLE_MAPS_API_KEY` | 推荐 | 服务端统一读取（也兼容 `GOOGLE_MAPS_SERVER_KEY` / `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` / `VITE_GOOGLE_MAPS_API_KEY`）：地点搜索、附近搜索、地理编码、路线规划 |
| `NEXT_PUBLIC_MAPBOX_TOKEN` | 推荐 | 步道/车行道折线、地铁站检索、封面图兜底 |
| `NEXT_PUBLIC_MAP_PROVIDER` | 可选 | 地图渲染器：`mapbox`（默认）/ `mock` / `google` / `amap` |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | 可选 | 路线预览的 Google Embed 视图（会被打进前端 bundle，可留空） |
| `NEXT_PUBLIC_AMAP_KEY` / `AMAP_WEB_KEY` | 可选 | 中国大陆 POI 与路径规划 |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 可选 | 地点名跨语言翻译、文本解析增强 |
| `DEEPSEEK_API_KEY` / `OPENAI_API_KEY` | 可选 | 上述 LLM 的厂商 Key（二选一，自动选择 Base URL） |
| `NAVER_CLIENT_ID` / `NAVER_CLIENT_SECRET` | 可选 | 韩国地点实景图补充图源 |
| `BING_SEARCH_API_KEY` | 可选 | 实景图补充图源 |
| `UNSPLASH_ACCESS_KEY` / `PEXELS_API_KEY` | 可选 | 封面图补充图源 |
| `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` | 可选 | 服务端出口代理（境外图源不可达时） |

缺少任何可选变量时，功能会自动回退到开源/内置兜底数据源，并在界面给出不打扰的提示，不会白屏。

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 开发模式（带代理启动器） |
| `npm run build` / `npm start` | 生产构建 / 启动（需先 build） |
| `npm run lint` | ESLint |
| `npm test` | 单元测试（`tests/**/*.test.ts`） |
| `npm run db:push` / `db:seed` / `db:studio` | 同步 schema / 写入示例数据 / 打开 Prisma Studio |

## 部署

**Node 托管（推荐，支持 SQLite 文件库）**：Railway / Render / Fly.io / 自建 VPS

```bash
npm ci
npm run build
npm start          # prestart 会自动执行 prisma db push 建表
```

- 挂载持久磁盘后把 `DATABASE_URL` 指向卷内路径，例如 `file:/data/tripflow.db`（相对路径会落在 `prisma/` 目录下，跨平台不推荐）；
- 需要示例数据时执行 `npm run db:seed`；
- Render 免费实例没有持久磁盘，重启会清空数据，演示够用，正式使用请挂盘或改用 PostgreSQL。

**Vercel 等 Serverless 平台**：函数文件系统只读且无状态，需改用托管数据库：

1. 把 `prisma/schema.prisma` 的 `datasource.provider` 改为 `postgresql`（或使用 Turso/libSQL 适配器），
   `DATABASE_URL` 指向托管库；
2. 在 `generator client` 中加入 `binaryTargets = ["native", "rhel-openssl-3.0.x"]`；
3. 环境变量在 Project Settings → Environment Variables 中配置（`.env` 不会随仓库上传）。

所有页面与 API 均为动态渲染，部署后刷新任意子路由（如 `/trips/<id>`）都能正确命中服务端。