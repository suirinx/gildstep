package io.github.suirinx.gildstep.domain.importer

/**
 * Built-in sample CSV templates for all 18 broker & fund presets so users can preview,
 * copy, or export a reference CSV schema directly from the Import screen.
 */
object CsvSampleTemplates {

    fun sampleCsvFor(preset: BuiltinCsvPresetId): String = when (preset) {
        BuiltinCsvPresetId.SNOWBALL_X -> """
            成交时间,交易市场,标的类别,股票代码,股票名称,买卖方向,成交数量,成交均价,成交金额,币种,雪盈佣金,平台费,监管费,印花税,订单号
            2026-08-12 21:35:10,美股,正股,US.AAPL,苹果,买入,10,220.00,2200.00,USD,0.99,0.50,0.03,0.00,SBX20260812001
        """.trimIndent()

        BuiltinCsvPresetId.HUATAI_CN -> """
            成交日期,发生时间,证券代码,证券名称,买卖标志,成交价格,成交数量,成交金额,发生金额,净佣金,印花税,过户费,规费,股东代码,资金账号,合同编号,交易所
            20260903,09:42:18,SH600519,贵州茅台,证券买入,1520.00,100,152000.00,-152021.82,19.76,0.00,1.52,0.54,A000000001,88000001,HT202609030001,沪A
        """.trimIndent()

        BuiltinCsvPresetId.CMB_SEC_CN -> """
            发生日期,成交时间,业务标志,证券代码,证券名称,成交均价,成交数量,成交金额,清算金额,佣金,印花税,过户费,经手费,证管费,交收编号,币种
            2026-10-09,10:22:15,证券买入,000858.SZ,五粮液,135.60,200,27120.00,-27125.95,4.34,0.00,0.27,0.92,0.42,CMB20261009002,人民币
        """.trimIndent()

        BuiltinCsvPresetId.CITIC_CN -> """
            交割日期,市场名称,证券代码,证券名称,业务类型,成交数量,成交价格,成交金额,清算金额,标准佣金,印花税,过户费,其他费用,成交编号,币种
            2026/10/15,上海A,600036,招商银行,证券卖出,500,38.40,19200.00,19186.17,3.84,9.60,0.19,0.20,CITIC2026101501,CNY
        """.trimIndent()

        BuiltinCsvPresetId.WECHAT_LCT -> """
            交易时间,确认日期,产品代码,产品名称,交易类型,交易状态,交易金额(元),确认份额,确认净值,手续费(元),理财通单号,分红方式
            2026-11-02 14:10:00,2026-11-03,110011,易方达中小盘,买入,已确认,5000.00,1248.12,4.0000,7.50,WXLCT20261102001,现金分红
        """.trimIndent()

        BuiltinCsvPresetId.DANJUAN_FUND -> """
            下单日期,确认日期,基金代码,基金名称,组合名称,交易类型,交易状态,下单金额(元),确认金额(元),确认份额(份),确认净值,手续费(元),蛋卷单号
            2026-11-12,2026-11-13,519736,交银新成长,指数定投组合,计划买入,确认成功,2000.00,1997.00,665.67,3.0000,3.00,DJ202611120001
        """.trimIndent()

        BuiltinCsvPresetId.FUTU_CN -> """
            方向,代码,名称,成交价格,成交数量,成交金额,成交时间,市场,币种,合计费用
            买入,00700,腾讯控股,412.50,100,41250.00,2026-06-01 10:15:00,港股,HKD,18.50
        """.trimIndent()

        BuiltinCsvPresetId.TIGER_BROKERS -> """
            Symbol,Trade Date,Action,Quantity,Trade Price,Commission,Currency
            AAPL,2026-06-02,Buy,10,195.50,1.00,USD
        """.trimIndent()

        BuiltinCsvPresetId.IBKR_ACTIVITY -> """
            Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee
            Trades,Data,Order,Stocks,USD,MSFT,2026-06-03 14:30:00,5,430.00,-2150.00,-1.00
        """.trimIndent()

        BuiltinCsvPresetId.SCHWAB_CSV -> """
            Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount
            06/04/2026,Buy,VOO,VANGUARD S&P 500 ETF,4,520.25,0.00,-2081.00
        """.trimIndent()

        BuiltinCsvPresetId.EASTMONEY_CN -> """
            成交日期,证券代码,证券名称,买卖标志,成交数量,成交价格,成交金额,资金发生数,佣金,印花税,过户费,股东代码
            20260606,510300,沪深300ETF,证券买入,1000,4.05,4050.00,-4051.00,1.00,0.00,0.00,A000000001
        """.trimIndent()

        BuiltinCsvPresetId.TONGHUASHUN_CN -> """
            成交日期,证券代码,证券名称,操作,成交数量,成交均价,成交金额,手续费,印花税,股东账户
            20260606,600519,贵州茅台,证券买入,100,1520.00,152000.00,20.00,0.00,A000000001
        """.trimIndent()

        BuiltinCsvPresetId.CN_BROKER_GB -> """
            发生日期,证券代码,证券名称,业务名称,成交数量,成交价格,成交金额,佣金,印花税,过户费
            2026-06-06,600519,贵州茅台,证券买入,100,1520.00,152000.00,20.00,0.00,1.52
        """.trimIndent()

        BuiltinCsvPresetId.TIANTIAN_FUND -> """
            确认日期,基金代码,基金名称,交易类型,交易渠道,确认金额(元),确认份额(份),确认净值,手续费(元),订单状态
            2026-06-08,110011,易方达中小盘,申购,天天基金,1000.00,250.00,4.0000,1.50,交易成功
        """.trimIndent()

        BuiltinCsvPresetId.ALIPAY_FUND -> """
            交易时间,基金代码,基金名称,交易类型,申请金额,确认份额,确认净值,交易状态,支付宝交易号
            2026-06-08,005827,易方达蓝筹精选,申购,1000.00,500.00,2.0000,交易成功,ali-20260608001
        """.trimIndent()

        BuiltinCsvPresetId.OKX_SPOT -> """
            时间,交易品种,产品类型,方向,数量,价格,手续费,手续费币种,订单ID
            2026-06-09,BTC-USD,现货,买入,0.1,65000.00,6.50,USD,okx-001
        """.trimIndent()

        BuiltinCsvPresetId.BINANCE_SPOT -> """
            Date(UTC),Pair,Side,Price,Executed,Amount,Fee,Fee Coin
            2026-06-09 10:00:00,BTCUSD,BUY,65000.00,0.1,6500.00,6.50,USD
        """.trimIndent()

        BuiltinCsvPresetId.GENERIC -> """
            date,type,symbol,quantity,price,amount,fee,tax,currency,note
            2026-06-10,BUY,AAPL,10,220.00,2200.00,1.00,0.00,USD,Sample entry
        """.trimIndent()
    }
}
