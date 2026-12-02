// Visually hidden until focused; the first focusable element on public and auth pages.
// Targets the <main id="main-content"> landmark rendered by each page.
export default function SkipLink() {
  return (
    <a
      href="#main-content"
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-primary-700 focus:shadow-lg dark:focus:bg-slate-800 dark:focus:text-primary-200"
    >
      Skip to main content
    </a>
  )
}
