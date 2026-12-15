// Pure, Zero-Network, ReDoS-Free Multi-Broker Parsers Facade for Gildstep.
// Supports IBKR (Flex XML + Activity CSV), Charles Schwab (API JSON + Export JSON/CSV),
// and Firstrade (OFX/QFX + History/Positions CSV) via cohesive per-broker modules.
// Zero Electron / DOM / Node-FS dependencies. All monetary math uses exact BigInt scaling.

import type { BrokerSyncProviderId } from '../types/domain'
import type { BrokerNormalizedSnapshot } from './brokerParserUtils'
import { parseIbkrCsv, parseIbkrFlexXml } from './brokerParserIbkr'
import { parseSchwabExport } from './brokerParserSchwab'
import { parseFirstradeExport } from './brokerParserFirstrade'

export {
  classifyOptionPositions,
  cleanNumericToken,
  computeOptionDteDays,
  inferBrokerMarket,
  normalizeBrokerCurrency,
  normalizeBrokerDate,
  normalizeBrokerSymbol,
  parseOccOptionSymbol,
  type BrokerNormalizedOptionPosition,
  type BrokerNormalizedSnapshot,
  type BrokerOptionPutCall,
  type BrokerOptionSide,
  type BrokerOptionStrategyHint,
  type ParsedOccOptionSymbol
} from './brokerParserUtils'

export { parseIbkrFlexXml } from './brokerParserIbkr'
export { parseSchwabExport } from './brokerParserSchwab'
export { parseFirstradeExport } from './brokerParserFirstrade'

// ---------------------------------------------------------------------------
// 7. Unified Broker Export Dispatcher
// ---------------------------------------------------------------------------

export function parseBrokerExportContent(
  provider: BrokerSyncProviderId,
  rawText: string,
  fileName?: string
): BrokerNormalizedSnapshot {
  switch (provider) {
    case 'ibkr': {
      const trimmed = rawText.replace(/^\uFEFF/, '').trim()
      if (trimmed.startsWith('<')) {
        return parseIbkrFlexXml(trimmed, fileName)
      }
      return parseIbkrCsv(rawText, fileName)
    }
    case 'schwab':
      return parseSchwabExport(rawText, fileName)
    case 'firstrade':
      return parseFirstradeExport(rawText, fileName)
  }
}

