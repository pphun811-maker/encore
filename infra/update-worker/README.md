# Encore 发版与自动更新说明（大白话版）

软件里的「自动检查更新、进度条下载、一键安装重启」都已经做好了。下面只剩 **3 件配置小事**，按顺序做完就可以正式发版给用户用。

---

## 一、第一次发版前（只需做一次）

为了防止别人冒充你的名义推送假安装包，需要生成一对「签名钥匙」（私钥留给自己保密，公钥写进软件里）：

1. 在项目根目录执行下面这行命令，生成钥匙（回车按提示设一个密码，或者留空直接回车）：
   ```powershell
   pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\encore.key"
   ```
   执行完会得到两个文件，且终端会直接打印出 **公钥字符串**：
   - `$env:USERPROFILE\.tauri\encore.key`：私钥（**千万不要上传到 GitHub 仓库**，自己妥善备份）
   - `$env:USERPROFILE\.tauri\encore.key.pub`：公钥（可以公开）

2. 打开 `src-tauri/tauri.conf.json`，把公钥粘贴到 `plugins.updater.pubkey` 的引号里并提交代码：
   ```json
   "pubkey": "把生成的整段公钥粘贴到这里"
   ```

3. 打开 GitHub 仓库页面 → `Settings` → `Secrets and variables` → `Actions` → `New repository secret`，新增两条：
   - `TAURI_SIGNING_PRIVATE_KEY`：填 `encore.key` 文件里的全部内容
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：填刚才设的密码（如果留空就不填或留空）

---

## 二、以后每次发新版本怎么做

1. 把下面 3 个文件里的版本号一起改成新版本（例如从 `0.1.0` 改成 `0.2.0`）：
   - `package.json` 的 `"version"`
   - `src-tauri/tauri.conf.json` 的 `"version"`
   - `src-tauri/Cargo.toml` 的 `version`
2. 提交并推送代码后，打一个版本标签并推送：
   ```powershell
   git tag v0.2.0
   git push origin v0.2.0
   ```
3. GitHub 会自动在云端编译 Windows 安装包、自动签名、自动创建一个新的 Release 草稿（含安装包和 `latest.json`）。你在 GitHub Releases 页面写上本次更新说明、点一下 **Publish release**，所有已安装用户的 Encore 打开就会自动收到新版本提示。

---

## 三、以后 Cloudflare 官网建好后怎么开启加速

目前软件默认直接连 GitHub 检查更新，建好官网前就已经可用；等你的 Cloudflare Workers 官网上线后，按下面两步就能给国内用户加速：

1. 把本目录下的 `worker.ts` 里的 3 个 `/api/update/...` 和 `/api/download/latest` 路由直接部署（或并入你的官网 Worker）。
2. 打开 `src-tauri/tauri.conf.json`，把你的官网地址加到 `endpoints` 的**第一行**（保留 GitHub 作为第二行备用，万一官网挂了会自动切回 GitHub）：
   ```json
   "endpoints": [
     "https://你的官网域名/api/update/latest.json",
     "https://github.com/pphun811-maker/encore/releases/latest/download/latest.json"
   ]
   ```
3. 官网首页的「下载 Windows 安装版」按钮直接链接到 `https://你的官网域名/api/download/latest`，以后每次发新版官网按钮都会自动下载最新安装包，不用手动改网页链接。
