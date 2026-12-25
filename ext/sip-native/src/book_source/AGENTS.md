# ext/sip-native/src/book_source/
> L2 | Parent: ../../AGENTS.md

用户自行导入书源。安装包不附带第三方站点规则。

mod.rs: 导出书源接口。按书名与作者合并搜索和发现结果。
sources.rs: 导入与检查书源。按原站和窗口编号完成登录。
catalog.rs: 校验目录、选择可用候选、保存书架条目和封面。
reading.rs: 按需读章、追更、换源、离线导出和缓存检索。
schema.rs: 解析 Legado、So-Novel 规则和请求配置。
db.rs: 用书架数据库保存书源、章节、同源 Cookie 和净化规则。
transport.rs: 校验公网地址。固定本次连接的 DNS 结果。限制响应大小。
net.rs: 按书源限速。逐跳核实地址和请求头。解码 GB18030。
rule_engine.rs: 拆分多步规则。组合文档、JSON、正则和脚本结果。
selectors.rs: 在文档节点上执行默认链、CSS 和 XPath。
js_sandbox.rs: 用独立的 Boa 上下文执行脚本。限制循环、递归和请求次数。
solidify.rs: 净化正文。在线章节和 EPUB 共用相同的 XHTML。
tests.rs: 用离线样本和临时数据库验证规则、选书、登录和缓存边界。

[PROTOCOL]: Update this header on change, then check AGENTS.md
