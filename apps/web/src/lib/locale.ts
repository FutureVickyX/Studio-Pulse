/** The language of the viewer's browser, or undefined (the default) where it names none that `Intl` knows. */
function browserLanguage(): string | undefined {
  try {
    return Intl.getCanonicalLocales(navigator.language)[0];
  } catch {
    return undefined;
  }
}

/** Dates, times and numbers on every page follow it. */
export const UI_LOCALE = browserLanguage();
