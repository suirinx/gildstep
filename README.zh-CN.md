<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep" width="80" height="80" />

# 星阶 · Gildstep

把分散在不同账户里的投资、现金和账单放在一起看。

**[下载稳定版](https://github.com/suirinx/gildstep/releases/latest) · [更新记录](./CHANGELOG.md) · [English](./README.md)**

<img src="./docs/screenshots/desktop-overview-zh.png" alt="星阶资产总览" width="100%" />

</div>

## 这个月多出来的钱，有多少是赚的？

月初转进一笔钱，月底又收到分红。打开星阶，你能把存入的本金、投资收益和汇率变化分开看。信用卡快到还款日时，还可以看看留足账单之后，手上有多少钱可以安排。

### 从一笔持仓开始

1. 选好记账币种，建一个账户。已有的股票或基金可以直接填期初持仓，不用从第一笔交易补起。
2. 有对账单就导入，核对预览再保存。平时也可以直接在手机上记一笔。
3. 打开总览看资产分布和收益。遇到缺价或过期汇率，去「数据健康」查看原因，或手动补上。

Windows 和 Android 都能单独使用。无需注册，离线也能记账。账本默认保存在本机，需要时可以开启端到端加密同步。换机前记得导出加密备份，妥善保管口令。

### 看看界面

<table>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-market-zh.png" alt="全球行情" /><br /><sub>全球行情</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-heatmap-zh.png" alt="板块热力图" /><br /><sub>板块热力图</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-prediction-zh.png" alt="市场预期" /><br /><sub>市场预期</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-disclosures-zh.png" alt="持仓披露" /><br /><sub>持仓披露</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-newsflash-zh.png" alt="财经快讯" /><br /><sub>财经快讯</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-sync-zh.png" alt="设备同步" /><br /><sub>设备同步</sub></td>
  </tr>
</table>

<details>
<summary>查看 Android 界面</summary>

<table>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-sentiment-zh.png" alt="市场情绪" /><br /><sub>市场情绪</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-heatmap-zh.png" alt="板块热力图" /><br /><sub>板块热力图</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-kline-zh.png" alt="行情与 K 线" /><br /><sub>行情与 K 线</sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-prediction-zh.png" alt="市场预期" /><br /><sub>市场预期</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-disclosures-zh.png" alt="持仓披露" /><br /><sub>持仓披露</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-newsflash-zh.png" alt="财经快讯" /><br /><sub>财经快讯</sub></td>
  </tr>
</table>

</details>

## 下载与更新

在[发布页](https://github.com/suirinx/gildstep/releases/latest)选择 Windows 安装版、便携版或 Android 安装包。1.1 测试版可在「设置 → 软件更新」查看稳定版的变化，下载后会自动校验。测试版与正式版各自保存账本，安装包不能混用。

## 连接券商之前

连接嘉信理财或盈透证券是可选的，默认只读。行情可能延迟，发出委托也不代表已经成交。如果没有收到明确回执，请先去券商处核对委托和成交记录，避免重复下单。

## 开源与隐私

项目采用 [MIT 许可](./LICENSE)。查看[隐私说明](./PRIVACY.md)、[安全反馈](./SECURITY.md)、[第三方许可](./desktop/THIRD-PARTY-LICENSES.txt)或[参与开发](./CONTRIBUTING.md)。

<details>
<summary>从源码构建独立测试版</summary>

```powershell
npm --prefix desktop ci
npm --prefix desktop run dist:lab
Push-Location android
.\gradlew.bat assembleRelease -PgildstepLab=true
Pop-Location
```

</details>
