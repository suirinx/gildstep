// Zero-dependency offline Chinese Pinyin & initials search engine (v1.9.5).
// Curated 500+ financial/stock/fund/ETF/bank/sector Hanzi-to-Pinyin lookup table
// with financial polyphone phrase overrides and hybrid initial/full-pinyin matching.
// Zero Electron, DOM, SQLite, or external npm dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type { AssetClass, CurrencyCode, Market, PriceUnit } from '../types/domain'

// Financial multi-character polyphone compounds resolved prior to single-character lookup.
const POLYPHONE_PHRASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['银行', ['yin', 'hang']],
  ['央行', ['yang', 'hang']],
  ['投行', ['tou', 'hang']],
  ['商行', ['shang', 'hang']],
  ['工行', ['gong', 'hang']],
  ['农行', ['nong', 'hang']],
  ['建行', ['jian', 'hang']],
  ['中行', ['zhong', 'hang']],
  ['交行', ['jiao', 'hang']],
  ['招行', ['zhao', 'hang']],
  ['兴行', ['xing', 'hang']],
  ['同行', ['tong', 'hang']],
  ['行业', ['hang', 'ye']],
  ['行情', ['hang', 'qing']],
  ['发行', ['fa', 'xing']],
  ['长江', ['chang', 'jiang']],
  ['长城', ['chang', 'cheng']],
  ['长安', ['chang', 'an']],
  ['长春', ['chang', 'chun']],
  ['长沙', ['chang', 'sha']],
  ['长电', ['chang', 'dian']],
  ['长白', ['chang', 'bai']],
  ['长期', ['chang', 'qi']],
  ['长虹', ['chang', 'hong']],
  ['成长', ['cheng', 'zhang']],
  ['增长', ['zeng', 'zhang']],
  ['重庆', ['chong', 'qing']],
  ['重工', ['zhong', 'gong']],
  ['重仓', ['zhong', 'cang']],
  ['厦门', ['xia', 'men']],
  ['西藏', ['xi', 'zang']],
  ['证券', ['zheng', 'quan']],
  ['债券', ['zhai', 'quan']],
  ['券商', ['quan', 'shang']],
  ['红利', ['hong', 'li']],
  ['可乐', ['ke', 'le']],
  ['乐视', ['le', 'shi']],
  ['音乐', ['yin', 'yue']],
  ['会计', ['kuai', 'ji']],
  ['朝阳', ['chao', 'yang']],
  ['招商', ['zhao', 'shang']],
  ['调仓', ['tiao', 'cang']]
]

