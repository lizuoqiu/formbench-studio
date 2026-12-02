# 淘宝采购交接

买家在淘宝官方登录页登录，在淘宝确认加购、检查购物车和付款。Mac 工作台通过独立的 Chrome 窗口读取淘宝展示的商品与规格。账户和登录凭据由 Chrome 和淘宝管理。标准件和定制件可以进入同一份清单，定制件使用厂商实际给出的商品链接、报价规格与数量。

在本机服务端配置已获相应权限的 `TAOBAO_APP_KEY` 和 `TAOBAO_APP_SECRET`，`POST /api/cart` 会调用官方 TOP `taobao.item.carturl.get`，按最多九个 SKU 一组生成链接；`state: links_ready` 表示仅链接已生成。没有凭据或官方拒绝时，返回 `state: manual` 和逐项官方商品链接。服务不会把密钥发给浏览器。此接口签名不需要获取个人登录 Cookie。不能仅凭文档认定当前 AppKey 有权限；须使用真实授权应用联调。

`node tools/taobao-cart.mjs manifest.json --validate` 离线验证结构。`--links` 输出交接信息；`--login` 输出官方登录网址。旧 `--add` 和 `--check` 不再启动浏览器。

淘宝官方文档：[加购 URL 获取](https://developer.alibaba.com/docs/api.htm?apiId=40701&source=search)；[小程序电商能力（my.tb.addToCart）](https://developer.alibaba.com/docs/doc.htm?articleId=119062&docType=1&treeId=785)；[Web 应用 OAuth 授权流程](https://developer.alibaba.com/docs/doc.htm?articleId=102635&docType=1&treeId=1)。小程序接口与独立网页运行环境不同；买家扫码登录淘宝不等于授权工作台访问账户。

Mac 上的默认渠道使用普通买家已登录的 Google Chrome、macOS 辅助功能和 Swift 编译器。选型先使用淘宝站内的搜索结果，采购时再打开单品页核对当前规格、SKU、价格和库存。临时网络错误会刷新重试，登录或验证提示会保留窗口供买家处理。商品页没有显示的字段保留为未知。

云端后台，或设置了 `FORMBENCH_TAOBAO_BUYER_BROWSER=0` 的本机，可以使用淘宝联盟升级版物料搜索。项目方可登记网站或应用并申请所需权限，在后台配置 `TAOBAO_APP_KEY`、`TAOBAO_APP_SECRET`、`TAOBAO_ADZONE_ID`（推广位 PID 最后一段）。工作台只保留淘宝店铺候选，根据原始联盟商品 ID 查询详情。静态 GitHub Pages 提供进入本机工作台的入口。[联盟官方接入流程](https://developer.alibaba.com/docs/doc.htm?articleId=118970&docType=1&treeId=713)

[淘宝开放平台物料搜索](https://open.alitrip.com/docs/api.htm?apiId=64759) · [联盟商品详情](https://developer.alibaba.com/docs/api.htm?apiId=64757)
