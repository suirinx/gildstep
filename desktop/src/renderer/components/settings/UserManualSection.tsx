import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronDown, ChevronRight, RotateCcw, Search } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'

export const USER_MANUAL_CHAPTER_IDS = [
  'ch1',
  'ch2',
  'ch3',
  'ch4',
  'ch5',
  'ch6'
] as const

export type UserManualChapterId = (typeof USER_MANUAL_CHAPTER_IDS)[number]

export interface UserManualSectionProps {
  onReplayOnboarding?: () => void
}

export function UserManualSection({ onReplayOnboarding }: UserManualSectionProps) {
  const { t } = useTranslation('v1')
  const pushToast = useAppStore((s) => s.pushToast)
  const [query, setQuery] = useState('')
  const [expandedIds, setExpandedIds] = useState<Set<UserManualChapterId>>(
    () => new Set<UserManualChapterId>(['ch1'])
  )

  const chapters = useMemo(
    () =>
      USER_MANUAL_CHAPTER_IDS.map((id, idx) => ({
        id,
        index: idx + 1,
        title: t(`r7.manual.${id}Title`),
        summary: t(`r7.manual.${id}Summary`),
        body: t(`r7.manual.${id}Body`)
      })),
    [t]
  )

  const filteredChapters = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return chapters
    return chapters.filter(
      (ch) =>
        ch.title.toLowerCase().includes(q) ||
        ch.summary.toLowerCase().includes(q) ||
        ch.body.toLowerCase().includes(q)
    )
  }, [chapters, query])

  const toggleChapter = (id: UserManualChapterId) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleReplayOnboarding = () => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem('gildstep.onboarding.completed')
        window.localStorage.setItem('gildstep.onboarding.forceReplay', '1')
      }
    } catch {
      // Ignore storage access errors
    }
    if (onReplayOnboarding) {
      onReplayOnboarding()
    } else {
      pushToast({ tone: 'ok', title: t('r7.manual.replayOnboardingToast') })
    }
  }

  return (
    <section
      data-testid="user-manual-section"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <BookOpen size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <div>
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r7.manual.title')}
            </h2>
            <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r7.manual.subtitle')}
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="user-manual-replay-onboarding-btn"
          onClick={handleReplayOnboarding}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RotateCcw size={12} strokeWidth={1.85} />
          <span>{t('r7.manual.replayOnboardingBtn')}</span>
        </button>
      </div>

      <div className="flex flex-col gap-3 p-4">
        <div className="relative flex items-center">
          <Search
            size={13.5}
            strokeWidth={1.75}
            className="pointer-events-none absolute left-2.5"
            style={{ color: 'var(--ink-muted)' }}
          />
          <input
            type="search"
            data-testid="user-manual-search-input"
            aria-label={t('r7.manual.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('r7.manual.searchPlaceholder')}
            className="fv-input !h-8 w-full !pl-8 !text-[12px]"
          />
        </div>

        {filteredChapters.length === 0 ? (
          <div
            data-testid="user-manual-empty"
            className="rounded-[6px] border px-3 py-4 text-center text-[12px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)'
            }}
          >
            {t('r7.manual.emptySearch')}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {filteredChapters.map((ch) => {
              const expanded = query.trim().length > 0 || expandedIds.has(ch.id)
              return (
                <article
                  key={ch.id}
                  data-testid={`user-manual-chapter-${ch.id}`}
                  className="overflow-hidden rounded-[8px] border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleChapter(ch.id)}
                    className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="font-mono text-[11px] font-semibold"
                          style={{ color: 'var(--accent)' }}
                        >
                          0{ch.index}
                        </span>
                        <span
                          className="text-[12.5px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {ch.title}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {ch.summary}
                      </div>
                    </div>
                    {expanded ? (
                      <ChevronDown size={14} style={{ color: 'var(--ink-muted)' }} />
                    ) : (
                      <ChevronRight size={14} style={{ color: 'var(--ink-muted)' }} />
                    )}
                  </button>
                  {expanded ? (
                    <div
                      className="border-t px-3.5 py-2.5 text-[12px] leading-relaxed whitespace-pre-line"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      {ch.body}
                    </div>
                  ) : null}
                </article>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