// Compact curated table of 500+ common Chinese A-share, HK, fund, ETF, bank, macro & sector Hanzi.
const PINYIN_CHAR_GROUPS: Readonly<Record<string, string>> = {
  a: '阿啊',
  ai: '爱艾埃碍',
  an: '安按岸鞍氨',
  ao: '奥澳傲',
  ba: '巴八霸拔把',
  bai: '百白柏拜摆',
  ban: '半板版班办伴',
  bang: '邦帮榜棒',
  bao: '保宝包报暴爆胞',
  bei: '北贝倍备背杯碑',
  ben: '本苯奔',
  bi: '比币必碧闭避壁',
  bian: '变边编便辩',
  biao: '标表飙',
  bie: '别',
  bin: '滨宾彬',
  bing: '兵冰并病饼',
  bo: '博波玻伯泊播搏',
  bu: '布步补部不捕',
  cai: '财采材彩菜裁',
  can: '参餐残灿',
  cang: '仓沧藏',
  cao: '草操曹槽',
  ce: '策测册侧',
  ceng: '层曾',
  cha: '茶查察差叉',
  chai: '柴拆',
  chan: '产禅缠阐',
  chang: '长昌场厂常畅偿倡',
  chao: '超潮朝炒钞',
  che: '车彻撤',
  chen: '晨辰陈沉尘衬',
  cheng: '成城诚程承澄乘呈',
  chi: '持池赤驰齿尺',
  chong: '充冲崇宠虫',
  chou: '筹抽愁绸',
  chu: '储出初除楚厨础触',
  chuan: '传川船穿串',
  chuang: '创窗床',
  chun: '春纯醇',
  ci: '磁瓷次词慈辞',
  cong: '聪从丛葱',
  cu: '促粗醋簇',
  cun: '存村寸',
  cuo: '措错挫',
  da: '达大打搭答',
  dai: '代贷带戴待袋',
  dan: '单丹担淡旦蛋氮',
  dang: '当党档挡',
  dao: '导道岛稻到倒',
  de: '德得',
  deng: '登等灯邓',
  di: '迪地低底帝递第抵滴',
  dian: '电点典垫淀碘',
  diao: '调雕吊钓',
  die: '跌叠蝶碟',
  ding: '定鼎顶订丁盯',
  dong: '东动董懂冻冬洞',
  dou: '豆斗',
  du: '度都独渡杜毒镀',
  duan: '端短段断锻',
  dui: '对兑队堆',
  dun: '盾顿吨敦',
  duo: '多朵夺舵',
  e: '俄额鄂恶遏',
  en: '恩',
  er: '尔二儿耳而',
  fa: '发法乏阀伐',
  fan: '凡繁泛范反返翻饭',
  fang: '方房防纺放芳访仿',
  fei: '飞非菲费肥废肺',
  fen: '分粉芬奋份氛',
  feng: '丰风峰锋凤封枫蜂奉',
  fo: '佛',
  fu: '富福复服付辅府负副附幅氟妇抚',
  gai: '改概盖钙',
  gan: '赣干甘感肝杆敢',
  gang: '港钢刚岗纲缸',
  gao: '高稿告膏',
  ge: '格歌哥革阁个各割',
  gen: '根跟',
  geng: '更耕梗',
  gong: '工公供共攻功贡宫拱',
  gou: '购构沟狗够',
  gu: '股固古谷估骨顾雇鼓',
  gua: '挂瓜刮',
  guan: '关冠观管馆贯官灌',
  guang: '广光逛',
  gui: '贵桂轨硅规归龟柜',
  guo: '国果过锅郭裹',
  hai: '海亥害骇',
  han: '汉寒韩含涵函焊罕',
  hang: '航杭',
  hao: '豪好浩号耗毫',
  he: '和合核河禾贺赫荷盒喝',
  hei: '黑',
  heng: '恒衡横亨',
  hong: '宏鸿弘虹洪红轰',
  hou: '厚候后猴喉',
  hu: '沪湖护互虎呼户弧胡',
  hua: '华化花画划滑话',
  huai: '淮怀坏',
  huan: '环换欢缓幻还焕',
  huang: '黄皇煌荒慌',
  hui: '汇惠辉慧会回灰挥徽毁',
  hun: '混婚魂',
  huo: '活火货获霍伙或',
  ji: '基机集极吉绩纪技济季计际记即及级激剂寄冀',
  jia: '嘉家加佳甲价假驾架钾',
  jian: '建健剑坚简兼减检见件尖监碱间',
  jiang: '江将奖降匠姜疆浆',
  jiao: '交焦胶教角脚较轿',
  jie: '捷杰节结界阶洁解借届介',
  jin: '金进津锦晋近今紧劲尽禁浸',
  jing: '京景精晶经竞净静境敬镜井警',
  jiu: '九酒久就救旧究',
  ju: '聚巨居局具剧距据举矩',
  juan: '卷捐绢',
  jue: '掘决绝觉爵',
  jun: '军均君俊骏菌',
  ka: '卡咖喀',
  kai: '开凯楷慨',
  kan: '勘刊看坎',
  kang: '康抗慷糠',
  kao: '考靠烤',
  ke: '科克可客刻壳棵颗',
  ken: '肯垦恳',
  kong: '控空孔恐',
  kou: '口扣寇',
  ku: '库酷苦枯',
  kua: '跨夸',
  kuai: '快块筷',
  kuan: '宽款',
  kuang: '矿框狂况旷',
  kui: '亏魁葵馈',
  kun: '昆坤困',
  kuo: '扩阔括',
  la: '拉辣腊蜡',
  lai: '来莱赖',
  lan: '蓝兰岚览懒缆栏',
  lang: '浪朗郎廊狼',
  lao: '老劳牢捞',
  le: '乐勒',
  lei: '雷类累蕾',
  leng: '冷棱',
  li: '力利立理丽里礼历励离锂例粒',
  lian: '联连链莲炼廉练恋脸',
  liang: '粮良亮量两梁辆凉',
  liao: '疗料辽聊了',
  lie: '列烈猎裂',
  lin: '林临邻磷淋琳',
  ling: '领零灵凌龄岭铃另令',
  liu: '流六留柳硫刘',
  long: '龙隆垄笼',
  lou: '楼漏',
  lu: '鲁路陆录鹿炉露卢铝',
  luan: '乱卵',
  lun: '轮伦论仑',
  luo: '洛罗逻螺落络',
  lv: '绿旅律率虑履',
  ma: '马码玛麻妈吗',
  mai: '迈麦买卖脉埋',
  man: '满曼漫慢蛮',
  mang: '芒盲忙',
  mao: '茅贸茂帽锚猫毛',
  mei: '美煤梅每媒镁魅妹',
  men: '门们闷',
  meng: '蒙梦盟猛孟锰',
  mi: '米密秘蜜迷弥',
  mian: '棉免面绵眠',
  miao: '苗秒妙描',
  min: '民敏闽皿',
  ming: '明名鸣铭命茗',
  mo: '模摩膜魔墨默磨莫末',
  mou: '谋某',
  mu: '木牧目幕募母姆',
  na: '纳那拿钠哪',
  nai: '耐奶乃奈',
  nan: '南难男楠',
  nao: '脑闹',
  nei: '内',
  neng: '能',
  ni: '尼拟逆泥妮',
  nian: '年念粘碾',
  niao: '鸟尿',
  nie: '镍涅捏',
  ning: '宁凝柠',
  niu: '牛纽扭',
  nong: '农浓弄',
  nu: '努怒',
  nuan: '暖',
  nuo: '诺挪',
  nv: '女',
  ou: '欧偶藕',
  pa: '帕爬怕',
  pai: '派拍排牌',
  pan: '盘攀判潘盼',
  pang: '庞旁胖',
  pao: '跑泡炮抛',
  pei: '配培赔佩陪',
  pen: '喷盆',
  peng: '鹏彭膨朋捧棚',
  pi: '批皮匹啤疲披',
  pian: '片偏篇',
  piao: '票飘漂',
  pin: '品频拼贫聘',
  ping: '平评屏凭瓶苹坪',
  po: '破坡颇迫',
  pu: '浦普谱铺朴葡',
  qi: '企奇启齐旗期七气器汽起契漆歧',
  qia: '洽恰',
  qian: '前千乾潜迁签牵钱浅铅谦',
  qiang: '强墙抢枪腔',
  qiao: '桥乔巧翘',
  qie: '切且窃',
  qin: '秦勤琴亲禽沁',
  qing: '青清轻氢庆晴擎情请倾',
  qiong: '琼穷',
  qiu: '球秋求丘',
  qu: '区趋取曲渠趣驱屈',
  quan: '全权泉圈券劝',
  que: '确缺雀',
  qun: '群裙',
  ran: '燃然染',
  rang: '让壤',
  rao: '绕饶',
  re: '热惹',
  ren: '人仁任认韧刃忍',
  ri: '日',
  rong: '融荣容熔蓉绒',
  rou: '肉柔揉',
  ru: '如乳入儒茹',
  ruan: '软阮',
  rui: '瑞锐睿蕊',
  run: '润闰',
  ruo: '若弱',
  sa: '萨洒撒',
  sai: '赛塞',
  san: '三散伞',
  sang: '桑丧',
  sao: '扫骚',
  se: '色涩',
  sen: '森',
  sha: '沙杀纱厦',
  shan: '山陕善闪杉扇删',
  shang: '上商尚赏伤',
  shao: '少烧绍邵梢',
  she: '设社摄射涉蛇舍',
  shen: '深申神审身伸慎沈甚',
  sheng: '生升胜圣盛省声绳剩',
  shi: '时世实市石十食使始士式势适视试释饰师狮事是湿',
  shou: '首手守收寿售受瘦兽',
  shu: '数书树舒熟输属暑术述束疏枢鼠',
  shua: '刷耍',
  shuai: '帅衰摔',
  shuang: '双爽霜',
  shui: '水税睡谁',
  shun: '顺瞬舜',
  shuo: '硕说烁朔',
  si: '思斯四私司丝死寺似饲',
  song: '松宋送颂耸',
  sou: '搜艘',
  su: '苏速素塑宿诉肃俗',
  suan: '算酸蒜',
  sui: '岁随碎穗遂',
  sun: '损孙笋',
  suo: '索所缩锁梭',
  ta: '塔踏它他她',
  tai: '台太泰态钛胎抬',
  tan: '碳探炭谈坛坦弹摊',
  tang: '汤唐堂糖躺烫',
  tao: '涛陶桃套淘逃讨',
  te: '特',
  teng: '腾藤疼',
  ti: '体提题替梯剔',
  tian: '天田添甜填',
  tiao: '条跳挑',
  tie: '铁贴帖',
  ting: '亭停挺听厅庭艇',
  tong: '通同铜统童桐筒痛',
  tou: '投头透偷',
  tu: '图土途突涂兔吐凸',
  tuan: '团',
  tui: '推退腿颓',
  tun: '屯吞囤',
  tuo: '拓托拖脱妥驼',
  wa: '瓦挖娃哇',
  wai: '外歪',
  wan: '万湾完玩晚碗顽挽丸',
  wang: '网王旺望往忘汪',
  wei: '微威维伟为卫未位味尾委纬围唯蔚魏',
  wen: '文稳温闻问纹吻',
  weng: '翁嗡',
  wo: '沃我握卧蜗',
  wu: '五物武无务屋舞钨吴雾悟午误乌',
  xi: '西希稀溪锡息吸系细喜洗习席戏袭悉',
  xia: '下夏峡霞侠狭辖',
  xian: '先现显线限献贤仙鲜纤咸闲县险',
  xiang: '祥湘香向享想相乡箱象项橡',
  xiao: '小消晓效校笑销肖啸',
  xie: '协携谐写谢鞋械泄卸',
  xin: '新信芯心欣鑫薪辛锌',
  xing: '兴星行型幸性形醒姓',
  xiong: '雄熊胸兄',
  xiu: '修秀休袖绣锈',
  xu: '旭续需序蓄虚许叙绪徐',
  xuan: '选轩宣旋玄悬',
  xue: '学雪血削靴',
  xun: '讯迅寻巡循训旬熏',
  ya: '亚雅压牙押鸦鸭芽',
  yan: '研盐燕严演延烟岩颜眼验沿言炎彦',
  yang: '阳洋扬央养氧样杨仰羊',
  yao: '药耀要尧遥窑腰邀咬',
  ye: '业液冶野叶夜页爷耶',
  yi: '易一医亿益艺义仪宜移依伊已以意译翼抑乙毅',
  yin: '银引印音饮隐因荫尹',
  ying: '英盈影迎应营硬映鹰颖',
  yong: '永用勇拥咏泳佣',
  you: '优油友有游邮幼诱右又由尤',
  yu: '宇玉育鱼域与预御裕遇雨羽余誉语愈浴愉',
  yuan: '元源远原园圆院愿缘援袁',
  yue: '悦月越粤跃阅岳约',
  yun: '云运韵允匀蕴孕',
  za: '杂砸',
  zai: '再在载灾栽宰',
  zan: '赞暂攒',
  zang: '脏葬',
  zao: '造早枣噪皂燥',
  ze: '泽责择则',
  zeng: '增赠',
  zha: '渣闸扎炸榨',
  zhai: '债窄摘宅斋',
  zhan: '展战站占湛斩栈',
  zhang: '张涨掌章障彰丈帐账',
  zhao: '招兆照赵找召沼',
  zhe: '浙折哲者遮',
  zhen: '振真珍镇震针诊阵帧',
  zheng: '正证政整争征挣症郑',
  zhi: '智志之制质治置值纸指植致直织执止职知只支枝脂',
  zhong: '中重众忠终钟仲种肿',
  zhou: '州洲周舟轴昼',
  zhu: '珠主竹助筑注住柱铸猪煮著驻',
  zhua: '抓爪',
  zhuan: '专转赚砖撰',
  zhuang: '装壮庄桩状撞',
  zhui: '追锥坠',
  zhun: '准谆',
  zhuo: '卓琢桌着拙',
  zi: '资自紫子字滋咨姿',
  zong: '综总宗纵棕踪',
  zou: '走奏邹',
  zu: '组族足祖租阻卒',
  zuan: '钻纂',
  zui: '最嘴罪醉',
  zun: '尊遵',
  zuo: '作左坐座做佐昨'
}

