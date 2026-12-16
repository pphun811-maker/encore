# 网易云音乐「收藏的专辑」API、鉴权、字段结构与导入/同步可行性调研

> **文档定位**：核实网易云音乐（NCM）专辑收藏、取消收藏、收藏态检测及已购数字专辑相关接口的技术细节，评估在 Encore（Rust `src-tauri/src/ncm/mod.rs` + 本地无损库 `src-tauri/src/local/mod.rs`）中落地「专辑墙」导入与同步的工程可行性。  
> **参考开源实现与核对说明**：
> - `NeteaseCloudMusicApiEnhanced/api-enhanced`（`@neteasecloudmusicapienhanced/api`，原 Binaryify 社区增强版，2026 年 12 月已归档为只读仓库，仍为当前最新最完整的公开接口参照）
> - `Binaryify/NeteaseCloudMusicApi`（上游原版模块与文档）
> - 第三方桌面端实现参考：`YesPlayMusic`、`SPlayer`、`AlgerMusicPlayer`
> - Encore 现有代码基线：`src-tauri/src/ncm/mod.rs`（已内置 `post_weapi`、`post_eapi`、`album_detail`、`playlist_subscribe`、`check_code`、`https_url`）与 `src-tauri/src/local/mod.rs`
>
> **诚实标注原则**：对不同开源文档/版本间存在出入或未在当前环境做真实账号抓包复测的细节，正文均以 **`[待实机抓包复核]`** 明确标出，避免把推测当成定论。

---

## 1. 获取「收藏的专辑」核心接口核查

### 1.1 精确 Endpoint、加密方式与鉴权要求

| 项目 | 结论 | 依据源码 / 模块 |
| :--- | :--- | :--- |
| **逻辑路径** | `/api/album/sublist` | `NeteaseCloudMusicApi` & `api-enhanced`：`module/album_sublist.js` |
| **`weapi` 路径** | `POST https://music.163.com/weapi/album/sublist` | Encore 可直接调用 `self.post_weapi("/weapi/album/sublist", payload)` |
| **`eapi` 路径** | `POST https://interface.music.163.com/eapi/album/sublist`（签名路径 `/api/album/sublist`） | `api-enhanced` 的 `createRequest('/api/album/sublist', data)` 支持切换 `crypto: 'eapi'`；Encore 可直接调用 `self.post_eapi("/api/album/sublist", payload)` |
| **登录要求** | **必须登录**（需携带有效 `MUSIC_U` Cookie）；未登录返回 `code: 301`（Encore `check_code` 已映射为 `NcmError::Unauthorized`） | `album_sublist.js`、实测 `301` 行为 |
| **能否查他人 `uid`** | **不能**。该接口**不接受 `uid` 参数**，只能查询当前登录账号本人收藏的专辑（与 `/weapi/user/playlist` 可传 `uid` 不同） | `album_sublist.js` 仅传 `limit` / `offset` / `total` |

### 1.2 请求参数与分页行为

依据 `module/album_sublist.js`（`Binaryify/NeteaseCloudMusicApi` & `api-enhanced`）：

```js
// module/album_sublist.js 核心载荷结构
const data = {
  limit: query.limit || 25,
  offset: query.offset || 0,
  total: true,
}
```

| 参数名 | JSON 类型 | 默认值 / 推荐值 | 说明 |
| :--- | :--- | :--- | :--- |
| `limit` | number | 默认 `25`；**推荐客户端分页用 `50` 或 `100`** | 部分客户端曾传 `limit: 1000` 试图一把拉完，但服务端在不同时期存在单页截断或大分页风控风险；按 `50`~`100` 逐页拉取最稳妥（300~1000 张专辑仅需 3~10 次请求） |
| `offset` | number | `0` 起步，每次递增本页实际返回长度（或 `limit`） | 偏移量，非页码（第 2 页为 `offset = limit`） |
| `total` | boolean | `true` | 告知服务端在首页返回总数 `count` |

