import { useLanguageStore } from '../stores/languageStore'

/**
 * AUTH-7: English / Hindi switch for the driver journey. It uses the app's existing language
 * store (persisted as truckopti-language), so the choice carries across driver pages.
 */
export default function LanguageToggle({ className = '' }: { className?: string }) {
  const { language, setLanguage } = useLanguageStore()
  const isHindi = language === 'hi'
  return (
    <button
      type="button"
      onClick={() => setLanguage(isHindi ? 'en' : 'hi')}
      aria-label={isHindi ? 'Switch to English' : 'हिंदी में देखें (Switch to Hindi)'}
      lang={isHindi ? 'en' : 'hi'}
      data-testid="language-toggle"
      className={`inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${className}`}
    >
      {isHindi ? 'English' : 'हिंदी'}
    </button>
  )
}