const HANZI_PINYIN_MAP: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>()
  for (const [pinyin, chars] of Object.entries(PINYIN_CHAR_GROUPS)) {
    for (const ch of chars) {
      if (!map.has(ch)) {
        map.set(ch, pinyin)
      }
    }
  }
  return map
})()

export const HANZI_PINYIN_TABLE_SIZE: number = HANZI_PINYIN_MAP.size

interface PinyinToken {
  initial: string
  full: string
}

function isAsciiAlphaNum(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  )
}

function tokenizeToPinyin(text: string): PinyinToken[] {
  if (!text) return []
  const trimmed = text.trim()
  if (!trimmed) return []

  const tokens: PinyinToken[] = []
  let i = 0
  while (i < trimmed.length) {
    let phraseMatched = false
    for (const [phrase, syllables] of POLYPHONE_PHRASES) {
      if (trimmed.startsWith(phrase, i)) {
        for (const syl of syllables) {
          tokens.push({ initial: syl[0], full: syl })
        }
        i += phrase.length
        phraseMatched = true
        break
      }
    }
    if (phraseMatched) continue

    const ch = trimmed[i]
    if (isAsciiAlphaNum(ch)) {
      const lower = ch.toLowerCase()
      tokens.push({ initial: lower, full: lower })
    } else {
      const syl = HANZI_PINYIN_MAP.get(ch)
      if (syl) {
        tokens.push({ initial: syl[0], full: syl })
      }
    }
    i += 1
  }
  return tokens
}

