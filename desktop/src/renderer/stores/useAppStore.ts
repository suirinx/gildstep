import { create, type StoreApi, type UseBoundStore } from 'zustand'
import type { FolioApi } from '@shared/types/ipc'
import {
  createBrokerAndUpdaterSlice,
  BROKER_AND_UPDATER_SLICE_ACTION_KEYS,
  type BrokerAndUpdaterSliceActions
} from './slices/brokerAndUpdaterSlice'
import {
  createBrokerLiveSlice,
  BROKER_LIVE_SLICE_ACTION_KEYS,
  type BrokerLiveSliceActions
} from './slices/brokerLiveSlice'
import {
  createPortfolioSlice,
  PORTFOLIO_SLICE_ACTION_KEYS,
  type PortfolioSliceActions
} from './slices/portfolioSlice'
import {
  createQuantSlice,
  QUANT_SLICE_ACTION_KEYS,
  type QuantSliceActions
} from './slices/quantSlice'
import {
  createResearchSlice,
  RESEARCH_SLICE_ACTION_KEYS,
  type ResearchSliceActions
} from './slices/researchSlice'
import {
  createSecuritySlice,
  SECURITY_SLICE_ACTION_KEYS,
  type SecuritySliceActions
} from './slices/securitySlice'
import {
  createWealthPlannerSlice,
  WEALTH_PLANNER_SLICE_ACTION_KEYS,
  type WealthPlannerSliceActions
} from './slices/wealthPlannerSlice'
import {
  createInitialAppState,
  createStoreContext,
  EMPTY_SENSITIVE_SLICE,
  getDefaultWindowApi,
  INITIAL_SECURITY_STATUS,
  isSecurityBlocked,
  RESET_ASYNC_BUSY_FLAGS,
  runApi,
  symbolCatalystKey,
  UI_ZOOM_PCT_OPTIONS,
  type ActiveModalType,
  type AgentStreamState,
  type AppState,
  type AppStore,
  type AppStoreActions,
  type AppStoreState,
  type FunnelPrewarmState,
  type NavView,
  type NavViewId,
  type SensitiveDataSlice,
  type SettingsInitialSectionId,
  type ToastItem,
  type ToastTone,
  type TransactionPrefill,
  type UiExperienceMode,
  type UiZoomPct,
  type WatchlistBatchAnalysisResult
} from './slices/sharedTypes'

export {
  BROKER_AND_UPDATER_SLICE_ACTION_KEYS,
  BROKER_LIVE_SLICE_ACTION_KEYS,
  EMPTY_SENSITIVE_SLICE,
  INITIAL_SECURITY_STATUS,
  isSecurityBlocked,
  PORTFOLIO_SLICE_ACTION_KEYS,
  QUANT_SLICE_ACTION_KEYS,
  RESEARCH_SLICE_ACTION_KEYS,
  RESET_ASYNC_BUSY_FLAGS,
  runApi,
  SECURITY_SLICE_ACTION_KEYS,
  WEALTH_PLANNER_SLICE_ACTION_KEYS,
  symbolCatalystKey,
  UI_ZOOM_PCT_OPTIONS
}

export type {
  ActiveModalType,
  AgentStreamState,
  AppState,
  AppStore,
  AppStoreActions,
  AppStoreState,
  BrokerAndUpdaterSliceActions,
  BrokerLiveSliceActions,
  FunnelPrewarmState,
  NavView,
  NavViewId,
  PortfolioSliceActions,
  QuantSliceActions,
  ResearchSliceActions,
  SecuritySliceActions,
  WealthPlannerSliceActions,
  SensitiveDataSlice,
  SettingsInitialSectionId,
  ToastItem,
  ToastTone,
  TransactionPrefill,
  UiExperienceMode,
  UiZoomPct,
  WatchlistBatchAnalysisResult
}

export function createAppStore(
  apiProvider: () => FolioApi | undefined = getDefaultWindowApi
): UseBoundStore<StoreApi<AppStore>> {
  return create<AppStore>((set, get) => {
    const ctx = createStoreContext(set, get, apiProvider)
    return {
      ...createInitialAppState(),
      ...createSecuritySlice(ctx),
      ...createPortfolioSlice(ctx),
      ...createResearchSlice(ctx),
      ...createQuantSlice(ctx),
      ...createBrokerAndUpdaterSlice(ctx),
      ...createBrokerLiveSlice(ctx),
      ...createWealthPlannerSlice(ctx)
    }
  })
}

export const useAppStore = createAppStore()
