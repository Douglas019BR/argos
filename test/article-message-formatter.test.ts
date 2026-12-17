import { describe, expect, it } from 'vitest';

import type { Article } from '../src/domain/article.js';
import type { Ticker } from '../src/domain/ticker.js';
import { ArticleMessageFormatter } from '../src/pipeline/article-message-formatter.js';

const petr: Ticker = { ticker: 'PETR4', name: 'Petrobras', aliases: ['Petrobras'] };
const vale: Ticker = { ticker: 'VALE3', name: 'Vale', aliases: ['Vale'] };

function article(overrides: Partial<Article> = {}): Article {
  return {
    title: 'Petrobras anuncia dividendos',
    link: 'https://example.com/a',
    description: 'A companhia aprovou o pagamento.',
    publishedAt: new Date('2026-09-21T13:00:00.000Z'),
    source: 'InfoMoney',
    ...overrides,
  };
}

describe('ArticleMessageFormatter', () => {
  it('formats a message with a single ticker', () => {
    const formatter = new ArticleMessageFormatter();

    expect(formatter.format(article(), [petr])).toBe(
      '[PETR4 · Petrobras]\nPetrobras anuncia dividendos\n\nA companhia aprovou o pagamento.\n\nhttps://example.com/a',
    );
  });

  it('omits the description block when the description is empty', () => {
    const formatter = new ArticleMessageFormatter();

    expect(formatter.format(article({ description: '' }), [petr])).toBe(
      '[PETR4 · Petrobras]\nPetrobras anuncia dividendos\n\nhttps://example.com/a',
    );
  });

  it('lists multiple tickers in the header', () => {
    const formatter = new ArticleMessageFormatter();

    expect(formatter.format(article(), [petr, vale])).toContain(
      '[PETR4 · Petrobras, VALE3 · Vale]',
    );
  });

  it('truncates a long description', () => {
    const formatter = new ArticleMessageFormatter(10);
    const message = formatter.format(article({ description: 'abcdefghijklmno' }), [petr]);

    expect(message).toContain('abcdefghij…');
    expect(message).not.toContain('klmno');
  });

  it('lists several articles under a single stock header', () => {
    const formatter = new ArticleMessageFormatter();
    const message = formatter.formatForTicker(
      [
        article(),
        article({ title: 'Petrobras sobe', link: 'https://example.com/b', description: '' }),
      ],
      petr,
    );

    expect(message).toBe(
      '[PETR4 · Petrobras]\nPetrobras anuncia dividendos\n\nA companhia aprovou o pagamento.\n\nhttps://example.com/a\n\n---\n\nPetrobras sobe\n\nhttps://example.com/b',
    );
  });

  it('omits a Google News description that only repeats the title and source', () => {
    const formatter = new ArticleMessageFormatter();
    const message = formatter.format(
      article({
        title: 'Bitcoin recua para US$ 58,7 mil sob pressão de saídas em ETFs - BitNotícias',
        description: 'Bitcoin recua para US$ 58,7 mil sob pressão de saídas em ETFs BitNotícias',
      }),
      [petr],
    );

    expect(message).toBe(
      '[PETR4 · Petrobras]\nBitcoin recua para US$ 58,7 mil sob pressão de saídas em ETFs - BitNotícias\n\nhttps://example.com/a',
    );
  });

  it('omits a description that repeats the title without the source', () => {
    const formatter = new ArticleMessageFormatter();
    const message = formatter.format(
      article({ title: 'Petrobras sobe - InfoMoney', description: 'Petrobras sobe' }),
      [petr],
    );

    expect(message).toBe(
      '[PETR4 · Petrobras]\nPetrobras sobe - InfoMoney\n\nhttps://example.com/a',
    );
  });

  it('keeps a description that starts with the title but adds real content', () => {
    const formatter = new ArticleMessageFormatter();
    const description =
      'Petrobras anuncia dividendos e a companhia aprovou o pagamento de R$ 1 por ação em dezembro.';
    const message = formatter.format(article({ description }), [petr]);

    expect(message).toContain(description);
  });

  it('keeps a description that differs by non-Latin letters', () => {
    const formatter = new ArticleMessageFormatter();
    const message = formatter.format(
      article({
        title: 'Petrobras negocia com 中国石油',
        description: 'Petrobras negocia com 中国石化',
      }),
      [petr],
    );

    expect(message).toContain('中国石化');
  });

  it('keeps a description that differs by Unicode marks', () => {
    const formatter = new ArticleMessageFormatter();
    const message = formatter.format(
      article({ title: 'Petrobras negocia com दिन', description: 'Petrobras negocia com दीन' }),
      [petr],
    );

    expect(message).toContain('दीन');
  });
});