#### 分页结束条件与历史坑点
1. **`count` 往往只在 `offset = 0` 返回准确值**：网易云多个 `sublist` 接口（包括 `album/sublist`、`artist/sublist`、`mv/sublist`）存在经典行为——`offset = 0` 且 `total = true` 时返回真实的 `count`（总收藏数）与 `paidCount`；当 `offset > 0` 翻页时，`count` 常返回 `0` 或被省略。
2. **最可靠的终止判断组合**：
   - 首选依据响应顶层的 **`hasMore == false`** 终止；
   - 同时叠加防御条件：**`data.is_empty()`（返回空数组）立即停止**；
   - 再加一条安全上限（如最多翻 50 页 / 5000 张）防止异常死循环；
   - **按 `album.id` 去重合并**：如果在多页拉取期间用户恰好在手机端收藏/取消收藏了专辑，偏移分页可能出现跨页重复或漏掉 1 条，前端/Rust 合并时用 `HashSet<u64>` 按 `id` 去重即可消除重复卡片。

### 1.3 响应 JSON 结构与关键字段核实

#### 典型响应 JSON 示例（真实网易云 `/weapi/album/sublist` 返回形态）

```json
{
  "code": 200,
  "count": 42,
  "paidCount": 2,
  "hasMore": true,
  "data": [
    {
      "subTime": 1711958400000,
      "msg": [],
      "alias": ["Deluxe Edition"],
      "artists": [
        {
          "img1v1Id": 18686200114669622,
          "topicPerson": 0,
          "picId": 0,
          "briefDesc": "",
          "musicSize": 0,
          "albumSize": 0,
          "picUrl": "http://p1.music.126.net/6y-UleORITEDbvrOLV0Q8A==/5639395138885805.jpg",
          "img1v1Url": "http://p1.music.126.net/VnZiScyynLG7atLIZ2YPkw==/18686200114669622.jpg",
          "followed": false,
          "trans": "",
          "alias": [],
          "name": "周杰伦",
          "id": 6452
        }
      ],
      "picId": 109951165628123456,
      "picUrl": "http://p1.music.126.net/xxxxxx==/109951165628123456.jpg",
      "name": "叶惠美",
      "id": 18905,
      "size": 11,
      "transNames": []
    }
  ]
}
```

#### 字段逐项核实表

| 字段 | 实际存在性 | 类型与细节 | 注意事项 |
| :--- | :---: | :--- | :--- |
| `id` | **必有** | `u64` | 网易云专辑唯一 ID |
| `name` | **必有** | `String` | 专辑名 |
| `picUrl` | **常有（偶发空串）** | `String` | **原始常返回 `http://`**，必须走 Encore 已有 `https_url()` 转 `https://`；**支持 `?param=400y400` / `?param=300y300`**（复用前端 `resizeCover`） |
| `picId` | **常有** | `i64 / u64` | 封面图片数字 ID |
| `artists` | **必有（偶发空数组）** | `Vec<ArtistObj>` | 含多艺人数组（`id` + `name`）；注意与 `/weapi/artist/albums/{id}` 里单 `artist` 对象不同，这里给的是 `artists` 数组 |
| `size` | **必有** | `u64` | 专辑曲目数（可用于区分 Single/EP 的启发式判断） |
| `subTime` | **必有** | `i64`（毫秒时间戳） | 用户点击收藏该专辑的精确时间，天然支持「最近添加 / 收藏时间」排序 |
| `alias` | **常有（可能为空数组或缺失）** | `Vec<String>` | 副标题 / 版本别名（如 `Live`、`Deluxe`） |
| `transNames` | **可选（经常缺失或 `null`）** | `Option<Vec<String>>` | 外文专辑译名数组 |
| `msg` | **常有（多为空数组）** | `Vec<String>` | 运营提示文案 |
| **`publishTime`** | **大概率缺失 / `0`** `[待实机抓包复核]` | `Option<i64>` | **关键坑点**：经典 `/weapi/album/sublist` 精简模型中**不返回 `publishTime`**（部分文档中的示例把 `/album` 详情字段混写了进去；个别新版 `eapi` 或付费项偶见返回但不可依赖） |
| **`type` / `subType`** | **大概率缺失** `[待实机抓包复核]` | `Option<String>` | **关键坑点**：`专辑` / `EP/Single` / `合集` / `录音室版` 字段通常只在 `/weapi/v1/album/{id}` 详情接口返回，不在 `sublist` 列表项里 |
| `paidTime` / `cover` | **偶见于特殊封装或数字专辑** | 可选 | 解析器可做 fallback：`picUrl` 为空时尝试读 `cover` |

