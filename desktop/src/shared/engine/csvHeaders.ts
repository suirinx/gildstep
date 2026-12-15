// Broker column names are input data. Both languages must work regardless of the UI locale.
export function guessCsvColumns(headers: readonly string[]) {
  const find = (pattern: RegExp) => {
    const index = headers.findIndex((header) => pattern.test(header.trim()))
    return index >= 0 ? index : null
  }
  const last = Math.max(0, headers.length - 1)
  return {
    eventDateCol: find(/日期|date|time|成交日|发生日/i) ?? 0,
    eventTypeCol: find(/操作|类型|方向|业务|type|side|action/i) ?? Math.min(1, last),
    symbolCol: find(/代码|标的|证券|基金|品种|pair|symbol|ticker/i) ?? Math.min(2, last),
    quantityCol: find(/数量|份额|股数|qty|quantity|shares|executed/i) ?? Math.min(3, last),
    unitPriceCol: find(/价格|净值|均价|price|nav/i) ?? Math.min(4, last),
    grossAmountCol: find(/成交额|金额|发生金额|gross|amount|proceeds/i),
    feeCol: find(/手续费|佣金|费用|fee|commission/i),
    taxCol: find(/印花税|税费|tax/i),
    currencyCol: find(/币种|currency/i),
    externalTxIdCol: find(/流水|编号|合同号|订单|tx_?id|order/i),
    noteCol: find(/备注|摘要|说明|note|memo/i),
    txFxRateCol: find(/汇率|fxrate|fx_rate/i)
  }
}
