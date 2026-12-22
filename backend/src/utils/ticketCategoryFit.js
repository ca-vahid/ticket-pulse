/**
 * internal_category_fit values that say who set the category, not how well the
 * AI thinks it fits. The AI's classification write leaves these tickets alone.
 */
export const CALLER_CATEGORY_FIT = 'caller'; // the API caller named it
export const KEPT_CATEGORY_FITS = Object.freeze(['template', CALLER_CATEGORY_FIT]);