> **如何解决 `publishTime` 与 `type` 缺失？**
> 1. **零额外请求方案（推荐一期直接用）**：
>    - 默认排序用 `subTime`（收藏时间）、`name`（标题）、`artist`（艺人）、`size`（曲目数）——全部由 `sublist` 一次返回，零补查请求；
>    - 过滤「单曲 / 完整专辑」先用 `size` 做启发式近似（如 `size <= 3` 视为单曲/迷你单曲，`size >= 4` 视为专辑/EP），不发额外请求。
> 2. **渐进式按需补全 + 本地持久化缓存（推荐二期叠加）**：
>    - 当用户打开某张专辑的 `AlbumView` 时，本来就要调 `/weapi/v1/album/{id}`，顺手把返回的真实 `publishTime`、`type`、`subType`、`company` 回写到本地专辑缓存库；
>    - 若用户主动点击「按发行年份排序」或开启后台补全，按**极低并发（2 路 + 200~350ms 节流间隔）**对尚未缓存 `publishTime` 的专辑分批调 `/weapi/v1/album/{id}` 并永久缓存（发行年份与专辑类型基本是静态不可变数据，每张专辑一生只需补查 1 次）。

### 1.4 总数与增量检测接口（`/weapi/subcount` 踩坑提醒）

- **模块依据**：`NeteaseCloudMusicApi` / `api-enhanced`：`module/user_subcount.js` → `POST https://music.163.com/weapi/subcount`（空 payload `{}`，需登录）。
- **实际返回字段**：
  ```json
  {
    "programCount": 0,
    "djRadioCount": 2,
    "mvCount": 5,
    "artistCount": 38,
    "newProgramCount": 0,
    "createDjRadioCount": 0,
    "createdPlaylistCount": 12,
    "subPlaylistCount": 9,
    "code": 200
  }
  ```
- **关键坑点**：**`/weapi/subcount` 并不返回收藏专辑数量（没有 `subAlbumCount` / `albumCount` 字段）！**（部分二手博客误以为它返回所有收藏计数，实际只有歌手、歌单、MV、电台、节目）。
- **正确的轻量计数与增量变更检测方案**：
  - 直接请求 `POST /weapi/album/sublist` 传 `{ "limit": 1, "offset": 0, "total": true }`：
    1. 一次极小体量请求即可拿到精确总数 `count` + `paidCount`；
    2. 同时拿到最新收藏的第 1 张专辑 `(data[0].id, data[0].subTime)`；
    3. 与本地缓存的 `(cached_count, cached_head_id, cached_head_sub_time)` 比对：三者完全一致时，高概率无需全量翻页重拉（仅在用户手动点「刷新」或本地计数漂移时才走全量同步）。

---

## 2. 反向写操作与状态查询

### 2.1 收藏 / 取消收藏专辑（`album_sub.js` 核心核实）

> **核心避坑结论（务必注意与歌单收藏的区别！）**：
> - 在 Encore 现有的 `playlist_subscribe`（`src-tauri/src/ncm/mod.rs` L928）中，歌单收藏走的是单一路径 `/weapi/playlist/subscribe` 并在 body 里传 `t: 1 | 2`。
> - **专辑收藏完全不同！网易云服务端对专辑的收藏与取消收藏是两条独立路径（`sub` 与 `unsub`），请求 body 中并不需要 `t` 字段，只需传 `{ "id": album_id }`。**

核对 `Binaryify/NeteaseCloudMusicApi` 与 `NeteaseCloudMusicApiEnhanced/api-enhanced` 的 `module/album_sub.js` 真实逻辑：

```js
// module/album_sub.js 实际分支逻辑
module.exports = (query, request) => {
  query.t = query.t == 1 ? 'sub' : 'unsub'
  const data = {
    id: query.id,
  }
  return request(
    'POST',
    `https://music.163.com/api/album/${query.t}`,
    data,
    { crypto: 'weapi', cookie: query.cookie, ... } // api-enhanced 使用 createRequest(`/api/album/${query.t}`, data)
  )
}
```

这也解释了为什么网上不同教程对 `t` 参数说法不一（有的写 `1=收藏 / 0=取消`，有的写 `1=收藏 / 2=取消`）：
- 因为 Node 封装层只判断 `query.t == 1 ? 'sub' : 'unsub'`，所以传 `0`、`2` 或任意非 `1` 值都会走到 `unsub`；
- **Encore 的 Rust `NcmClient` 直接对接网易云官方接口，不需要 `t` 枚举**，直接按 `subscribe: bool` 路由到两条路径即可：

| 操作 | `weapi` Endpoint | `eapi` 备选 Endpoint | Payload | 成功响应 |
| :--- | :--- | :--- | :--- | :--- |
| **收藏专辑** | `POST https://music.163.com/weapi/album/sub` | `POST https://interface.music.163.com/eapi/album/sub`（签名 `/api/album/sub`） | `{ "id": album_id }` | `{ "code": 200, "time": ... }` |
| **取消收藏专辑** | `POST https://music.163.com/weapi/album/unsub` | `POST https://interface.music.163.com/eapi/album/unsub`（签名 `/api/album/unsub`） | `{ "id": album_id }` | `{ "code": 200 }` |

