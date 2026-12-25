import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MaskedNumberInput } from '../../src/renderer/components/common/MaskedNumberInput'
import { useAppStore } from '../../src/renderer/stores/useAppStore'

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

describe('Audit 2026-12-26 P1-11 Privacy UI Hardening', () => {
  it('MaskedNumberInput never binds real prefilled amounts or 8362517 canary into DOM value while privacyBlur is active', () => {
    const prevSec = { ...useAppStore.getState().security }
    try {
      applyStoreState({ security: { ...prevSec, privacyBlur: true } })
      const maskedHtml = renderToStaticMarkup(
        React.createElement(MaskedNumberInput, {
          label: 'Expected Balance',
          value: '83625.17',
          onChange: () => undefined
        })
      )
      expect(maskedHtml).toContain('type="password"')
      expect(maskedHtml).toContain('value=""')
      expect(maskedHtml).toMatch(/readOnly=""/i)
      expect(maskedHtml).toContain('data-masked-value="hidden"')
      expect(maskedHtml).not.toContain('83625.17')
      expect(maskedHtml).not.toContain('83625')

      const canaryHtml = renderToStaticMarkup(
        React.createElement(MaskedNumberInput, {
          label: 'Expected Balance',
          value: '8362517',
          error: 'Amount 8362517 exceeds limit',
          onChange: () => undefined
        })
      )
      expect(canaryHtml).toContain('type="password"')
      expect(canaryHtml).toContain('value=""')
      expect(canaryHtml).not.toContain('8362517')

      applyStoreState({ security: { ...prevSec, privacyBlur: false } })
      const plainHtml = renderToStaticMarkup(
        React.createElement(MaskedNumberInput, {
          label: 'Expected Balance',
          value: '83625.17',
          onChange: () => undefined
        })
      )
      expect(plainHtml).toContain('type="text"')
      expect(plainHtml).toContain('value="83625.17"')
    } finally {
      applyStoreState({ security: prevSec })
    }
  })
})
