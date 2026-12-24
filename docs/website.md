# wiiMerge 官网

官网源码在 `website/`。这个中文静态网站提供交互式合并示例、Excel 样例下载、版本信息和常见问题。9 组预览图展示四路差分、Java 反编译、日语界面、分表设置和两种审核报告等功能。网站不接收用户文件，文件比较在桌面应用内完成。

## 本地构建与验证

```bash
npm run build:site
npm run preview:site
```

构建输出在 `website/dist/`。构建仅使用 Node.js 内置模块，不需要安装桌面应用依赖。预览命令使用项目现有的 Vite。

```bash
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:site
```

`test:site` 启动临时回环 HTTP 服务，使用真实浏览器检查合并示例、功能卡片到截图的跳转、截图 Tab、放大预览、Excel 示例下载与文件完整性、FAQ、手机菜单、复制包名、版本与体积、下载链接、锚点、资源和生产 CSP。覆盖 1440、768、390、360 像素视口。截图为 `artifacts/website-desktop.png` 和 `artifacts/website-mobile.png`。CI 使用预装的 Google Chrome。

## Vercel 发布

[在 Vercel 导入 Linkyyy/wiiMerge](https://vercel.com/new/import?s=https%3A%2F%2Fgithub.com%2FLinkyyy%2FwiiMerge&project-name=wiimerge)。已有项目时，请使用现有项目并核对 Git 关联。生产分支选择 `main`，项目根目录保留**仓库根目录**。Vercel 会读取根目录的 `vercel.json`。

- Framework Preset：Other（`framework: null`）。
- Install Command：`node --version`，避免安装 Electron 和桌面构建依赖。
- Build Command：`node scripts/build-site.mjs`。
- Output Directory：`website/dist`。
- 静态资源包含内容指纹，配置长期缓存及 CSP 等安全头。

构建读取 Vercel 提供的 `VERCEL_PROJECT_PRODUCTION_URL`（优先）或 `VERCEL_URL` 来生成 canonical、Open Graph 与 sitemap。绑定自定义域名后可设置非敏感变量 `SITE_URL=https://你的域名` 再重新部署。

通过自动化工具发布时，需要已授权的 Vercel 账号连接或安全配置的 `VERCEL_TOKEN`，并允许访问 `api.vercel.com`、`vercel.com` 及部署后的 `*.vercel.app` 域名。令牌只在平台安全设置中输入，不提交到仓库，也不通过聊天传递。缺少这些条件时，完成网站源码与构建不代表已上线。

部署完成后，在 Vercel 的项目页面核对生产域名。访问首页、`/robots.txt` 和 `/sitemap.xml`，确认均返回成功状态，检查下载区的版本、两个 Windows 包入口和 Excel 示例。示例下载来自 `website/assets/wiiMerge-example.xlsx`，内含虚构的 SQL 和 Java 对比数据。更新样例前请检查工作簿的文档属性、文件路径和超链接。

## 更新下载版本

在 GitHub Actions 中找到已成功的 Windows 构建。运行以下命令查看两种安装包的 ID、字节数和过期时间。

```bash
gh api repos/Linkyyy/wiiMerge/actions/runs/RUN_ID/artifacts --jq '.artifacts[] | select(.name | startswith("wiiMerge-")) | [.name,.id,.size_in_bytes,.expires_at]'
```

把 `RUN_ID` 替换为构建编号。填写 `website/release.json` 中的版本号、构建地址、`liteArtifactId`、`compatArtifactId` 和两种 ZIP 的体积（MiB），必要时更新 `website/assets/` 中的截图。构建会检查版本号与根 `package.json` 一致、两个 ID 有效且不同，并根据构建地址生成两个独立下载链接。

当前下载入口指向已验证的 0.7.1 构建，精简包为 `wiiMerge-WebView2-Windows-x64`，兼容包为 `wiiMerge-Windows-x64`。GitHub Artifacts 需要登录且有保留期限，因此官网明确显示下载步骤；构建产物过期时需要更新链接。