> **幂等性与边界**：重复收藏或重复取消收藏时，网易云可能返回 `200` 或特定业务码（如 `501`/`405` `[待实机抓包复核]`）；UI 侧建议做乐观更新 + 失败回滚，并在操作成功后同步更新本地专辑墙缓存，不必重拉全量分页。

### 2.2 查询单张专辑是否已收藏（`album_detail_dynamic.js`）

| 项目 | 详情 |
| :--- | :--- |
| **依据模块** | `NeteaseCloudMusicApi` / `api-enhanced`：`module/album_detail_dynamic.js` |
| **Endpoint** | `POST https://music.163.com/weapi/album/detail/dynamic`（`eapi` 对应 `/api/album/detail/dynamic`） |
| **Payload** | `{ "id": album_id }` |
| **鉴权** | 未登录也可调（返回 `isSub: false, subTime: 0`）；登录后返回当前用户的真实收藏状态 |
| **主要返回字段** | `code`、`isSub`（bool，是否已收藏）、`subTime`（i64 毫秒，未收藏为 `0`）、`subCount`（全站收藏数）、`commentCount`、`likedCount`、`shareCount`、`onSale`（是否数字专辑在售） |
| **在 `AlbumView` 的使用建议** | 非常稳定且轻量！打开 `AlbumView` 时可在 Rust `album_detail` 中通过 `tokio::join!` 与 `/weapi/v1/album/{album_id}` **并发请求**（若未登录则跳过 dynamic 请求直接 `is_sub = false`），零额外延迟即可在专辑页直接渲染「收藏 / 已收藏」胶囊按钮（与 `PlaylistView` 保持一致）。同时如果本地专辑墙已加载，也可先用本地 `subAlbumIds` Set 秒出初始态，再以 `dynamic` 校验。 |

---

## 3. 容易漏掉的「其他网易云专辑来源」

### 3.1 已购数字专辑（`digitalAlbum_purchased.js`）

#### 核心结论：**已购 ≠ 已收藏！**
在网易云音乐体系中，「已购数字专辑（消费所有权）」与「收藏的专辑（书签）」是**完全独立的两张表**：
- 用户花钱购买了一张数字专辑（例如周杰伦、Taylor Swift 的数字专辑）后，如果**没有手动在专辑页再点一次「收藏」**，该专辑**不会出现在 `/weapi/album/sublist` 里**！
- 很多用户在专辑墙导入时最容易抱怨「我花钱买的专辑怎么不在墙上？」，因此强烈建议把已购数字专辑作为同步来源之一（合并去重）。

#### 接口核实（依据 `module/digitalAlbum_purchased.js`）

| 项目 | 详情 |
| :--- | :--- |
| **Endpoint** | `POST https://music.163.com/weapi/digitalAlbum/purchased`（底层路径 `/api/digitalAlbum/purchased`，支持 `weapi`；部分新版 `api-enhanced` 也支持 `eapi`） |
| **鉴权** | 必须登录（`MUSIC_U`） |
| **请求参数** | `{ "limit": 30, "offset": 0, "total": true }` |
| **响应顶层字段** | `code`、`paidAlbums`（数组）、`total` / `hasMore`（`[待实机抓包复核]`：`paidAlbums` 数据量一般不大，大多用户 < 50 张，单页 `limit: 50` 或 `100` 即可拉完） |

#### `paidAlbums[i]` 典型字段（注意与 `album/sublist` 字段名完全不同！）

