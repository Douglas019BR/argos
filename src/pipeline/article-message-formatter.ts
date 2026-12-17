import type { Article } from '../domain/article.js';
import type { Ticker } from '../domain/ticker.js';
import { normalizeText, truncate } from '../text/normalize.js';

const DEFAULT_SUMMARY_MAX_CHARS = 300;
const ARTICLE_SEPARATOR = '\n\n---\n\n';
// Extra characters a description may add after repeating the title (e.g. the source name).
const MAX_REDUNDANT_SUFFIX = 40;

/**
 * Builds the WhatsApp message body for one or more articles of a single stock.
 */
export class ArticleMessageFormatter {
  constructor(private readonly summaryMaxChars = DEFAULT_SUMMARY_MAX_CHARS) {}

  format(article: Article, tickers: Ticker[]): string {
    return `${this.formatHeader(tickers)}\n${this.formatArticle(article)}`;
  }

  formatForTicker(articles: Article[], ticker: Ticker): string {
    const bodies = articles.map((article) => this.formatArticle(article));
    return `${this.formatHeader([ticker])}\n${bodies.join(ARTICLE_SEPARATOR)}`;
  }

  private formatArticle(article: Article): string {
    const summary = isRedundant(article.description, article.title)
      ? ''
      : this.formatSummary(article.description);
    return [article.title, summary, article.link].filter((block) => block !== '').join('\n\n');
  }

  private formatHeader(tickers: Ticker[]): string {
    const labels = tickers.map((ticker) => `${ticker.ticker} · ${ticker.name}`).join(', ');
    return `[${labels}]`;
  }

  private formatSummary(description: string): string {
    if (description.trim() === '') {
      return '';
    }

    return truncate(description, this.summaryMaxChars);
  }
}

/**
 * Reduces text to Unicode letters and digits, so punctuation, accents, and
 * spacing differences do not matter when comparing title and description.
 */
function comparisonKey(text: string): string {
  return normalizeText(text).replace(/[^\p{L}\p{N}\p{M}]/gu, '');
}

/**
 * Google News descriptions only repeat the title followed by the source name,
 * which shows the same sentence twice in the message. Treats a description as
 * redundant when it equals the title or only adds a short suffix to it.
 */
function isRedundant(description: string, title: string): boolean {
  const descriptionKey = comparisonKey(description);
  const titleKey = comparisonKey(title);
  if (descriptionKey === '' || titleKey === '') {
    return false;
  }

  if (titleKey.startsWith(descriptionKey)) {
    return true;
  }

  return (
    descriptionKey.startsWith(titleKey) &&
    descriptionKey.length - titleKey.length <= MAX_REDUNDANT_SUFFIX
  );
}
