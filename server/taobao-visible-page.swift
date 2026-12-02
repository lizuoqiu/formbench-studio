// Read Chrome's rendered accessibility tree for the requested Taobao page.
import AppKit
import ApplicationServices

func attribute(_ node: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, key as CFString, &value) == .success else { return nil }
    return value
}
func string(_ node: AXUIElement, _ key: String) -> String {
    let value = attribute(node, key)
    if let text = value as? String { return text }
    return (value as? URL)?.absoluteString ?? ""
}
func children(_ node: AXUIElement) -> [AXUIElement] {
    return attribute(node, "AXChildren") as? [AXUIElement] ?? []
}
func label(_ node: AXUIElement) -> String {
    let role = string(node, "AXRole")
    if role == "AXStaticText" { return string(node, "AXValue") }
    if role == "AXImage" { return string(node, "AXDescription") }
    return ""
}
func values(_ node: AXUIElement, depth: Int = 0) -> [String] {
    guard depth < 12 else { return [] }
    let value = label(node)
    return value.isEmpty ? children(node).flatMap { values($0, depth: depth+1) } : [value]
}
func classNames(_ node: AXUIElement) -> [String] {
    return (attribute(node, "AXDOMClassList") as? [String] ?? []).map {
        $0.components(separatedBy: "--")[0]
    }
}
func pageKey(_ raw: String) -> String? {
    guard var u = URLComponents(string: raw), u.scheme == "https",
          u.user == nil, u.password == nil, u.port == nil else { return nil }
    let param: String
    if u.host == "s.taobao.com", u.path == "/search" { param = "q" }
    else if u.host == "item.taobao.com", u.path == "/item.htm" { param = "id" }
    else { return nil }
    u.percentEncodedQuery = u.percentEncodedQuery?.replacingOccurrences(of:"+",with:"%20")
    guard let value = u.queryItems?.first(where: { $0.name == param })?.value else { return nil }
    return (u.host ?? "") + "/" + value
}
func snapshot(url: String, title: String, selectGroup: Int? = nil, selectLabel: String = "") -> [String: Any] {
    guard AXIsProcessTrusted() else { return ["status": "browser-permission-required"] }
    guard let proc = NSRunningApplication.runningApplications(withBundleIdentifier: "com.google.Chrome").first,
          let key = pageKey(url) else { return ["status": "loading"] }
    let app = AXUIElementCreateApplication(proc.processIdentifier)
    // Chrome enables its full accessibility representation on client request.
    if attribute(app, "AXEnhancedUserInterface") as? Bool != true {
        _ = AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
    }
    let windows = attribute(app, "AXWindows") as? [AXUIElement] ?? []
    if windows.contains(where: { string($0,"AXSubrole") == "AXDialog" }) {
        return ["status": "browser-attention-required"]
    }
    guard !title.isEmpty else { return ["status": "loading"] }
    let matchedWindows = windows.filter { string($0,"AXTitle").contains(title) }
    if selectGroup != nil && matchedWindows.count != 1 { return ["pressed":false] }
    let search = key.hasPrefix("s.taobao.com/")
    var links = [[String: String]](), groups = [[String: Any]]()
    var docURL = "", stock = "", price = "", message = "", visited = 0
    var hasPanel = false, hasResults = false, displayedPrices = Set<String>()
    var pressTargets = [AXUIElement]()
    func collect(_ node: AXUIElement, _ depth: Int, _ inside: Bool, _ panel: Bool, _ results: Bool, _ offerColumn: Bool) {
        guard depth < 44, visited < 4800 else { return }
        visited += 1
        let role = string(node, "AXRole")
        var onPage = inside
        if role == "AXWebArea" {
            let actual = string(node, "AXURL")
            guard pageKey(actual) == key else { return }
            docURL = actual
            onPage = true
        }
        let id = onPage ? string(node, "AXDOMIdentifier") : ""
        if id == "J_SiteNavBd" || id == "tb-toolkit-new" { return }
        let inPanel = panel || id == "tbpcDetail_SkuPanelBody"
        let inResults = results || id == "content_items_wrapper"
        let classes = onPage && !search ? classNames(node) : []
        let inOfferColumn = offerColumn || classes.contains("rightWrap")
        hasPanel = hasPanel || inPanel
        hasResults = hasResults || inResults
        if onPage && role == "AXLink" && search && (inResults || id.hasPrefix("item_id_")) {
            let target = string(node, "AXURL")
            if URL(string: target)?.host == "item.taobao.com", links.count < 20 {
                let name = string(node, "AXDescription")
                links.append(["url": target, "title": String((name.isEmpty ? string(node,"AXTitle") : name).prefix(320))])
            }
            return
        }
        if inPanel {
            if classes.contains("priceWrap") {
                let value = values(node).joined(separator:" ")
                if !value.isEmpty { price = value }
                return
            }
            if classes.contains("quantityTip") { stock = values(node).joined(separator:" "); return }
            if classes.contains("skuValueWrap") {
                var options = [String](), selected = [String]()
                func optionsIn(_ n: AXUIElement, _ d: Int) {
                    guard d < 8 else { return }
                    let names = classNames(n)
                    if names.contains("valueItem") {
                        let labels = values(n)
                        let captions = labels.filter { !$0.hasPrefix("/") || $0.range(of:"\\.(jpg|png|webp)(?:_|$)",options:.regularExpression) == nil }
                        let text = (captions.isEmpty ? labels : captions).joined(separator:" ").trimmingCharacters(in:.whitespacesAndNewlines)
                        if !text.isEmpty {
                            options.append(text)
                            if names.contains("isSelected") || attribute(n,"AXSelected") as? Bool == true { selected.append(text) }
                            else if selectGroup == groups.count && selectLabel == text && attribute(n,"AXEnabled") as? Bool != false { pressTargets.append(n) }
                        }
                        return
                    }
                    for c in children(n) { optionsIn(c,d+1) }
                }
                optionsIn(node,0)
                groups.append(["selected":selected, "options":options])
                return
            }
        }
        if onPage && role == "AXStaticText" {
            let t = label(node)
            if t.range(of: "网络信号走丢|网络异常|网络开小差|加载失败|服务开小差|没有找到相关|没有搜到相关|宝贝不存在|商品已下架|宝贝已下架|扫码登录|请先登录|请完成安全验证|请拖动滑块", options:.regularExpression) != nil,
               t.count <= 130 { message = t }
        }
        let nested = children(node)
        // Some desktop layouts expose the price as two adjacent text nodes without a class.
        if inOfferColumn && nested.count == 2 {
            let currency = label(nested[0]), amount = label(nested[1])
            if ["￥","¥"].contains(currency), amount.range(of:"^[0-9]+(?:[.][0-9]{1,2})?$",options:.regularExpression) != nil {
                displayedPrices.insert(currency + amount)
            }
        }
        for c in nested { collect(c,depth+1,onPage,inPanel,inResults,inOfferColumn) }
    }
    for w in matchedWindows {
        collect(w,0,false,false,false,false)
        if !docURL.isEmpty { break }
    }
    if selectGroup != nil {
        guard message.isEmpty, !search, hasPanel, pressTargets.count == 1 else { return ["pressed":false] }
        return ["pressed":AXUIElementPerformAction(pressTargets[0],kAXPressAction as CFString) == .success]
    }
    if price.isEmpty && hasPanel && displayedPrices.count == 1 { price = displayedPrices.first ?? "" }
    return ["pageUrl":docURL, "title":title, "links":links, "groups":groups,
            "panel":hasPanel, "results":hasResults, "price":price, "stock":stock, "message":message]
}

let args = CommandLine.arguments
if (args.count == 3 || args.count == 5), let data = try? JSONSerialization.data(withJSONObject: snapshot(url:args[1],title:args[2],selectGroup:args.count == 5 ? Int(args[3]) : nil,selectLabel:args.count == 5 ? args[4] : "")) {
    print(String(decoding:data,as:UTF8.self))
}