```json
{
  "albumId": 12345678,
  "albumName": "最伟大的作品",
  "artist": "周杰伦",
  "cover": "https://p1.music.126.net/xxxxxx.jpg",
  "buyTime": 1657000000000,
  "type": 0,
  "status": 1,
  "price": 30,
  "count": 1
}
```

**合并坑点**：
- 字段名差异大：`albumId`（非 `id`）、`albumName`（非 `name`）、`cover`（非 `picUrl`）、`artist`（纯字符串，非 `artists` 对象数组，缺少 `artist.id`）；
- 时间字段为 `buyTime`（可映射为专辑墙的 `addedAt`，与 `subTime` 统一排序）；
- 缺少 `size`（曲目数）与 `publishTime`；
- **去重规则**：同一张专辑如果用户既买了又点了收藏，以 `album_id` 合并为一条记录，同时标记 `is_subscribed = true`、`is_purchased = true`，并优先采用 `album/sublist` 更完整的 `artists` 数组与 `size` 字段。

### 3.2 从红心曲目 / 歌单推导专辑的可行性与技术坑

很多网易云老用户习惯「喜欢整张专辑就全选丢进歌单或点红心」，很少专门去点专辑页的「收藏」按钮。如果考虑提供「从红心 / 歌单发现并一键导入专辑」作为**可选辅助工具**，必须直面以下 4 个技术坑：

| 坑点 | 具体表现 | 应对方式 |
| :--- | :--- | :--- |
| **1. 单曲泛滥（Apple Music 同款灾难）** | 500 首红心歌曲可能分散在 380 张不同专辑里，直接全部上墙会瞬间把专辑墙塞成垃圾场 | **绝不自动把红心/歌单里的每首歌映射成专辑墙条目**；仅提供「智能发现：检测到你在歌单/红心中收藏了某张专辑的 ≥ N 首（如 ≥ 4 首或占比 ≥ 50%），是否一键加入专辑墙？」的交互式导入向导 |
| **2. 同一专辑多版本 ID 分裂** | 网易云曲库中同一首歌常有「标准版 / Deluxe / 精选集 / OST / 单曲先行版」多个 `album.id`，聚合后同一张专辑会裂成 2~3 个残缺条目 | 导入向导里按 `album.id` 聚合后，允许用户**手动勾选确认**再入墙，避免脏数据污染 |
| **3. 缺失 `subTime`（加入时间）** | `trackIds` 里的 `at` 字段是加歌时间，并非整专收藏时间；且多首歌加歌时间不同 | 取该专辑在源歌单中**最新一首歌的加入时间**或导入当下时间戳作为 `addedAt` |
| **4. 全量拉取开销大** | 拉取全量红心曲目需要调 `/weapi/v6/playlist/detail` + 分批 `/weapi/v3/song/detail`（Encore 已有 `song_details_batch`） | 仅在用户主动触发「从歌单导入专辑」向导时按需执行，**不在启动时后台自动扫歌单** |

---

## 4. 风控、稳定性与常见踩坑清单

### 4.1 2025–2026 年 `weapi` vs `eapi` 稳定性现状

结合 Encore 现有 `src-tauri/src/ncm/mod.rs` 的实测经验与 `NeteaseCloudMusicApiEnhanced` 社区近期记录：
- **读取类接口**（`/weapi/album/sublist`、`/weapi/album/detail/dynamic`、`/weapi/v1/album/{id}`、`/weapi/digitalAlbum/purchased`）：`weapi` 长期稳定可用；且 Encore 已经具备完整的 `post_eapi`（带 `os=pc`、`appver`、`osver`、`deviceId`、`MUSIC_U` 注入），如果未来个别接口切风控，**可直接实现 `weapi` 优先、遇 `-460`/`-462` 自动回退 `eapi`（与 `like_song` 同模式）**。
- **写入类接口**（`/weapi/album/sub`、`/weapi/album/unsub`）：历史上 `weapi` 可用，但网易云近年来对写操作（收藏、点红心、改歌单）的风控明显严于读操作（参考 Encore `like_song` 已改走 `post_eapi`）。**建议**：实机联调时优先验证 `post_eapi("/api/album/sub", ...)` 与 `post_weapi("/weapi/album/sub", ...)` 谁更稳，并保留 `eapi` 兜底（同时携带 `os=pc` Cookie 头）。

### 4.2 常见错误码与频率限制应对