/**
 * Extracts deterministic lowercase Chinese Pinyin initials while preserving ASCII alphanumerics.
 * Examples: "贵州茅台" -> "gzmt", "腾讯控股" -> "txkg", "沪深300" -> "hs300", "招商银行" -> "zsyh".
 */
export function toPinyinInitials(text: string): string {
  const tokens = tokenizeToPinyin(text)
  if (tokens.length === 0) return ''
  let out = ''
  for (let i = 0; i < tokens.length; i += 1) {
    out += tokens[i].initial
  }
  return out
}

/**
 * Extracts deterministic lowercase concatenated full Chinese Pinyin + ASCII alphanumerics.
 * Examples: "贵州茅台" -> "guizhoumaotai", "腾讯控股" -> "tengxunkonggu", "沪深300" -> "hushen300".
 */
export function toPinyinFull(text: string): string {
  const tokens = tokenizeToPinyin(text)
  if (tokens.length === 0) return ''
  let out = ''
  for (let i = 0; i < tokens.length; i += 1) {
    out += tokens[i].full
  }
  return out
}

function compactAsciiQuery(raw: string): string {
  return raw.toLowerCase().replace(/[\s^._/-]+/g, '')
}

function matchesTokenSequence(tokens: readonly PinyinToken[], q: string): boolean {
  if (!q) return true
  const n = tokens.length
  const m = q.length
  if (n === 0) return false

  // Try starting at every token position; allow each token to match either its initial (1 char),
  // its full syllable, or (only at the end of query) a prefix of its full syllable.
  const memo = new Int8Array((n + 1) * (m + 1))

  const dfs = (ti: number, qi: number): boolean => {
    if (qi === m) return true
    if (ti === n) return false
    const key = ti * (m + 1) + qi
    if (memo[key] !== 0) return memo[key] === 1

    const tok = tokens[ti]
    const remaining = m - qi
    let ok = false

    // 1. Match full syllable (exact)
    if (remaining >= tok.full.length && q.startsWith(tok.full, qi)) {
      if (dfs(ti + 1, qi + tok.full.length)) {
        ok = true
      }
    }

    // 2. Match syllable initial (1 char)
    if (!ok && tok.initial.length === 1 && q[qi] === tok.initial) {
      if (dfs(ti + 1, qi + 1)) {
        ok = true
      }
    }

    // 3. Match trailing prefix of full syllable when query ends inside this token
    if (!ok && remaining < tok.full.length && tok.full.startsWith(q.slice(qi))) {
      ok = true
    }

    memo[key] = ok ? 1 : -1
    return ok
  }

  for (let start = 0; start < n; start += 1) {
    if (q[0] === tokens[start].initial && dfs(start, 0)) {
      return true
    }
  }
  return false
}

