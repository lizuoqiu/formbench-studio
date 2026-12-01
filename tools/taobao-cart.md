# 淘宝采购交接

工作台不接管浏览器。买家在淘宝官方登录页登录（扫码入口由淘宝提供），本人在淘宝确认加购、检查购物车和付款。工作台不读取账号、Cookie、二维码或购物车，不会根据访问链接报告“已加购”。标准件和定制件可以进入同一份清单；定制件使用厂商实际给出的商品链接、报价规格与数量。

在本机服务端配置已获相应权限的 `TAOBAO_APP_KEY` 和 `TAOBAO_APP_SECRET`，`POST /api/cart` 会调用官方 TOP `taobao.item.carturl.get`，按最多九个 SKU 一组生成链接；`state: links_ready` 表示仅链接已生成。没有凭据或官方拒绝时，返回 `state: manual` 和逐项官方商品链接。服务不会把密钥发给浏览器。此接口签名不需要获取个人登录 Cookie。不能仅凭文档认定当前 AppKey 有权限；须使用真实授权应用联调。

`node tools/taobao-cart.mjs manifest.json --validate` 离线验证结构。`--links` 输出交接信息；`--login` 输出官方登录网址。旧 `--add` 和 `--check` 不再启动浏览器。

淘宝官方文档：[加购 URL 获取](https://developer.alibaba.com/docs/api.htm?apiId=40701&source=search)；[小程序电商能力（my.tb.addToCart）](https://developer.alibaba.com/docs/doc.htm?articleId=119062&docType=1&treeId=785)；[Web 应用 OAuth 授权流程](https://developer.alibaba.com/docs/doc.htm?articleId=102635&docType=1&treeId=1)。小程序接口与独立网页运行环境不同；买家扫码登录淘宝不等于授权工作台访问账户。

工作台的采购搜索固定调用淘宝联盟升级版物料搜索。普通测试用户可用现有买家账号打开淘宝搜索。接入后台 API 的项目方用淘宝账号入驻淘宝联盟，登记网站或应用，通过媒体备案后申请 AppKey，在应用权限包中核对物料搜索和商品详情。[联盟官方接入流程](https://developer.alibaba.com/docs/doc.htm?articleId=118970&docType=1&treeId=713)。开发者在后台配置有对应权限的 `TAOBAO_APP_KEY`、`TAOBAO_APP_SECRET`、`TAOBAO_ADZONE_ID`（推广位 PID 最后一段），然后重启本机服务。各买家无需为商品搜索单独授权。接口会返回淘宝和天猫的联盟物料，当前工作台只保留淘宝店铺的候选。联盟返回零项时，工作台保留关键词和淘宝站内搜索入口。搜索命中后，后台以原始联盟商品 ID 批量查询详情，只把同一商品实际返回的规格、SKU 和库存交给选品；联盟推广链接可以打开查看。静态 GitHub Pages 本身不能保管应用凭据。

[淘宝开放平台物料搜索](https://open.alitrip.com/docs/api.htm?apiId=64759) · [联盟商品详情](https://developer.alibaba.com/docs/api.htm?apiId=64757)