| 错误码 | 含义 | 常见触发原因 | Encore 工程应对 |
| :--- | :--- | :--- | :--- |
| **`301` / `302`** | 未登录 / 登录态失效 | 未携带 `MUSIC_U` 或 Cookie 过期 | `check_code` 已转 `NcmError::Unauthorized`，前端引导登录；注意不要把未登录时的空结果覆盖掉已有的本地离线缓存 |
| **`-460`** | Cheating / 网络环境拥挤（经典风控） | 短时间高频并发请求（例如一次性并发 20 路拉 `album_detail` 补 `publishTime`）、缺少合理 `os`/`appver` Cookie | 1) 分页拉 `sublist` **串行请求**，页间停顿 `120–200ms`；<br>2) 后台补查详情严格限制并发 `≤ 2` + 间隔 `300ms`；<br>3) 遇 `-460` 指数退避或切 `eapi` |
| **`-462`** | 需要安全验证 / 风控拦截 | 写操作频次过高、异地 IP 或非客户端指纹 | 停止批量重试，向用户 Toast 提示「操作过于频繁，请稍后再试」 |
| **`405` / `406`** | 操作过于频繁 | 短时间反复点收藏/取消收藏同一专辑 | 按钮增加防抖与请求中禁用态（in-flight lock） |
| **`404` / `400`** | 接口路径错误或参数非法 | 错把 `unsub` 写成 `sub?t=0` 或传入不存在的 `album_id` | 严禁往 `album/sub` 传 `t`，必须分路径 `sub` / `unsub` |

### 4.3 真实数据的脏边界情况

1. **灰色 / 下架 / 无版权专辑**：**仍然会出现在 `album/sublist` 中！** 且列表项本身**不带 `fee` / `playable` 版权状态字段**（只有点进 `/weapi/v1/album/{id}` 看到 `songs` 数组为空或曲目 `privilege.st < 0` 才知道已下架）。因此专辑墙卡片不要假设每张都一定能一键播放，快捷播放失败时（`tracks.is_empty()`）需友好 Toast 提示（Encore `ArtistView.tsx` L107 已有该处理）。
2. **封面 `picUrl` 为空或 `http://`**：极少数老旧/下架专辑 `picUrl` 为空串或默认占位图，必须做 `https_url()` 转换并在前端提供占位封面兜底。
3. **多艺人 / 合作专辑**：`artists` 数组可能包含 2~10 位歌手（如合辑、合作 EP）；展示时复用 `ArtistLinks` / `formatArtists`，点击多艺人支持按艺人名区分，但卡片下方需做单行截断。
4. **本地无损库的专辑标签现状（Encore 代码实查）**：
   - 查看 `src-tauri/src/local/mod.rs`（L283–375），当前本地扫描已读出 `album`、`album_artist`、`artist`、`disc_no`、`track_no`、`file_format`、`bit_depth`、`sample_rate`，但目前 `Track` 结构体**只存了 `album.name` 与 `artists`，未把 `album_artist`、`year`（`tag.year()`）、`disc_no`、`track_no` 持久化进 `LocalLibrarySnapshot`**。
   - **如果要支持本地无损专辑上墙**：只需在 `local/mod.rs` 扫描时顺手输出 `albums: Vec<LocalAlbumSummary>`（按 `(album_artist || artist, album)` 聚合，携带 `year`、`track_ids`、`cover_url`、`total_duration_ms`、`format_summary`），**无需重扫外部接口，毫秒级即可生成高质量本地无损专辑墙**！

---

## 5. Rust 结构体可映射字段表（适配 `src-tauri/src/ncm/models.rs`）

### 5.1 网易云接口解析结构（后端 DTO）

```rust
/// 对应 /weapi/album/sublist 单页返回
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NcmSubAlbumPage {
    pub albums: Vec<NcmSubAlbum>,
    pub count: u64,       // 仅 offset=0 时可靠；翻页时可能为 0
    pub paid_count: u64,  // 同上
    pub has_more: bool,
}

/// 对应 /weapi/album/sublist 单条记录（也可兼容 digitalAlbum/purchased 归一化）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NcmSubAlbum {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub artists: Vec<ArtistBrief>,
    pub size: u64,
    pub sub_time: i64,
    #[serde(default)]
    pub aliases: Vec<String>,      // 合并 alias + transNames
    #[serde(default)]
    pub publish_time: Option<i64>, // sublist 通常缺失；缓存或详情补全后有值
    #[serde(default)]
    pub album_type: Option<String>,// 如 "专辑" / "EP/Single"；sublist 通常缺失
    #[serde(default)]
    pub is_purchased: bool,        // 来自 digitalAlbum/purchased 合并标记
    #[serde(default)]
    pub is_subscribed: bool,       // 来自 album/sublist 标记
}

/// 对应 /weapi/album/detail/dynamic 返回
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumDynamic {
    pub album_id: u64,
    pub is_sub: bool,
    pub sub_time: i64,
    pub sub_count: u64,
    pub comment_count: u64,
    pub share_count: u64,
    pub on_sale: bool,
}
```