function matchesSingleQueryToken(
  textLower: string,
  textCompact: string,
  tokens: readonly PinyinToken[],
  initials: string,
  fullPinyin: string,
  rawToken: string
): boolean {
  const q = rawToken.trim().toLowerCase()
  if (!q) return true
  const qCompact = compactAsciiQuery(q)

  if (textLower.includes(q)) return true
  if (qCompact.length > 0 && textCompact.includes(qCompact)) return true
  if (qCompact.length === 0) return false

  if (initials.includes(qCompact)) return true
  if (fullPinyin.includes(qCompact)) return true
  return matchesTokenSequence(tokens, qCompact)
}

/**
 * Fast, pure offline Chinese Pinyin + initials + ASCII substring matcher.
 * Supports case-insensitive ASCII fallback, Pinyin initials ("gzmt" -> "贵州茅台"),
 * full Pinyin ("guizhoumaotai" -> "贵州茅台", "tengxun" -> "腾讯控股", "hushen" -> "沪深300"),
 * hybrid syllable queries ("guizhoumt"), and multi-token space-separated queries.
 */
export function matchesPinyinQuery(text: string, query: string): boolean {
  const qTrim = query.trim()
  if (!qTrim) return true
  if (!text || !text.trim()) return false

  const textLower = text.toLowerCase()
  const textCompact = compactAsciiQuery(textLower)
  const tokens = tokenizeToPinyin(text)
  const initials = tokens.map((t) => t.initial).join('')
  const fullPinyin = tokens.map((t) => t.full).join('')

  if (matchesSingleQueryToken(textLower, textCompact, tokens, initials, fullPinyin, qTrim)) {
    return true
  }

  const parts = qTrim.split(/\s+/).filter(Boolean)
  if (parts.length > 1) {
    return parts.every((part) =>
      matchesSingleQueryToken(textLower, textCompact, tokens, initials, fullPinyin, part)
    )
  }

  return false
}

