import type { SqliteEngine } from '../engine'
import { DossierRepository } from './dossierRepo'
import { ObligationsRepository } from './obligationsRepo'
import { PortfolioRepository } from './portfolioRepo'
import { ResearchSessionsRepository } from './researchSessionsRepo'
import { SettingsAlertsRepository, type RepositoryOptions } from './settingsAlertsRepo'
import { WealthPlannerRepository } from './wealthPlannerRepo'

export { PortfolioRepository, type ExportedLedgerLegRow } from './portfolioRepo'
export { DossierRepository } from './dossierRepo'
export { ObligationsRepository } from './obligationsRepo'
export { ReconciliationRepository } from './reconciliationRepo'
export { AgentResearchRepository, type SaveAnalysisResultArgs } from './agentResearchRepo'
export {
  ResearchSessionsRepository,
  redactResearchDigestText,
  type AppendResearchTurnInput,
  type CreateResearchSessionInput,
  type ListResearchSessionsFilter
} from './researchSessionsRepo'
export { PortfolioInsights, setBackupDrillReader } from './portfolioInsights'
export { PortfolioReadCache, readLedgerRevisionKey, type ReadCacheStats } from './portfolioReadCache'
export {
  buildAgentContextPackFromRepos,
  buildAgentContextPackWithScopeMeta,
  summarizeContextPack,
  type AgentContextRepos
} from './agentContextBuilder'
export {
  SettingsAlertsRepository,
  readCreditCardToggleSettings,
  writeCreditCardToggleSettings,
  runAtomicWrite,
  type CreditCardToggleSettings,
  type RepositoryOptions,
  type RepositoryWriteGate
} from './settingsAlertsRepo'
export { WealthPlannerRepository } from './wealthPlannerRepo'
export {
  PortfolioMaintenanceRepository,
  type ClearAllLedgerHistoryInput,
  type ClearAllLedgerHistoryResult,
  type DeleteAccountCascadeInput,
  type DeleteAccountCascadeResult,
  type DeleteHoldingPositionInput,
  type DeleteHoldingPositionResult,
  type EditHoldingPositionInput,
  type EditHoldingPositionResult,
  type PortfolioMaintenanceRepoOptions,
  type RecordCreditCardActivityInput,
  type RecordCreditCardActivityResult,
  type SaveManualQuoteOverrideInput,
  type SaveManualQuoteOverrideResult
} from './portfolioMaintenanceRepo'

export interface DomainRepositories {
  portfolio: PortfolioRepository
  dossier: DossierRepository
  obligations: ObligationsRepository
  settingsAlerts: SettingsAlertsRepository
  researchSessions: ResearchSessionsRepository
  wealthPlanner: WealthPlannerRepository
}

export function createRepositories(
  engine: SqliteEngine,
  options: RepositoryOptions = {}
): DomainRepositories {
  const portfolio = new PortfolioRepository(engine, options)
  const obligations = new ObligationsRepository(engine, options)
  return {
    portfolio,
    dossier: new DossierRepository(engine, portfolio),
    obligations,
    settingsAlerts: new SettingsAlertsRepository(engine, options),
    researchSessions: new ResearchSessionsRepository(engine, options),
    wealthPlanner: new WealthPlannerRepository(engine, portfolio, obligations, options)
  }
}