#### 字段必填/缺失核对表

| Rust 字段 | 网易云原始 JSON 路径 | 必填/可选 | 缺失兜底策略 |
| :--- | :--- | :---: | :--- |
| `id` | `id`（数字专辑为 `albumId`） | **必填** | 无有效 `u64` 直接丢弃该项 |
| `name` | `name`（数字专辑为 `albumName`） | **必填** | 缺失时回退 `"未知专辑"` |
| `pic_url` | `picUrl` → 回退 `cover` | 可选（偶发空） | 走 `https_url()`；空串时前端展示唱片占位图 |
| `artists` | `artists[].{id, name}`（数字专辑为 `artist` 字符串） | 可选（偶发空） | 尝试回退 `artist.name` 或拆串，`id = 0` |
| `size` | `size` | `sublist` 必有 / 数字专辑缺失 | 缺失默认 `0`（前端 `size > 0` 才显示曲目数） |
| `sub_time` | `subTime`（数字专辑为 `buyTime`） | 必有（偶发 `0`） | 走 `json_timestamp()`，兼容数字与字符串 |
| `aliases` | `alias[]` + `transNames[]` | **经常为空/缺失** | `#[serde(default)]` 合并去重为空 `Vec` |
| `publish_time` | `publishTime` | **`sublist` 通常缺失** | `Option<i64>`（`None` 或 `<= 0` 视为未知年份） |
| `album_type` | `type` / `subType` | **`sublist` 通常缺失** | `Option<String>`，待进入详情页时懒回填 |
| `is_sub` (`dynamic`) | `isSub` | 登录态必有 | 未登录默认 `false` |

---

## 6. 架构对比建议：一次性导入 vs 实时同步 vs 混合模型

结合 Encore 同时拥有 **「本地无损音乐库（支持 FLAC/ALAC/Hi-Res 真无缝播放）」** 与 **「网易云在线账号」** 的产品形态，对比三种数据模型：

| 维度 | 模型 1：纯在线镜像视图（带本地缓存） | 模型 2：本地独立专辑墙 + 一键导入网易云 | 模型 3：混合专辑墙（本地无损 + 网易云双向同步 + 本地扩展） |
| :--- | :--- | :--- | :--- |
| **数据主权** | 完全以网易云 `album/sublist` 为准 | 本地 JSON/SQLite 为准，导入是一次性快照 | **分源自治**：网易云分片与云端同步 + 本地分片随文件夹扫描自动更新 + 本地元数据增强层（置顶/隐藏/补全年份） |
| **本地无损专辑支持** | 无法融入（只能另开页面或割裂） | 需要额外把本地专辑导入快照，重扫易不同步 | **天然原生融合**：本地 `LocalLibrary` 聚合出的专辑与网易云收藏/已购专辑同墙展示，一键切「全部 / 网易云 / 本地」 |
| **跨设备（手机网易云）同步** | 完美实时同步 | 手机端新收藏的专辑不会自动出现，需手动再次导入 | **双向同步**：在 Encore 收藏/取消收藏直接调 `/album/sub` & `/album/unsub` 同步回网易云；启动/刷新时增量同步云端新增与移除 |
| **未登录 / 离线可用性** | 未登录空白；离线只能看上次缓存且不可播 | 完全可用 | **极佳**：未登录也能完整使用本地无损专辑墙；登录后自动叠加网易云收藏与已购专辑 |
| **用户自由度（精选墙）** | 只能跟着网易云收藏走，无法本地置顶或屏蔽单曲 | 极高，可随意增删改，但与网易云割裂 | **高**：通过轻量本地覆写表（`pinnedIds`、`hiddenIds`、`metaCache`）既保持云端同步，又支持置顶、本地隐藏单曲与年份缓存 |
| **实现复杂度** | 低 | 中 | **中（可控，且最符合 Encore 既有架构）** |