export interface OfflineQuickAddInstrument {
  symbol: string
  name: string
  nameEn: string
  market: Market
  currency: CurrencyCode
  assetClass: AssetClass
  priceUnit: PriceUnit
  aliases?: readonly string[]
}

export const COMMON_QUICK_ADD_INSTRUMENTS: readonly OfflineQuickAddInstrument[] = [
  {
    symbol: '600519',
    name: '贵州茅台',
    nameEn: 'Kweichow Moutai',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['moutai', 'mt']
  },
  {
    symbol: '00700',
    name: '腾讯控股',
    nameEn: 'Tencent Holdings',
    market: 'HK',
    currency: 'HKD',
    assetClass: 'equity_hk',
    priceUnit: 'share',
    aliases: ['tencent', 'tx']
  },
  {
    symbol: '510300',
    name: '沪深300ETF',
    nameEn: 'CSI 300 ETF',
    market: 'CN_ETF',
    currency: 'CNY',
    assetClass: 'etf',
    priceUnit: 'share',
    aliases: ['hs300', 'csi300']
  },
  {
    symbol: '300750',
    name: '宁德时代',
    nameEn: 'CATL',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['catl']
  },
  {
    symbol: '600036',
    name: '招商银行',
    nameEn: 'China Merchants Bank',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['cmb', 'zh']
  },
  {
    symbol: '002594',
    name: '比亚迪',
    nameEn: 'BYD',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['byd']
  },
  {
    symbol: '601318',
    name: '中国平安',
    nameEn: 'Ping An Insurance',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['pingan']
  },
  {
    symbol: '601398',
    name: '工商银行',
    nameEn: 'ICBC',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share',
    aliases: ['icbc']
  },
  {
    symbol: '000858',
    name: '五粮液',
    nameEn: 'Wuliangye',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share'
  },
  {
    symbol: '110011',
    name: '易方达优质精选',
    nameEn: 'E Fund Quality Select',
    market: 'CN_OTC_FUND',
    currency: 'CNY',
    assetClass: 'mutual_fund',
    priceUnit: 'unit_nav',
    aliases: ['yfd']
  },
  {
    symbol: 'AU9999',
    name: '上海黄金',
    nameEn: 'Shanghai Gold Spot',
    market: 'GOLD_CN',
    currency: 'CNY',
    assetClass: 'gold',
    priceUnit: 'gram',
    aliases: ['hlhj', 'gold']
  },
  {
    symbol: '510880',
    name: '红利ETF',
    nameEn: 'Dividend ETF',
    market: 'CN_ETF',
    currency: 'CNY',
    assetClass: 'etf',
    priceUnit: 'share'
  },
  {
    symbol: '518880',
    name: '黄金ETF',
    nameEn: 'Gold ETF',
    market: 'CN_ETF',
    currency: 'CNY',
    assetClass: 'gold',
    priceUnit: 'share'
  },
  {
    symbol: '600900',
    name: '长江电力',
    nameEn: 'China Yangtze Power',
    market: 'CN_A',
    currency: 'CNY',
    assetClass: 'equity_cn',
    priceUnit: 'share'
  },
  {
    symbol: '09988',
    name: '阿里巴巴',
    nameEn: 'Alibaba Group',
    market: 'HK',
    currency: 'HKD',
    assetClass: 'equity_hk',
    priceUnit: 'share',
    aliases: ['alibaba', 'baba']
  },
  {
    symbol: '03690',
    name: '美团',
    nameEn: 'Meituan',
    market: 'HK',
    currency: 'HKD',
    assetClass: 'equity_hk',
    priceUnit: 'share',
    aliases: ['meituan']
  },
  {
    symbol: '01810',
    name: '小米集团',
    nameEn: 'Xiaomi Corp',
    market: 'HK',
    currency: 'HKD',
    assetClass: 'equity_hk',
    priceUnit: 'share',
    aliases: ['xiaomi']
  },
  {
    symbol: 'AAPL',
    name: 'Apple Inc.',
    nameEn: 'Apple Inc.',
    market: 'US',
    currency: 'USD',
    assetClass: 'equity_us',
    priceUnit: 'share',
    aliases: ['苹果', '苹果公司', 'apple', 'pg']
  },
  {
    symbol: 'MSFT',
    name: 'Microsoft Corp.',
    nameEn: 'Microsoft Corp.',
    market: 'US',
    currency: 'USD',
    assetClass: 'equity_us',
    priceUnit: 'share',
    aliases: ['微软', 'microsoft', 'wr']
  },
  {
    symbol: 'NVDA',
    name: 'NVIDIA Corp.',
    nameEn: 'NVIDIA Corp.',
    market: 'US',
    currency: 'USD',
    assetClass: 'equity_us',
    priceUnit: 'share',
    aliases: ['英伟达', 'nvidia', 'ywd']
  },
  {
    symbol: 'VOO',
    name: 'Vanguard S&P 500 ETF',
    nameEn: 'Vanguard S&P 500 ETF',
    market: 'US',
    currency: 'USD',
    assetClass: 'etf',
    priceUnit: 'share',
    aliases: ['标普500ETF', '标普500', 'sp500']
  },
  {
    symbol: 'QQQ',
    name: 'Invesco QQQ Trust',
    nameEn: 'Invesco QQQ Trust',
    market: 'US',
    currency: 'USD',
    assetClass: 'etf',
    priceUnit: 'share',
    aliases: ['纳指100ETF', '纳指100', '纳斯达克100', 'nasdaq']
  }
]

export function searchQuickAddInstruments(
  query: string,
  limit = 6,
  locale: AppLocale = getAppLocale()
): OfflineQuickAddInstrument[] {
  const q = query.trim()
  if (!q) return []
  const out: OfflineQuickAddInstrument[] = []
  for (const item of COMMON_QUICK_ADD_INSTRUMENTS) {
    const haystack = [item.symbol, item.name, item.nameEn, ...(item.aliases ?? [])]
    if (haystack.some((field) => matchesPinyinQuery(field, q))) {
      const displayName =
        item.market === 'US' || locale === 'en' ? item.nameEn || item.name : item.name
      out.push(displayName === item.name ? item : { ...item, name: displayName })
      if (out.length >= limit) break
    }
  }
  return out
}