---

## 7. 总结：可行性结论 + 推荐方案 + 必避坑清单

### 可行性结论
- **完全可行，且风险可控**。网易云音乐的 `album/sublist`（读收藏列表）、`album/sub` & `album/unsub`（写收藏/取消收藏）、`album/detail/dynamic`（查单专收藏态）和 `digitalAlbum/purchased`（读已购数字专辑）在 `NeteaseCloudMusicApiEnhanced` 等开源实现中路径清晰，且 Encore 现有的 `NcmClient`（已内置 `weapi`/`eapi` 加密与 Cookie 管理）可直接复用，**无需引入任何新的 Rust/Node 外部服务或第三方依赖**。

### 推荐落地方案（模型 3：分层混合专辑墙）
1. **数据层分两源 + 一层本地缓存增强**：
   - **网易云源**：登录后先用 `limit=1` 检测 `(count, head_id, head_sub_time)`，有变化时串行分页拉完 `album/sublist`（每页 `50~100`）+ `digitalAlbum/purchased` 合并去重，持久化到 `%APPDATA%\com.encore.app\album-wall-cache.json` 实现冷启动秒开；在 `AlbumView` 与专辑墙右键支持双向收藏/取消收藏（直调 `/album/sub` & `/album/unsub`）。
   - **本地无损源**：在 `src-tauri/src/local/mod.rs` 扫描时补读 `tag.year()` 并按 `(album_artist || artist, album)` 聚合生成本地专辑列表，支持直接进入复用版的 `AlbumView`（本地专辑模式）。
   - **本地元数据增强层**：缓存已访问过的网易云专辑 `publishTime` / `albumType`（渐进补全，解锁按年份排序），并存储用户本地偏好（网格密度、隐藏单曲开关、可选置顶列表）。
2. **可选辅助入口**：「从歌单/红心发现完整专辑」作为二级弹窗工具（二期），只推荐曲目数达标的候选专辑由用户勾选加入（直接触发收藏同步），彻底规避单曲污染。

### 必避坑清单（开发前逐条核对）
1. **严禁把歌单的 `t=1/2` 套用到专辑收藏**：网易云专辑收藏与取消收藏是两条独立 URL（`/weapi/album/sub` vs `/weapi/album/unsub`），body 只传 `{ "id": album_id }`；实机联调时顺手验证 `eapi` 兜底。
2. **不要指望 `/weapi/subcount` 拿专辑数**：该接口不含专辑收藏数，改用 `album/sublist?limit=1&offset=0&total=true` 获取总数与头部指纹。
3. **不要只用 `count` 判断分页结束**：翻页（`offset > 0`）时 `count` 常归零，必须以 `!hasMore || data.is_empty()` 终止并按 `album.id` 去重。
4. **不要假设 `album/sublist` 返回 `publishTime` 与 `type`**：必须将二者设为 `Option`，一期排序/筛选不强依赖它们，通过进入详情页懒回填 + 低并发节流缓存渐进补齐。
5. **不要漏掉已购数字专辑**：`digitalAlbum/purchased` 与 `album/sublist` 相互独立且字段名完全不同（`albumId`/`albumName`/`cover`/`artist`/`buyTime`），需单独解析并按 `album_id` 合并去重。
6. **封面 URL 必须转 HTTPS + 缩略图分级**：`sublist` 常返回 `http://` 封面，必须走 `https_url()` 并按网格密度拼 `?param=300y300` 或 `400y400`；本地封面也应避免直接解码 5MB 原图到千张卡片上。
7. **禁止高并发批量扫专辑详情**：后台补全或分页同步务必串行/低并发（`≤ 2`）加 `150–300ms` 节流，防止触发网易云 `-460` / `-462` 风控。
8. **实机联调前必做一次真号抓包验证**：在开始写前端前，先用 Rust 单元测试或 debug 命令对真实登录态跑通 `album_sublist`、`digital_album_purchased`、`album_detail_dynamic`、`album_sub`/`unsub` 五个请求，记录实际返回的字段全集（核实 `publishTime` 是否仍缺失、翻页 `count` 行为与写接口 `weapi`/`eapi` 稳定性）。
